# Coordinated credential rotation — implementation status

For the full completed/todo table, component delivery evidence and next steps, see
[Credential rotation progress](credential-rotation-progress.md). Task completion,
merged code, deployed code and live acceptance are reported separately there.

[Worked operator examples](credential-rotation-examples.md) provide validated
fictional multi-store/multi-instance planning and unsupported-copy/recovery cases.
They are documentation, not accepted live scopes or provisioning/rotation permission.

[AI Core prepared-key lifecycle](credential-aicore-lifecycle.md) documents the
internal provider adapter, exact authentication/rejection and uncertain-deletion
contracts. Issuance, native authority/recovery plumbing and acceptance remain open.

**Operational use is blocked.** A successful store write or an AI CI-only cutover
is not "updated everywhere". New real CLI apply/resume/retire commands and direct
Admin credential set/rotate/clear actions must not bypass coordinated propagation.
Safeguards from #3182 were fully deployed and smoke-verified on DEV on November 30
from `d12e611be` (deploy-watcher run `tutorials-ims-dev-20261130-014047`, version 1.45.0).
That artifact did not include the later #3183 mapping code or the current
[internal coordinator protocol](credential-coordinator-protocol.md). None enables live rotation.

## Available in this increment

- The CLI rejects new real AI CI cutover/resume/retirement before provider access,
  even with legacy CI-only acknowledgements. Isolated DEV canaries, metadata plans
  and explicit rollback of existing runs remain available.
- Admin credential mutations reject with 409 before Credential Store access or a
  rotation timestamp write. Unknown aliases are treated as credentials, regardless
  of a caller-edited kind. Rotation of configuration identifiers is also blocked;
  authorized direct set/clear of known configuration identifiers remains available.
- Configuration writes retain read-back/cache handling but do not stamp
  `lastRotatedAt`. Metadata edits and authorized read-only presence/reveal paths
  retain existing authorization. No emergency credential provisioning/repair bypass
  is introduced: it needs a separately approved, audited operation.
- A strict, metadata-only dependency manifest validator and read-only readiness CLI
  compare an approved scope with a supplied planning observation snapshot.

```text
npm run credentials:readiness -- --help
npm run credentials:readiness -- --manifest manifest.json
npm run credentials:readiness -- --manifest manifest.json --observation observation.json --check
```

Exit **0** means a metadata report was produced, not operational approval. With
`--check`, **2** means operational readiness is blocked. **1** means invalid input
or a read/validation failure. There are no mutation, force or readiness-override flags.
Inputs must be regular JSON files no larger than 1 MiB; symlinks are rejected.
Errors withhold raw data and paths. Keep values and credential-derived fingerprints
out of both inputs. Reports include a digest of **public manifest metadata only**,
not credential material; any approved-scope change changes that identity.

`scopeReady` means the supplied snapshot matches the approved metadata scope and
its dates are current. It does **not** authenticate the snapshot, prove owner approval,
probe a consumer, or establish complete live discovery. `operationalReady` remains
**false**: no coordinated execution/acceptance registry is integrated. A fabricated
snapshot, matching file paths or user-supplied approval reference cannot enable a run.

## Dependency manifest contract

Schema version 1 contains only these fields:

| Field | Meaning |
|---|---|
| `id`, `revision`, `key` | Immutable approved scope identity/revision and a known secret alias. |
| `owner`, `approval` | Owner plus approval reference, `approvedAt`, `expiresAt`; actual authority verification is runner work, not a JSON assertion. |
| `provider` | Unique ID, provider type, environment and concrete metadata resource locator. |
| `destinations` | Unique IDs, storage types, environments, concrete resources/namespaces and aliases. |
| `consumers` | Unique IDs, runtime/CI/external type, concrete resource, destination references and required instance/ref IDs. |
| `tracking` | Explicit CAP metadata targets and environment/alias, not inferred workstation hybrid bindings. |
| `continuity` | Minimum overlap seconds and reviewed drain mode; adapters must enforce provider-specific semantics. |

Every destination must have a mapped consumer. Every consumer must reference known
destinations and list concrete instances/refs. Duplicate IDs/locators, unknown types,
unknown/config-only credential aliases, malformed dates and unexpected fields are
rejected. Collection ordering does not change scope identity.

Observation files contain `version`, `observedAt`, `provider`, `destinations`,
`consumers`, `tracking`, and enumerated `gaps`. The node shapes match the manifest.
Missing observations, missing/unapproved targets, namespace/environment/instance drift,
stale/future snapshots and expired approvals block scope readiness. Unsupported
Credential Store/GitHub org/environment/local-file/binding/runtime/provider paths
are never silently omitted: their capabilities remain operational blockers.

The next implementation stage must collect independently authenticated metadata
and reviewed source evidence, then execute and prove propagation. Do not treat
hand-written snapshots as live inventory or authenticated consumer evidence.

The [November 30 content-publishing map](content-publishing-credential-map.md)
records actual read-only DEV/CI metadata, store presence, source hints and remaining
ownership/sharing/verification gaps. It is not an approved complete scope or acceptance.

The [internal Credential Store adapter](credential-credstore-adapter.md) now has
mock-tested per-binding transport, atomic conditional writes and read-back/recovery.
It is not registered for live execution and does not complete the remaining stores,
consumer proofs, distributed admission, continuity or acceptance gates.

