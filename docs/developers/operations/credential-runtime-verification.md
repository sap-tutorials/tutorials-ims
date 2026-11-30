# Runtime instance verification — read-only protocol

**Code/local tests only; no live probe, reload, endpoint, signing identity or runtime
acceptance is registered.** This implements per-instance verification/receipt
contracts, not automatic cache invalidation, restarts or credential provisioning.
The current single resolved content bearer and five-minute per-process resolver
cache still need an accepted continuity/reload/drain implementation.

## Exact instance and transient value proof

`scripts/lib/credential-runtime-verification.mjs` provides:

- `buildRuntimeCredentialProof`: explicit observed instance/cached material and
  reviewed authentication/drain callbacks; produces a transient keyed comparison.
- `createRuntimeProofSession`: one-use, bounded, memory-only expected comparison
  session; authenticates the response and returns only core metadata receipts.
- `createRuntimeVerificationAdapter`: checks the entire declared instance set
  before/after probing and supports core consumer/aggregate drain receipt operations.

An instance record contains exactly `id`, `incarnation`, `cacheEpoch`, `poolEpoch`.
The ID is the approved stable manifest slot; incarnation and cache/pool epochs are
actual runtime UUID metadata, not credential-derived fingerprints. Restart, scale,
new/missing/duplicate instances or epoch changes invalidate the snapshot. Discovery
must enumerate the actual approved traffic-serving/cache/pool consumers, not merely
source paths, a route that happened to respond, or an assumed process count.

The public ticket binds the run, immutable manifest, operation/target, intent,
challenge, expected opaque reference, exact instance metadata, random nonce and
expiry. Expected credential material is held only in a short-lived key buffer;
it is never put in the ticket. The runtime helper uses its **actual cached material**
and observed local identity to authenticate through the reviewed functional probe
and report drain state. It must not echo an unverified caller identity or fetch the
replacement directly just to mask a stale traffic-serving cache.

HMAC-SHA256 binds the public ticket, observed identity/epochs and authentication/
drain flags. Comparison bytes exist only in transient memory and the private probe
response; buffers are cleared on consumption/close/expiry. No JWT, comparison,
credential or value hash enters the returned core receipt. Default lifetime is
120 seconds, maximum 300; restart loses expected material and requires a fresh
session/challenge and approved material resolution.

## Response authentication is mandatory

The explicit `verifyAuthenticatedResponse` callback must independently authenticate
the **actual instance/incarnation** and signed/private-channel response body,
including the comparison and reported state. Issuer identity alone, a caller's
boolean, a shared signing key with self-reported instance labels, or an arbitrary
key supplied in a request cannot prove which traffic-serving instance responded.
Native instance routing, per-incarnation authority and source/probe integrity must
be reviewed before live admission. They are not configured by this helper.

Local tests use generated RSA keys/local JWKS and bind signed bodies to the exact
instance/incarnation, request audience, run and manifest. These fixtures are not
live SAP/CF identity configuration. No app receives new signing material or exposes
a public secret-read/probe endpoint in this increment.

An authenticated mismatch/failed authentication consumes the request; replay and
expiry reject. Authentication is rechecked after asynchronous verification. Failed
drain cannot be repaired by flipping the flag because the keyed comparison binds
the reported flags. Raw response/token/callback errors are sanitized.

## Core adapter behavior

The adapter freezes the validated manifest, references and runtime consumer scope.
It requires an explicit client with `verifyScope`, `readInstances`, asynchronous
`probe`, approved material resolution, response authentication and current ownership.
Original approval or verified signed renewal is checked before/after probes; scope,
ownership, provider/destination/core prerequisites remain mandatory.

| Operation | Required evidence |
|---|---|
| `consumer-new` | Fresh authenticated replacement proof for the exact selected instance, with the whole instance/epoch snapshot unchanged. |
| `consumer-old` | Fresh original proof before retirement; original restoration is never attempted after revocation. |
| `consumer-post-retire` | Replacement proof with retirement context; no write/reload of original material. |
| `drain-new` / `drain-old` | Every declared instance proves the selected material/authentication and reviewed drained state; the complete snapshot remains stable. |

One passing instance is not an aggregate consumer proof. Core cutover requires all
manifest-required instance receipts and aggregate drain. A stale second instance,
missing response or changed epoch retains the pending/reconciliation state and
blocks cutover/retirement. Response waits are bounded by ticket expiry; local abort
does not cancel/fence server-side work or turn a late reply into a fresh receipt.

Reconciliation always obtains fresh proofs, not a timestamp/configuration label or
cached receipt. This adapter sends `reload: false`: it never performs blind reload,
restart, source-store write or process cancellation. Its authentication/drain checks
must reflect the actual cached traffic-serving state. An accepted version-aware
reload/drain adapter, old/new backend acceptance and destination drift fencing are
still required before operational cutover.

## Remaining scope and acceptance gates

Task 4.4 remains open: implement/review actual CF/runtime instance discovery and
routing, resolver/cache/pool epoch instrumentation, identity/response authority,
functional probes and safe reload/drain/continuity semantics. Recheck instance and
epoch changes before retirement and after restart through the admitted runner;
stored receipt metadata alone cannot detect later scaling.

No default environment/binding lookup, CLI/HTTP probe, public management trigger,
key provisioning or operational registration is introduced. All new tests use
fake instance sets/cached materials, generated keys and mocked transports. Keep
unmapped and unsupported consumers blocked. See [progress](credential-rotation-progress.md).

The final regression passes **628 tests across 30 scoped files**, with one skipped;
20 runtime-specific tests pass. Three changed JS files pass syntax checks; strict
OpenSpec and whitespace checks pass. The existing combined CAP served-listener
warning remains unsuppressed. No CDS model changes or new passing lint/CF/runtime
acceptance result is claimed.
