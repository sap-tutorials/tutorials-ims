## Status — shelved December 1, 2026

Retain merged inventory, age monitoring, safety gates and authorized manual
store-only updates. No coordinated scope has passed live acceptance or is enabled.
The unfinished Admin/job/worker implementation is preserved on
`archive/credential-service-key-worker-wip-20261201`, outside the DEV closeout PR.
Do not provision or deploy it. Open tasks remain open; this is not a completed-change
archive. See [closeout and platform-rotation boundaries](../../../docs/developers/operations/credential-rotation-progress.md).

## Why

The current rotation CLI proves an AI CI cutover but does not reconcile HANA tracking, while Admin value actions update Credential Store without coordinating external copies or every runtime instance. The operator requires verified updates everywhere before using the tool for further real rotations; partial success must not be reported as completion.

## What Changes

- Define a versioned, operator-approved credential dependency manifest covering the provider, actual secret destinations, runtime consumers, caches, and tracking records. Source-code references alone are not a complete consumer map.
- **BREAKING**: Block new operational rotations and retirement through CLI or Admin shortcuts when scope, ownership, any required adapter, or verification coverage is incomplete. Preserve read-only inventory and isolated canary rehearsals.
- Authorized manual Admin value updates remain available as store-only operations, with read-back/cache invalidation/audit and no verified rotation stamp or claim of propagation to other copies. Automatic rotation and credential clearing remain gated.
- Coordinate replacement issuance, overlap, destination updates, consumer reload/drain, end-to-end verification, tracking reconciliation, and explicit retirement approval as one resumable operation.
- Support Credential Store, GitHub repository secrets, scoped CAP tracking, and reviewed runtime reload/verification paths first. Environment/org secrets, local copies, service bindings, and other providers remain blockers until their adapters and ownership are implemented, not silently skipped.
- Require recoverable partial-write handling and secret-free per-destination evidence. No completion on a store-write timestamp alone or on operator assertions substituted for consumer probes.
- Document and test the readiness gate, provider-specific limits, recovery, and multi-instance continuity. No further live rotation until approved DEV acceptance passes for the full selected credential scope.

## Capabilities

### New Capabilities

- `coordinated-credential-rotation`: Complete-scope readiness, coordinated propagation, consumer verification, reconciliation, retirement, and recovery.

### Modified Capabilities

None; no existing credential-rotation spec is present in `openspec/specs/`.

## Impact

CLI and provider adapters under `scripts/credential-rotation*` and `scripts/lib/credential-*`; runtime registry; Credential Store and CAP Admin value actions; resolver/cache behavior; scoped tests; rotation and monitoring runbooks. The privileged orchestrator stays outside the public backend. No additional credentials, service keys, production resources, or HANA rows are mutated by this proposal. Existing completed run records remain historical evidence with their original scope; they are not upgraded to an everywhere-verified status.
