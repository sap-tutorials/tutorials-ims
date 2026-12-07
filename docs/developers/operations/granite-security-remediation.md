---
title: Granite security remediation
description: Security changes, dependency preparation, release boundaries and deployed verification.
---

# Granite security remediation

## Dependency advisory closure (2026-12-06)

The merged dependency remediation reduces the root full audit from 107 findings to zero and the SAGE client full audit from 24 findings to zero. Full and production audits pass with zero findings for all 12 tracked platform lockfiles. Fresh compiled main, QA, authenticated MCP and SAGE runtime dependency graphs also audit clean. These results apply to the remediated source candidates; the previous production archives must be rebuilt after review and source promotion.

Updates cover HTTP/TLS clients, mail, YAML and Markdown processing, HTML sanitization, uploads/image processing, frontend dependencies and build tools. The existing CAP database-provider versions are retained. npm release-age policy is preserved; eligible patched YAML and Nodemailer releases are used.

UI5 CLI is an explicit root build dependency so root overrides apply to its dependency graph. CAP developer kit 10.2.1 bundles tar/ws copies that npm overrides leave installed. Explicit dependency preparation replaces those copies with audited upstream tar 8.1.3 and ws 8.23.1 and verifies the actual installed versions. The generated main runtime carries the replacement scripts and runs them during postinstall, including a staging refresh. The effective lockfile records the real replacements; an audit alone does not prove the bundled files were replaced.

Glob 14 uses a reviewed CommonJS callback compatibility patch for existing archive dependencies. IMG.LY background removal 1.7.0 embeds Zod 3 in its ESM distribution; the guarded Vite transformation removes the embedded implementation and uses patched Zod 4 while preserving model aliases, nested defaults and progress callbacks. A changed upstream bundle fails the build pending review. The root Vite peer and VitePress use the same patched Vite 6.4.6; this avoids npm 10.9.9’s conflicting-peer installer crash. Explore uses patched Terser to meet its existing 3D gzip budget.

Local verification includes scoped credential/mail/upload/sanitizer/image/archive tests, a real developer-kit archive round-trip, runtime patch packaging, all affected Vue/UI5 builds, production HANA compilation, parser/shared bundle closure and documentation rendering. Real HTTPS checks pass through both source and the shipped shared bundle: valid mTLS is propagated; untrusted server certificates, wrong hostnames, untrusted client certificates and missing client credentials are rejected. A disposable restaging check restores the reviewed tar/ws bytes after simulating the original bundled copies.

SAGE verification uses local TypeScript, webpack, scoped authentication/Markdown tests and VSIX packaging. Native sign-in and preview remain reserved for the supported normal PROD setup during the separately approved deployment window.

The isolated DEV identity-canary guard pins AppRouter 23.5.0 in both its manifest and lock checks. Its real AppRouter fixture allows cold startup while retaining every binding, provider, grant and route rejection check.

Release closure still requires reviewed PR merges, a fresh DEV deployment and smoke checks, the normal version/changelog and DEV-to-main promotion, rebuilt release artifacts and explicit production deployment authorization.

## Native browser consent correction (2026-12-05)

Actual editor testing exposed a browser-only consent failure: Chromium sends
`Origin: null` for an HTML form POST when its page uses `no-referrer`, causing
the broker's exact-Origin check to return 403. The consent page now uses
`strict-origin`: the browser sends its real Origin and an origin-only Referer,
without the authorization path or query. Other broker responses retain
`no-referrer`; null/foreign Origin and missing browser bindings remain denied.

The deployed browser regression is `test/e2e/sap-default-consent.test.js`.
Run it only during an authorized, enabled PROD broker window with
`SAP_DEFAULT_CONSENT_BROWSER_CHECK=true` and the PROD `SMOKE_BASE_URL`. It
submits a real synthetic consent form and verifies the original browser
headers and backend response, then stops before SAP sign-in. Local protocol
checks alone cannot establish browser-generated Origin behavior. SAGE supports
production only: validate native sign-in, connection and preview through the
normal PROD setup during the coordinated deployment window. The temporary DEV
SAGE client experiment was stopped and its settings were removed.

