---
title: Granite security remediation
description: First implementation batch, release boundaries, and deployed closure checks.
---

# Granite security remediation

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
| `/github-oidc/*` | Exact IAS redirect/client binding, valid S256 PKCE, bounded token body, purpose-bound sealed context, issued-code hash and atomic single-use consumption. Missing configuration/store rejects login. | AppRouter shim/code-store, direct `ioredis` dependency, MTA Redis binding, env descriptors | AppRouter + existing Redis |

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

## Remaining remediation waves

This batch establishes urgent application boundaries. It does not close the full architectural review. Continue with accountable owners and independent review for:

- Complete identity erasure/export and historical DSR reconciliation; credential/grant invalidation and recovery dispositions.
- Verified-identity quotas and distributed abuse controls; transport/DNS/egress hardening; separate secret-administration roles.
- Effective CF/HANA/credential/Redis principal inventory, then narrower bindings, database views/principals, preview/agent isolation and separate browser origins. Shared Redis in this batch remains a known broad-authority dependency.
- Delivery/provenance controls preserving automatic publication after reviewed merges; artifact-specific dependency/SBOM triage.
- Fleet revocation/signing-key lifecycle, durable security audit delivery, model-facing result minimization/retention and verified cross-provider linking. The removal of implicit SQL previews does not establish a complete model-facing data allowlist for every analytics tool.
- Approved deployed assurance, independent penetration testing, and measured restore/revocation exercises.

Track each package as planned → implementation verified → DEV verified → PROD verified. Deployed findings close only after negative/positive checks and required cache/data remediation have evidence.
