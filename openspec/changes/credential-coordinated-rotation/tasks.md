## 1. Operational safety gate

- [x] 1.1 Add scoped tests proving real CLI apply/retire calls cannot mutate without complete-scope readiness, while inventory and isolated canary behavior remain available.
- [x] 1.2 Implement the fail-closed CLI gate and preserve historical checkpoint readability without upgrading its completion claims.
- [x] 1.3 Check CAP model/API guidance and add Admin tests proving credential replacement/self-rotation cannot bypass coordination; preserve authorization and metadata/config edits. Credential provisioning/repair remains blocked until a separately approved operation is defined (no new bypass).
- [x] 1.4 Implement the Admin blocked response and safe operation distinction; verify no store write or misleading rotation stamp occurs on rejection.

## 2. Manifest and readiness

- [x] 2.1 Define and strictly validate metadata-only provider/destination/consumer/tracking scope, ownership, approval, capabilities and evidence validity; test malformed/unknown/duplicate targets.
- [ ] 2.2 Correlate reviewed source/live metadata with manifest scope; test indirect workflows, unreviewed local copies, unmapped bindings, unsupported store scopes and drift as blockers.
  Progress (November 30): workflow-expression discovery and safe source-gap regressions implemented; approved read-only DEV/CI metadata and store-presence baseline recorded. Complete live correlation, owners, environment fallback and consumer identity proofs remain unresolved; this task is not complete.
- [x] 2.3 Implement a secret-free readiness report and immutable approved scope identity; test that unrelated environment credentials are never added automatically.

## 3. Coordinator and recovery

- [x] 3.1 Implement intent/receipt checkpoints and propagation/retirement/completion predicates with fake adapters; test every missing evidence condition.
- [ ] 3.2 Reuse active-run locking and add fresh scope/evidence checks before side effects; test concurrent executor and stale approval rejection.
  Progress: local locks, signed renewal, native full-set leases, bounded supervision and durable quiescence witness implemented with local/mock/native-memory integration. Late work remains unsettled; failed/hung heartbeat fences execution. Release checks stable core/journal snapshots and required external-work verification; separate control-service/pool wiring avoids nested lease transactions. Expired holders are never automatically adopted/cleared. Actual authority/admission, issuer/operator registration, asynchronous runner/adapter/external fencing and HANA/cluster acceptance remain open; no live scope is enabled.
- [x] 3.3 Add fault injection before/after every destination side effect and tracking write; verify restart reconciles rather than blindly writes (fake-adapter protocol tests; live adapter fault tests remain required).
- [x] 3.4 Implement overlap-preserving partial propagation and verified multi-destination rollback; test unrelated concurrent writes block overwrite (fake stores/instances/history only; real overlap and durable baseline handling are adapter work).
- [x] 3.5 Implement post-retirement forward-recovery status; prove the active replacement is never deleted after irreversible old-key revocation (fake-adapter protocol; no live retirement performed).
- [x] 3.6 Enforce sanitized adapter errors and secret-free new checkpoint/receipt schemas; test plaintext and credential-derived fingerprint exclusion.

## 4. Scoped destination and consumer adapters

- [x] 4.1 Verify Credential Store APIs against authoritative SAP guidance; implement explicit-binding namespace/environment-guarded conditional write/read-back and recovery, with in-memory comparisons and mocked transport tests. No live binding admission/registration or fixture use; those remain approval-gated. Read-only abort of an uncertain write is not supported without a separate fencing protocol.
- [ ] 4.2 Integrate the existing GitHub repository-secret adapter with coordinated receipts and fresh trusted consumer proofs; preserve workflow trust, leases, stable drain and conflict protection.
  Progress: OIDC/dispatch/proof, consumer/drain/journal/DB components and default asynchronous stdin-only GitHub writer implemented with mocked/in-memory tests. Heartbeats continue during child writes; timeout/error/late replies preserve uncertainty and local process activity until close. Journal history is monotonic; unresolved dispatches block completion without erasing irreversible facts. No live worker/receiver, operational registration, authenticated distributed admission/authority/journal wiring or acceptance is enabled. Uncertain GitHub writes cannot be retried/aborted without external fencing. The full task remains incomplete.
- [ ] 4.3 Look up CAP definitions/docs and choose minimal durable rotation-status metadata; implement authenticated environment-specific reconciliation without exposing management credentials in the backend.
  Progress: CDS lookup attempted (existing duplicate DeveloperService artifact); CAP APIs checked. Private target before-history/receipt reconciliation and whole-run version-2 checkpoint/status storage implemented with explicit DB scope, revision CAS/read-back, separate read authority, sticky retirement/terminal guards and in-memory CAP fault/core-persistence tests. No public management endpoint or live DB access. Authenticated runner/binding admission, live persistence/status/monitoring wiring and HANA-native complete-scope acceptance remain open; the full task is not complete.
