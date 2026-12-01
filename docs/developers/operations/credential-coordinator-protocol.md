# Coordinator protocol — internal implementation, not live execution

This increment implements the internal step/checkpoint protocol and its local
storage wrapper. **No live runner, SDK adapter factory, UI trigger, or operational
CLI is enabled.** Existing mutation gates remain in place. `eligible` from a core
predicate means only that internal protocol evidence is complete;
`operationalReady` remains **false**. It does not authenticate a discovery snapshot,
approve an owner, install a trusted adapter, or pass live DEV acceptance.

## Entry points and trust boundaries

- `scripts/lib/credential-coordinator.mjs`: `createCoordinatedRun`, strict checkpoint
  validation, required-evidence lists, cutover/retirement/completion/rollback predicates,
  and `executeCoordinatedStep` with mandatory explicit adapters, persistence and
  ownership callbacks. There are no default provider clients or environment-secret lookups.
- `scripts/lib/credential-coordinator-store.mjs`: explicit-directory metadata storage,
  using the existing atomic stateStore implementation and sorted resource/run locks.
  Logical DEV/PROD labels do not separate one shared physical repository secret.
  Actual locators must be canonical; GitHub locator case is normalized for locks.
- These file locks serialize processes sharing that directory. **They are not a
  distributed lease.** Real provider/store execution ownership must be supplied and
  checked independently before/after adapter access. Cross-runner authority/lease
  integration remains incomplete.
- Preparation is provider-specific. The core starts from already prepared **public
  old/replacement references**, not credential values. Old and replacement provider
  proofs are required before forward writes. A consumer reload additionally requires
  fresh proofs for its linked destinations.
- Receipts must come from trusted verification adapters, never operator-supplied JSON
  asserted as authenticated evidence. The live admission/approval registry is not
  implemented. Unknown/missing adapters and acceptance still block operational use.

## Intents, receipts and interrupted requests

Before any adapter request, a metadata-only intent is saved with a stable operation
ID, target, fresh challenge and start time. A resumed request retains the operation
ID but issues a **new challenge**. Ownership and current scope are checked before
access, after reconciliation, and after execution.

The adapter reconciliation contract is:

| Result | Required meaning | Core action |
|---|---|---|
| `not-applied` | The operation is definitively settled without the desired side effect; no late request can still apply it. | Recheck prerequisites before execution, or settle read-only when `reconcileOnly` is requested. |
| `applied` + receipt | Fresh, run/scope/intent/challenge-bound verification of the desired result. | Record proof without repeating the write. |
| `conflict` | Current identity is unrelated or concurrent ownership/state conflicts. | Stop without overwriting. |
| `unknown` | An effect, remote job, response or identity remains unsettled/unverified. | Retain pending intent; no cleanup, retirement or blind retry. |
| `retry-conditional` | An uncertain Credential Store update can be retried only with its identical durable version guard. | Explicit forward execution only; no read-only declaration of absence, wildcard, changed version or use for other stores. |

Seeing the old current value alone is **not** proof of `not-applied`: a late request
may still arrive. Future adapters must wait/reconcile broker jobs and their own
idempotency/ownership guarantees. Read-only failed probes can be definitively settled
without replaying a mutation, then a separate controlled repair step can run.

Checkpoint schema version 2 records `mayHaveExecuted` and the public exact-version
condition before a Credential Store update. The [Credential Store adapter](credential-credstore-adapter.md)
implements the documented atomic `If-Match` path; read-only abort/fencing of an
unsettled update remains unsupported. This is not a general retry override.

Receipts include only run/manifest identity, operation/target, intent/challenge,
public version/reference IDs, verification time and a public proof-record reference.
Success must be explicitly `verified: true`. Unknown fields, wrong identities,
future/old timestamps, raw values and fingerprints are rejected. Adapter error
messages, causes and response bodies are never retained; only allowlisted blocker
codes leave the core. Manifest locators reject embedded URL/opaque credentials
before computing a digest of public metadata.

The next checkpoint is validated and saved as a candidate **before** replacing
in-memory pending state. A crash/save failure after the remote side effect therefore
retains a reconcilable operation ID instead of forgetting an uncertain write.

## Ordered evidence and completion

1. Old/replacement provider identity and functional readiness are proven by adapters.
2. Every destination has verified replacement propagation, and every required
   runtime/CI instance has fresh consumption evidence; drain is checked per consumer.
3. Cutover time is recorded only after propagation/consumer checks. It never resets
   during proof refresh or resume. Tracking writes/proofs follow verified cutover.
4. Retirement additionally requires current scope/evidence, minimum overlap,
   complete tracking, no pending intent and a current run/manifest-bound explicit approval.
5. Provider retirement acknowledgement is not old-credential rejection. The latter
   needs its own proof; all stores/instances/provider receive post-retirement checks
   before final tracking reconciliation.
6. Tracking's post-retirement stage is **not final run success**. Completion requires
   final reconciliation **and** cleanup evidence, with no pending side effect.

Evidence freshness is at most five minutes and binds every required target,
including individual instance IDs. Instance/scope drift invalidates readiness.
Metadata timestamps alone never prove consumer updates or provider retirement.

## Rollback and forward recovery

- Original provider access must be freshly verified before restoring old references.
- Rollback direction is durable; it cannot switch back into forward cutover midway,
  even after a failed request changes the display phase to reconciliation-required.
- Restore and verify every changed destination, linked consumer/instance and drain
  before restoring tracking. Real adapters must retain authenticated before-history
  durably; the core does not invent original HANA timestamps or capture private values.
- Only after all original-reference/history checks pass may an unused replacement
  be removed. Conflicts stop before overwrite.
- Pending/uncertain retirement blocks rollback. After acknowledged irreversible
  retirement, keep the active replacement and use forward recovery; never attempt
  to revive the revoked credential or delete the surviving replacement.

## Important unfinished production requirements

The tests use fake providers, stores, instances and metadata history. They do not
prove a real backend accepts both keys during propagation. In particular, the
current content API compares against **one resolved bearer**; its real adapter must
provide verified dual-key acceptance or a complete consumer-drain procedure before
any live cutover. Provider overlap alone is not zero-downtime backend overlap.

Actual Credential Store/GitHub/HANA/runtime adapters, trusted proof transport,
durable original-history storage, owner/runner admission and distributed leases
remain unimplemented. The frozen manifest's approval expiry currently blocks
coordinator access; safe identity-bound renewal/recovery admission must be designed
and tested before live use. There is no expiry or readiness force flag.

See [coordinated rotation status](coordinated-credential-rotation.md) and the
[content-publishing map](content-publishing-credential-map.md) for approved scope,
sharing/fallback gaps and the separately approval-gated live acceptance stage.

## Verification

The scoped regression includes the existing policy/inventory/Admin/legacy rotation
tests plus fake-adapter coordinator and temporary-directory checkpoint tests. It
checks missing evidence per target, interrupted writes/save failures, scope/owner
loss, shared physical CI locks, expired approvals, unknown/concurrent results,
fresh challenges on resume, multi-target rollback, stale-instance forward recovery,
and schema/error leak exclusion. No live SDK calls or acceptance fixtures are used.
The focused core/store/manifest/gate run passed **92 tests**. Syntax checks and
redacted secret scanning passed; AST-grep was unavailable on PATH, so callback
location review used the permitted text-search fallback plus structural diff review.
After alignment with current DEV, all **13 scoped unit files passed: 294 tests
passed, one platform-specific symlink test skipped**. Strict OpenSpec validation
and the protocol sidebar/config syntax checks passed. No live provider execution,
authenticated mutation test, or full documentation-site build is claimed.