The [GitHub proof/client/adapter contracts](credential-github-proof.md) connect
short-lived OIDC comparisons to explicit repository-secret writes, dispatch-run
binding, real core receipts and fail-closed drain/recovery. They are mock-tested,
not deployed or operationally registered. Internal actual-workflow consumer/drain
receipt adapters now require a shared metadata-only proof-run journal and bounded
ticket waits. The native-DB atomic journal backend is now implemented in memory
tests and linked to persisted parent runs; distributed writer/admission/live journal wiring and
acceptance keep task 4.2 incomplete.

The [private tracking adapter](credential-tracking-adapter.md) adds immutable
before-history and atomic owner/expiry/cutover/receipt reconciliation against an
explicitly verified DB binding. It is in-memory tested, not connected to live HANA
or operationally registered. Target reconciliation is not whole-run completion;
the private whole-run revisioned checkpoint/status store is implemented as an
internal contract. Live persistence/monitoring wiring, authenticated admission and
HANA acceptance remain open.

[Execution approval renewal](credential-approval-renewal.md) now has a signed,
run/manifest/executor/lease-bound internal contract shared by core and adapter guards.
It preserves the frozen manifest and does not replace distributed ownership,
retirement approval, live authority registration or accepted-scope readiness.

[Physical-resource leases](credential-resource-leases.md) now provide an internal
central-DB ownership contract for the whole resource set. Native identity/epoch,
expiry and quiescence are enforced; expired holders are not automatically adopted
or cleared. Actual central authority/admission, runner heartbeat/quiescence/fencing
wiring and HANA/cluster acceptance remain open.

The lease supervisor and durable quiescence witness now have local/mock and native
memory integration tests. They fence failed/hung ownership renewal, track late work,
and reject release with durable pending state or changed proof sets. Live asynchronous
adapter/connection-pool wiring, external supervision/fencing and authority remain open.

The coordinated GitHub writer now awaits an asynchronous stdin-only child process,
so in-process lease heartbeats can continue. Mocked timeout/late-success tests preserve
write uncertainty and local non-quiescence until process close; no live write or
external-write fencing/acceptance is inferred.

[Runtime instance verification](credential-runtime-verification.md) now has an
internal read-only proof/adapter protocol for exact instance/incarnation/cache/pool
epochs, transient material comparisons and aggregate drain. Live discovery/routing,
identity/instrumentation, safe reload/continuity and retirement-time revalidation
remain required; no runtime reload or live probe was performed.

The local runtime state helper now implements admitted version-aware cache switching,
tracked old-use/pool drain and proof generation from the actual cached entry. It is
not wired into deployed resolvers/pools, and does not create backend key overlap or
certify native identity/continuity. Only local fake-source/pool/key tests were used.

## Required acceptance before use

1. Owner-approved complete mapping for the selected actual credential, including
   copies outside the main backend and any shared environment/organization scope.
2. Provider replacement with tested overlap and recovery semantics.
3. Verified updates to every required Credential Store/GitHub/other destination.
4. Fresh identity and functional checks for every runtime instance and CI scope,
   including caches, pools, scale changes and stable drain where applicable.
5. Environment-guarded HANA metadata reconciliation; a failure must leave the run
   incomplete and retain old/new overlap.
6. Explicit retirement approval only after all evidence passes; old-provider
   rejection, post-retirement checks and final reconciliation before completion.
7. Fault-injected partial-write/restart/rollback and post-retirement forward recovery
   tests, secret-free evidence, followed by separately approved isolated DEV acceptance.

Unsupported/unmapped scopes stay blocked even after another scope passes acceptance.
The November 29 DEV monitoring rollout and manual notification/Unknown-presence UI
checks do not meet these execution requirements.

## Test isolation incident and recovery — November 29

The initial entry-point regression mistakenly inherited authenticated workstation
CF/GitHub access. It created two coordination keys and dispatched a read-only mapping
proof before the missing gate was implemented. Checkpoint run
`e2fac405-f181-4383-a5c0-ee15b51b6483` remained unmapped: no replacement, secret write,
cutover or retirement occurred. The test process was confirmed stopped and the proof
completed. Cleanup verified exact run/invocation labels, resource identities and the
original five-binding baseline, removed only those two keys, restored the baseline,
and retained the checkpoint as rolled back. No active application/CI credential changed.
The test run's generated proof artifact was deleted without reading its contents;
the GitHub run remains as a metadata audit record with zero retained artifacts.

Entry-point tests now stub both external CLI execution and HTTP; they must never
inherit live workstation access. Live rehearsals are a separate approval-gated stage,
not unit tests. Keep this incident as evidence of why gate-before-access and test
isolation are both required.

## Verification of this increment

Ten scoped unit files passed on November 29: **232 passed, one platform-specific
symlink test skipped**. This includes the real in-memory AdminService runtime,
authorization/metadata-edit guards, configuration read-back, isolated canary and
legacy CI state-machine regressions, plus strict manifest/readiness tests. No
coordinated real-provider execution or multi-instance acceptance is claimed.
The final focused three-file rerun also passed all 67 tests. Syntax checks,
`git diff --check`, strict OpenSpec validation, and redacted Gitleaks checks across
all 19 changed/new files passed.

CAP documentation was checked before handler changes. Model lookup still fails
with the pre-existing duplicate `DeveloperService.get_my_tutorials` artifact;
the scoped action definitions were inspected after that failure. No CDS schema or
authorization annotations were changed. CDS lint remains unavailable without
the project's ESLint dependency; it is not silently treated as a passing result.

Implementation tasks and acceptance scenarios:
[`credential-coordinated-rotation`](https://github.com/sap-tutorials/tutorials-ims/tree/DEV/openspec/changes/credential-coordinated-rotation/).
The canonical source paths are under `openspec/changes/credential-coordinated-rotation/`
at the repository root.
