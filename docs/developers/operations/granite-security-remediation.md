---
title: Granite security remediation
description: What the Granite security remediation shipped in 1.47.1 and the post-1.47.1 hardening, the identity architecture decision, and the release gates.
---

# Granite security remediation

Reference for what Granite shipped in **1.47.1** and the hardening that followed it. The tracker is [#3298](https://github.com/sap-tutorials/tutorials-ims/issues/3298). Chronological DEV experiments, the temporary identity-canary space and the discarded secondary principal-grant registry are not documented here; they live in git history (this file before the #3325 condensation) and the closed tracker issues.

Passing unit tests never imply a deployed change, credential rotation, cache purge or data cleanup. Live deployment, binding/configuration changes, cache purge, publication and cleanup need exact target/scope authorization under `CLAUDE.md`.

## Shipped in 1.47.1

### Media access controls

| Surface | Behavior |
| --- | --- |
| `/img-cdn`, `/content/image-source`, `/content/attachment-source` | Verify tutorial lifecycle and catalog source before reading stored/cache bytes. Anonymous upstream requests never use GitHub credentials. Unverified historical snapshots are preserved; fresh anonymous bytes may still be delivered. |
| `/media-qa/img-cdn`, `/content/media-qa/*` | `Tutorial.Author` is required independently in CAP and at the AppRouter. Token-assisted cold loads are limited to approved contribution repo branches; declared stored commit assets are read without token fallback. |
| `/media-prerelease/img-cdn`, `/content/media-prerelease/*` | `Tutorial.PreRelease` is required. Only declared stored assets of active role-gated tutorials are served; no private-token cold fetch. |
| Image/attachment uploads | Supported HTTPS raw-GitHub sources only, consistent channel/slug, image MIME allowlist, bounded streamed upstream reads. AppRouter bounds concurrent loads and decoded image pixels. |
| SVG and other media responses | Sandbox CSP and `nosniff`, so an SVG navigated directly cannot execute script. |

Source: `packages/content/`, `srv/lib/` wrappers, the content bundle and the AppRouter media helpers. QA media stays in the main CAP media store; QA has no media-serving routes. Authorized QA fetches use the GitHub App resolver (`IMG_GITHUB_AUTH_MODE=app`; see [GitHub App setup](github-app-setup.md)). Code rollback cannot revoke bytes already held by a CDN or browser; see [CDN caching](../architecture/cdn-caching.md).

### Joule / AI admin tools and SQL validation

- Admin tools independently require the `Admin` role at execution time.
- Tool calls returned by the model are rejected unless they are in the invocation's registry, including an explicitly empty registry.
- Generated SQL passes the common SQL policy (`srv/lib/analytics-sql-validator.cjs`) and is returned for review; there is no implicit DB preview.
- `/pats/MyPATs`: the owner may read and invoke the dedicated revoke action; service-level policy denies generic insert/update/delete regardless of UI annotations. The original "mutation bypass" reproduction used a partial model; the complete deployed model already returned HTTP 405. This is hardening against future packaging omissions, not evidence of a deployed bypass, and no PAT purge is justified.

### `/github-oidc/*` code store and RFC 9207

- Exact IAS redirect/client binding (`GITHUB_OIDC_IAS_REDIRECT_URI`), S256 for modern flows, bounded token body, purpose-bound sealed context.
- Issued authorization codes are stored as hashes in the existing Redis (`tutorials-redis-websocket`) and consumed atomically, so a code is **single-use** across AppRouter replicas. Missing configuration or store rejects the login (fails closed).
- RFC 9207: the authorization response carries the `iss` parameter and the shim validates it.
- `GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT` (unset by default; PROD names `ias-github-oidc-prod`) lets exactly one existing confidential IAS client keep its non-PKCE protocol with mandatory client-secret authentication. The sealed context records whether PKCE was omitted; partial/plain/supplied-PKCE requests cannot downgrade. PKCE for that shared client stays staged until a separately reviewed IAS change.
- Pending logins started before deployment must be restarted; old sealed codes lack issued markers and are rejected.

### GraphQL registry privacy boundary

Both GraphQL mounts build their schema from a model that strips the principal-registry entities (`VerifiedPrincipals`, `PrincipalRoleGrants`, `PrincipalErasureDecisions`), their aliases, navigations, foreign keys and `anonymizedAt`. Requests still dispatch through the original CAP service so authorization and handlers apply. The internal `/graphql/_plugin` adapter is blocked. `@cds.api.ignore` is not honored by the plugin and is not relied on.

### Dependencies

Root full audit went from 107 findings to zero and the SAGE client from 24 to zero; all 12 tracked platform lockfiles audit clean. CAP dev kit 10.2.1 bundles tar/ws copies that npm overrides leave installed, so explicit dependency preparation replaces them with audited tar 8.1.3 / ws 8.23.1 and verifies installed versions (also run at runtime postinstall). Reviewed compatibility patches: Glob 14 (CommonJS callback), IMG.LY background removal (embedded Zod 3 replaced with patched Zod 4; a changed upstream bundle fails the build), and a single patched Vite 6.4.6 for root and VitePress. Re-audit after every `package.json` or lockfile change.

## Post-1.47.1 hardening

### SAP-default OAuth broker (`/sap-oauth`) for SAGE

- The broker reuses AppRouter's protected session, SDK-validates the XSUAA token and confidentially exchanges it (JWT-bearer) for a narrower token. Only verified `sap.default` SAP IDs qualify; source/exchanged identity, issuer, zone, expiry and signed scope subset must agree. The browser JWT and confidential credentials are never returned to native clients.
- `SAP_DEFAULT_OAUTH_CLIENTS` lists approved static client IDs with exact callback/resource/scope policy (port-zero templates allow a variable port only on the registered loopback host/path). Authorization requires S256; consent checks exact `Origin` and an HttpOnly/Secure/host-only browser binding.
- Consent/login/code values are encrypted, short-lived (5 minutes) and consumed atomically through hashed Redis issued-marker namespaces, with fixed-cardinality rate buckets. Replay and any client/redirect/resource/verifier mismatch fail closed. No dynamic registration or refresh.
- The consent page uses `Referrer-Policy: strict-origin` (Chromium sends `Origin: null` for a form POST under `no-referrer`). Other broker responses keep `no-referrer`; null/foreign `Origin` stays denied.
- SAGE **2.0.8** consumes the broker with its approved static client ID (`tutorials-sage-dev` in DEV). It is production-only; sign-in, connection and preview are validated against normal PROD setup in the coordinated window. The browser consent regression is `test/e2e/sap-default-consent.test.js` (run only in an authorized PROD broker window with `SAP_DEFAULT_CONSENT_BROWSER_CHECK=true`).
- The returned JWT still uses the shared main XSUAA audience; it is not audience-isolated to main, MCP and SAGE. SAGE's credential-store binding reads only the `tutorials-principals` namespace (`CREDSTORE_NAMESPACE`); rotate the fingerprint keyring in both copies together. MCP discovery switches to the broker only with `SAP_DEFAULT_MCP_OAUTH_ENABLED=true`; see [MTA deployment](mta-deployment.md#sap-default-broker-activation-and-mcp-discovery).

### `origin === 'sap.default'` for privileged roles in `legacy` mode (#3306)

In `legacy` mode, human tokens whose signed origin is not `sap.default` have privileged roles stripped (`packages/core/principal-policy.js`, `srv-qa/xsuaa-scope-middleware.js`); technical client tokens are untouched. Email-only cross-provider auto-linking was removed: a SAP-ID match requires a verified `sap.default` principal for SDK logins, and the identity-dedup job only merges same-email rows that share SAP ID and provider binding. Devtoberfest routes use `principalAuthMiddleware()`. Cross-provider account linking is now an explicit, verified action ([#3306](https://github.com/sap-tutorials/tutorials-ims/issues/3306)).

### Other follow-ups

[#3299](https://github.com/sap-tutorials/tutorials-ims/issues/3299) (tag cleanup / dangling-reference repair) and [#3330](https://github.com/sap-tutorials/tutorials-ims/issues/3330) (GraphQL association boundary, service projections, CI script interpolation) are tracked separately; this reference is not updated for them until they merge.

## Fresh DEV review — December 2026 source remediations

The follow-up review of `origin/DEV` at `1bc768677` identified seven source-level findings, new dependency advisories, and a scanner coverage gap. **These changes require reviewed DEV deployment and verification; source tests do not establish deployed protection.**

- Tutorial sanitization processes complete multiline HTML and distinguishes raw HTML blocks from literal Markdown code, preventing script/attribute bypasses without breaking fenced examples. Lazy iframe URLs are checked for HTTPS before conversion to `data-src`, so an allowlisted hostname cannot hide a JavaScript URL.
- Joule filters restricted/inactive tutorials before RAG ranking and checks access before HTML/Markdown slice-cache reads. The requester is forwarded through context and code-check fallbacks.
- Author ownership no longer derives from display/full names across MCP, `MyTutorialsView`, `AuthorService`, `AuthorSageService`, and `TutorialFeedback` replies. Explicit author IDs and owner emails remain supported; legacy owner-email matching is used only when explicit owner email is blank.
- PAT mutation policy is enforced deny-by-default at the underlying `DeveloperService` boundary (`before('*')`) for all mutating actions across OData and MCP.
- Link-health requests use guarded public-address/DNS and redirect checks, preserving public external links and HEAD-to-GET fallback while cancelling unused bodies.
- Anonymous transcripts require canonical IDs from visible published planner sessions, coalesce concurrent work, enforce fixed budgets/deadlines, and retain bounded, expiring negative results in memory rather than writing arbitrary negative records.
- Tutorial PR workflows pass branch metadata through an environment variable, validate the ref, and quote the push refspec. **Already-installed tutorial-repository workflows still need the approved installer rollout; changing the template alone does not update them.**
- The HTML parser/selector stack is upgraded alongside cron-parser, QA semver and Hono. Domutils 4 removes legacy DOM adapter exports still used by Cheerio 1: the reviewed `domutils+4.1.2.patch` restores only those exports, not vulnerable v3 algorithms. Root/main runtime patch preparation and explicit standalone QA/MCP/SAGE/admin preparation apply it; changed upstream bytes/version fail closed. Re-run parser compatibility tests after any related dependency bump.
- Gitleaks exceptions match specific rules, locations and reviewed fixture values rather than whole directories/commits. `scripts/check-secret-scan-coverage.cjs` proves detection of synthetic GitHub/SAP tokens in previously excluded documentation and test paths and runs in the secret-scan workflow.

Before promotion, test allowed and denied prerelease reads (including warmed caches), same-name distinct authors, both PAT tool naming variants, transcript allow/deny and capacity behavior, guarded outbound redirects, and all standalone package/build paths. The MCP and SAGE MTAs are separate releases. Historical persistent negative transcript rows are **not deleted** by this source change; inventory and any cleanup require separate target/scope approval.

## Opus independent review follow-up — source changes

The independent review of merged DEV `3a0746fcf` identified three availability/cost issues. The follow-up source work is **not deployed** and requires the validation/configuration below.

### Trusted client attribution and public embedding ceilings

- `packages/core/trusted-client-ip.cjs` verifies an explicit ordered proxy chain, socket peer first and then rightmost forwarded proxy hops. It never trusts the leftmost `X-Forwarded-For`, `req.ip`, `True-Client-IP`, or private address ranges implicitly.
- Set `TRUSTED_PROXY_CHAIN` to a JSON array of IP/CIDR allowlists for the verified ingress path. Each list describes exactly one trusted hop; the address after the last verified hop is the client. `/0` and malformed policies are rejected. **Do not invent ranges or use broad private-network trust.** Verify LB/Gorouter/AppRouter/sidecar append rules and every direct/app-router ingress path before choosing the policy. Missing/unmatched policies safely use the socket peer (or `unknown`), potentially grouping legitimate users; this fallback is containment, not a substitute for correct deployment configuration.
- Search configuration refreshes retain counters and the current window. In-memory preview and limiter maps cap at 5,000 identities, perform bounded cleanup and reject new identities at capacity rather than evicting active limits.
- Public semantic/naming and public prompt-analysis native vector operations share a synchronous per-process ceiling: default 60 operations/60 seconds. Positive integer `ANON_EMBEDDING_MAX`/`ANON_EMBEDDING_WINDOW_MS` configure it; invalid/zero values cannot disable it. Native grounding reserves both query operations before launching either; exhaustion keeps lexical fallback. Authenticated Optimize retains its separate quota path. These are conservative operation counts, **not verified AI Core billing counts**. Scale-out multiplies process-local ceilings; exact fleet enforcement needs an atomic shared reservation mechanism.

### OAuth admission isolation and refresh migration

- Fixed issuer/endpoint namespaces prevent Host/client-ID quota key injection. Invalid actors have bounded shared/sharded budgets; verified, browser-bound/SDK-validated or sealed-code identities have separate budgets. Code redemption and refresh never debit another user's anonymous peer pool. A high global backstop remains intentional flood protection.
- MCP issuer/base URLs now require `resolveTrustedBaseUrl` configuration. Ship the shared attribution CJS helper into AppRouter `lib/` using both MTA build paths.
- **Migration:** newly issued MCP refresh tokens are broker-sealed `mcp-rt.` envelopes, origin/IAS/client/identity-bound with a maximum 30-day wrapper lifetime (without extending upstream validity). Legacy raw IAS refresh tokens require reauthorization because their identity cannot be established locally. Coordinate client sign-in/reconnect testing and communicate this one-time requirement before rollout. Envelope/body size limits remain enforced.

### Bounded, catalog-only public media

- Anonymous cold media requests require an active LISTED/UNLISTED tutorial and its current catalog owner/repo/ref. Unknown owners, refs, paths and inactive tutorials no longer use the server as a general GitHub proxy. Preserve historical rows: repair trusted source/catalog associations or localize assets rather than deleting unverified snapshots. Authorized private channels retain their existing checks; public requests never borrow private GitHub credentials.
- Images and attachments share eight process-wide reservations, at most 200 MiB reserved response bytes and 25 MiB per response. Responses stream through a byte-counting transform; unused upstream bodies are cancelled. Reservations last until both work and response completion. A client disconnect cannot release capacity while its fetch is still pending; slow consumers have a 60-second response deadline. These caps also apply to private media and remain per process.

### Identity provenance concern — blocked on verification, not claimed fixed

Do not classify GitHub from numeric subjects/usernames or guessed marker substrings. A compatibility-safe replacement requires sanitized final JWT claim projections and IAS mapping review from fresh GitHub, local IAS and another corporate-provider session: exact provider-exclusive marker, administrator-established provenance (not profile/request-controlled), original GitHub-subject mapping, and whether principal UUIDs are reused. Existing link/verified-principal records alone do not prove the upstream provider. Removing only Tier 0 is insufficient because existing native links can still alias owners.

No login behavior or existing identity bindings are changed by this follow-up. Failing closed for ambiguous sessions could interrupt legitimate GitHub logins and needs separate approval. Do not supply raw JWTs, credentials or personal profile fields for verification.

## Architecture decision: BTP Role Collections + `sap.default` origin enforcement

Privileged access (BTP administration, authoring, application administration) uses **BTP Role Collections assigned to users' SAP-default identities**, with `PROVIDER_PRINCIPAL_MODE=legacy` **by design**. Alternative providers (GitHub, local IAS) are end-user only; the signed `origin` must be `sap.default` for any privileged scope. CAP `@requires`/`@restrict` remain the authorization layer. SAP-default authentication alone grants nothing.

The secondary, database-backed principal-grant registry (self-registration page, `grantPrincipalRole` / `revokePrincipalRole` actions) and the temporary `identity-canary` space were **discarded**: a second entitlement store duplicates BTP role assignment without adding assurance. They were removed in #3325. The `PrincipalRoleGrants` / `VerifiedPrincipals` tables in `db/provider-principals.cds` are deliberately left in place (no destructive table drop); the registry still reads them and data-privacy export/erasure still covers them. They are not exposed through GraphQL.

Role collections (DEV / PROD): `Tutorials Author` / `Tutorials Author (Prod)` (QA preview), `Tutorials PreRelease` / `Tutorials PreRelease (Prod)`, `Tutorials Admin` / `Tutorials Admin (Prod)`. Admin does not imply author or prerelease. Assign only what is required, per subaccount, then sign out/in to refresh claims and test allow/deny. See [authentication](../architecture/authentication.md) and [IAS setup](ias-setup.md) for provider details.

## Release gates

Source tests (SQLite, mocks) do not establish HANA LOB behavior, real IAS callback/PKCE compatibility, Redis binding/TLS, CDN invalidation or deployed bundle parity. Before closing a release:

1. Deploy fresh `origin/DEV` through the deploy-watcher chain (full main MTA; no module scoping) and review the archive/schema delta. The MCP and SAGE MTAs are separate deployments.
2. Synthetic checks through AppRouter and directly against CAP: anonymous/private/other-role denial on QA and prerelease media, valid author/prerelease reads, blocked active media, forbidden AI tools and nested SQL, PAT read/mint/revoke and generic-write rejection, SVG sandbox CSP and private `no-store`.
3. GitHub → IAS → application login: exact redirect/client/verifier rejection, sequential and concurrent code replay across AppRouter replicas, and fail-closed behavior plus recovery through a transient Redis outage. Another provider must stay available throughout.
4. Privileged access under `legacy` mode: SAP-default admin/author APIs return 200; the same APIs return 403 for a non-`sap.default` human token.
5. GraphQL: normal reads work, registry fields are rejected, `/graphql/_plugin` is denied.
6. Cache purge and media-association repair only from reviewed inventories and trusted publication evidence; never delete rows solely because association metadata is missing.
7. Promote DEV → `main` through the normal version/changelog PR, rebuild release artifacts from fresh `origin/main`, and obtain explicit production authorization.

### Containment and rollback

If Redis or IAS checks fail, keep GitHub login disabled and use another provider. If preview mapping is incomplete, keep affected private assets unavailable and repair trusted associations; do not restore anonymous token fallback. A source rollback must keep the hardened media, AI and token boundaries.
