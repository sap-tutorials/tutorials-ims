# Physical-resource leases — central ownership contract

**Internal code/SQLite-memory tests only. No live control store, admission authority,
resources or execution runner is registered.** Database metadata is not proof of
complete mapping, acceptance or an external-write fence. Operational CLI/Admin
rotation remains blocked.

## Resource identity and one authority

`scripts/lib/credential-resource-identity.mjs` preserves the existing local lock
IDs and supplies the lease set: provider, every destination/tracking target, and
consumer-resource identities. IDs hash **public locators only**, never credential
values. Shared GitHub/store targets do not acquire different identities because
one manifest labels them DEV and another PROD. GitHub repository names are
case-normalized; workflow paths retain their case.

The entire approved resource set is acquired, not a caller-selected subset. Native
`CredentialRotationResourceLeases` has one row per resource ID, with control binding,
revision, status, actor/run/manifest/lease identity, epoch and expiry. There is no
value/token/fingerprint column, association, service projection or seed data.

**Every participant sharing a physical target must use the same approved central
authority/database.** Separate DEV/PROD databases or unrelated control IDs do not
magically coordinate. Registration rejects a different control scope for an
existing row in that authority. Actual authority selection and cross-environment
admission must be independently reviewed; they are not discovered or approved by
hashing source paths or accepting a JSON descriptor.

## API and mandatory authority

`createCredentialResourceLeases` requires a validated manifest, run/actor UUIDs,
explicit DB service, exact central control/binding/schema scope and callbacks:
`verifyControlBinding`, `authorizeRegistration`, `authorizeAdmission`,
`authorizeRead`, and `assertQuiescent`. No default DB, environment credential/token
lookup, force flag or public execution endpoint is supplied.

| Method | Behavior |
|---|---|
| `register()` | Separately authorized metadata registration; inserts missing resource rows atomically and validates existing rows without resetting holders. No live registration was performed. |
| `acquire({seconds})` | Locks the sorted full resource set, requires every row released, writes one actor/run/manifest/lease identity and new epoch, conditionally increments revisions and verifies all rows. |
| `handle.assertOwned({executionApproval})` | Verifies the current full-set holder, native identity, current approval/admission and unexpired lease; intended for the core/adapter ownership callback. |
| `handle.renew({seconds, executionApproval})` | Extends only an already-unexpired lease under the same identity/epoch. It is a metadata heartbeat, not credential rotation or approval issuance. |
| `handle.release({executionApproval})` | Requires unexpired ownership and verified quiescence before/after releasing the full set in one transaction. |
| `read()` | Separately authorized metadata inspection, including an expired-held `fencingRequired` flag; never transfers ownership. |

Durations are 30–300 seconds, default 120. No timer/daemon is started: the admitted
runner must schedule and bound heartbeat/work calls appropriately. Expiry is
rechecked after asynchronous authority calls and before transaction commit so a
slow check cannot return stale ownership or silently revive an expired heartbeat.
An epoch is monotonically advanced on a new full-set acquisition after safe release.
An old handle cannot act for the new epoch.

Native operations use only `cds.ql` and an explicit service's transaction callback.
Sorted write locks and conditional revisions protect the complete set; partial
writes/read-back failures or lost authority roll back the transaction. Exact owned
read-back can settle a lost acquisition response without repeating acquisition
writes. A restart does not import/adopt a holder from arbitrary identity JSON.

The handle's frozen `{actorId, leaseId, leaseEpoch}` is the source of identity when
checking a signed execution renewal. Caller-supplied identity fields cannot replace
the native handle identity. Actual `authorizeAdmission` must authenticate that actor
and approved scope/acceptance; callbacks returning `true` in tests are not live
admission. The core still enforces scope/freshness/provider/retirement predicates.

## Expiry and quiescence are hard safety boundaries

- **No automatic takeover of an expired held row**, including by the same actor/run.
  Expiry does not prove an old executor, workflow or network write has stopped.
- A signed execution-approval renewal does not renew an expired lease, change its
  holder/epoch, clear pending writes or bypass the fencing requirement.
- Expired assertion/renew/release fails. Acquisition sees the expired held row and
  requires a separately reviewed fencing/recovery protocol. None is implemented
  or exposed as a force/reset command here.
- Safe release requires authenticated `assertQuiescent` covering all in-flight
  requests, uncertain core intents and unresolved proof dispatches, plus any required
  provider/consumer drain. It cannot be replaced by “the queue looks empty”, a local
  lock disappearing or an unverified boolean. Actual checks still need live wiring.
- If an acquisition response is lost after commit/restart, retained ownership may
  block the run until reviewed recovery. Availability is preserved by retaining
  credential overlap, not by stealing/resetting the lease.

