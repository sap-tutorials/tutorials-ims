# Execution approval renewal — signed frozen-scope contract

**Code/local tests only; no live authority or operational runner is registered.**
This closes the coding gap where an interrupted run's frozen manifest approval
expires. It is not a force flag, changed manifest hash, execution lease, retirement
approval or complete-scope acceptance. No issuer, key, identity, endpoint, fixture
or live credential was provisioned or used.

## What is implemented

`scripts/lib/credential-execution-approval.mjs` provides:

- `createExecutionRenewalVerifier`: verifies a dedicated authority-issued signed
  renewal for exactly one original run/manifest/approval/owner/execution identity.
- `hasCurrentExecutionApproval`: checks the original valid approval window, or a
  live **memory-branded verified renewal** after expiry. Copied/deserialized grant
  JSON, arbitrary dates and user-written approval objects cannot stand in for it.

The verifier does not sign or issue tokens. It requires an explicitly configured
trusted HTTPS issuer, audience, key resolver and execution identity. There is no
default issuer/JWKS URL, environment token/key lookup or public management handler.
The live runner must install this configuration from reviewed authority—not from
workflow inputs, user JSON or an arbitrary self-selected signing key.

## Dedicated grant and trust boundary

Only `RS256` JWTs with `typ: JWT` and a key ID from the approved key resolver are
supported. Token-provided JWK/key URLs/certificate chains are rejected. This is a
dedicated renewal format, not a generic SAP, GitHub or application login token.

The signed claims must have exactly these fields:

| Claims | Binding |
|---|---|
| `iss`, `aud`, `sub` | Exact configured authority/audience and authenticated executor actor UUID. |
| `purpose` | Exactly `renew-credential-execution`; no force/retire/extra permissions. |
| `runId`, `manifestIdentity` | Original run UUID and unchanged approved public-metadata scope identity. |
| `approvalReference`, `approvalOwner` | Original frozen approval reference and manifest owner. |
| `leaseId`, `leaseEpoch` | Exact current admitted executor lease identity/epoch. |
| `iat`, `nbf`, `exp`, `jti` | Integer times, validity at most 300 seconds, fresh token and UUID audit reference. |

The authority must authenticate the owner/operator and current approved nonterminal
run before issuing this grant. No such issuance service or key registration is
implemented here. The expected execution identity supplied to the verifier and
later checks must come from the **actual authenticated lease/admission context**;
copying identity fields from an untrusted token is not identity verification.

Expiry/future times are checked again after asynchronous key resolution and at
every use. A verified capability contains public audit metadata only and is frozen
and registered in a private process-local WeakMap. Its JSON representation has no
authorization power. Tokens, private keys, signatures and token-derived fingerprints
are never returned in that metadata or persisted in checkpoints/receipts.

## How the guards use renewal

The internal core and store/adapter constructors accept runtime-only
`executionApproval: { renewal, identity }`. `renewal` must be the original object
returned by the trusted verifier; `identity` must be the executor's current
authenticated `{ actorId, leaseId, leaseEpoch }`. It is not a new checkpoint field.

The shared check is integrated into:

- Core scope/readiness checks and coordinated-step guards, including cutover,
  retirement/completion/rollback prerequisites.
- Native target tracking, whole-run checkpoint and proof-journal write guards.
- GitHub repository-secret and actual-workflow consumer adapter approval guards.

Original valid approval windows behave as before. After expiry, only a live signed
renewal for the same run/scope/executor/lease can satisfy the expiry condition.
The original manifest, approval timestamps and identity remain unchanged in storage.
Restart discards the process-local capability; obtain/reverify a fresh private grant
instead of loading a JSON object from a file. Historical reads retain their separate
read authorization and do not require an execution renewal or grant mutation rights.

All other guards still apply: actual ownership, DB binding/source trust, exclusive
writers, closed admission, exact current destination versions, complete mapping,
fresh provider/consumer/drain/tracking evidence and accepted executable capabilities.
The renewal does **not** acquire/extend an execution lease, transfer ownership,
fence late writes, clear pending intents, authorize unknown consumers, restore a
retired credential or satisfy the separate explicit retirement approval.

If the renewal expires during a step, execution stops at the next guard. Any pending
side effect remains pending/reconciliation-required; expiry is not proof of rollback
or permission to repeat/abort an uncertain GitHub/Credential Store write. Reacquire
actual ownership and fresh authority before resuming the same approved scope.

## Verification and remaining work

Tests use generated local RSA signing keys, local JWKS, SQLite-memory databases and
mocked CLI/HTTP/proof transports. They cover forged signatures, wrong issuer/audience/
owner/run/scope/actor/lease, copied grant JSON, extra permissions, expiry/future times,
delayed verification, core resume/pending semantics, and native/GitHub adapter guards.
No live issuer, token, signing key, BTP identity, fixture or backend endpoint was used.

Task 3.2 remains open for the real distributed ownership/admission backend and
approved issuer/operator/lease identity integration. There is no production trust
configuration, authority registration, unattended grant issuance or operational-use
switch. Renewals alone cannot make a plan-only/unsupported scope executable.
See [progress](credential-rotation-progress.md) for completed components and open tasks.

The final scoped regression passed **556 tests across 25 files**, with one skipped;
24 renewal-specific tests passed. Syntax/OpenSpec/whitespace checks passed. No CDS
model changes were made; a scoped lint retry still reports missing ESLint, not a
passing lint result. The existing combined CAP served-listener warning is unsuppressed.
