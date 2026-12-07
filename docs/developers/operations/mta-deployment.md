# MTA Deployment Runbook

Complete deployment procedure for standing up the tutorials-ims stack in a CF space. Creates its own isolated service instances (HANA HDI, XSUAA, Destination, etc.) — does NOT reuse legacy IMS services.

## Architecture

The legacy SAP Community Activity Badges hostname has its own independent,
service-free redirect MTA (`mta-activity-badges-redirect.yaml`). It deploys in the
old **DevRel and Community Tools / prod** landscape, separately from the stack
below. See [preview, cutover, and rollback](activity-badges-redirect.md).

The stack is **three separately-deployed MTAs** sharing one set of service instances:

```text
tutorials-ims MTA  (.deploy/mta.yaml — the main MTA; OWNS the service instances)
├── tutorials-db-deployer     (type: hdb — deploys CDS schema to HDI container)
├── tutorials-db-qa-deployer  (type: hdb — QA channel HDI container)
├── tutorials-srv             (type: nodejs — CAP backend; serves /mcp/*, /mcp-pat/*, /mcp-admin/*)
├── tutorials-srv-qa          (type: nodejs — QA channel srv)
└── tutorials-approuter       (type: approuter.nodejs — static UI + proxies to srv AND to the MCP app)

tutorials-mcp MTA  (mta-mcp.yaml at repo root — the MCP microservice; ADOPTS the services above)
└── tutorials-srv-mcp         (type: nodejs — serves ONLY the authenticated /mcp-auth/* surface)

tutorials-sage MTA  (mta-sage.yaml at repo root — the SAGE isolated backend; ADOPTS the services above)
└── tutorials-srv-sage        (type: nodejs — serves ONLY the SAGE author operations surface)

Resources (created/owned by the MAIN MTA; the MCP and SAGE MTAs reference them as existing-service):
├── tutorials-hana           (HDI container — com.sap.xs.hdi-container)
├── tutorials-xsuaa          (XSUAA application — org.cloudfoundry.managed-service)
├── tutorials-identity       (IAS — public PKCE client for the MCP app)
├── tutorials-destination    (Destination lite — org.cloudfoundry.managed-service)
├── tutorials-credstore      (Credential Store — holds deploy-time secrets)
├── tutorials-mail           (optional — fails gracefully if plan unavailable)
├── tutorials-audit-log      (optional)
└── tutorials-cloud-logging  (optional)

Resources (created/owned OUT-OF-BAND; the SAGE MTA references as existing-service):
└── tutorials-sage-identity  (IAS — dedicated public PKCE client for the SAGE VS Code extension;
                               provisioned per docs/developers/operations/sage-ias-setup.md)
```

The approuter (main MTA) fronts both backends: `/mcp-auth/*` is proxied to the external
`tutorials-srv-mcp` app via the `srv-mcp-api` destination (`${srv-mcp-url}`), everything else
to the local `srv-api`. The MCP and SAGE MTAs create **no** service instances of their own — they declare
each resource as `org.cloudfoundry.existing-service` and adopt the main MTA's instances (plus
`tutorials-sage-identity` for the SAGE MTA, which is provisioned out-of-band).

## Prerequisites

### Production release approval

A deadline, a merged PR and approval to prepare a release do not authorize
production deployment. Complete the full DEV/main scope review, CI and scoped
validation, source/archive checks, service/database rollback review and
coordinated client plan first. Present the exact target, modules, content
publication scope and operator-controlled cutover for explicit approval.
Until approval, production deployment, provisioning, activation, configuration
changes and workflow dispatch remain on hold. The deploy-watcher descriptor
marks PROD as operator-only; its confirmation flag does not supply approval.

SAGE client validation uses the normal production setup. The client supports
PROD only; do not introduce a DEV client configuration for release acceptance.

### SAP-default broker activation and MCP discovery

`SAP_DEFAULT_OAUTH_ENABLED=true` enables the `/sap-oauth` broker for approved
SAGE clients. It does not change the existing MCP IAS/consent/DCR discovery.
Keep `SAP_DEFAULT_MCP_OAUTH_ENABLED=false` during the SAGE cutover. Switching
MCP clients to the static SAP-default broker requires a separate explicit
opt-in: both flags must be `true`, with exactly one configured client whose
resource is `SAP_DEFAULT_OAUTH_BASE_URL + '/mcp-auth'`. No DEV client ID is
assumed, and MCP discovery advertises only that client's approved scopes.
Invalid or ambiguous MCP opt-in configuration returns 503 from both discovery
documents. The broker's own discovery remains under `/sap-oauth/.well-known/`.

Before and after activating SAGE, check both root OAuth discovery documents
return 200 and still advertise `/mcp-oauth/authorize`, `/mcp-oauth/token` and
`/mcp-oauth/register`. Also verify the broker discovery and supported normal
PROD SAGE sign-in/preview before publishing the client release. Roll back
SAGE activation by disabling its broker flag and completing a rolling restart.
Shared IAS provider configuration is outside this activation scope.

QA content publication uses `com.sap.developers.ims.qa` tables for source
hashes and excluded slugs in both snapshot and delta-read modes. It skips
user-progress recomputation: the QA schema has no users, steps or TaskRecords.
After a QA publication failure, confirm the session is aborted and lock
released, deploy the fixed main MTA, then rerun the canonical QA workflow.

- CF CLI logged in to target org/space
- `mbt` (MTA Build Tool) installed: `npm i -g mbt`
- `cf deploy` plugin installed: `cf install-plugin multiapps`
- Node.js ≥ 20

## Step 1: Build & Deploy MTA

For DEV, the full unit CI suite may continue running while deployment proceeds. Complete scoped verification, deploy fresh merged DEV through deploy-watcher, retain source/target/archive guards, and run the post-deploy smoke suite. Review the eventual unit result and resolve failures before promotion; production verification and approval requirements remain in force.

> **Prefer the orchestrated path:** `npm run deploy -- --env <dev|qa|prod>` walks
> every step (target guard → build → mbt → deploy → smoke gate) so none can be
> skipped by a human or an AI. See the definitive
> [Deploy Checklist](deploy-checklist.md). The steps below are the manual
> equivalent.

```bash
cd .deploy
mbt build
cf deploy mta_archives/*.mtar -e ../deploy/dev.mtaext
```

The mtar filename carries the version from `.deploy/mta.yaml` (e.g.
`tutorials-ims_1.33.0.mtar`); the `*.mtar` glob avoids pinning a stale version here. The `dev.mtaext` extension adds DEV-specific overrides (debug logging, approuter name suffix, expose CAP UI). For production, omit `-e` or provide a prod extension.

### Canonical app names per environment

The MTA module name `tutorials-approuter` is overridden per environment via the `mtaext` files. The deployed CF app name follows this scheme:

| Env | MTA ext | Deployed app name | Public route |
| --- | --- | --- | --- |
| dev | `deploy/dev.mtaext` | `tutorials-dev-approuter` | `tutorial-system-dev-tutorials-approuter.cfapps.eu10-005.hana.ondemand.com` |
| qa | `deploy/qa.mtaext` | `tutorials-qa-approuter` | `tutorial-system-qa-tutorials-approuter.cfapps.eu10-005.hana.ondemand.com` |
| prod | `deploy/prod.mtaext` | `tutorials-prod-approuter` | `tutorial-system-prod-tutorials-approuter.cfapps.eu10-005.hana.ondemand.com` |