This is ownership metadata, **not a native CAS/fence for GitHub secret updates**.
A request already in flight can still finish after lease expiry. Destination/core
intent reconciliation and external fencing/continuity rules remain required.
Do not retire an old credential or claim completion on lease ownership alone.

## Verification and remaining work

### Supervised execution and a durable release witness

`createCredentialLeaseSupervisor` in `scripts/lib/credential-lease-supervisor.mjs`
starts heartbeat/deadline timers only inside `run(action)`. It permits one active
action, confirms native identity/expiry, bounds ownership/renewal calls, and keeps
only one heartbeat in flight. A failed/hung heartbeat or deadline fences the
supervisor permanently and aborts its local signal. Late replies do not unfence,
re-arm timers, transfer ownership or authorize another action.

The action receives `signal`, `assertOwnership` and `runRequest`. Credential-bearing
requests must be awaited and registered through the request wrapper **after** the
core's durable intent save. Returned promises, registered requests and native calls
are tracked until they actually settle; abort/timeout is not proof of server-side
rollback. Fire-and-forget registered work prevents a clean result. All other external
work must be accounted for by the admitted runner; bypassing this wrapper is not a
safe execution path. Raw errors/payloads are not logged or placed in receipts.

`createCredentialQuiescenceProbe` in `scripts/lib/credential-quiescence-probe.mjs`
is a read-only witness for native release. It checks the exact run/manifest/native
identity/resource set, local settled/non-fenced supervision, a valid durable core
checkpoint with no pending intent, and native proof-journal storage for every
declared repository with no unresolved requests. A separate required verifier must
confirm actual in-flight work, workflows/runtime drains and other external callers
are clear. Core revision/state and journal run sets are read again; changes reject
the witness. Empty queues or local idleness alone do not authorize release.

**Connection/lock wiring matters:** lease authority checks nested inside metadata
transactions must use a separate approved central-control database service/pool,
not recursively acquire another transaction from the same service/pool. All
participants still share that one central authority; this is not a separate lease
authority per environment. Native release already holds/verifies lease-row locks;
its quiescence witness must use native read-only journal storage, not the logical
journal's lease-acquiring read. Read/authority callbacks must not recursively lock
those lease rows. The native SQLite-memory integration verifies the separate-pool
composition without skipping ownership checks.

Heartbeats require nonblocking asynchronous work. A synchronous CLI or CPU-blocking
operation can prevent in-process timers from running; move it to an approved worker/
async adapter and require appropriate external supervision before live admission.
The coordinated GitHub client's default path is now asynchronous and mock-tested
with active lease heartbeats. Legacy/explicitly injected synchronous transports
are still not certified for supervised live execution. Deadline checks fail closed when execution
returns; they do not fence an already-in-flight external write.

No automatic lease release/reset, force recovery, public runner endpoint, actual
authority registration or workflow cancellation is supplied. Fenced/unsettled
execution remains a recovery/acceptance blocker. Core/provider/runtime predicates
and complete-scope acceptance still apply.

The supervision/witness increment passes 16 local fault/metadata tests and one
native integration test with separate control/metadata services. The final 28-file
scoped regression passes 595 tests with one skipped. Initial tests exposed an
infinite-deadline sentinel error and same-service nested transaction stall; these
were fixed with the proper initial sentinel and separate-service/pool composition,
then rerun successfully. No native ownership check was bypassed. No CDS model
change or new lint/HANA acceptance result is claimed.

Tests use generated/local signing keys, explicitly deployed SQLite-memory schema,
and mocked CLI/HTTP/authority functions. They cover simultaneous acquisition, shared
DEV/PROD resources, whole-set conflicts/rollback, native core ownership checks,
expiry/slow-authority timing, heartbeat, quiescence, safe new epochs, lost replies,
control-scope mismatch and signed-renewal/native-identity binding.

The private model can be compiled for HANA, but HANA-native locks, network failure,
cluster ownership, identity/admission, quiescence, heartbeat supervision and fencing
acceptance are not established by those tests. No schema/resource registration,
fixtures, control service, credential mutation or deployment was performed.
Task 3.2 remains open until real authority and runner/binding integration is complete.
See [progress](credential-rotation-progress.md) for completed components and todo items.

The final regression passes **578 tests across 26 scoped files**, with one skipped;
22 resource-lease tests pass. The four private models compile to HANA DDL. Five
changed JavaScript files pass syntax checks; OpenSpec and whitespace checks pass.
Scoped CDS lint was attempted but ESLint is absent. The existing combined CAP
served-listener warning remains unsuppressed; no passing lint or HANA acceptance
result is claimed.
