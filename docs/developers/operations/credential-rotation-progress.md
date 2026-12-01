# Credential rotation — progress and remaining work

**Updated: December 1, 2026. Status: coordinated rotation shelved.**
Keep the merged inventory, 21/30-day monitoring, safeguards and authorized manual
store-only updates. Do not enable coordinated rotation or deploy the unfinished
worker. This is a scope closeout, not completed live rotation acceptance.

The closeout branch starts from fresh `origin/DEV` at `7eddc73f4`. The manual-update
fix [#3219](https://github.com/sap-tutorials/tutorials-ims/pull/3219) is merged at
`d766f9c6d`. The last verified DEV application deployment remains #3216,
`a4a929a64`, version 1.45.0; merged and deployed are different states.

## Retained baseline and parked work

- **Retained:** merged application code and private helper contracts; inventory,
  age alerts, masked manual value entry, read-back, local cache invalidation and
  audit. A manual save does not certify propagation or reset verified rotation age.
- **Parked:** all new Admin Start/Monitor controls, target/job models, worker API,
  worker authorization scopes, native key preparation, host packaging/deployment
  descriptors and associated boundary/lease changes. Preserved on
  `archive/credential-service-key-worker-wip-20261201` at
  [preservation commit `f36c1fea4`](https://github.com/sap-tutorials/tutorials-ims/commit/f36c1fea42df905a9b03218122a4ed061cb67a13);
  not part of the closeout PR. The snapshot is unfinished work, not a release.
- **No live enablement:** this phase provisioned no worker resources, created or
  retired no keys and changed no active CI secret. Existing credentials stay intact.
- **No blanket rollback:** keeping the merged code does not require running a
  coordinator. The unfinished worker intentionally cannot execute and must not be
  deployed as a dormant process.

## Platform rotation and remaining operator responsibility

SAP documents blue-green as a way to obtain new binding-scoped credentials,
including [Credential Store access credentials](https://github.com/SAP-docs/btp-credential-store/blob/main/docs/security/rotation-of-service-binding-credentials-c5ce03a.md).
This does **not** rotate values inside Credential Store. XSUAA
[binding secrets](https://github.com/SAP-docs/btp-cloud-platform/blob/main/docs/50-administration-and-ops/rotate-binding-secrets-618441b.md)
are renewed by replacement bindings; legacy instance secrets are not. Other
services' underlying credential behavior is broker-specific.

Named [service keys require separately configured renewal](https://github.com/SAP-docs/btp-cloud-platform/blob/main/docs/30-development/service-keys-32297f1.md);
blue-green alone does not update their external copies, GitHub PATs, SMTP passwords
or signing keys. Those exceptions retain owner-managed rotation procedures and
age alerts. Never equate a deployment timestamp with their verified rotation age.

The local deploy script defaults to in-place; the CI path uses blue-green.
Confirm the actual path, binding credential type, successful promotion, old-binding
cleanup and renewal intervals before treating a credential as covered by the
30-day policy (preferred target: 21 days). No new unattended rotation is enabled.

**Operational rotation remains blocked.** This page separates code implementation,
deployment and live acceptance. Merging a PR or passing unit tests is not approval
to rotate credentials, provision fixtures or deploy to production.

## Historical implementation checklist (not a completion claim)

The formal OpenSpec list has **14 complete tasks and 14 open tasks**. Several open
tasks combine multiple components with integration obligations. We deliberately
left those parent tasks unchecked while merging their completed components.
The count is a task checklist, **not an effort percentage or live-readiness score**.

| Section | Complete / total | What remains |
|---|---:|---|
| 1. Operational safeguards | 4 / 4 | Preserve these gates during runner integration. |
| 2. Manifest and readiness | 2 / 3 | Authenticated, owner-reviewed complete consumer/source/live correlation. |
| 3. Coordinator and recovery | 5 / 6 | Distributed ownership/admission and authenticated approval renewal. |
| 4. Store/consumer/provider adapters | 1 / 5 | Integration around completed GitHub/HANA components; runtime and provider adapters. |
| 5. Documentation and regression | 2 / 4 | Worked examples complete; final executable runbooks/integration regression remain. |
| 6. Isolated DEV acceptance/enablement | 0 / 6 | Complete scope/identity approval, deployment, fixtures, failure/rollback/retirement acceptance. |
| **Total** | **14 / 28** | **No coordinated scope is enabled for live use.** |

## Component-level delivery — the work hidden by the parent-task count

| Component | Implemented/tested | Evidence | Remaining dependency |
|---|---|---|---|
| Inventory and 21/30-day monitoring | Done | [#3179](https://github.com/sap-tutorials/tutorials-ims/pull/3179), inventory/policy tests | Complete owners/history/consumer mapping; unknown is not compliant. |
| CLI/Admin operation safeguards | Done; manual-save correction merged, not yet DEV deployed | [#3182](https://github.com/sap-tutorials/tutorials-ims/pull/3182), [#3219](https://github.com/sap-tutorials/tutorials-ims/pull/3219) | Manual saves remain store-only; automatic rotation/retirement stays gated, with no operational registration. |
| Manifest schema and readiness report | Done | #3182; strict schema/scope tests | Authenticated live observations and mapping, not hand-written approval JSON. |
| Content-publishing dependency discovery | Partial | [#3183](https://github.com/sap-tutorials/tutorials-ims/pull/3183) and read-only map | Shared DEV/PROD alias, QA fallback, local/external copies and owners unresolved. |
| Coordinator intent/receipt/recovery protocol | Done in documented fake-adapter scope | [#3185](https://github.com/sap-tutorials/tutorials-ims/pull/3185) | Live distributed admission, binding and provider/runtime integration. |
| Local resource/run locking | Done | #3185 | Local locks are not distributed leases. |
| Credential Store exact-version client/adapter | Done in mocked scope | [#3186](https://github.com/sap-tutorials/tutorials-ims/pull/3186) | Live binding admission and isolated acceptance. |
| Ephemeral OIDC proof receiver/prover | Done | [#3187](https://github.com/sap-tutorials/tutorials-ims/pull/3187) | Approved host/identity, private control and reviewed worker. |
| GitHub explicit writer and dispatch/proof bridge | Done | [#3188](https://github.com/sap-tutorials/tutorials-ims/pull/3188) | Distributed exclusive writer/admission; GitHub has no native CAS/fence. |
| GitHub workflow consumer/drain receipts and run journal | Done as internal contracts | [#3189](https://github.com/sap-tutorials/tutorials-ims/pull/3189) | Live journal/admission/worker integration and authority. |
| HANA target before-history and atomic metadata reconciliation | Done in SQLite-memory scope | [#3190](https://github.com/sap-tutorials/tutorials-ims/pull/3190) | HANA-native lock/precision acceptance and actual binding authority. |
| Whole-run durable checkpoint/status store | Done in SQLite-memory scope | [#3191](https://github.com/sap-tutorials/tutorials-ims/pull/3191) | Actual DB/read/write authority, monitoring consumption and HANA acceptance. |
| Atomic GitHub proof-journal database backend | Done in SQLite-memory scope | [#3192](https://github.com/sap-tutorials/tutorials-ims/pull/3192) | Actual DB/GitHub scope authority, distributed admission and HANA acceptance. |
| Signed frozen-scope execution approval renewal | Done in local key/memory tests | [#3195](https://github.com/sap-tutorials/tutorials-ims/pull/3195) | Approved issuer/operator/lease identity and live admission. |
| Central full-set resource ownership leases | Done in SQLite-memory scope | [#3196](https://github.com/sap-tutorials/tutorials-ims/pull/3196) | Actual central authority/admission, runner/fencing wiring and HANA/cluster acceptance. |
| Lease supervision and durable quiescence witness | Done in local/native-memory tests | [#3197](https://github.com/sap-tutorials/tutorials-ims/pull/3197) | Actual authority/pool wiring, external work/fencing and HANA/cluster acceptance. |
| Nonblocking GitHub stdin writer and child quiescence | Done in mocked process/heartbeat tests | [#3199](https://github.com/sap-tutorials/tutorials-ims/pull/3199) | Actual CLI/API/worker acceptance and distributed authority/wiring. |
| Runtime instance/cache/pool verification | Done as read-only local protocol | [#3200](https://github.com/sap-tutorials/tutorials-ims/pull/3200) | Actual discovery/routing/identity, resolver/pool wiring, continuity and acceptance. |
| Per-process cache switching and tracked pool/use drain | Done in local helper/tests | [#3201](https://github.com/sap-tutorials/tutorials-ims/pull/3201) | Actual source/admission/pool/signer wiring, remote fencing, live continuity and acceptance. |
| Worked multi-store/multi-instance and unsupported-copy operator examples | Done; documentation task 5.2 | [#3203](https://github.com/sap-tutorials/tutorials-ims/pull/3203) | No live approval/fixture/command capability implied. |
| AI Core prepared-key lifecycle/core integration | Done in local/mock tests | [#3204](https://github.com/sap-tutorials/tutorials-ims/pull/3204); [contract](credential-aicore-lifecycle.md) | Issuance/durable jobs/material recovery, authority/fencing and full-scope continuity/acceptance. |
| Explicit asynchronous AI Core CF transport/native mapping | Done in local/mock tests | [#3205](https://github.com/sap-tutorials/tutorials-ims/pull/3205); [native contract](credential-aicore-lifecycle.md#native-cf-transport) | Complete live visibility/authority, external fencing/transient recovery, issuance and acceptance. |
| Durable provider deletion journal + native/terminal/release integration | Done in SQLite-memory/mock tests | [#3206](https://github.com/sap-tutorials/tutorials-ims/pull/3206); [contract](credential-aicore-lifecycle.md#durable-provider-deletion-journal) | Live authority/HANA acceptance, unknown-job fencing/recovery and transient credential handoff. |
| Bounded native-source material retention | Done in local/mock tests | [#3207](https://github.com/sap-tutorials/tutorials-ims/pull/3207); [contract](credential-aicore-lifecycle.md#bounded-in-process-material-retention) | Approved custody host/authenticated cross-process handoff, lifetime/authority and restart acceptance; no process-loss recovery claimed. |
| Actual approuter resolver + image-healer credential-use observations | Done in wired code/local tests | [#3208](https://github.com/sap-tutorials/tutorials-ims/pull/3208); [contract](credential-runtime-verification.md#actual-approuter-observations) | No deployment, complete native identity/source/pool/all-consumer proofs or live acceptance. |
| Shared backend resolver + actual PAT/App rebuild-dispatch lifetime observations | Done in wired code/local tests | [#3210](https://github.com/sap-tutorials/tutorials-ims/pull/3210); [contract](credential-runtime-verification.md#actual-backend-resolver-and-dispatch-observations) | Bare callers, native source/identity/pools/multi-instance authority and deployment/acceptance remain open. |
| Actual App signing-key mint lifetime + observed token/source association | Done in wired code/local tests | [#3212](https://github.com/sap-tutorials/tutorials-ims/pull/3212); [contract](credential-runtime-verification.md#actual-signing-key-mint-lifetime) | Not attestation/key retirement or derived-token drain; other copies/callers/native authority/continuity/acceptance remain open. |
| Actual SMTP transport/source/send/retry lifetime observations | Done in wired code/local tests | [#3213](https://github.com/sap-tutorials/tutorials-ims/pull/3213); [contract](credential-runtime-verification.md#actual-smtp-transport-observations) | No transport close/cancel, socket/pool/delivery/native binding proof or live acceptance. |
| Actual resolver cache-only private proof access | Done in wired code/local tests | [#3214](https://github.com/sap-tutorials/tutorials-ims/pull/3214); [contract](credential-runtime-verification.md#actual-cache-only-access-for-private-probes) | No public endpoint, native response/identity/source/pool/other-holder authority or live acceptance. |
| Actual installation-token/SMTP cache-only private holder access | Done in wired code/local tests | [#3215](https://github.com/sap-tutorials/tutorials-ims/pull/3215); [contract](credential-runtime-verification.md#separate-cache-only-installation-token-and-smtp-holder-access) | No automatic mint/rebuild/authentication/send; mutable transport internals, sockets, derived-token continuity, native source/identity and acceptance remain unverified. |
| Integrated controlled-host apply/resume/rollback/retire execution | Implemented/tested; merged | [#3216](https://github.com/sap-tutorials/tutorials-ims/pull/3216) | Application changes deployed; privileged host/admission/source/receiver/custody, issuance and full acceptance remain blocked. |
| Full isolated DEV acceptance | Not started; approval-gated | No complete-scope fixture is approved | All adapters, complete mapping, identity/fixtures and operator approvals. |

“Done” in this table means the named component's documented coding/test scope is
implemented. It does not close a broader parent task or certify live operation.

## All 28 formal tasks

Statuses: **Complete** = checked in OpenSpec; **Partial** = implemented components,
unfinished integration; **Todo** = coding work remains; **Approval-gated** = live
work requires separate approval plus executable readiness. These labels do not
rewrite the formal task boundaries or manufacture acceptance evidence.

| Task | Status | Completed work / next step |
|---|---|---|
| 1.1 CLI safety tests | Complete | Real apply/retire blocked; isolated canaries/read-only plans preserved. |
| 1.2 CLI fail-closed gate | Complete | Historical checkpoint claims unchanged; no CI-only bypass. |
| 1.3 Admin authorization/safety tests | Complete | Manual store-only writes remain authorized; automated rotation/clearing stays gated. |
| 1.4 Admin operation guard | Complete | Manual writes verify read-back without a rotation stamp; gated actions do not mutate. |
| 2.1 Manifest schema | Complete | Strict metadata-only, duplicate/unknown/scope validation. |
| 2.2 Source/live correlation | Partial | Discovery/map implemented; owners, live scope and indirect/local/shared copies remain. |
| 2.3 Readiness reporting | Complete | Immutable public scope identity and secret-free blockers; no environment auto-expansion. |
| 3.1 Lifecycle predicates | Complete | Core intent/receipt, retirement/completion gates tested with fakes. |
| 3.2 Ownership/admission | Partial | Locks, renewal, native leases/supervision/quiescence and provider-journal release gates done in test scope; actual authority/wiring/external fencing and acceptance remain. |
| 3.3 Fault/restart protocol | Complete | Fake-adapter protocol faults covered; live adapter acceptance is separate. |
| 3.4 Partial propagation/rollback | Complete | Fake-world protocol preserves overlap and refuses conflicts; real continuity still required. |
| 3.5 Post-retirement forward recovery | Complete | Fake-world protocol preserves replacement after irreversible revocation. |
| 3.6 Error/checkpoint privacy | Complete | Strict metadata schema and sanitized adapter errors. |
| 4.1 Credential Store adapter | Complete | Verified exact-version API, explicit binding, mocked write/read-back/recovery. |
| 4.2 GitHub integration | Partial | Proof/consumer/drain/journal/DB and nonblocking writer components done; actual authority/live worker/API acceptance remain. |
| 4.3 HANA status/reconciliation | Partial | Target history and whole-run store done in memory tests; binding/admission/monitoring integration and HANA acceptance remain. |
| 4.4 Runtime verification | Partial; shelved | Proof/state helpers, actual resolver/cache-only access and consumer lifetimes done; remaining callers/pools/native authority/probe/continuity/fencing and acceptance remain. |
| 4.5 Provider integration | Partial | Lifecycle/native CF/journal and bounded material retention tested; issuance/unknown-job/cross-process material recovery, live authority/fencing and complete acceptance remain. |
| 5.1 Final runbooks | Partial | Component runbooks/progress documented; final executable command/recovery guide remains. |
| 5.2 Operator examples | Complete | Validated fictional multi-store/multi-instance and unsupported-copy planning/approval/verification/recovery examples; no credentials/live authorization. |
| 5.3 Final regression | Partial | Scoped tests run after each increment; final integrated adapter coverage remains. |
| 5.4 Static/privacy checks | Complete | Syntax/diff/secret checks; CDS lint attempted, unavailable tooling reported. |
| 6.1 Scope/runner/fixture approval | Approval-gated | Owner-reviewed full map and least-privilege identities/bindings/fixtures required. |
| 6.2 DEV deploy/promotion | Partial; approval-gated | Application code through #3216 deployed; manual-save correction #3219 merged but not yet deployed; coordinated acceptance and PROD promotion remain incomplete. |
| 6.3 Full propagation rehearsal | Approval-gated | All destinations/consumers/tracking/retirement prerequisites must be ready first. |
| 6.4 Failure/restart/rollback rehearsal | Approval-gated | Live isolated fixtures and reviewed fault/cleanup plan required. |
| 6.5 Retirement/final reconciliation | Approval-gated | Explicit retirement, old-key rejection, post-retirement checks and cleanup proof required. |
| 6.6 Unsupported-scope protection | Partial | Gates enforced; final acceptance/ownership/capability matrix and unresolved-provider documentation remain. |

The authoritative checkbox list is
[OpenSpec tasks](https://github.com/sap-tutorials/tutorials-ims/blob/DEV/openspec/changes/credential-coordinated-rotation/tasks.md).

## Deployment and acceptance — separate from merge status

| Stage | Last verified state |
|---|---|
| DEV code | Closeout baseline `7eddc73f4`; includes manual-save correction #3219 at `d766f9c6d`. |
| DEV application deployment | deploy-watcher `tutorials-ims-dev-20261201-083227`, version 1.45.0; deployed SHA `a4a929a64` verified, 343 smoke tests passed (72 skipped, 1 todo); chat enabled. |
| Coordinator/store/proof/tracking integration | Application changes deployed; controlled runner and live authority/acceptance remain unregistered. |
| Complete-scope DEV fixtures | Not provisioned or approved. |
| Live coordinated acceptance | Not performed. Unit mocks/SQLite memory tests are not this acceptance. |
| Coordinated CLI/Admin rotation enablement | Blocked. No accepted executable-scope registration exists. |
| PROD promotion/deployment | No promotion/deployment of these later adapters was performed. Requires tested DEV and separate approval. |

Historical AI CI cutover/canaries are useful evidence for their original limited
scope only. They do not certify the new complete-scope coordinator or HANA/runtime
integration and are not relabeled as “updated everywhere”.

## Closeout and DEV verification

1. Run scoped regressions for the retained Admin, policy, resolver/cache and
   consumer paths on the fresh DEV-based closeout branch. Passing local tests is
   not a live stability guarantee.
2. Review the closeout PR to `DEV`. It introduces no worker, schema, scope or
   runtime changes. Its secret-scan CI correction checks the full reachable
   history of the checked-out revision, not unrelated fetched branches. Leave
   the unfinished implementation on its parked branch.
3. After merge and separate deployment approval, deploy fresh `origin/DEV` via
   deploy-watcher using a full application/Admin build; verify smoke checks,
   inventory display, manual-save behavior, and normal credential consumers.
   Use only an approved isolated value for any write check, not an active secret.
4. Keep coordinated operations gated. Reopening requires a new bounded scope
   decision and live acceptance plan; this change's unfinished tasks remain open.

## Closeout verification — December 1, 2026

On the fresh DEV-based closeout branch, **345 tests passed across 21 scoped files**
with at most two workers. Coverage includes inventory/policy/age alerts, Admin
manual saves and table behavior, secret presence, approuter/backend resolution,
signing/SMTP/cache observations and the retained coordinator/lease contracts.
The documentation/OpenSpec consistency test also passed. No live secret writes or
hybrid database tests were run.

Fresh-worktree shared/parser bundles were generated before the successful run;
they are ignored build outputs, not closeout changes. In addition to status
documentation, the PR corrects CI secret-scan history selection and adds a
workflow regression test; it changes no application code. Local Node 26.5.0 produced package
engine warnings (the project pins Node 22.23.4); the existing 11 `served` listeners
warning remains unsuppressed. CI and approved DEV deployment checks remain
separate validation stages.

## Historical verification baseline and tooling limits

Before this increment: **923 tests passed, one skipped across 48 scoped files**;
26 tracking and 26 whole-run store tests passed. Private models compiled; no HDI deployment
or live HANA lock/transaction proof occurred.

The full-project CDS lookup still encounters the existing duplicate
`DeveloperService.get_my_tutorials` artifact. Scoped model inspection/compilation is
used after that failure. Scoped CDS lint was attempted but ESLint is absent; this
is not reported as a passing lint result. The existing combined CAP served-listener
warning is not suppressed. Secrets, credentials and credential-derived fingerprints
are excluded from new checkpoint/journal/history/progress artifacts.

Previous increment verification: **511 tests passed, one skipped across 23 scoped
files**, including 26 whole-run store tests and a progress-table consistency test.
The two private history/run models compile to HANA DDL; no live database deployment
or acceptance is implied. `test/unit/credential-progress.test.js` checks all 28 task
IDs, checkbox statuses, headline counts and sidebar registration against OpenSpec
so an updated task list cannot silently leave this table's formal counts stale.

Previous atomic-journal increment: **532 tests passed, one skipped across 24 scoped
files**, including 21 native journal-backend tests. Tests cover concurrent transforms,
logical journal restart, monotonic history, exact lost-reply read-back, intervening
updates, ownership loss, completion blocking and preserving irreversible facts.
All three private models compile to HANA DDL. No live authority, HANA acceptance,
workflow/fixture provisioning, deployment or operational enablement was performed.

Previous signed-renewal increment: **556 tests passed, one skipped across 25 scoped
files**, including 24 renewal tests. Tests cover signature/identity/time/permission
checks, copied-capability rejection, unchanged manifest identity, missing ownership/
mapping/retirement guards, mid-step expiry, and native/GitHub adapter integration.
Eight JavaScript syntax checks, OpenSpec and whitespace checks passed. No CDS model,
trust configuration, issuer/identity, live token, fixture or deployment was changed.
Scoped CDS lint was retried and remains unavailable without ESLint.

Previous central-lease increment: **578 tests passed, one skipped across 26 scoped
files**, including 22 resource-lease tests. Tests cover full-set contention, shared
environment targets, concurrent acquisition, expiry/heartbeat timing, quiescence,
new epochs, native renewal identity, rollback/read-back and core ownership guards.
All four private models compile to HANA DDL. No central authority, resources,
identity/fixtures, native HANA acceptance, operational registration or deployment
was performed. Scoped CDS lint remains unavailable without ESLint.

Previous supervision/quiescence increment: **595 tests passed, one skipped across
28 scoped files**, including 16 supervision/witness tests and one native separate-
service/pool integration test. Five JavaScript syntax checks, OpenSpec and whitespace
checks passed. An initial sentinel check and same-pool native integration failed;
both were corrected and rerun without weakening ownership checks. No model or live
authority/fixture/workflow/credential/deployment was changed. Blocking/sync
adapters and actual pool/fencing supervision remain live-admission blockers.

Previous async-writer increment: **608 tests passed, one skipped across 29 scoped
files**, including 13 child-process/privacy/heartbeat tests. The default coordinated
writer no longer blocks the event loop. Stdin flush/close, failures/timeouts, late
events, local non-quiescence and supervisor fencing are tested with fake processes
and HTTP; no live CLI write, encryption/API round-trip or worker acceptance occurred.
Syntax/OpenSpec/whitespace checks passed. No CDS model or deployment changed.

Previous runtime-verification increment: **628 tests passed, one skipped across 30
scoped files**, including 20 runtime proof/adapter tests. Generated local RSA/JWKS,
fake instance sets/materials and mocked transports cover stale peers, scale/restart/
cache/pool epochs, response authentication, expiry/replay and core cutover/pending
gates. No live probes/reload/instrumentation, signing identity, model or deployment
was changed. Three JS syntax checks, OpenSpec and whitespace checks passed.

Previous local-runtime-state increment: **643 tests passed, one skipped across 31
scoped files**, including 15 state/helper tests. Source/admission/authentication
failures preserve cached availability; old tracked uses/pools block drain; actual
cached signed proofs detect stale state. Three JS syntax checks, OpenSpec and
whitespace checks passed. No live resolver/pool/source/key/identity wiring, fixture,
credential, model or deployment was changed.

Previous operator-example increment: **652 tests passed, one skipped across 32
scoped files**, including nine schema/planning/unsupported-copy/command tests.
The documented direct Node readiness command was run read-only and returned the
expected blocked exit 2. Task 5.2 is complete as documentation; no live scope,
approval, credential, resource, binding, runtime or deployment is supplied. Formal
progress is now **14/28**, not an operational-readiness percentage.

Previous prepared AI Core lifecycle increment: **692 tests passed, one skipped
across 33 scoped files**, including 40 new provider/native-identity/material/
OAuth/API/retirement/rollback/uncertainty/core-integration tests. Fresh provider
proofs, exact UUID deletion/rejection, lost-reply/save recovery, adapter restart,
quiescence, admission loss and forward-recovery limits are tested with explicit
fake clients/materials and mocked HTTP only. A first fixture-hook return-value
error was corrected; the final regression passed without allowing external access.
No CAP/CDS model/API changes, dependency installation, native CF/HANA calls,
provisioning, credential operations, runtime wiring, acceptance or deployment
occurred. Task 4.5 is partial; formal progress stays **14/28** while this component
adds delivered work. CLI/Admin readiness remains blocked.

Previous native AI Core CF client increment: **742 tests passed, one skipped across
34 scoped files**, including 50 new transport/pagination/native identity/material/
job/uncertainty/quiescence/lifecycle/core tests. Exact managed-delete Location and
terminal job/external-work checks, response limits, missing visibility/authority,
late admission loss and same-run mocked recovery preserve fail-closed behavior.
The client has no default CLI/token/fetch, automatic retry/reset, durable provider-job
recovery or operational registration. Native contracts were checked against CF
v3 docs after the SAP knowledge-server CF-resource search found no match. No live
CF/token/key/HANA call, credential, provisioning, authority/fixture, model/API or
dependency change, runtime wiring, acceptance or deployment occurred. Formal
progress stays **14/28**; task 4.5 remains partial with this component delivered.

Previous durable provider-journal increment: **775 tests passed, one skipped across
35 scoped files**, including 33 new schema/native-memory storage/concurrency/fault/
native-client/release/terminal tests. Reservations persist before HTTP; a lost reply
never grants dispatch, and accepted job IDs survive restart without deletion retry.
Unknown work blocks completion/rollback/release even after an external true assertion;
already-proven retirement facts remain recordable. Five private models compile to
HANA DDL. Seven JavaScript syntax checks and strict OpenSpec/whitespace checks pass.
CDS lookup still hits the existing duplicate DeveloperService artifact; scoped
inspection/compilation was used after that failure. Scoped CDS lint remains
unavailable because ESLint is absent; no dependency was installed or lint pass
claimed. No live database/CF/token/key call, provisioning, credential, authority/
fixture, runtime wiring, acceptance or deployment occurred. Task 4.5 remains partial
and formal progress stays **14/28**; unknown-job recovery/fencing and transient
credential handoff are not replaced by this metadata ledger.

Previous bounded material-session increment: **804 tests passed, one skipped across
36 scoped files**, including 29 new retention/native-source/lease/expiry/late-work/
provider/core tests. Native warm-up retains both independent authenticated references
only after stable source/journal checks, with fixed expiry and no persistence or
renewal. Cached originals support rejection after deletion; fresh sessions remain
blocked after native loss/reservation. The initial fixture drift assertion was
corrected to retain its original reference rather than mutate the selected input.
Four JS syntax checks and strict OpenSpec/whitespace checks passed. No model/CAP API
or dependency changed; no new CDS-lint/native acceptance result is claimed. No live
credential read/write, custody host/handoff, fixture/identity, runtime wiring or
deployment occurred. Process-loss recovery, external fencing, issuance and complete
scope acceptance remain open; task 4.5 stays partial and formal progress **14/28**.

Previous actual approuter observation/use increment: **827 tests passed, one skipped
across 38 scoped files**, including 14 new runtime/source/use/body tests and the
existing resolver/image-healer regressions. The real server supplies the tracked
wrapper; old cached uses and pending lookups remain observable after invalidation,
and body settlement ends only the local request lifetime. Resolution/fallback/TTL/
authentication/dedup/fire-and-forget behavior is preserved; late responses no longer
re-cache invalidated data. Source snapshots and failure warnings omit credential
values/raw errors and explicitly decline binding, pools and all-consumer proof.
Four JS syntax checks, strict OpenSpec and whitespace checks passed. No CAP model/API
or dependency changed and no new lint/native acceptance result is claimed. No live
credential/binding read, source write/reload, provider mutation, signing identity,
fixture, deployment or acceptance occurred. Task 4.4 is partial; formal progress
stays **14/28** while this first actual consumer path is wired in code.

Previous backend resolver/PAT-App dispatch increment: **889 tests passed, one skipped
across 44 scoped files**, including 14 new source/native-reader/cache/mint/dispatch/
body/bundle tests plus 48 existing rebuild/App/mail/reader regressions. The actual
consumer holds the selected resolver or installation-token epoch through body
settlement, preserves original source/auth/expiry/debounce/ref/target/fail-open
behavior, and omits raw errors/bodies from warnings and persisted alerts. QA closure
and current-source in-memory core-bundle exports pass; no generated bundle was
written or executed. Nine JS syntax checks and strict OpenSpec/whitespace pass.
Initial inherited parent workspace links and the known Vitest cold dynamic-import
mock race were handled in current-source fixtures, without changing dependencies,
symlinks or parent files. Scoped CDS lint remains unavailable without ESLint; no
lint/native acceptance pass is claimed. The first linked-export failure reached a
local SQLite alert-settings lookup; final fixtures explicitly mock that path. No model/service API changed, live token/
credential/dispatch/DB operation, fixture/identity provisioning, deployment or
acceptance occurred. Native source/identity/pools, bare callers and signing-key
lifetimes remain open; task 4.4 stays partial and formal progress **14/28**.
Final redacted Gitleaks passed across all 13 changed files after rewording an
existing PEM placeholder comment that triggered the private-key rule. No actual
credential material was found and no suppression or parsing change was introduced.

Previous App signing-key increment: **895 tests passed, one skipped across 45 scoped
files**, including six new signing-key mint/source-association tests. The selected
private-key entry remains tracked through signing and exchange/body completion;
cached/in-flight tokens retain only the observed source epoch/metadata from their
mint, never a later key's label. Older/primed token associations remain null and
snapshots still decline native identity, pools and live readiness. Three JS syntax
checks, strict OpenSpec and whitespace checks passed. The concurrent fixture's
caller/request-order assumption was corrected without resetting unsettled-work
counters. QA closure recheck found no dependency/copy gap. No model/API/dependency,
live credential/key read/mint/retirement, provisioning, authority/fixture, acceptance
or deployment changed. Other copies/config callers, derived-token continuity and
native identity/drain remain open; task 4.4 stays partial, formal progress **14/28**.
The redacted scan's existing PEM-placeholder comment finding was resolved by
rewording comments only; generated-key assertions and parsing/signing behavior
remain intact, with no rule suppression or actual credential finding.

Previous SMTP transport increment: **923 tests passed, one skipped across 48 scoped
files**, including nine new actual cached-transport/send/retry tests and 27 existing
SMTP/template/recipient tests. The selected transport retains its original source/
From/epoch associations through old work while expiry builds a newer transport;
hot-cache/fallback/port/TLS/template/retry behavior remains. Safe diagnostics omit
raw SMTP credential-bearing errors from logs/returns/queue data. Snapshots contain
no auth/config values and explicitly decline identity, pools and delivery proof.
Three JS syntax checks, strict OpenSpec and whitespace checks passed. CDS lookup
still hits the duplicate DeveloperService artifact; scoped inspection/API guidance
was used, with no model/service API change. Scoped CDS lint remains unavailable
without ESLint; no lint pass/dependency change is claimed. QA closure audit found
no copy/import gap. No live mail/credential/DB operation, transport close/cancel,
authority/fixture/provisioning, native acceptance or deployment occurred. Task 4.4
remains partial and formal progress **14/28**.

Previous cache-only proof-access increment: **940 tests passed, one skipped across
49 scoped files**, including 17 new cache/proof/bundle tests. Backend/approuter
callbacks read only an existing selected epoch and actual cached material, without
source lookup/env fallback or re-priming. Missing/expired/wrong/invalidation/same-epoch
material or metadata drift rejects late results while use counts settle. Actual
cached values feed the existing transient proof primitive; stale material cannot
pass as replacement just because a newer source exists. Five JS syntax checks,
strict OpenSpec and whitespace pass. QA closure/barrel exports checked in memory;
no generated write/evaluation, dependency/model/CAP API change or new lint/native
acceptance claim. No live source/credential read/write, endpoint/signer/authority,
reload, provider mutation, provisioning or deployment occurred. Other cache holders,
native identity/source/pool admission and complete scope acceptance remain open;
task 4.4 stays partial, formal progress **14/28**.

Current separate cache-only holder increment: **964 tests passed, one skipped across
50 scoped files**, including 24 new installation-token/SMTP holder-access tests.
Existing eligible epochs select the actual cached token/transport without mint,
config/key/PAT/binding fallback or reconstruction. Awaited callbacks share actual
holder use counts; late expiry/replacement/generation and unchanged-epoch material
identity/source/expiry/From/resolution-time drift rejects results. Fake mint tests
retain observed signing-source provenance and defensive copies. No automatic
authentication/verify/send/close; derived-token continuity, mutable transport auth,
sockets/pools/delivery and native source/identity remain unverified. Three JS syntax
checks, strict OpenSpec and whitespace pass. QA closure needs no copy/barrel change;
redacted Gitleaks passes across seven changed files, with no blocking structural/
focused safeguard review finding. Final targeted/progress rerun: 40 passed across
four files.
No generated bundle, dependency/model/CAP API change or new lint/native acceptance
claim. Existing served-listener warning remains unsuppressed. No live credential/
key/config read, token exchange/mail/DB operation, transport close/cancel, endpoint/
authority/fixture/provisioning, reload, provider mutation or deployment occurred.
Task 4.4 stays partial, formal progress **14/28**; complete live scope/authority and
acceptance remain approval-gated.

Integrated execution verification (DEV review pending): **992 passed, one skipped
across 51 scoped files**, including 25 whole-path cases. Native SQLite run/tracking/
provider/proof journals, actual adapters and local signed GitHub/runtime proofs are
composed behind mocked external services/authority. Recovery covers partial rollback,
lost store/GitHub/checkpoint replies, final-step resume, renewed branded approval and
native callback lifetimes beyond local proof expiry. Eight syntax checks pass;
focused safety review finds no remaining blocking issue. Live host/identity/source/
custody, issuance, HANA/cluster acceptance and deployment are not supplied or enabled.

Manual-save correction: **1001 passed, one skipped across 52 scoped files**.
Manual credential writes now retain Admin authorization, read-back, cache invalidation
and audit without changing verified rotation history; UI wording is store-only.
Five syntax checks and strict OpenSpec pass. Scoped CDS lint remains unavailable
without ESLint. Added browser coverage intercepts mutations; it was not run against
DEV. No live secret read/write or deployment occurred for this correction.