Only ONE `*approuter*` app should exist per space. If `cf apps` shows more than one (e.g. a leftover bare-named `tutorials-approuter` from a manual `cf push`), the duplicate is a hazard — operators can crash the wrong app and the live route stays bound to whichever one was pushed last under that name. **Prevention:** never run `cf push tutorials-approuter` directly; always go through MTA. **Detection:** `cf apps | grep approuter` should return exactly one row. **Recovery:** `cf delete <leftover-name> -f -r` (the `-r` removes any orphaned routes too).

The `cutover-rehearsal.cjs` orchestrator's Step 1 also asserts this invariant — see #363.

**What happens:**

1. `before-all` runs: `npm install`, `cds build --production`, copies `xs-security.json` into `.deploy/`
2. MTA creates service instances (HDI, XSUAA, etc.) if they don't exist
3. `tutorials-db-deployer` runs as a CF task — deploys all CDS-compiled artifacts + `.hdbmigrationtable` + `.hdbsequence` files to the HDI container
4. `tutorials-srv` starts with bindings to all required services
5. `tutorials-approuter` builds admin-shell + scanner-ui into static assets, then starts

**First deploy** takes ~10 minutes (HDI container creation + full schema deploy). Subsequent deploys are incremental.

### MCP MTA (`tutorials-mcp`)

The authenticated MCP surface (`/mcp-auth/*`) ships as a **separate MTA** (`mta-mcp.yaml` at
repo root, module `tutorials-srv-mcp`). It is **not** part of the main MTA archive and the
main-MTA deploy above does NOT ship `/mcp-auth/*` changes. There is **no orchestrated path** —
`npm run deploy` / `scripts/deploy-mta.cjs` deploy only the main MTA. Deploy the MCP MTA by
hand:

```bash
# From repo root (the descriptor's before-all runs from root, no `cd ..`)
mbt build -f mta-mcp.yaml -t mta_archives
cf deploy mta_archives/*.mtar -e deploy/mcp-dev.mtaext -f    # DEV
# PROD: cf deploy mta_archives/*.mtar -e deploy/mcp-prod.mtaext -f
```

| Env | MCP MTA ext | MTA ID (ext) | Notes |
| --- | --- | --- | --- |
| dev | `deploy/mcp-dev.mtaext` | `tutorials-mcp-dev` | Overrides `dest-main-srv` → `tutorials-main-srv-api-dev` (DEV write-forward destination) |
| prod | `deploy/mcp-prod.mtaext` | `tutorials-mcp-prod` | Overrides `tutorials-xsuaa` → `service-name: xsuaa-imsprod` (PROD XSUAA, xsappname `tutorials-prod`) |

**Service adoption:** every `resources:` entry in `mta-mcp.yaml` is
`org.cloudfoundry.existing-service` (`tutorials-identity`, `tutorials-xsuaa`,
`tutorials-hana`, `tutorials-credstore`, `tutorials-destination`). The MCP MTA creates no
instances — it binds the ones the **main MTA owns**. Deploy the main MTA first on a fresh
space so those instances exist before the MCP MTA tries to adopt them. The approuter-side
discovery/routing env (`srv-mcp-url`, `XSUAA_MCP_URL`, `MCP_ISSUER_KIND`) stays in the
**main** MTA's `deploy/*.mtaext` (the approuter lives in the main MTA).

### SAGE MTA (`tutorials-sage`)

The SAGE bootstrap explicitly supplies the `AuthorSageService` implementation
to CAP. Its compiled `@source` retains `srv-sage/`, while the isolated archive
places JavaScript handlers under `srv/`. Automatic sibling discovery therefore
falls back to generic handlers and omits the custom author and ownership checks.
Keep the explicit implementation binding when changing the bootstrap or build
layout; `test/unit/sage-handler-loading.test.js` exercises real isolated startup
with a missing sibling source path, author denial, caller-scoped reads and actions.

After deploying the SAGE MTA, test both the author-scoped SAGE token and the
openid-only MCP token. The SAGE token must pass author reads; the MCP token must
receive 403 from both reads and all author actions. A healthy app and correct
principal-mode environment setting alone do not prove that handlers loaded.
Also verify the owned-tutorial response against the caller's verified owner
UUID and try a foreign-owner filter; it must return no rows. Check preview
authorization with an invalid body (400 for the author token, 403 for MCP)
without launching a render. Sequential replay must fail, and two simultaneous
redemptions of one code must produce exactly one success. Complete expiry,
replica/Redis recovery and full client checks before persistent DEV broker
activation; restore the original broker/logging settings after controlled tests.

SAGE and MCP builds run the bundle dependency guard before deployment. Each backend must declare every external package imported by its shipped bundles in its own `package.json`; root dependencies do not install into a CF application. SAGE includes `cheerio` and `@sap-ai-sdk/foundation-models` because its shared core bundle imports them. The guard includes `srv-sage` alongside the main, QA and MCP backends.

DEV SAGE explicitly selects `tutorials-credstore` and reads the `tutorials-principals` namespace through a read-only binding. Mirror the existing principal fingerprint keyring there before deployment; retain the original `tutorials` copy and synchronize future rotations. Cross-namespace reads and writes must return 403. The binding is separate from broker activation and principal policy settings.

DEV SAGE and MCP explicitly configure the IAS strategy's named XSUAA fallback with `cds_requires_auth_xsuaa=xsuaa` and `cds_requires_xsuaa_kind=xsuaa`. CAP looks up the selector as a `requires` key; a boolean `auth.xsuaa=true` selects an absent `requires[true]` entry and leaves valid XSUAA tokens rejected. The DEV overlays retain the IAS binding and resolve the existing `tutorials-xsuaa` credentials.

The DEV backend descriptor sets `PROVIDER_PRINCIPAL_MODE=capture` for server authorization checks, intersecting token author scopes with active application grants on a verified SAP-default binding. This does not make DEV a supported SAGE client environment. SAGE release acceptance uses its normal PROD setup during an explicitly approved deployment window. MCP retains its current principal mode for end-user compatibility; broker activation is a separate approved step.

The SAGE isolated backend (`/author/*` + `/preview/render`) ships as a **separate MTA** (`mta-sage.yaml` at
repo root, module `tutorials-srv-sage`). It is **not** part of the main MTA archive.
There is **no orchestrated path** — deploy it by hand:

```bash
# From repo root (the descriptor's before-all runs from root, no `cd ..`)
mbt build -f mta-sage.yaml -t mta_archives
cf deploy mta_archives/*.mtar -e deploy/mta-sage-dev.mtaext -f    # DEV
# PROD: cf deploy mta_archives/*.mtar -e deploy/mta-sage-prod.mtaext -f
```

| Env | SAGE MTA ext | MTA ID (ext) | Notes |
| --- | --- | --- | --- |
| dev | `deploy/mta-sage-dev.mtaext` | `tutorials-sage-dev` | Explicitly selects `tutorials-credstore` for the principal namespace; `tutorials-xsuaa` is the DEV XSUAA name |
| prod | `deploy/mta-sage-prod.mtaext` | `tutorials-sage-prod` | Overrides `tutorials-xsuaa` → `service-name: xsuaa-imsprod` (PROD XSUAA, xsappname `tutorials-prod`) |

