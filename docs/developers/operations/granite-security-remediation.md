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
