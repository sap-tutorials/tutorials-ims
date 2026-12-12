# GraphQL API — Reference

Design: [#996 plan](../../superpowers/plans/2026-07-05-996-graphql-support.md)

## Architecture

- Plugin: `@cap-js/graphql` (registered in `srv/graphql-config.js`).
- Mount mode: `DUAL_MOUNT` (from Task 1 spike).
- Services exposed:
  - `KnowledgeGraphService` — service-level `@graphql` (Task 8 fix commit d73981af). The plugin's `served` hook does not honor entity-level `@protocol` for GraphQL, so every entity of the service is exposed. Admin projections (`ConceptClusters`, `KgCommunities`, `KgCommunityMembers`, changelog views) live in `AdminService`, not `KnowledgeGraphService`, so they are naturally excluded. The four public entities in this surface: `Concepts`, `ConceptEdges`, `TutorialConceptLinks`, `PublishedConcepts`.
  - `SearchService` (`@graphql` on the service, `@requires: 'any'`)
  - `DeveloperService` (`@graphql` on the service, `me`-shaped entities gated by `@restrict` requiring `Tutorial.API`)
  - **`HomepageService` intentionally excluded** — functions/actions only, no entity fields; not projected by @cap-js/graphql v0.14. Rejoin when we add read-entity projections or when the plugin supports actions.

## AppRouter

Routes declared **before** the `/graph/` regex in `approuter/xs-app.json`:

| Path | Approuter auth | Notes |
|---|---|---|
| `/graphql` | `xsuaa` | Authenticated endpoint (`KnowledgeGraphService`, `SearchService`, `DeveloperService`); GraphiQL enabled |
| `/graphql/public` | none | Anonymous endpoint (`KnowledgeGraphService`, `SearchService` only); GraphiQL off |
| `/graphql/schema.graphql` | none | Public SDL download (served from `srv/graphql/schema.graphql`, built into `gen/srv/`) |
| `/graphql/_plugin` | blocked | Rewritten to `/404-not-found`; also returns 404 from CAP (`blockInternalGraphQLAdapter`). The plugin's internal collect-all mount must never be reachable |
| `/graphql-pat` | none (PAT checked in CAP) | Headless access with an admin-scoped PAT (`Authorization: Bearer pat_...`); rewritten to `/graphql`. Inert (404) unless the `PAT_ADMIN_SCOPE_ENABLED` flag is on |

## Access Boundary (#3330)

`@cap-js/graphql` follows raw `db/` associations and ignores `@cds.api.ignore`, so a service projection can leak data through traversal even when the target entity is not exposed. `srv/lib/graphql-public-services.cjs` therefore hands the plugin a **filtered copy of the model** (the real services, handlers, `@requires`/`@restrict` and the database are untouched):

- **Principal registry kept out of GraphQL** - `VerifiedPrincipals`, `PrincipalRoleGrants`, and `PrincipalErasureDecisions` are removed, along with any view projecting from them and any association targeting them.
- **Private DB entities** - `UserIdentities`, `UserMetaData`, `PrizeRecords`, `AccomplishmentRecords`, `DeveloperEnvironmentTabs`, `DeveloperEnvironmentLinks`, `TutorialMeta`, `TutorialRepositories`, `MyTutorialsByUserId`, and `EventLogo` are removed from the GraphQL model (not reachable as roots or by traversal).
- **`Users` allowlist** - only `ID`, `displayName`, `githubLogin`, `khorosLogin`, `khorosAvatarUrl`, `pictureUrl`, `authoredTutorials`, `tutorialContributions` stay reachable (for bylines). `sapId`, `email`, `uuid`, names, `khorosId`, audit columns, and all compositions are removed; `anonymizedAt` is hidden everywhere.
- **`Events.taskRecords`** is hidden: the per-user row scoping on `TaskRecords` (#1232) only fires when `TaskRecords` is the query root, so traversal from `Events` would bypass it.

When adding an entity that carries PII or per-user data, add it to `PRIVATE_DB_ENTITIES` (or `PRIVATE_ASSOCIATIONS`) in that file and extend `test/unit/graphql-schema-shape.test.js`.

## Public endpoint guard

`/graphql/public` evaluates `srv/lib/graphql-guard.js` per request: a selection depth cap and a field-count (complexity) cap, plus a block on `__schema`/`__type` introspection in PROD. It is gated by the `INPUT_VALIDATION_ENABLED` flag (default OFF) and fails open on any error. The authenticated `/graphql` endpoint is not guarded this way.

## Contract Enforcement

- `test/unit/graphql-schema-shape.test.js` — asserts no draft leaks, no admin KG projections, no actions/functions.
- `test/unit/graphql-breaking-change.test.js` — diffs `graphql/schema.graphql` against `graphql/.last-release.graphql`; fails on breaking changes without `@deprecated`. Detects: TYPE_REMOVED, FIELD_REMOVED, FIELD_TYPE_CHANGED, REQUIRED_ARG_ADDED (both new + existing-made-required), ENUM_REMOVED, ENUM_VALUE_REMOVED. Input-object types are also inspected.
- `test/hybrid/graphql-endpoint.test.js` — asserts `Tutorial.API` gating on `DeveloperService.Tutorials`.
- `test/smoke/graphql-smoke.test.js` — post-deploy assertions against the deployed AppRouter.

## Read-only Entities and the Mutation Type

`@readonly` on a CDS entity does NOT remove the entity from the generated Mutation type — `@cap-js/graphql` v0.14 emits `create`/`update`/`delete` fields for every non-composition entity regardless of the CDS annotation. Writes are gated at the CAP handler layer instead: attempts return status 405 with `errors[].extensions.code: "ENTITY_IS_READ_ONLY"`. The SDL surface therefore ADVERTISES mutations that always fail closed. This is a plugin limitation, not a design choice. Every read-only entity in the GraphQL surface (`DeveloperService.Tutorials`, `TaskRecords`, `Events`, `KnowledgeGraphService.ConceptEdges`, `TutorialConceptLinks`, `PublishedConcepts`, all four `SearchService` entities) exhibits this behavior. If a future plugin release removes mutation fields for read-only entities, the schema-shape test will need a widened regex; the breaking-change guard will fire on the SDL diff, which is the correct signal.

## Observability

- Existing `@cap-js/telemetry` covers GraphQL resolvers (they dispatch through the same handler pipeline as OData).
- Plugin logs operation names at `info`; not full queries. See `cds.log('graphql')`.
- No custom metrics module in v1.

## Safety Limits

v1 posture: **bare minimum on the authenticated endpoint**. No depth limit, no cost limit, no persisted queries, introspection on. The anonymous `/graphql/public` endpoint has a flag-gated depth/complexity guard and PROD introspection block (see [Public endpoint guard](#public-endpoint-guard)). Revisit the authenticated endpoint if abuse is observed.

## When Adding a New Service to the GraphQL Surface

1. Add `@graphql` (whole service) or `@protocol: ['odata', 'graphql']` (per-entity) to the CDS.
2. Update `test/unit/graphql-schema-shape.test.js` allow-list.
3. Run `npm run build:sdl` and commit `graphql/schema.graphql`.
4. Run `npm test -- test/unit/graphql-breaking-change.test.js` — additive changes will pass.
5. Update `hugo/content/api-docs/graphql/_index.md` with new example queries.

## When Deprecating a Field

1. Add `@deprecated: { reason: '<why>', successor: '<new field>' }` in the CDS.
2. Land the new field in parallel.
3. Ship one release with both.
4. Next release: remove the old field. The breaking-change guard will pass because the CI diff sees `deprecationReason` on the outgoing field.

## Failure Modes

| Symptom | Likely cause |
|---|---|
| `/graphql` returns 404 | AppRouter route not registered, or CAP boot failed to load `@cap-js/graphql` |
| Schema shape test drops a service | Someone removed `@graphql` from a CDS |
| Breaking-change test fails on PR | Rename or removal without `@deprecated` — add one, or accept the breakage and update `.last-release.graphql` in a release commit |
| Hybrid test says `FORBIDDEN` on the "with-scope" case | `Tutorial.API` scope name typo in one of the two `xs-security.json` files |