**Service adoption:** every `resources:` entry in `mta-sage.yaml` is
`org.cloudfoundry.existing-service` (`tutorials-sage-identity`, `tutorials-xsuaa`,
`tutorials-hana`, `tutorials-principal-credstore`). The SAGE MTA creates no instances — it adopts the ones the **main MTA
owns**, plus the dedicated IAS instance provisioned by the [sage-ias-setup.md](sage-ias-setup.md)
runbook. **Deploy the main MTA first** on a fresh space — `tutorials-hana`, `tutorials-xsuaa`,
and `tutorials-sage-identity` must all exist before `mta-sage.yaml` can adopt them. On an
existing space the instances are already present, but schema changes still require
the main HANA deployer before the SAGE backend consumes the new objects.

**Shared SAGE views:** the main HANA task in `.cdsrc.json` collects `["*",
"srv-sage"]`. The wildcard preserves the default application, HANA and plugin
models; `srv-sage` adds `AuthorSageService.Tags` and
`AuthorSageService.MyOwnedTutorials` to the shared HDI schema. The separate SAGE
MTA has no database deployer. Deploying only that MTA cannot create these views
and leaves authenticated reads failing with `invalid table name`.

For this schema repair, build the main MTA from the reviewed DEV revision, verify
both `AuthorSageService.*.hdbview` files in its database module, and deploy the
main HANA deployer to DEV through deploy-watcher before repeating SAGE author
reads and broker security checks. This is a schema deployment; it needs no
tutorial content publication or identity-provider configuration change.
`test/unit/shared-hdi-sage-build.test.js` verifies that the production collector
adds only the two SAGE views and preserves existing compiled HDI definitions.

**Before deploying the SAGE MTA for the first time:** ensure `tutorials-sage-identity` has
been provisioned out-of-band per [sage-ias-setup.md](sage-ias-setup.md) Step 2. This is a
dedicated IAS public-client instance (PKCE-only, no `client_credentials`) separate from the
shared `tutorials-identity` used by the MCP surface.

## Step 2: Populate Data (First Deploy Only)

After a fresh HDI deploy, mission/group slugs are empty. The build pipeline needs slugs to generate pages.

```bash
# Assign slugs from the mapping file (87 missions, 66 groups)
npx cds bind --exec -- node scripts/setup-dev-data.cjs

# Verify: /build/catalog returns text slugs
curl -s https://<srv-url>/build/catalog | jq '.missions[0:3] | .[].slug'
```

## Step 3: Publish Tutorial Content to HANA

Tutorials are served from HANA BLOBs, not static files. After Hugo builds, publish to the CAP endpoint:

```bash
# Set the shared API key (must match CONTENT_API_KEY on tutorials-srv)
export CONTENT_API_KEY="<DEV-content-api-key — fetch from BTP credstore, do NOT commit>"

# Ensure CONTENT_API_KEY is set on the deployed srv
cf set-env tutorials-srv CONTENT_API_KEY "$CONTENT_API_KEY"
cf restart tutorials-srv

# Build Hugo site — point CAP_BASE_URL at the DEPLOYED backend so CAP-sourced
# pages (/concepts/, /developer-advocates/, homepage shelves) bake with real
# content instead of the empty local CAP. build:deploy fails fast if
# CAP_BASE_URL is unset or localhost (guards the 2026-07-12 empty-concepts
# incident). Use `npm run build:all` directly ONLY for local dev builds.
export CAP_BASE_URL="https://tutorial-system-dev-tutorials-srv.cfapps.eu10-005.hana.ondemand.com"
npm run build:deploy

# Delta-aware publish (only changed files uploaded)
CAP_BASE_URL="https://<srv-url>" npm run publish-content
```

Use `--dry-run` to preview, `--force` to skip delta detection, `--verbose` for extra logging.

### Mandatory post-deploy content publish after a fingerprint-changing deploy (#2885)

When a deploy changes a CSS/JS fingerprint (any `hugo-apps` island rebuild or SAP Fundamental Styles CSS bump), the HANA BLOBs still hard-reference the **old** hash until a new publish overwrites them. Every tutorial page renders unstyled in the gap. **Both surfaces must be re-published** — PROD does not self-heal QA, and QA does not self-heal on its own.

After any deploy that touches `hugo/static/js/` or `hugo/static/css/`:

1. **PROD/main** — trigger a full rebuild and confirm green:
   ```bash
   gh workflow run rebuild-content.yml --repo sap-tutorials/tutorials-ims --ref main -f mode=full
   ```
2. **QA author-preview** — trigger `Rebuild Content (QA)` and confirm green:
   ```bash
   gh workflow run rebuild-content-qa.yml --repo sap-tutorials/tutorials-ims --ref main
   ```
   > **QA does NOT self-heal.** It only refreshes on its own `tutorial-qa-updated` dispatch or a manual `rebuild-content-qa.yml` run. The post-deploy QA publish is the step most often skipped — do not skip it.

The `check-approuter-assets.cjs` gate (now on all three publish paths: `rebuild-content.yml`, `rebuild-content-qa.yml`, and the `publish-content.ts` CLI) will hard-fail any publish that references an unshipped hash, so a skipped post-deploy publish surfaces as a gate failure on the *next* publish rather than silently stranding content. If the gate fires, redeploy to ship the correct hashes, then re-publish.

CLI emergency bypass: `SKIP_APPROUTER_GATE=1 npm run publish-content` (loud, logged; CLI-only — the workflow guards have no bypass input by design).



Role collections are defined in `xs-security.json` and created automatically when the XSUAA service instance is created via MTA deploy. **Any subsequent change to `xs-security.json` (scope add/remove, role template edit, or authorities-array change) requires a manual `cf update-service` to reconcile the deployed instance.** The MTA `cf deploy` command alone does NOT re-read `xs-security.json`.

```bash
cf update-service tutorial-system-dev-tutorials-xsuaa -c xs-security.json
```

This is a well-known trap. Ship the `cf update-service` step in the same change window as the code deploy.