DEV deployment of b5b02718 completed through deploy-watcher on 2026-12-05:
343 smoke checks passed, 72 were skipped and one remains a todo. The archive
contains the exact merged broker source and consent policy. All CI checks and
six follow-up health/access probes passed; the DEV broker remains disabled.
[SAGE client PR #64](https://github.tools.sap/developer-relations/sage-tutorial-extension/pull/64)
removes the unsupported DEV selector/profile from the draft release. Existing
CAP cache patch packaging remains open in
[issue #3279](https://github.com/sap-tutorials/tutorials-ims/issues/3279).

Date: 2026-12-02. First implementation batch: media access, AI execution/SQL generation, PAT service authorization, and GitHub OIDC. Local verification is recorded below; DEV/PROD closure requires the release checks in this runbook. No deployed changes, credential rotation, cache purge, or historical data cleanup are implied by a passing unit test.

## Changes and artifact ownership

| Surface | New behavior | Source / artifact | Runtime |
| --- | --- | --- | --- |
| `/img-cdn`, `/content/image-source`, `/content/attachment-source` | Verify tutorial lifecycle and catalog source before reading stored/cache bytes; anonymous upstream requests cannot use GitHub credentials. Unverified historical snapshots are preserved while fresh anonymous bytes may be delivered. | `packages/content/`, `srv/lib/` wrappers, content bundle and copied CJS; AppRouter media helpers | Main CAP + AppRouter |
| `/media-qa/img-cdn`, `/content/media-qa/*` | Require `Tutorial.Author` independently in CAP. Token-assisted cold loads are limited to approved contribution repo branches; declared stored commit assets may be read without token fallback. | CAP route middleware + shared media policy; protected `xs-app.json` routes | Main CAP + AppRouter |
| `/media-prerelease/img-cdn`, `/content/media-prerelease/*` | Require `Tutorial.PreRelease`; serve declared stored assets of active role-gated tutorials only. No private-token cold fetch. | Same media policy and protected mounts | Main CAP + AppRouter |
| Image/attachment bytes-in uploads | Require supported HTTPS raw-GitHub source, consistent channel/slug; image MIME allowlist. Images/attachments have bounded streamed upstream reads; AppRouter bounds concurrent loads and decoded image pixels. SVG and other media responses use sandbox CSP and `nosniff`. | Ingest handlers, shared/AppRouter media policy | Main CAP + AppRouter |
| Joule tool execution | Independently require Admin for admin tools; reject model-returned tools outside the invocation registry, including explicit empty registries. Generated SQL passes the common SQL policy and is returned for review without an implicit DB preview. | `srv/lib/chat-orchestrator.js`, `analytics-sql-validator.cjs` | Main CAP |
| `/pats/MyPATs` | Owner may read and invoke the dedicated revoke action. Service-level policy denies generic insert/update/delete independently of UI capability annotations. | `srv/pat-service.cds` + complete compiled model | Main CAP |
| `/github-oidc/*` | Exact IAS redirect/client binding, S256 for modern flows, bounded token body, purpose-bound sealed context, issued-code hash and atomic single-use consumption. An explicitly named confidential IAS client may retain its existing non-PKCE protocol with mandatory client-secret authentication; partial/supplied PKCE cannot downgrade. Missing configuration/store rejects login. | AppRouter shim/code-store, direct `ioredis` dependency, MTA Redis binding, env descriptors | AppRouter + existing Redis |

QA media remains in the main CAP media store; this batch does not migrate it to the QA HDI container. The QA content bundle receives the new CJS closure, but QA has no media-serving routes. Separate authenticated MCP and SAGE MTAs do not own the changed routes/tools and are not deployment targets for this batch. Recheck consumers if these interfaces move.

### PAT evidence correction

The original mutation reproduction loaded a partial model without `app/admin/pats` capability annotations. The complete deployed model already rejects generic writes with HTTP 405. This change is service-level hardening against future packaging/annotation omissions, **not evidence of a deployed PAT mutation bypass**. The service-only regression proves HTTP/CAP 403 authorization independently; full-model regressions preserve the 405 rejection and dedicated lifecycle operations. No retrospective PAT purge is justified by the partial-model probe alone.

## Local verification

Validation uses Node 22.23.4, single-worker scoped Vitest files, in-memory SQLite, and `scripts/quiet-run.ps1`. Loopback-dependent route tests require execution outside the network sandbox; they target temporary local CAP servers only. Shared bundles are regenerated with `npm run prebuild:shared-bundle`; generated artifacts are not hand-edited or committed.

**DEV refresh result: 325 tests passed across 24 scoped files**, with five pre-existing deletion/rollback cases skipped, using `npx vitest run <the files below> --project unit --maxWorkers 1` through quiet-run. The stack was refreshed onto DEV revision `3c7415eb6`; it retains the upstream nav/scanner fixes and scoped GitHub App image authentication. Coverage includes public stored hits with `mdFileUrl = null`, wrong source/ref and historical metadata, direct anonymous/unauthorized protected routes, authorized author access and repo-scoped App token retrieval without a PAT, prerelease policy, no-persistence public delivery, rejected uploads, streamed size limits, SVG headers, protected AppRouter route configuration, AI forbidden tools and nested SQL, complete/service-only PAT models, and concurrent OIDC replay.

```text
test/unit/media-policy.test.js
test/unit/media-access.test.js
test/unit/img-cdn-handler-security.test.js
test/unit/github-oidc-shim.test.js
test/unit/github-oidc-code-store.test.js
test/unit/image-ingest.test.js
test/unit/attachment-ingest.test.js
test/unit/img-cdn-fetch.test.js
test/unit/img-cdn-fetch-srv.test.js
test/unit/img-cdn-origin.test.js
test/unit/srv/analytics-sql-validator.pen.test.js
test/unit/mcp-pats-service.test.js
test/unit/pat-service-permissions.test.js
test/chat-orchestrator.test.js
srv/__tests__/chat-orchestrator-analytics-tools.test.js
test/unit/image-source-endpoint.test.js
test/unit/attachment-source-endpoint.test.js
test/unit/img-store-github-blocked.test.js
test/unit/image-ingest-endpoint.test.js
test/unit/attachment-ingest-endpoint.test.js
test/unit/github-app-token.test.js
test/unit/secret-scan-workflow.test.js
test/lib/content-store.test.js
test/integration/content-pipeline-lifecycle.test.js
```

Shared-bundle build, `check-bundle-externals-declared.cjs`, `check-srv-qa-route-drift.ts`, `check-srv-qa-cp-list.ts`, docs sidebar validation, and `git diff --check` passed. A local artifact probe also compiled the complete db/srv/app model, checked MTA/route/lockfile configuration, compared copied CJS bytes with source, and imported the main/QA content bundles without workspace imports.

The DEV/PROD role-assignability regression is included in this run. GitHub image App packaging checks passed for main CAP, QA and AppRouter. A local gitleaks 8.30.1 scan of the checked-out reachable history inspected 5,673 commits and found no leaks. The upstream workflow now scopes history to HEAD and retains exact suppressions for the verified non-credential GUIDs; no additional scanner exclusions were introduced by this batch. Fresh remote CI and independent review remain merge gates.

SQLite and mocks do not establish HANA LOB/object-store behavior, real IAS callback/PKCE compatibility, Redis binding/TLS interoperability, CDN invalidation, or deployed bundle parity. Those are explicit release gates. The shared-bundle build also emits the existing optional `metrics.emit` warning in KG code; it is unrelated to these changes.

## Proposed DEV rollout scope

### Manual configuration and assignments

The role concepts already exist in DEV. This rollout also adds the missing prerelease scope/template/collection to `xs-security-prod.json`; confirm that the PROD XSUAA service configuration is updated from the fresh archive before assigning it.

| Access | DEV role collection | PROD role collection |
| --- | --- | --- |
| QA tutorial/media preview | `Tutorials Author` | `Tutorials Author (Prod)` |
| Prerelease tutorial/media preview | `Tutorials PreRelease` | `Tutorials PreRelease (Prod)` |
| Privileged AI analytics/admin tools | `Tutorials Admin` | `Tutorials Admin (Prod)` |

Assign only the required collections to intended users/groups in the correct subaccount. Admin membership does not automatically grant author or prerelease access. After assignment changes, sign out/in to refresh token claims and test allowed/denied access. No blanket assignment or new secret-administration role is part of this batch.

The MTA includes AppRouter's Redis binding and `GITHUB_OIDC_IAS_REDIRECT_URI`. Verify those settings took effect; a partial deployment must not omit the AppRouter/binding change. Confirm existing IAS client ID/secret aliases and S256 settings match the actual provider. Authorized QA fetches use the existing GitHub App resolver: verify `IMG_GITHUB_AUTH_MODE=app`, the existing App ID/installation/private-key configuration, and contents-read access to the approved contribution repositories (see [GitHub App setup](github-app-setup.md)). Public requests cannot opt into credential use. No new secret aliases or routine credential rotation are introduced by this batch. Finish/restart pending GitHub login flows because old codes lack issued markers.

Inventory previously cached private media and missing source associations, repair associations only from trusted publication evidence, and purge only reviewed affected cache paths under a separately authorized scope. Then complete the browser/direct-origin and IAS/Redis canaries below. This batch adds no database schema migration or mandatory PAT cleanup; any needed trusted media backfill is a separate scoped operation.

### Deployment sequence

Target: the existing DEV space in `eu10-005` and the main `tutorials-ims` MTA, using `deploy/dev.mtaext`. The canonical helper requires a fresh checkout at `origin/DEV`; integrate the reviewed changes there before building. `npm run deploy -- --env dev` builds/deploys the full main MTA and runs its smoke gate; it has no module-selection option. Its release scope therefore includes the other main-MTA modules as well as the changed CAP/AppRouter artifacts and requires a review of the built archive/schema delta before authorization. Include the AppRouter binding to existing `tutorials-redis-websocket` and the pinned IAS redirect setting. No new database schema, separate MCP/SAGE deployment, content publication, credential changes, or blanket data deletion is introduced by this source batch.

1. Verify the IAS provider really sends the configured `GITHUB_OIDC_IAS_REDIRECT_URI`, client ID, and valid S256 challenge/verifier. Existing IAS setup documents S256, but that is not a completed runtime compatibility test. Verify the actual Redis credential shape/TLS certificate and instance name without logging secrets.
2. Inventory old public image CDN keys and stored QA/unknown/prerelease metadata. Select exact affected cache paths and remediation candidates for a separately authorized purge. Do not delete unknown rows solely because association metadata is missing. Repair associations only from trusted publication/catalog evidence.
3. Build a fresh reviewed artifact, run source/bundle guards, and record revision/digest/module list. Keep code/content release separation and reviewed-merge automatic publication. Drain/restart outstanding GitHub logins: old sealed codes lack issued markers and are rejected by the new deployment.
4. Run synthetic canaries through AppRouter and directly against CAP: anonymous/private/other-role denial, valid author/prerelease reads, public outage-serving, blocked active media, malicious AI tools/SQL, PAT read/mint/revoke and generic-write rejection. Check actual sandbox CSP on browser SVG navigation and private `no-store` behavior.
5. Complete GitHub → IAS → application login. Verify exact redirect/client/verifier rejection and sequential/concurrent replay across AppRouter replicas. Test a transient Redis outage and recovery; issuance/redemption must fail closed during the outage. Ensure another configured sign-in provider remains available.
6. Perform only the reviewed scoped cache purge/metadata work. Confirm no former private bytes remain accessible at edge/direct origins. Observe errors, image availability, login failures and AppRouter memory before scheduling an independently authorized PROD rollout.

Live deployment, binding/configuration changes, cache purge, publication, and cleanup require exact target/scope authorization under `CLAUDE.md`. Source implementation authorization alone does not establish that live scope.

### Containment and rollback

If Redis/IAS checks fail, keep GitHub login disabled until repaired and use another configured provider. If preview mapping is incomplete, keep affected private assets unavailable and repair trusted associations; do not restore anonymous token fallback. A source rollback must retain the hardened media, AI and token boundaries. CDN/browser copies already downloaded cannot be revoked by a code rollback.

## DEV verification: 2026-12-02 to 2026-12-03

Target: `tutorial-system/dev`, Cloud Foundry `eu10-005`. The main MTA deployed as `tutorials-ims` **1.46.0**, revision `494bba898`, operation `3766ed63-eea6-11f1-8174-eeee0a824b86`. The archive SHA-256 is `5fa8d9d13ba1810794936198dafaf2614f4a1bbf4ea11524448d5b0f704afd11`. This record does not imply a PROD deployment or a content publication.

The deploy-watcher smoke rerun passed **343 checks**, with **72 skipped** and **1 todo**. [PR #3237](https://github.com/sap-tutorials/tutorials-ims/pull/3237) drains response bodies in the concepts smoke test so HTTPS connections can be reused; it preserves the 200 ms assertion. It merged into DEV as `36db317a2` and needs no application redeployment.

| Check | Evidence and limit |
| --- | --- |
| SAP browser sign-in | An isolated browser session authenticated and had Admin, Author and PreRelease access. No role assignments were changed. |
| Authorized QA media | Three real QA images returned HTTP 200 PNG, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, and sandbox CSP with `script-src 'none'`. |
| Missing-role denial | A real DEV client-credentials token restricted to `uaa.resource` received HTTP 403 at direct CAP QA/prerelease media routes. This establishes service-token denial; a browser user lacking the roles was not tested. |
| AppRouter anonymous/service-token behavior | Protected media requests received the normal HTTP 200 HTML OAuth login bootstrap, not image bytes. HTTP status alone does not establish media access. |
| Historical QA exposure | All 40 anonymous checks across the ten historical QA images passed: legacy AppRouter at widths 320/960 and legacy CAP routes redirected to protected routes with no-store; protected direct CAP requests returned HTTP 401 with no-store. |
| Image and asset inventory | DEV contains 22,439 images and 47 assets. Twenty-eight images lack slug associations: ten QA and eighteen prod-channel rows. All assets have associations; none are QA. A separate case-insensitive Contribution URL inventory also found ten images. |
| DEV cache scope | The deployment/restart cleared AppRouter's in-process processed-image LRU; private requests bypass it. DEV uses the direct CF host and `flag.edgepurge=false`. No Akamai or PROD purge was sent. Stored media rows were preserved. |
| DEV OIDC protocol | At `2026-12-03 02:55:38 UTC`, 18 live checks passed using real GitHub authorization and the configured DEV client as a simulated IAS client. The DEV GitHub callback, code issuance/redemption and Redis happy path worked. Wrong client returned 401; wrong redirect/verifier and sequential replay returned 400. RS256 signatures, issuer, audience, nonce, lifetime and numeric subject verified against DEV JWKS. Concurrent redemption returned one 200 and one 400. This is separate from registered IAS end-to-end login and used one AppRouter instance. |
| Prerelease/SVG positive checks | No active ROLE_GATED tutorials or associated prod SVG images were available. Browser prerelease reads and actual SVG sandbox navigation remain unverified. PNG headers do not prove SVG browser behavior. |

### Shared IAS provider: change scope

Authenticated inspection of tenant `atxgsg7zi.accounts.ondemand.com` found one GitHub corporate IdP, display name `GitHub`, ID `c10b23d8-cef4-4e2d-80e1-98ad5cfbd60f`. Its discovery document is `https://developers.sap.com/github-oidc/.well-known/openid-configuration`, issuer `https://developers.sap.com`, and client ID `ias-github-oidc-prod`; its authorization, token, JWKS and userinfo URLs all target PROD. It uses client-secret-in-body authentication and `openid profile email`. **Enable PKCE (S256)**, **Enforce Nonce**, and **Enforce Issuer Validation** were all disabled.

All nine trusting applications had **Trust All Identity Providers** enabled: SAP Developers, SAP Build Work Zone, User Profile, and two entries each for `tutorials-identity`, `tutorials-approuter-identity` and `tutorials-sage-identity`. The duplicated names must be resolved by application ID before any trust change. Creating an active DEV provider would implicitly expand production trust. No provider, application-trust setting, role assignment or shared configuration was changed during this inspection.

A prepared minimal compatibility change is to enable **only PKCE (S256)** on this existing shared provider, retaining its endpoints, client credentials, display name and other advanced settings. The PROD shim source at inspected deployed revision `91a5d571` advertises S256, preserves the challenge and nonce, and verifies a supplied verifier. This is source compatibility evidence, not a completed live IAS flow. The setting affects DEV and PROD users of the shared provider and requires explicit authorization for that scope. **The user requested keeping shared IAS unchanged; this proposal was deferred and was not applied.** If separately authorized later, save the one setting, read it back and perform a fresh GitHub → IAS → application canary; if that canary fails, restore the prior PKCE setting and keep the hardened rollout gate open.

The user reported “OpenID provider cannot process the request because the configuration is incorrect” in an existing IAS/tutorial sign-in window. The recent IAS troubleshooting entry at `2026-12-03 01:13:11.102 UTC` reports “Could not find appropriate authentication request cookie,” correlation `DCA44712-A1C0-4254-9060-942FD26457C0`. That entry identifies missing authentication-request state; the generic browser message alone does not establish a bad provider configuration. A fresh registered login must start at the application in one browser context. Initial direct bridge attempts were incomplete. A later browser-redirect handler also failed to intercept the simulated IAS callback and reproduced the missing-cookie error; its issued code was redeemed successfully, and replay was rejected. The corrected concurrent canary followed redirects explicitly with `maxRedirects: 0`, stopped at the IAS callback Location without requesting IAS, and redeemed that code directly with the DEV client. No IAS setting was changed to complete these protocol checks.

This compatibility change does not route IAS to DEV. A DEV-specific provider needs a reviewed application-trust boundary or separate tenant, plus matching DEV sign-in routing. The completed GitHub → DEV bridge test used a simulated IAS client and does not verify the registered IAS end-to-end flow. DEV has one configured AppRouter instance; cross-replica replay and a transient Redis outage/recovery rehearsal remain separate scoped gates. No replicas were scaled and no outage was induced.

### Historical media association proposal

All 28 missing-association images have a candidate supported by the deployed media URL policy and the DEV `/build/repo-catalog`: the slug, owner, repository, branch and channel agree. QA repository comparison strips the `-Contribution` suffix; an unqualified catalog repository uses owner `sap-tutorials`. The exact row IDs and source URLs are retained in the local DEV inventory and repair proposal. This is a prepared proposal; no associations were written.

| Channel | Candidate slug | Image rows |
| --- | --- | --- |
| prod | `hana-clients-odbc` | 16 |
| prod | `hana-clients-python` | 1 |
| prod | `abap-create-project` | 1 |
| qa | `hana-clients-install` | 9 |
| qa | `abap-connectivity-daemon-mqtt-bridge` | 1 |

Apply any reviewed repair through an authorized maintenance or publication path, rechecking row ID, empty current slug, channel, source URL and catalog evidence immediately before writing. Preserve bytes, hashes, MIME types and unresolved rows; do not bypass read-only Admin projections or service annotations. Re-run the affected public/private access checks afterward. The current exposure checks pass, so missing metadata does not justify deleting stored originals or purging an unrelated edge environment.

Remaining gates: actual registered IAS/DEV-bridge login, cross-replica replay, approved Redis recovery, a browser user with missing roles, controlled prerelease/SVG positive fixtures, and any separately authorized association repair. Live DEV single-use code, JWT and concurrent-redemption checks passed; the 72 skipped smoke checks remain unverified by the watcher run.

## DEV identity isolation preparation: 2026-12-03

Read-only CF, BTP and IAS inspection confirmed that DEV and PROD share BTP subaccount and XSUAA zone `3c6fa3f1-db8c-4e47-9048-fa8c84b867cb` (Tutorial System, region `eu10`). The active business-user trust is `sap.custom` → `atxgsg7zi.accounts.ondemand.com`; `sap.default` is also active. Both actual `/login?sap_idp=sap.custom,GitHub` redirect traces reach IAS client `955c53d6-229a-4ce1-8635-732708a10223`, belonging to the shared **SAP Developers** application (`a9a6bdba-0546-4518-abf9-8fcbf71d9c4f`). The traces stopped before requesting IAS and minted no application login codes.

The separate service bindings below are real, but their client IDs do not select the IAS application used by the current XSUAA browser login. IAS shows the DEV AppRouter application as a child inheriting configuration from SAP Developers. Changing that child alone does not isolate the current browser flow.

| Binding | DEV IAS application ID | PROD IAS application ID |
| --- | --- | --- |
| `tutorials-approuter-identity` | `5f70b107-774f-4dcc-95a0-73c7b3abaa3e` | `494c1343-31e6-47e7-ae72-dad97e7de92a` |
| `tutorials-identity` | `17b636dd-fa87-4cd8-b0f2-0abd5f9a3042` | `8164289a-97a5-4649-b1e0-89daee6d5e62` |
| `tutorials-sage-identity` | `14869a7d-677e-408a-8505-864be05c5613` | `146bac5c-d531-4091-99fc-ced34a9d68ec` |

The global account is **Developer Destination**, ID/subdomain `a0ec0d63-f690-42ab-8113-9f6567cd897e`. Before this step, it contained Tutorial System (`eu10`), IMS (`us30`) and DevRel and Community Tools (`eu10`), with no dedicated Tutorials DEV target. Those other projects are outside this isolation scope. The BTP connection was restored using SSO without changing trust. Entitlement inspection found identity application and CF plans available in `eu10` and application-runtime memory quota remaining; this does not allocate quota or establish IAS test-tenant ownership/licensing.

### Selected boundary and created DEV foundation

Use a separate DEV BTP subaccount and a dedicated IAS test tenant to preserve the existing shared IAS configuration. IAS can serve multiple environments with reviewed application-specific trust policies, but the existing trust-all policies and shared browser-login application require broader changes for that alternative. This preparation follows the user's instruction to keep shared IAS unchanged.

Created BTP target: **Tutorial System DEV**, ID **`d3112154-a234-460b-bc41-b4b0aa07d037`**, subdomain **`tutorial-system-dev`**, region **`eu10`**, under the existing Developer Destination global account. Verification returned state `OK`, non-production, beta disabled, and only `sap.default` trust. Automatic plan assignment was requested to be skipped. BTP nevertheless supplies baseline LPS, metering and SaaS-registry entitlements; no CF runtime, identity application or HANA entitlement was allocated. No applications or data were moved. Existing DEV still runs in the original shared subaccount.

The recorded creation command was:

```bash
btp create accounts/subaccount \
  --global-account a0ec0d63-f690-42ab-8113-9f6567cd897e \
  --display-name "Tutorial System DEV" --subdomain tutorial-system-dev \
  --region eu10 --used-for-production false --beta-enabled false \
  --skip-auto-assign-plans true \
  --description "Project Granite isolated DEV identity and security validation"
```

Use the created subaccount ID for subsequent work. The existing Tutorial System subaccount and shared IAS settings were not changed. The new subaccount is a foundation for isolation; its XSUAA zone, IAS issuer and actual application-login client remain to be provisioned and verified.

### IAS tenant provisioning and reuse

SAP's [Get Your Tenant](https://help.sap.com/docs/cloud-identity-services/cloud-identity-services/get-your-tenant) documentation identifies [iamtenants](https://iamtenants.accounts.cloud.sap/) and SAP for Me as the tenant inventory sources. Its cockpit self-service procedure uses **Cloud Identity Services → default (Application)** and an explicit **Cloud Service Type: TEST**. This subscription is different from the CF `identity/application` client service. The procedure can reuse an existing tenant of the same type for the customer, regardless of region; an additional subaccount alone therefore does not guarantee a separate IAS tenant.

Check the existing tenant's actual type and customer-assigned TEST tenants before requesting a subscription. Verify that the returned test-tenant issuer differs from `atxgsg7zi`, that it is approved for Tutorials DEV, and that administrator access is available. If the customer TEST tenant is already shared with production or unrelated systems, follow the documented additional-tenant process with reviewed licensing/scope. Do not treat the bridge's DEV/PROD client alias as proof of the IAS tenant's service type.

Tenant-directory SSO completed for the employee account, but its Own Tenants and Shared Tenants lists were empty. BTP subscription inspection found an existing **additional-tenant** subscription in the original Tutorial System subaccount: `sap-identity-services-onboarding`, subscription GUID `bf744dc3-ad37-4b19-968a-87e169bd6205`, admin URL `https://al7quhru7.accounts.ondemand.com/admin`. None of the mapped main/SAGE service bindings uses that issuer. This is a candidate for inspection, not proof that it is unused or suitable for DEV.

The `al7quhru7` admin console requires its own sign-in. Verify tenant type, applications, administrators and consumers before any reuse or trust change. No IAS tenant request, subscription update, trust establishment or GitHub-provider registration was submitted at this stage. The existing `atxgsg7zi` configuration remains unchanged.

### Remaining implementation sequence

1. Tenant inventory and DEV business-user trust are complete for the selected existing `al7quhru7` realm; its supplier type is **Productive**, not TEST. See the canary foundation below. Do not reuse the removed `alzmza7li` tenant or register a DEV provider in the shared trust-all tenant.
2. Review and merge the separate authentication canary source into DEV, then use its guarded deploy-watcher chain. Runtime/memory and XSUAA entitlement are allocated; the canary app and managed XSUAA instance are not deployed yet. Verify the actual provisioned XSUAA zone and browser-login IAS client. Do not copy production credentials.
3. Restrict the dedicated realm's system-application trust before creating its GitHub provider. Configure that provider against the hardened DEV bridge, with its exact callback/client and S256; verify nonce and issuer enforcement. Keep a tested SAP sign-in route available. Review/apply only the persisted old-DEV bridge callback setting and restart; preserve main IAS bindings and the existing shared provider.
4. Record the new subaccount ID, XSUAA zone, native IAS issuer, exact IAS callback and the client ID from the **actual browser-login redirect**. Run the static preflight below. A passing manifest still requires registered GitHub → IAS → application login and negative cross-environment token/access checks. A canary does not by itself migrate the existing DEV platform.
5. Prepare the main-MTA migration with a parallel DEV route, environment-specific managed services/credentials, intended Author/PreRelease assignments and the IAS-dependent MCP/SAGE descriptors. Code deployment, HANA/data preparation and content publication remain separately scoped operations. Use CDS MCP before dependent CAP/schema work and the canonical content workflow for publication. Preserve the existing DEV target until the new target passes its smoke, access, media/cache and registered-login gates.
6. Switch DEV CI/content/deployment targets only after verification. Decommission old DEV resources under a separate reviewed cleanup scope. Production routes, trust, providers, role assignments and data remain outside this plan.

Rollback before cutover uses the existing DEV target. Leave the shared IAS settings intact; stop an unsuccessful canary and restore only the reviewed DEV-specific settings. No production credential or data fallback is part of the rollback.

### Static preflight

`scripts/check-dev-identity-isolation.cjs` checks the selected separate-subaccount/separate-tenant policy using public identifiers. It rejects a shared subaccount, XSUAA zone, IAS issuer or actual login client; invalid/missing identifiers; credential-bearing or non-native IAS issuer URLs; and a DEV callback outside the exact selected IAS tenant. Production is a read-only reference and does not need a new callback setting. The checker reports field names without arbitrary input values. It is a rollout preparation command, not a newly imposed guard on the existing shared DEV deployment.

```bash
node scripts/check-dev-identity-isolation.cjs <public-identity-manifest.json>
node --test scripts/__tests__/check-dev-identity-isolation.test.cjs
```

The manifest requires `dev` and `prod` objects with `subaccountId`, `xsuaaZoneId`, `iasIssuer`, and `loginClientId`; DEV also requires `iasRedirectUri`. Populate those fields from the actual target metadata and login trace, without secrets. Exit 0 means the static boundary check passed, exit 1 means the supplied boundaries do not satisfy this policy, and exit 2 means the manifest/CLI input could not be read. A passing result explicitly retains `liveVerificationRequired: true`.

Dependency-free `node:test` regressions run in the static-guards CI job and can run locally without CAP startup or package installation. The current live manifest fails the intended isolation check because all four boundaries are shared. Existing service-client IDs alone cannot turn that failure into a pass.

## Separate DEV authentication canary: preparation on 2026-12-03

The selected existing IAS realm is `https://al7quhru7.accounts.ondemand.com`, provisioned by the additional-tenant subscription recorded above. Its administration console labels it **Productive**. SAP's [tenant documentation](https://help.sap.com/docs/cloud-identity-services/cloud-identity-services/get-your-tenant) states that productive and test tenants have identical technical functionality; this realm is dedicated to DEV by its verified consumers and trust, not by relabeling its supplier type. Inspection found only Administration Console and User Profile, one administrator/user, and no corporate/social providers or provisioning systems. The inspected Tutorial System, IMS and DevRel subaccounts did not trust it; mapped platform service bindings use `atxgsg7zi`. This is the inspected consumer inventory, not a claim about every possible external consumer.

Completed foundation, with explicit targets:

| Boundary | New canary target |
| --- | --- |
| Subaccount | Tutorial System DEV, `d3112154-a234-460b-bc41-b4b0aa07d037`, non-production, `eu10` |
| CF environment | `27CC27DC-055C-4B28-AF87-E6E098436210`, `cf-eu10-005`, state OK |
| CF API | `https://api.cf.eu10-005.hana.ondemand.com` |
| Org | `tutorial-system-dev`, `f1fc9ed0-c0fa-4524-a9a1-9b3343062cec` |
| Space | `identity-canary`, `39cd3116-ae26-4d73-945c-e9ddba580934` |
| Business-user trust | Active `sap.custom`, display name Tutorials DEV IAS, realm `al7quhru7`; SAP default login retained |
| Entitlements | `cloudfoundry/standard`, 1 GB `APPLICATION_RUNTIME/MEMORY`, `xsuaa/application` |

Creating the space automatically assigned the initiating user SpaceManager and SpaceDeveloper only in this new space. No HANA or IAS application-service entitlement was allocated. The IAS application list still contained only the two system apps after trust establishment; inspect the actual business application after XSUAA provisioning. CF/BTP CLI defaults were preserved on the original Tutorial System target.

### Reviewed source and deployment boundary

`mta-identity-canary.yaml` packages one 256 MB AppRouter (`tutorials-dev-identity-canary`) and one managed XSUAA service (`tutorials-identity-canary-xsuaa`). It has no backend, HANA, Redis, Credential Store or destination binding. `app/identity-canary/` pins AppRouter 23.3.0 and Node 22. Public files and the scope-protected `/verified` page use separate directories and exact routes, including query strings; alternate private-file paths are not served. The UI contains no tokens or user attributes.

Startup checks reject the wrong API/org/space, extra bindings, a shared subaccount/XSUAA zone or unexpected XSUAA endpoint, destination/trust overrides and local environment fallback. The canary runner fetches DEV, requires its exact clean relevant source revision, validates the single-app/single-service descriptor, checks the packaged app byte-for-byte against source, and rechecks the target immediately before `cf deploy`. Source, archive and runtime gates complement each other. They do not prove the actual IAS browser-login client or a registered login.

Use the separate `deploy/identity-canary/deploy-watcher.yaml`, not the main platform descriptor/helper. From a fresh reviewed DEV checkout, select only `tutorial-system-dev/identity-canary` at the API above, record the previous CLI target, then run deploy-watcher `plan --env dev` and its authorized `run --plan-id <id> --env dev --confirm` from that descriptor directory. The guarded chain invokes `scripts/deploy-identity-canary.cjs --env dev`, builds a fresh archive under `.quiet-logs/`, deploys only this separate MTA and performs public HTTP boundary checks. The runner does not retarget CF. Restore the previous CLI target afterwards.

On this Windows/WSL host, use the Linux deploy-watcher executable and a local Windows-toolchain bridge as described by the deploy-watcher skill. Copy the canary descriptor into an ignored `.quiet-logs/` scratch directory, adapt the copy's command to invoke the canary runner by its absolute checkout path through the bridge, and run deploy-watcher from that scratch directory. Keep the tracked descriptor and runner clean: editing the tracked descriptor would correctly fail the source guard. Do not substitute `scripts/deploy-mta.cjs`, skip archive validation, deploy from an unmerged branch or add an environment extension. Neither deploy-watcher's advisory preflight nor a public HTTP check substitutes for the checks below.

### GitHub federation and manual verification

The persisted `deploy/dev.mtaext` callback change is **only** `GITHUB_OIDC_IAS_REDIRECT_URI=https://al7quhru7.accounts.ondemand.com/oauth2/callback` on the existing old-DEV AppRouter. It is prepared in source and has not been applied live. The old-DEV bridge host and GitHub OAuth app callback remain usable for the canary; main IAS bindings, `XSUAA_MCP_URL` and the shared PROD GitHub provider are preserved. Apply the reviewed callback as a scoped setting/restart on the old DEV AppRouter, not a full platform deploy into the new account. Drain/restart outstanding DEV GitHub login attempts. Rollback restores the previous DEV callback and restarts only that app.

Before registering GitHub in `al7quhru7`, review corporate-provider trust for Administration Console and User Profile. Keep local administrator access and restrict provider trust to the intended DEV business/canary application, rather than enabling corporate login for system applications by default. Configure GitHub with the DEV bridge endpoints/client secret, exact callback and S256. Keep credentials in the authorized secret path; never copy them to this canary or evidence files.

After deployment, perform these checks in fresh browser sessions:

1. Inspect the provisioned XSUAA binding and actual IAS business application. Record public issuer/zone/application identifiers from metadata and the real browser redirect. Keep callback codes and tokens out of logs and screenshots.
2. **Before assigning the canary role**, authenticate the intended tester and verify `/verified` is denied (403). A sign-in redirect alone is not authenticated missing-role proof.
3. In the new DEV subaccount only, assign **Tutorials DEV Identity Canary** to the intended tester's exact identity and origin. This role grants only `$XSAPPNAME.CanaryAccess`; no main-platform Author, PreRelease, Admin or production role is needed. Log out and authenticate again to obtain the new scope. Verify `/verified` succeeds. SAP and GitHub identities may need separate origin-specific assignments; do not auto-link by email.
4. Complete registered GitHub → dedicated IAS → canary login with S256/nonce/issuer validation. Test logout/fresh provider selection and negative cross-environment token/access checks. Run `scripts/check-dev-identity-isolation.cjs` against the **actual** new metadata/redirect manifest; retain the old shared manifest as the baseline.
5. Run the fixed-target HTTP check (`node scripts/smoke-identity-canary.cjs`) and, optionally, the read-only browser spec (`IDENTITY_CANARY_E2E=true npx vitest run --project e2e test/e2e/identity-canary.test.js`). This opt-in browser spec checks public links and private-file denial; authenticated federation/role proof remains manual.

At the preparation stage, no canary app/XSUAA instance or GitHub provider had been deployed, and no callback setting/restart had been applied. The completed deployment and registered-login checks are recorded below. A passing canary precedes separate scopes for platform migration, HANA/data, content publication, CI cutover and old-DEV cleanup.

## DEV canary verification: 2026-12-03

[PR #3240](https://github.com/sap-tutorials/tutorials-ims/pull/3240) merged into DEV as `8693962b1bb7cf74771ceeb71e83e328a613dd00`. Its static guards, 11 canary regressions, secret scans and broader unit CI passed. The canary deployed from that clean merged revision using its separate guarded deploy-watcher chain; subsequent DEV changes are not implied to be deployed by this record.

| Deployment evidence | Value |
| --- | --- |
| Target | `tutorial-system-dev/identity-canary`, API `https://api.cf.eu10-005.hana.ondemand.com` |
| MTA/version | `tutorials-identity-canary` / `1.0.0` |
| deploy-watcher | `tutorials-identity-canary-dev-20261203-111952`, success, exit 0, 136 seconds |
| CF operation | `6f21ff60-ef35-11f1-8be7-eeee0a998e6e` |
| Archive SHA-256 | `7d260cffec832d7a2ded4957249d24ebba6ac0c2c34b540dbb449b617ab93f01` |
| App GUID | `307ba868-536f-4020-b599-24c791653029` |
| Route | `https://tutorials-dev-identity-canary.cfapps.eu10-005.hana.ondemand.com` |
| Runtime | One running 256 MB AppRouter, exactly one XSUAA binding, no backend/data/credential/destination bindings |

The live binding matches subaccount/XSUAA zone `d3112154-a234-460b-bc41-b4b0aa07d037` and endpoint `https://tutorial-system-dev.authentication.eu10.hana.ondemand.com`. The actual browser redirect reaches `al7quhru7` with login client `c32d8073-bf88-4802-bdff-d18ce0e617f3`, belonging to IAS application **SAP BTP subaccount Tutorial System DEV**, application ID `30b8c79e-1603-488d-b4c2-f282281dc967`. Its registered callback is the new XSUAA `/login/callback/sap.custom`, not the original shared zone. The actual canary manifest passes `check-dev-identity-isolation.cjs`; the checker's `liveVerificationRequired: true` remains its static contract. The registered login evidence below is separate from that static result. The original shared-environment manifest was preserved.

### Provider and DEV bridge changes

Created **GitHub**, provider ID `f19d15c3-82ce-4876-9b0b-53b70f30462e`, only in `al7quhru7`. Its configured issuer/endpoints are the hardened existing DEV bridge, using the existing DEV client from Credential Store. No secret was copied into the canary or evidence. **PKCE S256** and **Enforce Nonce** are enabled. Identity Authentication user-store federation is disabled; the provider forwards the corporate assertion rather than looking up a local IAS profile.

Only the new DEV business application trusts GitHub, through an explicit provider selection. Trust-all stays disabled. Administration Console and User Profile already had trust-all disabled and no selected providers; their policies were preserved. Provider trust read-back lists only **SAP BTP subaccount Tutorial System DEV**. Default local IAS administration and SAP default login remain available.

Applied only `GITHUB_OIDC_IAS_REDIRECT_URI=https://al7quhru7.accounts.ondemand.com/oauth2/callback` to the original DEV AppRouter, GUID `5fde0705-e08a-47a5-aac5-27d07fbe6238` in `tutorial-system/dev`, then restarted that app. Its code, main IAS bindings and MCP settings were not migrated. The DEV GitHub OAuth app callback still uses the existing DEV bridge host. Read-back and a bridge readiness probe confirmed the dedicated IAS callback and DEV client; the registered GitHub flow exercised them successfully.

**RFC 9207 compatibility at initial canary deployment:** the provider's optional **Enforce Issuer Validation** checkbox validates the authorization response's `iss` parameter. It is distinct from configuring the OIDC issuer. [SAP requires the corporate provider to advertise and emit this parameter](https://help.sap.com/docs/cloud-identity-services/cloud-identity-services/enforce-issuer-validation-for-corporate-identity-providers). The initial bridge did neither. Enabling this extra checkbox produced `invalid_request: Parameter [iss] in idp response must match trusted issuer`, followed by XSUAA's **One more step to access null!** page and a retry loop. It was corrected to OFF only on the new provider. PR #3250 subsequently added the required support; the [rollout below](#dev-issuer-rollout-and-principal-mapping-results-2026-12-03) records successful enforcement on that dedicated provider. No shared-provider setting was changed.

### Registered access and negative controls

| Path/identity | Missing canary role | Role present, fresh authentication |
| --- | --- | --- |
| Dedicated IAS local account, `sap.custom,local` | 403; private page absent | 200; DEV access verified |
| SAP default account, `sap.default` | 403; private page absent | 200; DEV access verified |
| Registered GitHub through dedicated IAS, `sap.custom,GitHub` | 403 after temporarily removing only the test canary role | 200 after restoring that role |

The GitHub flow ran in an isolated browser context: an existing IAS SSO session had otherwise bypassed the GitHub bridge. Its observed authorization request used the DEV client, exact `al7quhru7` callback, S256 challenge and nonce. The browser completed GitHub → DEV bridge → dedicated IAS → new XSUAA → canary authentication. No callback codes or tokens were retained in evidence.

Granted only **Tutorials DEV Identity Canary** to the tester's `sap.default` and `sap.custom` accounts in the new DEV subaccount. The SAP-default account's pre-existing Subaccount Administrator role was preserved, not introduced by these tests. App-only logout retained the XSUAA session and initially produced stale 403 responses after a grant. Clearing sessions only for the new XSUAA/canary hosts, or using a fresh context, obtained the updated role scope. Do not clear shared/production sessions to refresh a canary grant.

Public HTTP checks and the committed read-only browser spec passed: introductory/provider links render, protected alternate file paths return 404, and anonymous protected requests do not serve private content. The scoped e2e invocation passed **one file / one test** on Node 22. With actual service bindings and the shipped `@sap/xssec` **4.12.2**, narrow `uaa.resource` tokens passed their own-binding controls and were rejected in both cross-environment directions with `WrongAudienceError`. These are SDK/binding token checks, not deployed HTTP bearer-route checks; the canary is an interactive AppRouter.

### Remaining identity and migration gates

GitHub mapped to the **same BTP `sap.custom` origin/email shadow principal** as the local IAS tester, and reused its canary role. The provider's disabled IAS user-store federation did not establish separate BTP principals. The negative GitHub test therefore temporarily removed and restored that same canary-only grant; it does not prove separate provider identities. The GitHub bridge's numeric `sub` alone is insufficient evidence for downstream subject/UUID mapping. Do not infer explicit cross-provider identity linking or progress-data isolation from this canary.

Before migrating main/MCP/SAGE or assigning privileged roles, verify the actual downstream provider subject/UUID and role-principal mapping, then enforce the intended provider/identity boundary. Resolve this origin/email principal reuse under that separate reviewed scope. The canary has no CAP/HANA/progress backend, so it did not merge or migrate platform user data. RFC 9207 support is now deployed and independently verified below; principal isolation remains open.

CF and BTP CLI defaults were restored/preserved on the original Tutorial System target. **Production and shared IAS `atxgsg7zi` were not changed.** The existing DEV platform still uses the shared subaccount/login boundary; only the canary exercises the new isolated realm. No full platform migration, HANA/data preparation, content publication, pipeline cutover, cache purge or old-DEV cleanup was performed.

## Provider-principal and RFC 9207 preparation: 2026-12-03

PR #3250 added RFC 9207 authorization-response issuer support and an opt-in GitHub global user ID. This section records its source preparation and pre-deployment baseline. The [completed rollout and failed mapping results](#dev-issuer-rollout-and-principal-mapping-results-2026-12-03) supersede the proposed application-mapping remedy; the canary's provider principals are still not isolated.

### Signed-token baseline

Compared actual local-IAS and GitHub authorization-code grants using the canary's real XSUAA binding and SDK validation. Credentials, authorization codes, tokens and private identity values stayed in memory. The retained evidence contains only equality/presence/canonicality flags:

| Property | Local IAS | GitHub |
| --- | --- | --- |
| Origin | sap.custom | sap.custom |
| XSUAA user name equals email | Yes | Yes |
| Canonical user_uuid present | Yes | No |
| User name equals global user UUID | No | No |
| Subject, user ID and user name distinct between providers | No | No |

Both tokens validated for the new DEV zone. This confirms that principal reuse is not merely an old AppRouter session, and identifies the missing GitHub global user ID. [SAP documents](https://help.sap.com/docs/btp/sap-business-technology-platform/default-configuration-of-identity-authentication-application) that the business application's subject name identifier is the identifier used by SAP Authorization and Trust Management service, with email as its default. The same documentation defines **user_uuid** as the propagated global user ID and explains corporate attribute propagation when IAS user-store federation is disabled.

### Source behavior and safeguards

The bridge adds **iss** to successful and error authorization redirects and advertises **authorization_response_iss_parameter_supported: true**. Its value comes from the same base URL used for discovery and signed ID-token issuer, not an incoming issuer query parameter. Unregistered redirects and invalid sealed contexts still fail locally without reflection. This enables the dedicated DEV provider's optional RFC 9207 check after new code is deployed and verified.

**GITHUB_OIDC_USER_UUID_ENABLED is OFF by default**, with a dormant declaration in both base MTA descriptors; only **deploy/dev.mtaext** opts in. With it enabled, the bridge adds **user_uuid** to the signed ID token and advertises that claim. The value is UUIDv5 in the standard URL namespace, using the GitHub URL followed by /users/ and its immutable decimal ID (for example, https://github.com/users/42). It does not depend on email, handle, nonce, or bridge host. The original numeric **sub** remains in place. Invalid/noncanonical subjects and unsafe JSON numeric IDs fail closed on this path. SHA-1 is used for standard UUIDv5 naming only; JWT signing remains RS256. No new package or credential is introduced.

Production's extension is unchanged, and the UUID claim is absent when the flag is unset. Enabling it elsewhere requires a separate identity/data-impact review: a new global identifier must not silently rekey existing progress data or grants. The existing DEV platform still uses the shared login boundary; deploying bridge code does not migrate that platform to the canary realm.

**scripts/check-dev-provider-principals.cjs** checks a minimal comparison record from actual SDK-validated tokens. It requires the canary zone, validated/completed controls, canonical global UUIDs, UUID-based user names rather than email, and different provider subjects/user IDs/user names/global UUIDs. It emits fixed field names rather than private values. The current signed-token baseline fails this policy as expected. A passing JSON record retains **liveVerificationRequired: true**; the evidence validator does not itself validate JWTs or replace live access tests.

    node scripts/check-dev-provider-principals.cjs path-to-comparison.json
    node --test scripts/__tests__/check-dev-provider-principals.test.cjs

The comparison contains **complete**, **validatedByXssec**, **canaryZoneId**, **sameSubject**, **sameUserId**, **sameUserName**, and **sameUserUuid**. Its **local** and **github** objects contain **origin**, **subjectIsEmail**, **userNameIsEmail**, **userUuidPresent**, **userUuidCanonical**, and **userNameMatchesUserUuid**. Populate these from validated private claims in memory; retain only booleans and public origin/zone. Do not manufacture a passing record from planned settings.

### Current DEV rollout gates

1. **Complete:** PR #3250 merged into DEV and deployed as a fresh full main MTA to tutorial-system/dev through deploy-watcher. The canary runner does not deploy the existing bridge. No content publication or platform/data migration was performed.
2. **Complete:** verify discovery, canonical GitHub UUID propagation and success/error response issuers, then enable **Enforce Issuer Validation** only on the dedicated al7quhru7 GitHub provider. S256, nonce and the dedicated callback/client were preserved.
3. **Source preparation:** implement the approved [SAP-default privileged-access and application UUID-grant policy](#sap-default-privileged-access-and-uuid-grants-2026-12-03). Native XSUAA mapping remains a documented limitation; SAP support is no longer a prerequisite for this application boundary. Keep the native-principal checker unchanged and report its result separately. No speculative IAS mappings, shadow-user deletions, user-store lookup or email fallback are needed.
4. After reviewed merge and canary deployment, verify actual SAP-default and alternative-provider tokens with the real binding/SDK. Prove application grants remain independent even when email/native shadow principal match. Authors/admins must be denied under every alternative origin, including requests with privileged scopes. SAP-default users need their own explicit author/admin grants. Verify these controls at the router and directly at the backend, with expiry/revocation and existing token-boundary controls.
5. Before main/MCP/SAGE integration, inventory existing privileged BTP and application grants. BTP administration, authors and admins must use SAP-default and their SAP IDs. Preserve existing SAP-default platform grants while preparing an approved migration of incompatible grants. Apply reviewed application entitlements to verified identities; do not transfer privileges by email. Live data/progress and machine-identity policies need separate integration checks.

Do not grant main-platform privileged roles, migrate main/MCP/SAGE, copy HANA/progress data, or switch pipelines based on source tests alone. Principal isolation closes only after live UUID mapping and independent grant tests pass. Rollback is confined to this DEV business-application mapping, its canary grants/sessions, and the reviewed DEV bridge release/flag.

Preparation validation: **48 shim tests** passed, covering success/error issuer responses, ignored incoming issuer values, default-off UUID behavior, independent UUIDv5 vectors, identity stability despite email/handle changes, malformed subjects and unsafe-number rejection. **Five principal-evidence regressions** passed and run explicitly in static-guards CI. Both base descriptors with the DEV extension passed MBT schema validation; full PR CI passed. No full local unit suite or CAP startup was run for source preparation. Subsequent live deployment and configuration experiments are recorded below.

## DEV issuer rollout and principal mapping results: 2026-12-03

**Issuer hardening is DEV-verified; provider-principal isolation remains open.** PR #3250 merged into DEV as `311136442bc11e6c79b8cc234c93b0b2856ef939`. The fresh full main MTA deployed to the existing tutorial-system/dev platform. The dedicated canary remains a separate subaccount and XSUAA boundary; this deployment did not migrate the main platform.

| Deployment evidence | Value |
| --- | --- |
| MTA/version | tutorials-ims / 1.46.0 |
| Archive | tutorials-ims_1.46.0.mtar, 558744766 bytes |
| Archive SHA-256 | c75f2623afb57d558b3f1e79b3e9d5d5dd196ffe2a0e594b686b1bb6b1b47715 |
| CF operation | 496c10df-ef5a-11f1-8034-eeee0a928a94 |
| Smoke checks | 343 passed, 72 skipped, 1 todo |
| Verification-only deploy-watcher | tutorials-ims-verification-dev-20261203-161541, success, exit 0, 189 seconds |

The full watcher run `tutorials-ims-dev-20261203-144443` completed the CF deployment and smoke checks but reported failed/exit 3. Editing its running Windows batch launcher shifted the launcher's resume position after Node exited. That orchestration failure is retained in the record; the stable verification-only run above succeeded. No running launcher should be edited.

Runtime checks confirmed the deployed revision, enabled DEV UUID flag, dedicated IAS callback, discovery UUID/RFC 9207 capabilities and exact shipped bridge bytes. Successful registered-login and registered-error redirects carried the configured issuer; an incoming attacker-supplied `iss` did not control the response. **Enforce Issuer Validation** was enabled only on GitHub provider `f19d15c3-82ce-4876-9b0b-53b70f30462e` in `al7quhru7`. Read-back confirmed issuer enforcement, PKCE S256 and nonce enabled, and a fresh direct GitHub login succeeded. DEV chat remained enabled before and after deployment.

### Principal mapping experiments and rollback

Actual local-IAS and GitHub grants were freshly validated using the canary binding and `@sap/xssec` 4.12.2. Private claims, credentials, codes and tokens stayed in memory; retained evidence contains only flags and public target identifiers. After deploying UUID emission, both providers supplied canonical, distinct `user_uuid` values, while XSUAA still reused the subject, user ID and email-based user name.

| Tested mapping | Fresh validated result | Disposition |
| --- | --- | --- |
| Business application Global User ID / None | Distinct UUIDs; same XSUAA subject/user ID/user name; user names still email-based | Application restored to Email / None |
| Dedicated-provider enriched NameID = `${user_uuid}` | Expression saved and validated; same XSUAA principal behavior persisted | Enrichment removed; persisted empty configuration read back |

[SAP's application subject documentation](https://help.sap.com/docs/cloud-identity-services/cloud-identity-services/configure-subject-name-identifier-sent-to-application) states: **"When the application uses corporate IdP for authentication, and Use Identity Authentication user store is disabled, the Subject Name Identifier attribute configurations ... are not relevant."** The [federation documentation](https://help.sap.com/docs/cloud-identity-services/cloud-identity-services/corp-idp-configure-identity-federation) also says IAS forwards corporate attributes and name ID in that mode. This invalidates the earlier application-only mapping proposal as a corporate-principal remedy.

[Enriched Token Claims](https://help.sap.com/docs/cloud-identity-services/cloud-identity-services/enrich-token-claims-coming-from-corporate-idp) explicitly supports modifying claims and `NameID` with user-store federation disabled. The canary experiment used this supported configuration surface, but its unsuccessful token result does not establish where downstream principal reuse occurs. Investigate IAS outgoing identifiers, XSUAA mapping and existing shadow-user behavior before selecting another remedy. Do not infer success from the IAS editor's validation message.

Only the owned sap.custom **Tutorials DEV Identity Canary** grant was temporarily removed for these experiments. It was restored with automatic user creation disabled. The shadow record, SAP-default canary grant and pre-existing **Subaccount Administrator** grant were preserved. No UUID-principal grants were created. User-store federation stayed disabled; no email fallback or weakened principal check was introduced. Issuer validation stayed enabled independently.

After rollback, fresh SAP-default and GitHub AppRouter logins returned 200 with the private canary marker and `Cache-Control: no-store`. Public/private-path HTTP controls passed. Repeated SDK checks accepted each environment's own narrow `uaa.resource` token and rejected both cross-environment directions with `WrongAudienceError`; these are binding/SDK controls, not deployed HTTP bearer-route tests. Independent provider grants are still unverified.

### Provider chooser correction

The chooser seen during the browser test came from an incorrect `?idp=` selector on an AppRouter route. **AppRouter uses `sap_idp`; direct XSUAA `/oauth/authorize` uses `idp`.** The canary buttons already use `/verified?sap_idp=sap.default` and `/verified?sap_idp=sap.custom,GitHub`. The test function was corrected, and a fresh GitHub flow went directly through without the chooser. No product source or production/shared trust change was needed.

**Production/shared IAS `atxgsg7zi` remain unchanged.** Main/MCP/SAGE migration, HANA/progress data, content publication, pipeline cutover and old-DEV cleanup remain separate scopes. Use isolated CLI profiles with explicit canary subaccount/app identifiers; do not rely on shared CF/BTP defaults.

## IAS-to-XSUAA principal diagnosis: 2026-12-03

Read the DEV tenant's existing INFO troubleshooting logs using SAP's documented [OIDC token logging](https://help.sap.com/docs/cloud-identity-services/cloud-identity-services/logging-openid-connect-tokens). The log query was restricted to the relevant test window and the analysis selected only client `c32d8073-bf88-4802-bdff-d18ce0e617f3`, the dedicated DEV business application. No logging setting was enabled or changed, and no raw logs or private claim values were downloaded or added to the repository. Retained evidence contains presence/equality flags and public target identifiers.

| Verified boundary | Observation |
| --- | --- |
| Bridge to IAS | Immutable numeric GitHub `sub` and a canonical provider-derived `user_uuid` |
| IAS to XSUAA, earlier NameID test | At 21:49:45.419 UTC, IAS issued `sub` equal to the GitHub UUID; `user_name` was absent |
| IAS to XSUAA, new user_name test | At 22:35:33.882 UTC, IAS issued `user_name` equal to the GitHub UUID |
| Fresh XSUAA grants | SDK 4.12.2 comparison at 22:36:50 UTC still showed equal `sub`, `user_id` and `user_name` across local IAS/GitHub, email-based user names and distinct canonical `user_uuid` values |

This distinguishes failed **principal isolation** from failed IAS forwarding: both enriched claims reached the IAS-issued token correctly. It localizes the remaining behavior to XSUAA's principal mapping or shadow-user lookup; it does not establish whether that behavior is by design or a defect. The new `user_name = ${user_uuid}` enrichment was saved only on the dedicated GitHub provider with user-store federation disabled, tested with fresh grants, then removed. Persisted read-back confirmed no enriched claims. The original canary grant was restored with automatic user creation disabled; SAP-default canary and pre-existing administrator grants were preserved. No UUID grants or shadow-user deletions were performed.

The canary trust was inspected through the isolated BTP CLI and the exact subaccount in the cockpit. CLI trust controls expose no username mapping. The cockpit's Attribute Mappings section assigns role collections; it does not configure principal extraction. Its Establish Trust control permits only a single OIDC trust to an IAS tenant and requires removing the existing trust before replacement. No trust refresh, switch, removal or replacement was attempted. Do not infer that a second OIDC origin can simply be added to repair this canary.

After rollback, fresh provider-selected canary logins and public/private-path HTTP controls passed. Repeated SDK own-token controls passed, and both shared-DEV/canary cross-environment checks rejected with `WrongAudienceError`. The principal-policy checker still rejects the fresh identity comparison as expected. Issuer validation, PKCE S256 and nonce remain enabled on the dedicated provider.

### SAP support reproduction

**Suggested subject:** XSUAA OIDC trust reuses email principal despite distinct IAS subject and global user ID.

**Target:** DEV-only subaccount `d3112154-a234-460b-bc41-b4b0aa07d037`, IAS realm `al7quhru7`, business application `30b8c79e-1603-488d-b4c2-f282281dc967`, login client `c32d8073-bf88-4802-bdff-d18ce0e617f3`, GitHub provider `f19d15c3-82ce-4876-9b0b-53b70f30462e`. Existing BTP OIDC trust origin is `sap.custom`; the canary has only one XSUAA binding and no CAP/HANA/progress backend.

**Reproduction already performed:**

1. Authenticate the dedicated local IAS tester and GitHub separately with fresh canary/XSUAA sessions. They have the same email and different canonical global UUIDs. Corporate IAS user-store federation is disabled. Validate the resulting XSUAA authorization-code grants with the canary's actual binding and SDK 4.12.2.
2. Temporarily remove only the owned canary role. Set dedicated-provider enriched `NameID = ${user_uuid}`. IAS logs confirm its outgoing `sub` changes to the GitHub UUID, while fresh XSUAA subject/user ID/user name still reuse the email principal. Remove the enrichment and restore the original grant.
3. In a separate test, set enriched `user_name = ${user_uuid}` with the same grant/session precautions. IAS logs confirm that claim is forwarded correctly, while fresh XSUAA principals still reuse email. Remove the enrichment and restore the original grant.

**Expected security boundary:** local IAS and GitHub must have separate principals and independent role grants until explicitly linked. Adding a global UUID claim alone has not established that boundary.

**Questions for SAP:**

- Which claim and supported configuration determine XSUAA `user_name` and principal lookup for an automatically established BTP OIDC trust? How do IAS `sub`, `user_name`, `email` and `user_uuid` interact?
- Is the observed email-principal reuse expected mapping behavior or reconciliation with an existing shadow user? How can implicit email correlation be prevented while preserving existing shadow records and grants?
- What supported configuration or migration establishes UUID-based, provider-separated principals with IAS user-store federation disabled? If another trust architecture is required, identify its supported constraints and grant-migration steps.

Provide the public target IDs and test timestamps above first. Do not attach tokens, codes, client secrets, raw troubleshooting exports or private identities. Any further personal-data diagnostics should use the approved SAP support channel and the minimum requested scope. This text is prepared for the project owner to submit; no support case or external message was sent by the agent.

The support reproduction remains available for native XSUAA diagnosis. The approved application boundary below can proceed independently; main/MCP/SAGE migration remains gated on its live assurance and reviewed grant migration.

## SAP-default privileged access and UUID grants: 2026-12-03

The project owner approved **SAP-default-only BTP administration, authoring and application administration**, using the users' SAP IDs. Alternative providers are for end users only. SAP-default authentication does not automatically grant author or administrator rights.

The dedicated DEV canary implements this policy. The AppRouter and new backend independently validate tokens with `@sap/xssec` 4.12.2 against the existing canary XSUAA binding, retain the `CanaryAccess` scope check, then require an application grant keyed by validated **issuer, zone, origin and normalized provider ID from user_uuid**. Email, native `sub`, shadow `user_id` and display names are not grant keys. Both components reject author/admin access unless the signed origin is `sap.default`; grant configuration also rejects privileged entries for alternative origins. Existing CAP `@requires`/`@restrict` protections are not removed or bypassed; no CAP service is changed in this preparation.

| Canary route | Application role | Required provider |
| --- | --- | --- |
| /verified | end-user | SAP-default or an approved alternative with its own provider-ID grant |
| /author-check | author | SAP-default plus an explicit author grant |
| /admin-check | admin | SAP-default plus an explicit admin grant |

Public author/admin links pin `sap_idp=sap.default`. SDK validation and signed-origin checks enforce the policy when a caller edits links or headers. The backend independently verifies direct bearer requests. Missing/malformed provider IDs, foreign issuer/zone, missing scope and client-credentials tokens are denied on these human-only checks.

The deployed canary MTA is **1.1.1**, with two exact 256 MB apps in `tutorial-system-dev/identity-canary`: the existing router and **tutorials-dev-identity-canary-backend**, at **tutorials-dev-identity-canary-backend.cfapps.eu10-005.hana.ondemand.com**. Each has only the existing canary XSUAA binding. The router has one pinned HTTPS destination forwarding the user token to that backend. No HANA/data, Credential Store, Redis, destination-service or main-platform binding is introduced. The same locked package is shipped to both apps; the backend starts only its narrow HTTP server. Archive guards verify exact module/resource boundaries and shipped bytes for both apps.

### Canary grants and live verification

**CANARY_GRANTS_JSON** is a canary-only grant store supplied identically to both apps by an authorized operator. Source defaults to an empty version-1 grants array, denying all protected access after deployment until grants are applied. It accepts at most 20 identities and 16 KB. Each entry has exactly **issuer**, **zoneId**, **origin**, **principalId**, **roles** and **expiresAt**. Roles are the three values above; expiry is a canonical UTC timestamp no more than 24 hours ahead. Expired grants deny access. Duplicate identities and broad/unknown roles fail closed. Live principal IDs and grant values stay outside source, archives and public evidence.

1. Merge the reviewed source to DEV and deploy only the separate canary MTA through its guarded deploy-watcher chain. This adds the exact backend above and starts both components with empty application grants; the existing BTP canary collection remains a prerequisite scope. No production/shared IAS configuration, main deployment or BTP privileged-role migration is part of this step.
2. Confirm public links, private-file denial, direct backend anonymous 401 and readiness. Obtain fresh real SDK-validated SAP-default and GitHub/local-IAS tokens; verify the provider ID, exact issuer/zone/origin and scope before constructing any grant. Do not identify users from email or unvalidated input.
3. Apply only leased test grants for those verified identities. Prove missing-grant denial, one identity's end-user grant not authorizing the other, and separate positive author/admin checks under SAP-default. Alternatives must remain denied author/admin access. These markers are canary-only checks and confer no actual authoring or BTP administration privileges.
4. Test both router and direct backend bearer requests. Prove revocation with an otherwise unchanged token, then expiry. Authorization reads the grant source on every request, but Cloud Foundry environment changes require a process restart. For revocation, update/restart the backend first, then the router; the stricter component denies access during configuration differences. Repeat SDK own/cross-environment controls and the public smoke/browser checks.

This leased environment store is a proof mechanism, not production entitlement administration. Main-platform integration needs durable grants, approved end-user provisioning, administrative audit and revocation behavior, plus reviewed author/admin identity and grant migration. Technical service identities need separate narrow policies. Fresh token comparisons still report native XSUAA principal reuse. The 2026-12-04 assurance record below covers completed registered-login, independent-grant, revocation and expiry checks for the deployed canary.

## SAP-default token compatibility: 2026-12-04

PR #3255 merged as **026f9d3af7bd20bbc50f83bf66141213de177d69**. The isolated canary MTA **1.1.0** deployed successfully through deploy-watcher (run **tutorials-identity-canary-dev-20261204-075005**, exit 0, 243 seconds). Public/anonymous smoke checks passed. Both apps use only the existing canary XSUAA binding. Application grants remained empty throughout these checks; no new application grant or BTP privileged-role assignment was made.

A fresh SAP-default login produced an SDK-validated token with the expected issuer, zone, human grant type and CanaryAccess scope. Its signed **user_uuid** contained a SAP ID, rather than a UUID. Version 1.1.0 rejected that identity because the policy required a UUID for every provider. Only format/result flags were recorded; no token, code or actual SAP ID is included here.

The **1.1.1 compatibility fix** accepts uppercase I/P/S IDs followed by 5-12 digits only when the SDK-validated origin is **sap.default**. UUID-valued identities normalize to lowercase; alternative origins continue to require canonical UUIDs. Grants name the signed provider identifier **principalId** and remain keyed by issuer, zone, origin and that identifier. Neither email, user name nor native XSUAA user_id supplies or overrides this key. The previous userUuid grant-field schema is rejected; no live grants require migration because the store is empty.

SAP-default still needs a separate explicit grant for each protected role. Alternatives remain end-user-only. Exact issuer/zone, CanaryAccess, native user-ID presence and human grant-type checks remain in force at router and backend. No IAS mapping/trust change or native shadow-user remediation is part of this fix.

Local validation passed: **30/30** scoped tests in scripts/__tests__/check-identity-canary.test.cjs and scripts/__tests__/identity-canary-authorization.test.cjs; canary-only MBT 1.1.1 build; archive boundary/shipped-byte guard; and the documentation sidebar guard (**170 pages, 181 links**). These checks do not replace live-token and grant assurance after deployment.

The compatibility fix merged in PR #3257 and deployed as 1.1.1. The dated assurance record below covers live provider, grant, revocation and expiry checks.

## DEV canary deployment and grant assurance 2026-12-04

PR #3257 merged to DEV as **828c50ad7a3ec56d74f7974e977a8f51c3a8867d**. Deploy-watcher run **tutorials-identity-canary-dev-20261204-092027** deployed canary MTA **1.1.1** successfully in **252 seconds**, exit 0. The fresh archive passed exact module/resource and shipped-byte guards. Public/anonymous smoke checks passed after deployment and again after test-grant cleanup.

The target was **tutorial-system-dev/identity-canary**, API **api.cf.eu10-005.hana.ondemand.com**, subaccount **d3112154-a234-460b-bc41-b4b0aa07d037**. Router GUID is **307ba868-536f-4020-b599-24c791653029** and backend GUID is **c1e6c093-3fa1-42f8-9ceb-8c913db3f46a**. Final read-back verified both exact apps, their single canary XSUAA bindings and empty application-grant arrays.

Fresh SAP-default, GitHub and local-IAS tokens passed SDK 4.12.2 validation against the canary binding. SAP-default supplied a SAP ID in its signed user_uuid and alternatives supplied distinct canonical UUIDs. All carried the exact issuer/zone/origin and CanaryAccess scope. GitHub/local-IAS still shared the native XSUAA subject and user name, while their provider IDs and application-grant keys were distinct.

Live verification captured **114 authenticated HTTP checks**, including the repeated local-IAS session check described below. Checks covered the three protected routes through normal AppRouter browser sessions and direct backend requests using the originally validated bearer tokens. The final outcomes were:

| Application grants | Identity | /verified | /author-check | /admin-check |
| --- | --- | --- | --- | --- |
| Empty | SAP-default, GitHub, local IAS | 403 | 403 | 403 |
| SAP-default end-user only | SAP-default | 200 | 403 | 403 |
| SAP-default end-user only | GitHub, local IAS | 403 | 403 | 403 |
| Local-IAS end-user only | Local IAS with fresh session | 200 | 403 | 403 |
| Local-IAS end-user only | SAP-default, GitHub | 403 | 403 | 403 |
| SAP-default all three roles, GitHub end-user | SAP-default | 200 | 200 | 200 |
| SAP-default all three roles, GitHub end-user | GitHub | 200 | 403 | 403 |
| SAP-default all three roles, GitHub end-user | Local IAS | 403 | 403 | 403 |
| GitHub grant revoked | GitHub | 403 | 403 | 403 |
| GitHub four-minute lease expired | GitHub | 403 | 403 | 403 |
| All test grants removed | All three identities | 403 | 403 | 403 |

Success responses contained the appropriate canary access marker. Denied responses contained no access marker. Protected responses used no-store. Fresh provider-selected browser logins bypassed the identity-provider chooser for SAP-default, GitHub and local IAS.

The initial existing local-IAS router session returned 403 after its grant was applied, while the original local token succeeded directly at the backend. A fresh local-IAS browser context returned 200 at both layers. Subsequent router checks used fresh provider sessions. Use clean provider-selected sign-in when verifying a grant or switching providers. The existing-session claim difference was not inspected.

GitHub grant revocation returned 403 while its original JWT remained valid. Environment updates and restarts applied the stricter backend first, then the router. A four-minute GitHub lease first returned 200 for end-user access and then 403 after expiry at both layers. The original JWT remained valid and the router JSESSIONID remained identical during the expiry check, which used the existing browser session without reauthentication.

SDK own-token controls succeeded for the current canary and shared-DEV bindings. Both cross-environment controls rejected with WrongAudienceError using memory-only client-credentials tokens. The canary backend returned 403 for its own technical token on the human-only route and 401 for the foreign token.

All leased application grants were removed from both apps after verification. Fresh final logins returned 403 on every protected route. Public readiness and anonymous/private-file controls passed. The verification controller cleared its token memory and closed, and the temporary test contexts closed. The task-created CF credential copy was removed after the final target and grant audit.

The next rollout integrates durable provider-ID grants, provisioning, administrative audit and revocation into main/MCP/SAGE. Inventory and migrate privileged BTP/application assignments to SAP-default and SAP IDs with explicit approved grants. Native XSUAA principal mapping and explicit account linking remain recorded architecture work.

## Main-platform principal registry foundation 2026-12-04

This implementation adds durable provider bindings, explicit scoped role approvals, trusted owner resolution, principal-bound PATs, independently verified MCP actor forwarding, and transactional erasure/fresh-registration boundaries. The foundation is deployed to main DEV in legacy mode; the dated assurance record below describes the verified scope. Grant migration and enforcement activation remain pending. Shared IAS and production remain unchanged.

The new journaled tables are `VerifiedPrincipals`, `PrincipalRoleGrants` and `PrincipalErasureDecisions`. Users gains a readonly erasure timestamp. Generic Users DELETE is rejected in favor of anonymization. Registered and erased owners are excluded from legacy account merging. Exports include an explicit allowlist of provider binding/grant fields; scope observations, operator identities/reasons and fingerprints are excluded.

### Prerequisites and manual activation

1. Establish the exact live target and scope before writes. Main DEV is `tutorial-system/dev`, distinct from the completed `tutorial-system-dev/identity-canary`. Deploy fresh merged DEV through deploy-watcher; main, MCP and SAGE are separate MTAs. This change does not authorize a production or shared-IAS write.
2. Before deploying this code, install `PRINCIPAL_FINGERPRINT_KEYRING` in the target Credential Store's `tutorials` namespace. Its JSON shape is `{ "active": "v1", "keys": { "v1": "<canonical base64 of at least 32 random bytes>" } }`. Use a separate random key per environment; never reuse signing keys, put values in source or print them in logs. Erasure needs this key even before enforcement activation. On rotation add the new key and change active, preserve every retired version referenced by a decision, and invalidate the shared secret cache. Losing a referenced version fails closed.
3. Keep `PROVIDER_PRINCIPAL_MODE=legacy` during the reviewed migration. A SAP-default user can call authenticated `POST /api/registerIdentity` to capture their own binding. It returns opaque ownerId/principalId values, grants no roles and refuses erased automatic registration. Native BTP role collections must be assigned only to approved SAP-default SAP IDs; do not grant alternative providers author/admin collections.
4. An existing SAP-default administrator with the native Admin scope can inspect `/admin/VerifiedPrincipals` and use `POST /admin/grantPrincipalRole` with the binding UUID, exact role, review reason and future expiry within 365 days. Capture and explicitly approve all required Admin/SuperAdmin/ContentAuthor/Tutorial.Author/KnowledgeGraph.Admin/PreRelease assignments. Observed scopes and same-email records are not approval evidence. Bootstrap at least two approved SAP-default administrators before enabling enforcement. Revocation uses `POST /admin/revokePrincipalRole` and applies on the next authorization check.
5. Validate the separate MCP/SAGE artifacts and the supported SAP-default headless login/client flow before setting `capture` or `strict` across the fleet. Both modes enforce native-scope/current-grant intersection; capture does not preserve unapproved privileges. The current IAS public-client broker and external SAGE extension configuration are remaining dependencies; changing discovery alone does not produce SAP-default XSUAA tokens. Keep this activation gated until those integrations have dedicated tests and DEV token/audience checks.
6. Reissue credentials using verified logins. Unbound legacy PATs are rejected under enforcement, and must never be bound automatically using email or an owner ID. Exercise own-token success, foreign-environment rejection, same-email provider isolation, alternative privileged denial, revocation/expiry and erasure while the original token/cache remains valid.

### Erasure and fresh registration

Use Admin-protected `POST /admin/anonymizeOwner` with ownerId and optional dsrRequestNumber for every provider. Existing SAP-ID actions remain available. Erasure scrubs profile/legacy UUID, deletes credentials and authority, cancels pending merges and retains the minimal HMAC decision outside owner compositions. Any failure rolls back the decision, authority removal and profile changes together.

The project owner's selected disposition is explicit fresh registration. Existing tokens are denied. After a fresh login, `POST /api/registerFreshIdentity` with `{ "acknowledgeNewAccount": true }` creates a new owner and binding. It restores no grants or historical records. Subsequent access still rejects tokens issued before erasure; the marker is retained after registration. A new privileged account needs a new explicit approval.

Do not roll an activated environment back to legacy identity/credential authorization after erasure or grant revocation. Use a reviewed forward repair or suspend affected login surfaces; reverting enforcement can reinstate native-only authority. Existing historical anonymizations need a separately reviewed reconciliation because identifiers erased before this registry cannot be reconstructed safely.

## Main DEV deployment assurance 2026-12-04

PRs #3260, #3262 and #3263 merged to DEV. Deploy-watcher run **tutorials-ims-dev-20261204-143428** successfully deployed main MTA **1.46.0** from fresh merged DEV revision **c19dc6b775ebf3ad566cc31d8720df4edac52712**. The target was **tutorial-system/dev**, API **api.cf.eu10-005.hana.ondemand.com**; CF operation **20aa6994-f01e-11f1-9b70-eeee0a971862** completed. Both database deployer tasks, main/QA backends and the DEV approuter completed deployment.

| Verification | Result |
| --- | --- |
| Unit CI | 14,289 tests passed; 23 skipped and 2 todo. |
| Post-deploy smoke | 343 passed; 72 skipped and 1 todo. |
| Served assets | All 39 referenced CSS and island JavaScript assets served. |
| Principal registry | Anonymous GET /admin/VerifiedPrincipals returned 401. |
| Private navigation | Anonymous GET /content/tutorials-prerelease/_nav returned 401 with Cache-Control: no-store, private. |
| Backend revision and database | Version 1.46.0, gitSha c19dc6b7; HANA connected. |
| Final configuration | Chat and branching enabled; principal mode unset, defaulting to legacy; CF target remained DEV. |

The DEV fingerprint keyring was installed and read-back verified in Credential Store namespace tutorials, with one valid key version. Future deployments must preserve it and every version referenced by an erasure decision; do not recreate or overwrite the ring as a deployment step. No key values or tokens are included in this record.

This is a staged foundation deployment. No application-grant migration, PAT reissue or enforcement activation was performed. Bootstrap at least two explicitly approved SAP-default administrators, validate the SAP-default headless broker/client flow and separate MCP/SAGE deployments, then perform the authenticated grant/revocation/expiry/provider-isolation/erasure checks described above. Both capture and strict enforce current approvals; capture is not a way to preserve unapproved privileges. Skipped smoke cases were not verified by this run.

QA generation reported 26 missing-source HTTP 404s and one duplicate frontmatter key. Those upstream content issues still need owner fixes. This code deployment did not publish tutorial HTML to HANA. Shared IAS and production configuration were not changed.

DEV deployments may proceed while full unit CI is still running, as authorized by the project owner. Keep scoped verification, fresh-source/target/archive guards and post-deploy smoke; review the eventual CI result and resolve failures before promotion.

## Remaining remediation waves

This batch establishes urgent application boundaries. It does not close the full architectural review. Continue with accountable owners and independent review for:

- Complete identity erasure/export and historical DSR reconciliation; credential/grant invalidation and recovery dispositions.
- Verified-identity quotas and distributed abuse controls; transport/DNS/egress hardening; separate secret-administration roles.
- Effective CF/HANA/credential/Redis principal inventory, then narrower bindings, database views/principals, preview/agent isolation and separate browser origins. Shared Redis in this batch remains a known broad-authority dependency.
- Delivery/provenance controls preserving automatic publication after reviewed merges; artifact-specific dependency/SBOM triage.
- Fleet revocation/signing-key lifecycle, durable security audit delivery, model-facing result minimization/retention and verified cross-provider linking. The removal of implicit SQL previews does not establish a complete model-facing data allowlist for every analytics tool.
- Approved deployed assurance, independent penetration testing, and measured restore/revocation exercises.

Track each package as planned → implementation verified → DEV verified → PROD verified. Deployed findings close only after negative/positive checks and required cache/data remediation have evidence.

### Artifact dependency follow-up 2026-12-05

The full lockfile review found critical build/test and QA installer findings
outside the main backend production dependency graph. The follow-up adds tar
8.0.2-or-later floors to the root/admin build tools and QA/SAGE installers,
proxy-addr 2.0.8-or-later to admin and preview dependencies, and patched
cross-spawn floors to the independent frontend build contexts. Explore and
Channel Atlas use the already reviewed Happy DOM 20.14.3 test environment.

QA and SAGE use the maintained `hugo-extended` 0.171.0 installer, with MTA
`HUGO_OVERRIDE_VERSION=0.147.8`, checksum verification enabled and downloads
enabled. The native Hugo version remains 0.147.8 Extended. Both renderers
select its native `bin/hugo` executable before the legacy `vendor/hugo` path,
so Cloud Foundry preview children do not need Node on PATH.

Validate independent source lockfiles and the actual generated QA/MCP/SAGE
runtime manifests. The latter remove private workspace dependencies only
after their shared bundles are present, matching MTA packaging. Check native
Hugo installation/checksums, rendering without Node on PATH, frontend tests
and builds, every admin preload, and production Node/HANA compilation.
Bundled dependencies inside SAP tooling cannot be replaced by top-level npm
overrides; inspect installed versions as well as advisory reports. Remaining
noncritical findings and environment isolation still need their own review.

Local verification passed 117 scoped frontend/preview tests, four real native
Hugo version/rendering checks with Node absent from PATH, and three tar
round-trip/traversal checks. Explore, Channel Atlas, every admin preload and
production Node/HANA compilation passed. After incorporating the worker/spawn
floors, all 12 tracked lockfile audits and the separate QA/SAGE/MCP runtime
audits reported zero critical findings. This is source/build evidence; repeat
the relevant deployed preview and login checks after merge and deployment.

## SAP-default enrollment and headless broker preparation 2026-12-04

The approved cleanup removed 13 direct privileged assignments from the duplicate alternative-provider identity: three DEV tutorial collections, three PROD tutorial collections and seven shared BTP administration collections. Before/after checks preserved all SAP-default and excluded alternative-provider memberships, including PreRelease. Fresh main-DEV browser checks returned 200 for SAP-default admin/author APIs, 403 for those APIs under GitHub and 200 for GitHub's authenticated-user endpoint. An expired GitHub transaction succeeded on fresh retry. No IAS configuration was changed. Personal assignment details remain in private evidence.

One administrator registered through authenticated POST /api/registerIdentity; its backend binding verified SAP-default and the expected SAP ID. Explicit Admin, SuperAdmin, Tutorial.Author and KnowledgeGraph.Admin grants were saved and read-back checked with 90-day review expiries. A second administrator is selected and must register through their own SAP-default login. Enforcement remains legacy. Native scopes and enrollment do not automatically approve application grants.

The new source adds /account/identity-registration for explicit SAP-default self-enrollment and pins privileged AppRouter entries to sap.default with dynamic provider selection disabled. End-user login remains provider-selectable; PreRelease retains its separate policy. Pinning avoids the chooser on fresh author/admin entry but does not change an existing session's provider or replace backend authorization.

The staged /sap-oauth broker uses AppRouter's existing protected login/session, SDK-validates its XSUAA token, and confidentially exchanges it for an independently validated narrower JWT-bearer token. Only verified SAP-default SAP IDs qualify. Source/exchanged identity, issuer, zone, expiry and signed scope subsets must agree. The browser JWT and confidential credentials are never returned to native clients.

SAP_DEFAULT_OAUTH_CLIENTS defines approved IDs and exact callback/resource/scope policies. Port-zero templates permit variable ports only on their exact registered loopback host/path. Authorization requires S256; consent checks exact Origin and an HttpOnly, Secure, host-only browser binding. Encrypted five-minute consent/login/code values use separate hashed Redis issued-marker namespaces and atomic consumption. Fixed-cardinality Redis rate buckets bound authorization to 120 and consent/redemption to 240 requests per minute for the DEV broker. Replay, client/redirect/resource/verifier mismatches, configuration errors and store failures fail closed. Bodies are bounded; responses use no-store/no-referrer. The existing consent encryption secret is reused with domain-separated key derivation; its rotation invalidates pending flows.

DEV preparation defines public IDs tutorials-mcp-dev and tutorials-sage-dev. The broker is disabled by default and SAP_DEFAULT_OAUTH_ENABLED remains false in deploy/dev.mtaext. Broker discovery advertises only authorization_code/S256, with no dynamic registration or refresh support. Clients use their approved static ID and repeat interactive SAP-default login after token expiry. Root MCP discovery retains its existing IAS/consent/DCR configuration when only the SAGE broker is enabled. Switching MCP discovery requires SAP_DEFAULT_MCP_OAUTH_ENABLED=true as well as broker activation, with exactly one client matching the configured /mcp-auth resource. Both DEV and PROD descriptors default that separate flag to false; see the [activation checks](mta-deployment.md#sap-default-broker-activation-and-mcp-discovery). The older IAS /mcp-oauth proxy remains available during staging; its remaining registration/replay hardening is not closed by this broker. Shared IAS is unchanged. Resource binding protects the transaction/code; the returned JWT still uses the shared main XSUAA audience. It is not independently audience-isolated to main, MCP and SAGE.

Read-only DEV binding inventory found SAGE had no Credential Store binding. Its staged MTA 1.0.1 now requires an explicitly selected existing store with default permissions empty and only read permission in tutorials-principals, following SAP's [binding authorization contract](https://help.sap.com/docs/credential-store/sap-credential-store/authorization-of-bindings). CREDSTORE_NAMESPACE selects that namespace for SAGE; main/MCP retain tutorials. The existing DEV fingerprint keyring was copied into tutorials-principals and read-back verified equal in memory, with one valid version; the original tutorials keyring was verified unchanged. Values were not printed or retained in files. Future provisioning must refuse an inconsistent existing mirror. Rotation must synchronize and verify both copies, preserving every referenced retired version, before changing active authorization or retiring versions. The base SAGE store target is intentionally unset; DEV selects its existing store and PROD needs a separately reviewed target. Verify real denied writes and denied reads of other namespaces after deployment, plus binding validity and renewal. No live SAGE binding was created yet.

Remaining rollout steps:

1. Merge/deploy fresh DEV through deploy-watcher, including registration assets and the explicit SDK dependency. Main, MCP and SAGE are separate MTAs.
2. Have the second administrator use /account/identity-registration with their own SAP-default login. Verify the captured binding and explicitly approve roles with reason/expiry. Complete reviewed author/PreRelease grant coverage before enforcement.
3. Verify real DEV JWT-bearer scope reduction, identities and audiences against all three backends. Enable only the DEV broker after policy/key/Redis readiness checks; exercise consent, PKCE, replay, expiry and outage recovery. Source tests alone do not authorize fleet activation.
4. Configure DEV MCP with tutorials-mcp-dev and SAGE with tutorials-sage-dev and /sap-oauth/authorize/token. SAGE consumes XSUAA access_token and retains state/PKCE checks against its DEV backend. Its exact callback is vscode://sap-tutorials.sage-tutorial-extension/oauth/callback; other callbacks need explicit registration.
5. Finish verified-login PAT reissue, current-grant/revocation/erasure checks and other integrations before capture/strict. Preserve the installed fingerprint keyring. No production deployment, content publication or environment/data migration is implied.

Source verification passed 165 scoped tests across ten broker/store/discovery/routing/provider/namespace and existing credential files. Shared bundles and external declarations, route/MTA consistency, public endpoints, CSRF clients, documentation sidebar and known-secret/staged Gitleaks guards passed. The registration page has a committed read-only post-deploy browser specification. Actual broker SDK/scope/audience/Redis assurance, restricted binding behavior and the page's deployed browser result remain pending.

## DEV SAGE schema and handler verification 2026-12-05

The named XSUAA fallback is deployed to DEV SAGE/MCP. SAGE has the restricted
principal-keyring binding and `PROVIDER_PRINCIPAL_MODE=capture`. The shared
HANA deployer now creates both `AuthorSageService` views, following PR #3269
at DEV revision `0bad0ad0`. The database task succeeded and HDI logs confirm
both view deployments. Watcher run
`tutorials-granite-shared-hdi-dev-20261205-031034` recorded a failed verdict
because its subsequent health request hit a network error; independent checks
then returned 200 for main, SAGE and MCP. No database redeployment was needed.

The controlled SAP-default flow passed callback/state/issuer validation,
S256/resource mismatch denial, token issuance, sequential replay denial,
identity/scope narrowing, admin denial and SAGE/MCP positive reads. The
openid-only MCP token unexpectedly received 200 from SAGE's tag read. The
deployed archive contains the author guard, but its model's `@source` points
to `srv-sage/` while the handler is packaged under `srv/`. CAP's sibling
discovery silently substitutes generic handlers, omitting the author and
ownership checks. Positive reads alone did not establish isolation.

The DEV broker's three settings were restored and its authorize endpoint
returned 404. The isolated DEV SAGE app was stopped to close this exposed
surface. The follow-up explicitly binds `AuthorSageService`'s implementation
in the JavaScript bootstrap and exercises isolated startup with a missing
sibling source path. PR #3270 merged at DEV revision `f3458b75`; watcher run
`tutorials-granite-sage-handler-dev-20261205-040626` successfully deployed
SAGE 1.0.2 in 256 seconds. The archive guard verified the explicit bootstrap,
author/ownership handlers, isolated model and restricted binding before the
live write. SAGE is running again. The renewed binding read the mirrored
keyring, denied the original namespace and a synthetic write with 403, and
left both original and mirrored keyrings unchanged.

Fresh SAGE and MCP flows passed sequential and concurrent redemption checks.
Each concurrent pair returned exactly one token and one replay denial. Both
flows preserved SAP-default identity and exact narrowed JWT scopes, rejected
wrong S256 verifiers and resources, and denied main admin access. The SAGE
token passed both author reads and the read-only slug action. Returned owned
rows matched the independently verified caller and strict author priority;
a foreign-owner filter returned no rows. The MCP-only token received 403 on
both reads, all three author actions and preview. An invalid preview body
under the SAGE token returned 400 after authorization; full rendering was not
part of this check. Both tokens initialized authenticated MCP successfully.

Both clients rejected their expired codes with `400 invalid_grant` after the
real five-minute lifetime. The controlled run recorded 74 passing protocol
and access checks across both clients. The original broker/debug/logging
settings were restored; the broker authorize endpoint returned 404 and main,
SAGE and MCP health checks returned 200. No test tokens, cookies or codes
were retained in evidence files.

Replica/Redis recovery, full client integration and persistent broker
activation remain separate assurance steps. A read-only DEV registry
check found no verified binding for the selected second administrator. They
must register through their own SAP-default login before their binding and
grants can be approved. Reviewed grant coverage, PAT reissue, dependency
remediation and production promotion remain
open. Production and shared IAS configuration were not changed.

## Production readiness and weekend promotion 2026-12-05

The weekend is the deployment target. Continue the remaining security work;
defer the selected second administrator's enrollment until they are available.
Application-grant enforcement stays `legacy` in all three production overlays
until two approved SAP-default administrators and reviewed author/PAT migration
are complete. Shipping the foundation does not activate capture or strict.

SAGE author reads, actions and preview now require SAP-default SAP IDs and the
native `Tutorial.Author` scope independently of registry mode. Capture/strict
also retain current-grant enforcement. The local exception requires explicit
CAP `mocked` authentication and never applies with `NODE_ENV=production`.
An IAS token or an openid-only MCP token cannot enter the author surface.
Existing IAS-only SAGE clients therefore need the verified SAP-default client
profile before this gate can be promoted without disrupting author access.

Read-only production inventory identified `xsuaa-imsprod` with xsappname
`tutorials-prod!t676072`, `tutorials-credstore` on main/MCP, no SAGE Credential
Store binding, and no principal keyring or `tutorials-principals` mirror. The
broker encryption secret is present. These are observations, not provisioning
or deployment evidence. The production overlays select that existing XSUAA
service explicitly; DEV retains its default `tutorials-xsuaa` selection.
SAGE selects the production store with read-only access to the principal
namespace. The production broker remains disabled while its static MCP/SAGE
policies and production resources are staged. Shared IAS remains unchanged.

### Promotion sequence

1. Merge the readiness PR, deploy fresh DEV artifacts through deploy-watcher,
   and repeat server author-policy checks and alternative/MCP author denial.
   Complete cross-replica atomic redemption, controlled per-replica Redis
   failure/recovery checks. SAGE client acceptance uses its normal PROD setup
   during the coordinated production deployment window. Do not take down
   the shared Redis service for fault testing. DEV may deploy before the full
   Unit Suite finishes; resolve eventual CI failures before promotion.
2. Review an exact production promotion diff and commit list. DEV and main
   currently differ beyond Granite; inventory those changes explicitly before
   selecting the release. A full DEV promotion is not implied by this runbook.
   Prepare a clean independent primary clone on main, preserving existing
   workstation edits. Use merged source and the normal deployment guards.
3. Provision a separately generated random production fingerprint keyring in
   the production store and a matching restricted-namespace mirror. Refuse
   inconsistent existing values, preserve any installed versions, compare in
   memory, and retain no values in logs or evidence. Verify the restricted
   SAGE binding can read the mirror and cannot write or read other namespaces.
4. Record application health, MTA operations, current routes/configuration and
   prior deployable archives; prepare app/config rollback before any write.
   Keep grant enforcement staged and the broker disabled initially. Confirm
   production Redis binding/readiness: the hardened code store depends on it,
   and the main MTA supplies the AppRouter binding absent from the inventory.
5. Contain the old SAGE application during the shared HANA deployment. Adding
   its views while old generic handlers are running can expose author reads.
   Within the planned SAGE maintenance window, stop that app, deploy the main
   MTA fully (including admin assets, Redis binding and additive HANA views),
   then MCP and the hardened SAGE archive through deploy-watcher. Verify the
   explicit SAGE bootstrap, author-policy module and shared bundles in the
   archive. Do not reopen the old generic-handler app against the new views.
6. With production-native clients verified and available, activate only the
   production SAP-default broker, check discovery and exact client/scope/
   callback policies, and verify fresh SAP-default author reads, owned-row
   isolation, admin denial for MCP, alternative-identity author denial, replay
   and expiry. Existing IAS-only SAGE clients are incompatible with the new
   author gate; client rollout and service reopening must be coordinated.
7. Check public tutorials, main admin/author UI, MCP and SAGE, then monitor
   authentication failures, app health and deployment diagnostics. Publish
   content only through the canonical GitHub workflow when the reviewed
   release requires it; code deployment alone does not publish HANA content.

Rollback must preserve the production keyring and identities. Disable the
new broker and restore reviewed app/config artifacts as needed, but do not
restore generic SAGE handlers against deployed author views. If SAGE cannot
be verified, keep that surface contained while restoring other services.
Grant migration, PAT reissue/revocation/erasure checks and the broader database,
Redis and integration isolation work remain open independently of this
weekend's foundation release.

### Assembled production promotion checks

Production foundation PR #3274 is merged on main at `c7fb9dca`, including
27 merged Granite PRs and confidential-client compatibility from DEV PR #3273.
The separate dependency promotion applies reviewed DEV PRs #3275 and #3276
onto that production foundation. DEV verification uses merged revision
`d581a43c`; the dependency promotion remains gated on its fresh deployment.
The naming-only test edit bundled into one Granite PR is omitted because the
naming feature is outside this release; the remaining security changes apply
without conflicts. Production security JSON matches the verified DEV descriptor
semantically, with line endings normalized for the diff guard.

Local preparation completed root install/setup and explicit shared/parser
bundles. Scoped readiness, principal/PAT/privacy/SQL and media checks passed
on this assembled source; production CDS/HANA compilation, bundle dependency
and documentation checks passed. These checks do not establish live production
GitHub compatibility or native-client/fleet recovery.

Fresh authenticated shared-IAS inspection reconfirmed that GitHub PKCE is
disabled. The compatibility policy below retains that one confidential
client's current protocol with client-secret authentication and single-use
codes. Modern/public clients still require S256. Shared IAS remains unchanged;
live end-user login and native-client/fleet checks remain release gates.

The combined main-based dependency promotion passed 317 tests in 42 selected
files, 15 worker/process/MCP compatibility checks, four real native Hugo
version/render checks, Explore/Atlas builds, production Node/HANA compilation,
bundle dependency and documentation guards, staged secret scanning and diff
checks. All 12 tracked lockfiles reported zero critical advisories. Independent
audits of generated main/QA/SAGE/MCP runtime manifests also reported zero
critical advisories; noncritical totals were 45, 9, 7 and 11 respectively.
Generated runtime manifests include dependencies absent from the smaller
source-only sibling graphs, so retain both contexts when assessing findings.

Current production droplets for main, AppRouter, MCP and SAGE were downloaded
read-only and matched their Cloud Foundry SHA-256 checksums. This establishes
application rollback evidence, not HANA or service-configuration rollback.
Never reopen the old generic SAGE handlers against the new author views.
SAP-default SAGE client PRs #62 and #63 are merged; #63 removes an older
diagnostic that printed bearer tokens and patches the client's critical
cross-spawn dependency. The rebuilt 2.0.8 client passes 49 scoped tests,
TypeScript/webpack, VSIX and secret checks, with zero critical audit findings.
Its release remains a draft until native-editor acceptance and coordinated
production rollout are complete.

Fresh full DEV deployment of d581a43c passed 343 smoke checks, admin/QA
archive guards and six health/access checks. The separate SAGE 1.0.2 deployment
also passed its source/policy/binding archive guards and health check. Both
deployed QA and SAGE run Hugo 0.147.8 Extended on Linux with Node absent from
PATH. Fresh SAP-ID login returned JSON admin/author data; fresh GitHub login
had neither role and received 403 on both privileged APIs. The public
identityProvider label is not a verified provenance contract.

DEV replica routing was proved by successful selectors 0/1 and rejection of
invalid selector 99. With authorization/code issuance pinned to instance 0,
redemption on 1 and races between both instances passed for SAGE and MCP.
The current run records 68 passing protocol/access checks, including two
positive native-Hugo previews, owner isolation, narrowed scopes, wrong-PKCE
and wrong-resource denial, replay denial and MCP-only author denial. Real
expiry and controlled instance/Redis connection recovery remain separate
checks. Temporary DEV broker/logging/replica/autoscaling settings must be
restored before concluding verification. Production keyring provisioning,
native-editor acceptance and coordinated rollout remain release gates.
Production and shared IAS configuration remain unchanged.

Fresh local builds need a populated tutorial cache and the canonical workflow's
`SNIPPETS_ENABLED_REPOS=meta-tutorials` setting. The upstream snippet
`meta-tutorials/_snippets/btp-trial-setup.md` exists; a missing environment gate
can otherwise make its content-reuse example fail composition. Fetch cache
inputs normally before regeneration. Do not weaken directive validation or
edit generated tutorial Markdown to work around that failure.
### Existing shared IAS confidential-client compatibility

Read-only authenticated inspection on 2026-12-05 reconfirmed that the shared
GitHub provider in `atxgsg7zi` uses `ias-github-oidc-prod`, client secret in body,
and PKCE disabled. No IAS settings were changed. Promoting an unconditional
S256 gate would break that end-user login.

`GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT` defaults to unset and can name only
the existing configured confidential IAS client. The production overlay names
`ias-github-oidc-prod`; DEV has no omission policy. Authorization still pins the
exact client and callback and requires configured private credentials. The
sealed authorization/code context records whether both PKCE fields were absent.
Redemption requires that recorded policy, the still-configured client, exact
client-secret authentication and callback, then atomic issued-code consumption.
Removing the policy rejects pending omission codes. Partial/empty/plain PKCE
requests are rejected; any supplied S256 challenge still requires its verifier.

This preserves the existing confidential protocol while deploying callback,
client, context and replay hardening. PKCE defense for that one shared client
remains staged until a separately reviewed provider change or migration is
authorized. The SAP-default public/native broker always requires S256 and is
unaffected by this policy. Alternative identities retain end-user access only;
SAP-default/native-author checks still protect author and administration APIs.
Verify a fresh production GitHub login after deployment, including replay
denial and SAP-default privileged access, before closing the release gate.

### Critical dependency floors

The generated backend audit identified two critical transitive dependencies:
`piscina` from `@cap-js/ord`, and `cross-spawn` from the MCP SDK and build tools.
The root overrides now require `piscina` 5.3.2 or later within major 5 and
`cross-spawn` 7.1.1 or later within major 7. The lockfile resolves 5.4.0 and
7.1.2 respectively; both support the project's Node 22 runtime. Existing CAP
and plugin versions are preserved.

The Piscina advisories concern inherited worker options and prototype
pollution. The cross-spawn advisories concern Windows command/argument
injection, which also matters to workstation and build tooling. Keep these
exposure paths distinct when reviewing the remaining dependency advisories.

Validate both the root and generated backend lockfiles, worker execution with
inherited options, Windows argument handling, MCP stdio negotiation and shared
bundle loading. Zero critical advisories for this change does not close the
remaining high/moderate advisories or establish a complete dependency audit
for every frontend and separately deployed MTA.

The 2026-12-05 validation passed 30 scoped bundle/authentication tests, 15
worker/argument/MCP-stdio checks, and production Node/HANA compilation. Root
and generated-backend audits each reported zero critical advisories and 45
remaining advisories (31 high, 12 moderate, two low). Optional ORD generation
still fails on `A2aService` OpenAPI metadata with both baseline Piscina 5.1.4
and patched 5.4.0; this pre-existing generator gap remains open.

### GraphQL registry privacy boundary

Release artifact inspection found that the GraphQL plugin followed the new
Users-to-VerifiedPrincipals composition, including role-grant approval notes
and approver identifiers. A local synthetic fixture reproduced the traversal
with Tutorial.API authority and no Admin role; this is not a production probe.
The plugin does not honor @cds.api.ignore, so that annotation is insufficient.

Both supported GraphQL mounts now build their schema from a separate model
that removes registry entities, projected aliases, their navigation and foreign
keys, and the new anonymizedAt marker. Output, filter and ordering types all use
that same model. Requests still dispatch through the original CAP service,
preserving its authorization and custom handlers. The default internal
/graphql/_plugin adapter is blocked before it mounts; it must not provide
an alternate route to the unfiltered model. The emitted public SDL applies the
same boundary. Dedicated AdminService registry access and database models stay
intact.

Before production readiness, merge and verify this fix in DEV, promote it to
main and rebuild the exact final release artifacts. Verify normal GraphQL reads,
private-field rejection and internal-mount denial after the DEV deployment.
No production deployment, shared IAS change or principal activation is implied.