- [ ] 4.4 Define reviewed runtime probes and cache/pool reload/drain semantics; implement instance-aware verification and test stale instances, scaling, restarts and lost proof freshness.
  Progress: runtime proof/session/adapter and local per-process state helper implemented with instance/cache/pool epochs, transient cached-material proofs, source-version/authentication/admission rechecks, serialized switches and tracked old-use/pool drain. Tests cover stale peers, drift, source failures, old/new work and signed cached-state proofs. No live discovery/routing/identity, resolver/pool/source wiring, provider continuity/fencing or acceptance is provided; the full task remains incomplete.
- [ ] 4.5 Integrate the AI Core provider lifecycle without weakening replacement authentication or old-key rejection checks; leave missing provider/store/consumer capabilities plan-only.
  Progress: explicit prepared-key lifecycle adapter integrated with core provider receipts and mocked OAuth/API/native-client tests. Exact UUID deletion requires fresh dual authentication, core full-scope/overlap/retirement approval and per-access admission; absence alone is not rejection. Lost replies/save failures retain pending intent, prohibit blind retry/abort, and settle only with fresh absence/rejection/survivor proofs; rollback preserves old, cleanup preserves active replacement and requires provider quiescence. No issuance/durable provider-job/material-recovery/live authority wiring, operational registration or live acceptance; the full task remains incomplete.
  Native-client increment: asynchronous explicit CF HTTP client validates pinned service/space/plan/offering/broker identities and stable complete visible pagination, reads exact-key details only, and accepts only exact managed-delete jobs. Local attempts/jobs/activity and sticky uncertainty fence further deletion/cleanup; external-work verification and job rereads remain mandatory, including after mocked same-run restart. No CLI/default auth, automatic retry/reset, durable provider-job history, live visibility/authority/material recovery, issuance or acceptance is provided. Parent task stays incomplete.
  Provider-journal increment: private native DB storage now persists deletion reservations before HTTP and immutable accepted job IDs, bound to the exact durable parent intent/native/reference/DB scope. Native clients hydrate earlier jobs; unknown reservations survive restart and block quiescence/terminal recording/release, without erasing proven retirement facts. Lost reservation replies never grant dispatch; lost job writes use exact read-back. Scoped memory/native-mock tests cover concurrency, persistence faults and read-only release integration. No unknown-job clearing/adoption, live authority/fencing, transient credential recovery, issuance or HANA acceptance; the parent task remains incomplete.

## 5. Documentation and local regression

- [ ] 5.1 Update the rotation/inventory/tracking runbooks with exact supported scopes, readiness blockers, coordinated commands, evidence, approval, rollback and forward recovery; distinguish monitoring from operational readiness.
- [x] 5.2 Add operator examples for Credential Store + GitHub + HANA + multiple consumers and for unsupported local/org/environment/binding targets; do not include credential values.
  Completed: copyable fictional schema/observation/unsupported-target files and worked planning/approval/verification/rollback/forward-recovery examples validated by scoped tests. Explicitly plan-only; no credentials, live scopes or provisioning/rotation authority supplied.
- [ ] 5.3 Run only scoped coordinator, adapter, Admin authorization, policy and legacy rotation tests through quiet-run; fix regressions and record verification limits.
- [x] 5.4 Run syntax/diff and redacted secret scans; attempt scoped CDS lint if CAP changes are made, without suppressing unavailable tooling.

## 6. Controlled DEV acceptance and enablement

- [ ] 6.1 Confirm owner mappings, least-privilege runner identity/bindings and the complete first acceptance scope; obtain separate approval for isolated live fixtures and their cleanup.
- [ ] 6.2 Review/merge the development-branch implementation PR into DEV; deploy the full build from fresh origin/DEV via deploy-watcher without executing a rotation implicitly. Promote DEV to main only through a separate PR after DEV testing/approval, before any approved production deployment.
- [ ] 6.3 Rehearse isolated propagation across all fixture destinations and multiple runtime/CI consumers; verify HANA tracking and replacement identity before approved retirement.
- [ ] 6.4 Rehearse store-write failure, metadata outage, stale consumer, executor restart and verified rollback; preserve availability and produce secret-free evidence.
- [ ] 6.5 Verify old credential rejection, post-retirement consumer functionality, final metadata reconciliation and cleanup; record approval before enabling this complete scope for real use.
- [ ] 6.6 Keep every unmapped/unsupported scope blocked and document unresolved ownership/provider work; do not infer universal readiness from one passing fixture.