**Post-Phase-A1 (#809):** the `Tutorial.Author` scope is no longer auto-granted. Users needing QA-preview access must be explicitly assigned to the `Tutorials Author` role collection. See [xsuaa-role-collection-assignment.md](xsuaa-role-collection-assignment.md) for the full runbook.

**Assign users to role collections** in BTP Cockpit:

1. Navigate to Security → Role Collections
2. Find "Tutorials Admin" / "Tutorials Developer" / "Tutorials Display" / "Tutorials Author" / "Tutorials Scanner" / "Tutorials SuperAdmin"
3. Add users (e-mail addresses from SAP IDP)

Note: CF CLI cannot assign users to role collections — this is a BTP subaccount-level operation. Use `btp` CLI for CI/scripted assignments (see the assignment runbook).

## Step 5: Verify Deployment

```bash
APPROUTER="https://<approuter-url>"
SRV="https://<srv-url>"

# Health
curl -s "$SRV/health" | jq .status        # "ok"
curl -s "$SRV/health/db" | jq .status      # "ok"

# Public endpoints (no auth)
curl -s "$SRV/build/catalog" | jq .missions[0].slug

# Auth enforcement
curl -s -o /dev/null -w "%{http_code}" "$SRV/admin/"  # 401

# UI apps
curl -s -o /dev/null -w "%{http_code}" "$APPROUTER/admin-ui/"    # 200
curl -s -o /dev/null -w "%{http_code}" "$APPROUTER/scanner-ui/"  # 200

# Content serving
curl -s -o /dev/null -w "%{http_code}" "$APPROUTER/tutorials/abap-dev-get-started/"  # 200
```

## Key Files

| File | Purpose |
|------|---------|
| `.deploy/mta.yaml` | Main MTA (`tutorials-ims`) deployment descriptor |
| `mta-mcp.yaml` | MCP MTA (`tutorials-mcp`) descriptor — the separate `/mcp-auth/*` app |
| `mta-sage.yaml` | SAGE MTA (`tutorials-sage`) descriptor — the isolated SAGE author backend |
| `deploy/dev.mtaext` | Main-MTA DEV extension (debug logging, app name suffix, `srv-mcp-url`) |
| `deploy/mcp-dev.mtaext` / `deploy/mcp-prod.mtaext` | MCP-MTA env extensions |
| `deploy/mta-sage-dev.mtaext` / `deploy/mta-sage-prod.mtaext` | SAGE-MTA env extensions |
| `xs-security.json` | XSUAA scopes, role templates, role collections |
| `approuter/xs-app.json` | AppRouter route definitions (incl. the `/mcp-auth/*` → `srv-mcp-api` route) |
| `.cdsrc-private.json` | Local hybrid bindings (gitignored) |

## Parallel Operation with Legacy IMS

The MTA creates its own service instances (prefixed `tutorials-*`). Legacy IMS services (`ims-hana-dev-container`, `xsuaa-imsdev`, etc.) remain untouched in the same space. Both systems can run simultaneously until cutover validation is complete, then legacy apps can be stopped/deleted.

## Scaling Constraints

> **Broader context:** [`docs/developers/architecture/scaling-playbook.md`](../architecture/scaling-playbook.md). This section covers only the three in-process rate limiters (playbook row #2).

**`tutorials-srv` is pinned to `instances: 1` in both `mta.yaml` and `.deploy/mta.yaml`. Do not raise this without first replacing the in-process rate limiters with a shared store.**

Three rate limiters in `tutorials-srv` keep state in process-local memory:

| Location | Protects | Effect at N>1 instances |
|---|---|---|
| [srv/developer-service.js:7](../../../srv/developer-service.js#L7) (`RATE_LIMIT` Map) | `POST /feedback/submit` — 5 submissions/hr/IP | Effective ceiling becomes 5×N/hr/IP |
| [srv/lib/ip-rate-limit.js](../../../srv/lib/ip-rate-limit.js) | `/search` — 60 req/min/IP | Effective ceiling becomes 60×N/min/IP |
| [srv/lib/chat-rate-limit.js](../../../srv/lib/chat-rate-limit.js) | Joule chat — per-user request cap | Effective cap becomes N× per user |

Multi-instance does not break correctness — submissions, searches, and chats still work. The limiters simply enforce a softer ceiling than configured. For a feedback-form spam guard the honeypot is the primary defense and a relaxed rate limit is acceptable, but for `/search` and chat this matters more.

If you do need to scale `tutorials-srv` horizontally, the options are (rough effort order):

1. **Lower per-instance limits proportionally** — set an `INSTANCE_COUNT` env var and divide thresholds by it. Crude but zero-code; honeypot still does the heavy lifting on feedback.
2. **HANA-backed buckets** — add a `RateLimitBuckets` entity, write through it on each request, daily TTL cleanup. No new service binding; reuses HANA. Best fit for this codebase.
3. **Redis service binding** — bind a `redis-cache` BTP managed service, use atomic `INCR` with TTL. Textbook pattern but adds a new service dependency for one feature.

Cross-references:

- TODO §22 "Feedback rate limit — multi-instance safe store"
- The chat rate limiter has an env-tunable cap (`SEARCH_RATE_LIMIT_MAX` / `SEARCH_RATE_LIMIT_WINDOW_MS`) — useful for the per-instance-divide workaround above.

## Troubleshooting

- **Optional services fail**: Expected if mail/audit-log/cloud-logging plans aren't entitled. Marked `optional: true` — deploy continues.
- **xs-security.json not found**: The `before-all` copies it to `.deploy/`. If deploy fails with config-path error, ensure `cp ../xs-security.json .` is in the build commands.
- **Slugs missing after deploy**: Run `npx cds bind --exec -- node scripts/setup-dev-data.cjs`. The script assigns slugs from `.migration-data/slug-mapping.json`.
- **Content 404s**: Content must be published to HANA after deploy. Run `npm run publish-content` with `CAP_BASE_URL` and `CONTENT_API_KEY` set.
- **Role collection not working**: Role collections are created by XSUAA update, but user assignment is manual (BTP Cockpit → Security → Role Collections).

## Rename cutover (`tutorials-poc` → `tutorials-ims`)

Issue [#635](https://github.com/sap-tutorials/tutorials-ims/issues/635). One-time procedure to retire the legacy `tutorials-poc` MTA identity and matching `xsappname` without recreating service instances or losing HANA data.

The rename touches **two** identity domains that Cloud Foundry tracks independently:

| Domain | What's renamed | Effect |
| --- | --- | --- |
| MTA `ID:` | `tutorials-poc` → `tutorials-ims` in `mta.yaml` and `.deploy/mta.yaml` | CF creates a NEW MTA registration. Service instances are NOT recreated because every `resources:` entry declares an explicit `service-name:` — the deployer adopts the existing `tutorials-hana`, `tutorials-xsuaa`, `tutorials-credstore`, etc. |
| `xsappname` | `tutorials-poc` → `tutorials-ims` in `xs-security.json` and `.deploy/xs-security.json` | XSUAA service instance is **updated** (not recreated) — `cf update-service tutorials-xsuaa -c xs-security.json` flips the scope namespace. Every issued JWT scope literal changes from `tutorials-poc!t<n>.*` to `tutorials-ims!t<n>.*`. Existing role-collection bindings become empty (they reference scopes that no longer exist) and must be re-bound. |

> **MCP-MTA note (post-split).** The `tutorials-poc` → `tutorials-ims` cutover below predates
> the MCP split and touched only the main MTA. For any **future** rename of a shared service
> (xsuaa/hana/credstore), remember the separately-deployed `tutorials-mcp` MTA adopts those
> same instances by `service-name:` — after the main-MTA rename lands, redeploy the MCP MTA
> (`cf deploy … -e deploy/mcp-<env>.mtaext`) so `tutorials-srv-mcp` re-binds the renamed
> instances.

### What is and isn't safe

**Safe (data preserved):**
- HANA HDI containers (`tutorials-hana`, `tutorials-hana-qa`) — adopted by `service-name`. Schema deploys land in the same container. No data loss.
- All managed services (Destination, Audit Log, Cloud Logging, AI Core, credstore, kg-grantor) — same `service-name`, adopted.
- App routes — `tutorials-srv`, `tutorials-srv-qa`, `tutorials-dev-approuter` keep their existing URLs (`tutorial-system-dev-tutorials-*.cfapps.eu10-005.hana.ondemand.com`).
- Source-code scopes — `srv/**/*.cds` uses bare `@requires: 'Admin'` (verified: zero `tutorials-poc.` literals). CAP resolves against `$XSAPPNAME` at runtime, picks up the new prefix automatically.
- AppRouter routes — `approuter/xs-app.json` uses `$XSAPPNAME.*` throughout (no hard-coded prefix).

**Disruption window:**
- ~5-10 minutes of 403s on protected routes between the XSUAA update completing and the role-collection rebind landing. Plan the cutover for a low-traffic window.
- Up to 12 hours of stale-JWT 403s for users with active sessions (JWT TTL). Mitigation: clear the XSUAA client (cockpit → Security → OAuth → Reset client) right after deploy, or just tell affected users to log out + back in.

### Cutover steps

> Run from the `main` branch in the primary worktree (per CLAUDE.md "always deploy from main"). The PR for this rename is #TBD.

**1. Pre-flight: inventory current role-collection bindings**

```bash
# In tutorial-system subaccount (DEV):
node scripts/inventory-role-collections.cjs --subaccount tutorial-system \
  --out .migration-data/role-collections-pre-rename.json
```

Writes the current `Tutorials Admin`, `Tutorials SuperAdmin`, `Tutorials Developer`, `Tutorials Display`, `Tutorials Author`, `Tutorials Scanner` collection definitions + their user/group assignments to disk. This file is the rollback safety net if anything goes wrong.

**2. Build + deploy with the new MTA ID and `xsappname`**

```bash
# Confirm CF target (don't trust muscle memory)
cf target
# org: tutorial-system, space: dev

# Bake CAP content against the DEPLOYED backend (not empty local CAP).
export CAP_BASE_URL="https://tutorial-system-dev-tutorials-srv.cfapps.eu10-005.hana.ondemand.com"
npm run build:deploy
cd .deploy && mbt build

# The new mtar filename reflects the new ID:
cf deploy mta_archives/tutorials-ims_1.0.0.mtar -e ../deploy/dev.mtaext -f
```

What happens during the deploy:

- MTA deployer creates a new MTA registration `tutorials-ims`.
- It resolves `resources:` against the space — finds existing `tutorials-hana`, `tutorials-xsuaa`, `tutorials-credstore`, etc. by their `service-name:` and **adopts** them. No `create-service` calls. No HDI redeploy beyond the normal CDS artifact refresh.
- `cf update-service tutorials-xsuaa -c xs-security.json` runs as part of the resource sync, flipping the XSUAA descriptor's `xsappname` to `tutorials-ims`.
- The three apps (`tutorials-srv`, `tutorials-srv-qa`, `tutorials-dev-approuter`) repush. Routes preserved.

**3. Verify role-collection assignments survived the deploy**

XSUAA role collections in the `tutorial-system` subaccount carry scope-template references like `tutorials-poc!t676072.Admin`. The `cf update-service tutorials-xsuaa -c xs-security.json` that runs as part of step 2 **recreates the 6 `Tutorials *` collections inline** from the descriptor — because they're declared in `xs-security.json` itself (`role-collections:` block at lines 64-118), they're rewritten with the new `tutorials-ims.*` template references automatically.

**SUBACCOUNT-level user assignments survive the recreate** because they bind by collection name (e.g. `Tutorials Admin`), not by template reference. In the happy path no manual rebind is needed.

But we don't trust the happy path on a one-time cutover. Verify against the pre-flight snapshot:

```bash
node scripts/migrate-role-collections.cjs \
  --inventory .migration-data/role-collections-pre-rename.json \
  --verify
```

Expected output: every collection reports `OK` with the same user count as the snapshot. Exit code 0.

**If --verify reports MISSING users on any collection**, restore from the snapshot:

```bash
node scripts/migrate-role-collections.cjs \
  --inventory .migration-data/role-collections-pre-rename.json \
  --restore --commit
```

The script re-asserts every user assignment captured in the snapshot. It's idempotent — users already bound return an "already" status; only genuinely-lost assignments cause a write. Run without `--commit` first to preview.

**4. (Optional) Force-refresh active sessions**

In-flight access tokens issued under `tutorials-poc!t<n>` continue to assert the old scope literals until they expire (default 12 h TTL). On a protected route, the JWT validator on `tutorials-srv` sees `scope: ["tutorials-poc!t<n>.Admin"]` but the XSUAA descriptor now offers `tutorials-ims!t<n>.Admin` — result: 403 until the user logs out and back in.

Two ways to shorten the tail:

- **Cockpit (recommended for DEV):** Subaccount → Security → OAuth → "Trust Configuration" → tutorials-xsuaa → "Reset Client Secret". This invalidates the client's signing key, so all outstanding tokens fail validation. Users with active sessions get redirected to login by approuter on next request and come back with fresh JWTs.
- **Wait it out:** for DEV traffic levels, just notify affected users and rely on the 12 h TTL.

Skip this step entirely if step 3 confirmed assignments are intact and DEV traffic is low — the disruption is invisible until a user with an active session hits a protected route.

**5. Verify**

```bash
APPROUTER="https://tutorial-system-dev-tutorials-approuter.cfapps.eu10-005.hana.ondemand.com"
SRV="https://tutorial-system-dev-tutorials-srv.cfapps.eu10-005.hana.ondemand.com"

# Public endpoints unchanged
curl -s "$SRV/health" | jq .status                                              # "ok"
curl -s "$SRV/build/catalog" | jq '.missions | length'                          # >0

# Authenticated round-trip — log in via approuter, then check the scope claim
# Open https://<approuter>/auth/user in a browser, sign in, response should show
# scopes prefixed with `tutorials-ims!t<n>.` not `tutorials-poc!t<n>.`

# Tutorial content still serves from HANA
curl -s -o /dev/null -w "%{http_code}\n" "$APPROUTER/tutorials/abap-dev-get-started/"   # 200

# Admin UI loads (requires a valid `Tutorials Admin` collection assignment)
curl -s -o /dev/null -w "%{http_code}\n" "$APPROUTER/admin-ui/"                 # 200
```

**6. Clean up the old MTA registration**

```bash
# Confirm both registrations exist (transient state after step 2):
cf mtas
# expected:
# mta id           version
# tutorials-ims    1.0.<run>
# tutorials-poc    1.0.<prev>

# Drop the old registration WITHOUT touching services or apps
# (the apps have been re-claimed by tutorials-ims; this only removes the metadata record):
cf purge-mta tutorials-poc

# Confirm:
cf mtas
# expected: only tutorials-ims
```

If `cf purge-mta` is not available (older multiapps plugin), `cf undeploy tutorials-poc -f` works — but be sure you do **not** pass `--delete-services`. Without that flag, only the registration record is removed.

### Rollback (if step 2 fails before step 3)

If `cf deploy` of `tutorials-ims_1.0.0.mtar` fails partway through, the XSUAA descriptor update may have already landed. To roll back to `tutorials-poc`:

1. Revert this PR locally: `git checkout main && git pull && git revert <merge-commit>`.
2. `export CAP_BASE_URL="https://tutorial-system-dev-tutorials-srv.cfapps.eu10-005.hana.ondemand.com" && npm run build:deploy && cd .deploy && mbt build && cf deploy mta_archives/tutorials-poc_1.0.0.mtar -e ../deploy/dev.mtaext -f`.
3. The deploy adopts the same services again — `xsappname` flips back to `tutorials-poc`.
4. After the revert deploy completes, verify assignments with `node scripts/migrate-role-collections.cjs --inventory .migration-data/role-collections-pre-rename.json --verify`. If anything was lost during the failed forward attempt, `--restore --commit` re-asserts from the snapshot.

### PROD cutover

Same procedure, scheduled into the end-of-July 2026 AEM→IMS PROD window. Differences vs DEV:

- Pre-flight inventory runs against the PROD subaccount.
- Blue-green strategy applies (`STRATEGY_FLAGS="--strategy blue-green --skip-testing-phase"` in `deploy.yml:389`) — the new MTA ID still works with blue-green.
- The grep at `deploy.yml:401` was widened to match both names during the cutover window. After PROD cutover lands, narrow it back to `tutorials-ims` only.

### Why not `cf undeploy --delete-services` first (as the issue originally specified)?

The issue's original runbook assumed renaming the MTA `ID:` forced full service-instance recreation. That's only true when `resources:` entries lack explicit `service-name:` declarations. **This codebase already declares `service-name:` on every resource** (see the `resources:` block in `.deploy/mta.yaml`), which decouples instance identity from MTA identity. The `--delete-services` flag would actively destroy HANA schemas, force a fresh HDI deploy, and require restoring data from snapshot — the destructive path is exactly what `service-name:` is designed to avoid.

### Post-cutover lessons (2026-07-03 DEV cutover incident)

The first DEV cutover surfaced three failure modes not captured by the original runbook. Fixed by [PR #809-rename-followups](https://github.com/sap-tutorials/tutorials-ims/pull) but worth documenting here for the PROD cutover:

**1. `deploy/*.mtaext` `extends:` field must match the new MTA `ID:`.** The original rename PR flipped `mta.yaml`'s `ID: tutorials-poc` → `tutorials-ims` but left all three `deploy/*.mtaext` files with `extends: tutorials-poc`. The MTA deployer silently ignores an extension whose `extends:` doesn't match the base MTA ID. Effect: every override in `dev.mtaext` (env vars, `app-name`, etc.) was dropped. `tutorials-srv` came up without `CONTENT_API_KEY` / `KNOWLEDGE_GRAPH_ENABLED` / `EXPOSE_CAP_UI`. Fix: update the `extends:` and `ID:` lines in all three mtaext files.

**2. XSUAA broker refuses in-place `xsappname` renames.** The runbook (§Cutover step 2) says `cf update-service tutorials-xsuaa -c xs-security.json` runs as part of MTA deploy. That's true, but if `xs-security.json`'s `xsappname` differs from what the deployed service already has, the broker rejects with `Cannot change AppId with update. Old AppId: X!t<n> New AppId: Y!t<n>`. Even a fresh xsuaa service instance can't claim an AppId that's already registered on the tenant server (a "ghost" from any prior deploy attempt — including one that failed partway). The correct sequence for a rename is:
- Pre-flight inventory (`scripts/inventory-role-collections.cjs`)
- Delete xsuaa: unbind from apps → `cf delete-service tutorials-xsuaa`
- **Pre-create the new xsuaa MANUALLY, outside MTA:** `cf create-service xsuaa application tutorials-xsuaa -c xs-security.json`. This applies the `xsappname` at creation time, which MTA's own `create-service` call sometimes fails to do (it created a service with a random-UUID `xsappname` in the DEV cutover; the fix was to pre-create manually so MTA adopts by `service-name:`).
- Deploy the MTA (adopts the pre-created service).
- Restore user assignments (`scripts/migrate-role-collections.cjs --restore --commit`).

**3. MTA `cf deploy` fails with `Controller operation failed: 500 Internal Server Error: UnknownError(10001)` when an app has stale build state.** The multiapps plugin's `UploadAppStep` calls `getBuildsForApplication` before uploading. If the app has any lingering build record from a prior partial deploy or manual `cf push`, that call returns 500 and blocks the deploy indefinitely (3 automatic retries all fail). Manual `cf push` of the same content works fine — this is specific to the multiapps controller. **Recovery:** `cf delete <app-name> -f` (after unbinding services). The next MTA deploy re-creates the app fresh with clean build state. Applies to any app that has been touched by manual `cf push` OR by an aborted MTA deploy.

**4. When the ghost `xsappname` collides.** If `tutorials-ims!t<n>` is registered on the tenant XSUAA server from an earlier failed attempt, no service instance can claim it. Change `xs-security.json` to a different xsappname (e.g. `tutorials`) to sidestep the ghost. The tenant AppId is minted for as long as the tenant exists; it cannot be reaped from the CF/BTP side.

Estimated PROD-cutover time impact: add ~30 minutes for the pre-create-service step + user-assignment restore, and expect that a full cf-deploy after xsuaa recreation may require deleting 3-4 apps to clear stale build state before it succeeds. Blue-green strategy in PROD does not avoid these issues — it just delays them to the swap phase.



A reference of pitfalls discovered while deploying this project's MTA. Each subsection is a single discovered failure mode with cause and fix. Originally maintained as agent-memory entries; promoted here 2026-06-24 so future deployers find them via the sidebar instead of re-discovering them.

## Gotchas (deploy-time pitfalls)

A reference of pitfalls discovered while deploying this project's MTA. Each subsection is a single discovered failure mode with cause and fix. Originally maintained as agent-memory entries; promoted here 2026-06-24 so future deployers find them via the sidebar instead of re-discovering them.

### `${VAR}` placeholders in mtaext are resolved server-side — envsubst locally first

`${GITHUB_DISPATCH_TOKEN}` (and any other `${...}` placeholder) in `deploy/*.mtaext` is **not** substituted from the local shell's environment. The MTA deploy-service does the resolution server-side against MTA descriptor parameters, and `mta.yaml` doesn't declare these as parameters — so neither `GITHUB_DISPATCH_TOKEN=x cf deploy ...` nor `CF_VAR_github_dispatch_token=x cf deploy ...` work. `cf deploy` itself has no `--var` flag (verified 2026-06-20: returns "Unknown or wrong flags: --var").

**Why:** deploy fails with `Error resolving merged descriptor properties and parameters: Unable to resolve "tutorials-srv#GITHUB_DISPATCH_TOKEN"`.

**How to apply:** When deploying locally without the real PAT (e.g. when CI normally injects it), pre-resolve the mtaext with `envsubst` into a temp copy, deploy that, and delete it after:

```bash
cd d:/projects/tutorials-poc
export GITHUB_DISPATCH_TOKEN=admin-rebuild-disabled-pending-pr   # or real PAT
envsubst < deploy/dev.mtaext > .deploy/dev.mtaext.resolved
cd .deploy && cf deploy mta_archives/tutorials-ims_1.0.0.mtar -e dev.mtaext.resolved -f
rm .deploy/dev.mtaext.resolved
```

A placeholder PAT is safe for ad-hoc deploys: only [srv/lib/rebuild-trigger.js](../../../srv/lib/rebuild-trigger.js)'s admin-write debounce-dispatch consumes it (calling GitHub's `workflow_dispatches` endpoint with `Authorization: token <value>`). GitHub returns 401, the fetch wrapper catches, logs warn, returns — no propagation. So admin-save → auto-rebuild silently no-ops. Reading tutorials, learner progress, quiz submission, code-check, AI-author, search, all admin reads — none affected.

CI uses `--var github-dispatch-token=...` per CLAUDE.md docs — but that's the GitHub Actions / `mbt` deploy step, not raw `cf deploy`. The `mbt deploy` plugin has the flag; `cf deploy` doesn't.

### Local deploy no longer needs envsubst

As of the finish-credstore-migration PR (2026-07-04), `deploy/{dev,qa,prod}.mtaext` contain no `${…}` placeholders — the three deploy-time secrets (`CONTENT_API_KEY`, `GITHUB_DISPATCH_TOKEN`) live exclusively in the BTP Credential Store, and `APPROUTER_URL` was removed entirely (no code reads it).

The local deploy is now one line:

```bash
cd .deploy && mbt build && cf deploy mta_archives/*.mtar -e ../deploy/dev.mtaext -f
```

**Secrets seeded elsewhere:** Manage rotation through `/admin-ui/#secrets` on the target env's approuter. If a fresh env has never had secrets seeded, `contentAuthMiddleware` returns 503 "Content API not configured" — seed the aliases before running `POST /content/publish`.

**Prior migrations for context:**
- `REBUILD_API_KEY` — moved to credstore in #871, envsubst stripped in #904 (2026-07-02).
- `YOUTUBE_API_KEY` — moved to credstore in #683.
- SMTP transport (`SMTP_HOST/PORT/USER/FROM/PASS`) — moved to credstore in #545/#580.
- `REBUILD_TARGET_ENV` — moved to `TenantSettings` HANA entity, managed via `/admin-ui/#tenantsettings-display`.

The envsubst allowlist in `.github/workflows/deploy.yml` is now empty — the precheck job just greps for surviving `${…}` placeholders as a regression guard.

### mtaext cannot introduce new properties — base mta.yaml must declare them first

MTA spec requires the base `mta.yaml` to **declare** every property before a `.mtaext` extension descriptor can **override** it. An mtaext that adds a property not present on the base module fails with:

```text
Error merging descriptors: The property "tutorials-srv#X" is not optional and has no value.
```

**Caught 2026-06-23 DEV deploy:** `deploy/dev.mtaext` declared `CONTENT_API_KEY`, `EXPOSE_CAP_UI`, `GITHUB_DISPATCH_TOKEN` (and previously `REBUILD_TARGET_ENV`, removed in the credstore-runtime-config follow-up) on tutorials-srv, but `.deploy/mta.yaml`'s tutorials-srv module declared NONE of them. CI's Build & Deploy workflow had been failing at cf login (UAA/OTP cutover since 2026-06-21) before ever reaching descriptor-merge, so this bug had been hiding for days. Fixed in PR #584.

**How to apply:** Before adding a new env var to any `deploy/<env>.mtaext`, **first** add it (with a safe default like `""`, `false`, or a benign string) to the matching module in `.deploy/mta.yaml` and source `mta.yaml`. Empty string for secrets, `false`/dormant defaults for flags, `"dev"` placeholder for env strings.

### `cf set-env` doesn't survive MTA redeploys — use mtaext

CF env vars set via `cf set-env tutorials-srv FOO bar` are dropped by every MTA redeploy. Symptom: a manually-set var works for a while, then a deploy ships and the runtime quietly loses it (#435: `GITHUB_DISPATCH_TOKEN` unset → admin-write rebuild dispatch silently no-ops; surfaced via #382 phase F1 manually-fired runs).

**Why:** `cf deploy` materializes `tutorials-srv` env from the mtaext `properties:` block + the resource bindings. Anything set out-of-band via `cf set-env` is invisible to MTA and gets clobbered.

**How to apply:** When asked "put X in env so it survives," default to the mtaext path:

1. Add `FOO: ${foo}` to `deploy/<env>.mtaext` `tutorials-srv` properties for each env.
2. If the value is the same across envs, use one placeholder + one CI secret.
3. If per-env literal, put the literal in each mtaext. (Until 2026-06, `REBUILD_TARGET_ENV: dev`/`qa`/`prod` followed this pattern; it now lives in `TenantSettings` via the admin UI instead.)
4. Add `--var foo="${{ secrets.FOO }}"` to the `cf deploy` invocation in `.github/workflows/deploy.yml`.
5. Document in [GitHub Dispatch PAT Rotation](github-dispatch-pat-rotation.md)-style runbook + add a CLAUDE.md gotcha for local manual deploys (`--var foo=...` on `cd .deploy && cf deploy ... -e ../deploy/dev.mtaext`).

The existing pattern (`${content-api-key}`, `${rebuild-api-key}`, `${approuter-url}`) is the canonical reference — don't invent a new pattern unless ≥3 such tokens exist.

**Safe failure mode:** if the GH Actions secret is missing at deploy, `cf deploy` passes empty `--var`, the property resolves to empty string, runtime falls back to existing graceful-degraded behavior. No outage.

PR: #438. Spec: `docs/superpowers/specs/2026-06-19-github-dispatch-token-mtaext-design.md`.

### `cf deploy` buffers stdout for 5+ minutes during stage transitions

`cf deploy` (the MTA deployer plugin) does NOT stream stdout reliably. During heavy stage transitions (staging, binding, async upload), the output file can stay 0-bytes for 5+ minutes while the deploy is making real progress on the cluster. The CLI flushes its buffer only at major stage boundaries. Caught 2026-06-18 when `tail` of the task output file showed 0 bytes for 4+ minutes — but `cf apps` showed `tutorials-srv` had been started 5 minutes earlier.

**Why:** The `cf deploy` plugin uses the CF API to trigger async build/staging tasks on the cluster. Those tasks run independently of the local CLI session. The CLI polls and prints status updates only when the cluster reports a stage transition (e.g., "Application X staged" → "Starting application X"). If the cluster spends 5 minutes binding services or running buildpack stages, the local CLI sits silent. There's no `--verbose` or `--stream-output` flag that fixes this — it's how the plugin works.

**How to apply:**

1. **NEVER trust an empty `cf deploy` task output file as evidence the deploy is hung.** It's almost certainly progressing on the cluster.
2. **Before assuming a deploy is hung, probe live app state directly:**

   ```bash
   cf apps  # see which apps are started/stopped
   curl -s -o /dev/null -w '%{http_code}\n' https://<app>.cfapps.<region>.hana.ondemand.com/health
   cf events <app-name> | head -10  # recent stage events
   ```

   If `cf apps` shows `web:1/1` and `/health` returns 200, the deploy is effectively done — even if the local cf CLI is still spinning.
3. **The deploy is only TRULY hung if:**
   - `cf apps` shows the app is `stopped` 10+ minutes after `audit.app.start` event
   - No events at all in `cf events <app>` for the last 10 minutes
   - `cf logs <app> --recent` shows no activity
4. **For agent workflows:** Don't `sleep N && tail` the task output. Probe the actual cluster state every 60s during a deploy.

### `mbt build`'s `cp -r` adds files but never deletes — renames leave ghosts

The `before-all` build hook in `.deploy/mta.yaml` copies app builds into the approuter's static directory:

```yaml
- npm --prefix ../app/admin-shell install
- npm --prefix ../app/admin-shell run build
- mkdir -p static/admin-ui
- cp -r ../app/admin-shell/dist/. static/admin-ui/
```

`cp -r` is a UNION operation, not a sync. It ADDS files but never DELETES them. So when a source file is **renamed** (e.g. `AdvocatePhotoController.controller.js` → `AdvocatePhotoController.js` in PR #405), the OLD file persists in `approuter/static/admin-ui/` forever, and ships with every subsequent deploy alongside the new one. Diagnostic symptom: after a rename PR deploys cleanly, the OLD module still loads at runtime (browser caches lie too, but this is a real ghost). Caught 2026-06-18 by `unzip -l mta_archives/*.mtar | grep <name>` showing both files.

**Why:** `mbt build` only ever invokes the hooks declared in `mta.yaml`. There's no implicit cleanup of the destination directory between builds — by design (some modules want manual additions to survive). Combined with the `.controller.js` / `.js` suffix collision in UI5 (FE V4 `press` bindings load plain `.js`; controller extensions load `.controller.js`), you get a deploy that LOOKS successful but ships TWO files for the same logical module.

**How to apply:**

1. After ANY rename of a file under `app/<X>/`, manually `rm` the old name from `approuter/static/<X>/` BEFORE running `mbt build`. There is no automated guard.
2. Always verify the mtar contents before deploy on rename PRs:

   ```bash
   cd .deploy && mkdir -p ..deploy_mta_inspect && cd ..deploy_mta_inspect
   unzip -p ../mta_archives/tutorials-ims_1.0.0.mtar tutorials-approuter/data.zip > approuter.zip
   unzip -l approuter.zip | grep <renamed-file>
   ```

   Should show ONE file. Two = ghost.
3. Long-term fix worth proposing: prepend the static-dir copy with `rm -rf static/admin-ui` (or per-component `rm -rf static/admin-ui/components/<X>`). Adds ~100ms to build, eliminates the ghost-file class of bug entirely. Same hazard exists for analytics-ui, scanner-ui, display-app cp lines.

## Deploy lifecycle alerts (start / end / fail)

`npm run deploy -- --env <env>` pings the deployed srv's `POST /ops/deploy-event`
(bearer `CONTENT_API_KEY`) at three points: **start** (before `cf deploy`),
**end** (after the smoke gate passes), and **fail** (on a `cf deploy` or
smoke-gate failure). The srv raises an SAP Alert Notification event:

- `DeployStarted` / `DeployFinished` → severity `NOTICE` → `email:devrel-deploys`.
- `DeployFailed` → severity `ERROR` → `email:devrel-deploys` **and** `email:devrel-oncall`.

**Prerequisites for delivery:**
1. `ChatSettings.alertsEnabled` must be ON in the target env (admin UI `/admin-ui`).
   Default is OFF. (Note: a deploy that flips this flag can suppress its own
   end/fail ping — accepted edge case.)
2. The `devrel-deploys` channel's email **action** must be provisioned in ANS
   (cockpit / `gen/alerts/provision.sh`) with the real distribution-list address,
   exactly like `devrel-oncall`.
3. `CONTENT_API_KEY` must be present in the operator/CI environment running the
   deploy (it already is, for content publish).

**Blue-green caveat:** a `--strategy blue-green` deploy pauses before the traffic
swap and exits, so it emits **start** and (on failure) **fail**, but NOT an
automatic **finished** — the swap happens later via `cf deploy -i <OP_ID> -a resume`.

### Pre-swap asset guard (Step 4.5, advisory — #1678)

During a blue-green deploy, once the green apps are up (and traffic still points
at blue), `deploy-mta.cjs` runs an **advisory** pre-swap check:
`scripts/check-approuter-assets.cjs --served-base <green-idle-url> --advisory`.
It fetches a sample of the **HANA-served** tutorial *and* concept pages from the
green approuter's `-idle` route and confirms the `/css` **and** hashed `/js`
assets those live pages reference actually resolve on green. This catches the
2026-08-12 CSS-404 incident class — a fingerprint-changing deploy whose new
approuter dropped a hash that already-published HANA content still points at —
*before* you swap. PR #1677 (asset retention) *prevents* the mismatch; this
*catches* it if retention ever regresses.

It is **advisory and fail-open by design** (the swap is already operator-gated):
a genuine MISSING is printed as a loud warning but never blocks, and an
unreachable/gated idle route is reported "inconclusive" and passes. Weigh a
MISSING report before you `resume` — if it's real, republish content or redeploy
the static first rather than swapping. Override the derived idle URL with
`IDLE_APPROUTER_URL` if the `-idle` naming ever changes. CI mirrors this as a
non-gating post-deploy step in the `smoke-test` job (CI prod uses
`--skip-testing-phase`, so it probes the live approuter after the auto-swap).

### The two rebuild-content workflows must stay in parity on build-output steps (2026-10-25 QA-head break)

Hugo's `resources.Get` in [`hugo/layouts/partials/head.html`](../../../hugo/layouts/partials/head.html) reads CSS that is **generated, not committed** — several build outputs under `hugo/assets/css/` are `.gitignored`, so a clean checkout does not have them until a build step produces them. The two content-rebuild workflows each drive `/tmp/hugo` **directly** (not `npm run build:all`, which would chain every generator), so each workflow must list the generator steps explicitly — and the two lists must match.

They drifted: `rebuild-content.yml` (PROD) had a **"Build fingerprinted CSS (sap-fundamental + icon subset)"** step (`npm run build:icon-subset` → `fundamental-styles-icon.css`; `npm run build:css` → `sap-fundamental.css`) ahead of its Hugo build, but `rebuild-content-qa.yml` (QA) was never given it. A clean QA checkout therefore had no `fundamental-styles-icon.css`, and the QA Hugo build died at `head.html:27` (`resources.Get "css/fundamental-styles-icon.css"` → nil). PROD was unaffected because its workflow generated the file first.

**Why:** `npm run build:all` chains `build:island-manifest`, `build:icon-subset`, `build:css`, `build:highlight`, etc. The rebuild workflows bypass that chain for speed/control, so every gitignored build output the Hugo layouts reference has to be regenerated by an explicit named step in **both** workflows. Omit one in one workflow and only that channel breaks — invisibly, because the other channel still works.

**How to apply:**

- **Mirror build-output steps across both workflows.** Any step that generates a gitignored Hugo build input added to `rebuild-content.yml` MUST be added to `rebuild-content-qa.yml` (and vice-versa), in the same position relative to the Hugo build. The QA Hugo build runs against `dataDir=data-qa` (hugo.qa.toml) which **replaces** the data root, so island-manifest/CSS outputs must be present before `build:qa` just as they are before PROD's Hugo build.
- **Gitignored Hugo build inputs that need an explicit generator step** (grep `.gitignore` for the authoritative list; as of 2026-10-25):
  - `hugo/assets/css/fundamental-styles-icon.css` → `npm run build:icon-subset`
  - `hugo/assets/css/sap-fundamental.css` → `npm run build:css`
  - `hugo/data/island_manifest.json` → `npm run build:island-manifest` (+ `npm --prefix hugo-apps run build` for the Vite bundles)
- **Local/operator deploys are covered already:** `npm run deploy` runs `npm run build:deploy` → `build:all`, which chains all generators, and `deploy-mta.cjs` Steps 2.5/2.7/3.6 guard the island-manifest + QA navigator outputs. The drift only bites the **CI rebuild workflows**, which don't call `build:all`. There is no guard that cross-checks the two workflows' step lists, so parity is a review-time discipline — diff the two files' Hugo-build preamble when touching either.
