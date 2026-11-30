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

## Actual approuter observations

The first actual consumer wiring is in `approuter/lib/credstore-secret.js`,
`approuter/lib/img-cdn-heal.js` and `approuter/server.js`. It preserves the existing
Credential Store → environment fallback → five-minute cache behavior and the
healer's bearer authentication/dedup/fire-and-forget contract. **Not deployed or
accepted; no probe/reload/management endpoint or signed runtime proof is added.**

| Interface/path | What is now measured |
|---|---|
| `readSecret(alias, {observeSource}?)` | The decrypted response's valid opaque record UUID, fixed namespace and original binding-selection cardinality. Values still return privately as strings; no body/key/error payload enters the observation. Missing/invalid IDs stay null. A single binding is not proof of native identity. |
| `withResolvedSecret(alias, action, opts)` | Capture the exact cache entry/value selected for an awaited credential-bearing action. Track its epoch and metadata-only use count, including old work after invalidation or a newer cache fill. Callers must not retain the value or return before their real work finishes. |
| `secretResolutionSnapshot(alias)` | Process-local nonce, alias/cache epoch/eligibility, source observations, pending lookups, active epoch/use counts and bare-string resolution count. Defensive metadata copies only; no credential/fingerprint, native incarnation certificate or complete consumer census. |
| Actual image-healer call | The server supplies `withResolvedSecret`; the outbound POST holds its selected entry through readable-body settlement (discarding a bounded body), not merely response headers. Visitor serving still does not await healing. Errors still fail open, with private exception details withheld. |

Cache epochs are random metadata for a particular local cached record, **not**
credential fingerprints or fabricated source versions. The observed record ID was
checked against the documented Credential Store response/conditional-operation
contract; it still needs authenticated binding/namespace/reference correlation.
The existing selection/fallback rules are deliberately unchanged: ambiguous
bindings remain observable as ambiguous; missing/error/empty reads still try env.
Environment/test/older uninstrumented entries have no verified record identity.

An invalidation or newer completed lookup cannot be undone by an older in-flight
response. The original caller may still use its own returned result (availability
preserved), but it is tracked under its own epoch rather than repopulating a stale
shared cache. Invalidation does not cancel old work or flush another process.

**This is observation, not drain/acceptance.** Source observations report
`bindingIdentityVerified:false`; snapshots always report `poolDrainVerified:false`,
`trackedWrappersOnly:true`, `operationalReady:false`. Bare `resolveSecret` calls
remain supported but their downstream lifetime is unknown; their count is not an
outstanding-work census. Other approuter paths, backend resolvers, pools and external
consumers are not implicitly covered. Stream completion/cancellation or a failed
POST cannot fence uncertain remote writes. The existing runtime proof/state helper
still requires actual identity/source/authentication/drain/signing integration.

Unit tests use generated local RSA/JWE data, fake source values and mocked HTTP;
they cover native-envelope observations, ambiguity, TTL, old/new epochs, late
lookups, module multiplicity, body waits and secret-free diagnostics. No live
binding/credential read, reload, source mutation, provider retirement or deployment
occurred. All complete-scope/native-authority/continuity gates remain mandatory.

Verification: **827 tests passed, one skipped across 38 scoped files**, including
14 new actual approuter source/use/body tests and the existing resolver/healer
regressions. Four JS syntax checks, strict OpenSpec and whitespace checks passed.
The SAP knowledge-server Credential Store search returned no API match; the
[published service/conditional-operation guidance](https://github.com/SAP-docs/btp-credential-store/blob/57abf898b7591f65fd72c963068b2213de8c63f9/docs/concepts/service-features-1d7da76.md)
and the previously verified application API contract were used. No CAP model/API,
dependencies, credential writes, live acceptance, native binding read or deployment
changed. Existing CAP served-listener warning remains unsuppressed.

## Actual backend resolver and dispatch observations

`packages/core/secret-resolver.js` now provides the same selected-entry
`withResolvedSecret` and metadata-only `secretResolutionSnapshot` contract as the
approuter. `packages/core/credstore.js` adds `readSecretRecord`, projecting only
opaque record/namespace metadata alongside the **private** value. Existing
`readSecret`/`resolveSecret` string/null/empty-string, source order and TTL behavior
is preserved. Missing record IDs, env/test/older reader surfaces and bare-string
consumers remain unverified; no binding or pool certification is introduced.

The concrete backend consumer is `srv/lib/rebuild-trigger.js`, through
`srv/lib/github-app-token.js`:

| Path | Actual selected lifetime |
|---|---|
| PAT fallback | `withGithubToken` uses the core resolver's selected entry/epoch through tenant-setting resolution and the awaited dispatch, including bounded response-body settlement. |
| GitHub App enabled/available | Hold the selected installation token's own cache epoch, not a fabricated PAT-alias receipt. Invalidation/new mint cannot relabel older in-flight work or let a late mint re-cache an invalidated token. |
| Plain token callers | Supported unchanged; later lifetimes remain unknown and bare reads are counted only as observations. |
| Failure/timeout | Admin save remains fail-open. Diagnostic/alert text omits raw bodies/credential-bearing exceptions; ended local work is not a fence for a remote accepted dispatch or queued workflow. |

The existing App-first/PAT-fallback switch, App JWT format and token expiry policy,
debounce/merge/slugs/target-env behavior and default workflow/ref are unchanged.
This is the existing rebuild consumer, **not** a credential-rotation trigger or new
generic execution endpoint. Source reads, token minting and workflow dispatch in
tests are explicitly mocked; no live operation occurred.

`githubTokenSnapshot` exposes only process/cache/count/source-kind observations,
with `identityVerified:false`, `poolDrainVerified:false`, `trackedWrappersOnly:true`
and `operationalReady:false`. Installation-token validity is not proof of signing-key
rotation or retirement; App config reads and all other bare consumers
still need actual lifetime/ownership/continuity review. Signing-key mint lifetimes
are now wired as described below. The separate core resolver
snapshot shows their untracked reads; neither snapshot is a complete consumer census.

The core barrel and backend shim expose the new names for the CF bundle fallback.
The required QA copy-closure audit found no missing runtime dependency: QA reaches
the core resolver through its content bundle and already ships core/content bundles.
An in-memory CF-style build from the current source confirms the new named exports,
without evaluating or writing generated bundles. Actual build/deployment/startup
acceptance is still separate. This worktree inherits workspace links to the parent
checkout; affected tests explicitly import current source rather than silently
testing older linked code. No dependencies, symlinks or parent files were changed.

Verification: **889 passed, one skipped across 44 scoped files**, including 14 new
backend source/native-reader/App/PAT/dispatch/body/bundle tests and 48 existing
rebuild/App/mail/reader regressions. Nine JS syntax checks, strict OpenSpec and
whitespace checks passed. CAP logging guidance was checked before backend changes;
no model/service API changed. Scoped CDS lint was attempted but ESLint remains
absent, not a lint pass. Initial inherited-link and cold dynamic-import mock issues
were corrected with explicit current-source fixtures and serial fake config warm-up;
the installation-token cache/race test remains cold. Alerts/settings/HTTP are mocked
in those fixtures; the first linked-export failure reached only a local SQLite
alert-settings lookup, which the final fixtures now isolate. No live credential/token mint/dispatch/native DB call, provisioning,
generated bundle write, native acceptance or deployment occurred.
The redacted secret scan initially flagged an existing PEM placeholder comment;
the example was reworded without changing parsing behavior or suppressing the rule.
The final scan across all 13 changed files passed.

## Actual signing-key mint lifetime

The GitHub App minter now wraps `TUTORIALS_APP_PRIVATE_KEY` with the shared
resolver's `withResolvedSecret` callback through JWT signing and installation-token
exchange/body completion. Invalidation/new source lookup cannot relabel a pending
old-key mint or end its observed use early. Configuration lookups still start in
parallel, and all pending configuration work is awaited even on failure; the App
JWT format, PEM normalization, token expiry and App/PAT fail-open behavior remain.

Each newly minted private token record carries an observed `signingKey` containing
only its source cache epoch and whitelisted source metadata. The token cache,
tracked token uses and defensive snapshots retain that association from mint time;
they never infer it from whichever key happens to be cached later. Older/primed
tokens keep a null association. No private key, token, JWT, source payload or
value-derived fingerprint is in those observations.

This is **local observed provenance, not attestation or retirement proof**. Ending
the signing operation does not invalidate an installation token minted with that
key. Cached or in-flight older tokens still require approved validity/drain/
continuity checks, and all other signing-key copies/consumers, config reads, pools,
native binding/response identity and complete runtime scope remain unverified.
Snapshots continue to report `identityVerified:false`, `poolDrainVerified:false`
and `operationalReady:false`; no new key rotation, endpoint or registration exists.

Tests use generated local RSA keys, exact cached-source readers and mocked exchange
responses. They cover key invalidation while a body waits, old/new token-source
associations, concurrent mints, failure cleanup, unknown older provenance and
defensive secret-free metadata. They do not create an App or mint a real token.

Verification: **895 passed, one skipped across 45 scoped files**, including six
new signing-key/source-association tests. Three JS syntax checks, strict OpenSpec
and whitespace checks passed. An initial concurrent fixture assumed caller order
matched RSA-signing/request order; it now awaits whichever response completes and
settles both mints without clearing pending-work counters. The QA closure recheck
found no new import/copy gap. No model/API/dependency/authority change, live key
read/mint, credential persistence/retirement, native acceptance or deployment occurred.
An existing PEM example in legacy test comments triggered the redacted scan; the
comments were reworded without suppressions or changing generated-key assertions.

## Actual SMTP transport observations

`srv/lib/mail-client.js` now captures the five SMTP source-entry observations
while constructing a transport and gives each actual transport cache entry a
local epoch. Sends and failed-email retries track the exact selected transport
through awaited `sendMail`/retry work; they do not re-resolve a newer password
merely to make an old cached transport look current.

Transport/source/From associations remain attached to old in-flight sends when
cache expiry constructs a newer transport. Hot transports keep the existing
five-minute behavior even if a resolver alias changes. Per-transport counters
are metadata only; active maps/snapshots contain no transport/auth objects,
passwords, host/user/from configuration values or credential-derived hashes.
Sequential source selection, source fallback, port/TLS defaults, templates,
recipient formatting and retry/max-retry behavior remain unchanged. Late
construction cannot undo a newer/reset cache entry.

The existing no-transport response/queue behavior remains; send failure diagnostics
now return/store/log a bounded safe failure description (and whitelisted error
code), not raw SMTP response text that might contain credentials. No message
recipient/subject/body content is changed by this diagnostic sanitization.

`mailTransportSnapshot()` returns process/cache/source/count observations only,
with `identityVerified:false`, `poolDrainVerified:false`, `operationalReady:false`.
Source epochs are observations from construction, not binding/source authority or
atomic five-field cutover proof. The existing managed mail-binding fallback is
explicitly uncorrelated (`sources:{}`); no fake credential-source mapping is made.

**SMTP acceptance is not recipient delivery or verified pool/socket drain.** The
transport still caches private auth material, and other copies/sockets/background
delivery/consumers require reviewed continuity and lifetime verification. This
increment does not close/cancel transports, rotate credentials, expose a control
endpoint or enable a coordinated scope. Native identity/source/probe integration
and full isolated acceptance remain open. Tests use fake mail transports, generated
IDs and mocked CQL/settings/source callbacks only; no live mail/binding/DB operation.

Verification: **923 passed, one skipped across 48 scoped files**, including nine
new SMTP transport/send/retry tests and 27 existing SMTP/template/recipient tests.
Three JS syntax checks, strict OpenSpec and whitespace checks passed. CAP model
lookup still encounters the duplicate DeveloperService artifact; scoped inspection
and released CQL guidance followed that failure. No model field/service API changed.
Scoped CDS lint was attempted but remains unavailable without ESLint. QA closure
recheck found no copy/import gap; no dependencies or generated bundles changed.
No live send/credential read/write, transport cancel/drain, native acceptance or
deployment occurred. Existing CAP served-listener warning remains unsuppressed.

## Actual-cache-only access for private probes

The backend core resolver and approuter resolver now expose
`withCachedSecret(alias, expectedCacheEpoch, action)` for trusted in-process
integration. It reads only the existing eligible cached entry; it never imports
the Credential Store reader, performs a source lookup, uses an environment fallback,
re-primes a cache or manufactures an epoch to satisfy the probe.

The requested epoch must match the actual entry before access. Missing, expired or
invalid cache/epoch state rejects before the action. The selected entry remains
use-tracked while the callback awaits. Afterward, invalidation/replacement, expiry,
material mutation or source-metadata drift rejects the callback result instead of
returning a proof for changed state; counts still settle in `finally`. Existing
`resolveSecret` and `withResolvedSecret` source/fallback behavior is unchanged.

This is **private access, not authorization or a probe endpoint**. Cache epochs
are observable local IDs, not access capabilities. An actual receiver still needs
approved scope/native identity, response signing/authentication, bounded callbacks,
provider/source/version mapping and pool/drain admission. Callback material is
sensitive, must remain in memory and must not be retained or logged. The observer's
identity/pool/full-consumer/live-readiness flags remain unverified.

Tests feed these actual cached values into the existing transient runtime proof
primitive. A stale cache does not match the expected replacement even when a newer
store/env value is available; the real current cached material can match without
copying comparison/token/private-value artifacts into receipts. The injected test
identity/channel/authentication callbacks are mocks, not live authority. Cached
SMTP transports and installation-token/signing caches are separate holders and
are not silently certified by this resolver-only callback.

The current-source core barrel/bundle exposes the new name; the QA audit requires
no file-copy change. The QA shim's existing caller uses only ordinary resolution,
so it is not expanded into a probe surface. No generated bundle execution/write,
HTTP endpoint, reload, credential mutation, signer/host provision or deployment.

Verification: **940 passed, one skipped across 49 scoped files**, including 17 new
actual-cache/proof/bundle tests. Five JS syntax checks, strict OpenSpec and whitespace
checks passed. QA closure requires no copy change; current-source in-memory bundle
exports are verified. Native source/HTTP/default binding reads are disabled in the
new fixtures. No model/CAP API/dependency change, new lint/native acceptance claim,
credential read/write outside fake cache, authority, reload or deployment occurred.

## Separate cache-only installation-token and SMTP holder access

`srv/lib/github-app-token.js` exposes
`withCachedInstallationToken(expectedCacheEpoch, action)`, and
`srv/lib/mail-client.js` exposes
`withCachedMailTransport(expectedTransportEpoch, action)`. These trusted in-process
callbacks select only an existing eligible holder with its existing opaque epoch;
they never look up configuration/keys, mint a token, fall back to a PAT/binding,
rebuild a transport or manufacture an epoch. The SMTP callback does not call
`verify`, `sendMail` or `close` automatically.

The token callback receives the actual cached token and defensive source-kind/
cache-epoch/signing-key observations. The SMTP callback receives the actual cached
transport and defensive transport-epoch/source-kind/source observations, not copied
SMTP credentials. Uses join the existing `activeUses`/`activeSends` counters through
awaited callback settlement. Those counters include private holder callbacks as
well as ordinary token uses/mail sends; they do not count native sockets or
detached/background operations. Concurrent callbacks settle independently.

Missing, malformed/wrong epoch or expired state rejects before invoking the action
with `TOKEN_CACHE_NOT_CURRENT` or `TRANSPORT_CACHE_NOT_CURRENT`. After successful
callback settlement, token/transport replacement, expiry, generation or observed
source drift rejects the late result. Same-epoch token value/expiry changes and
SMTP transport identity/From/resolution-time changes also reject. Counters settle
in `finally`, including action rejection; callback errors remain private to their
trusted caller, which must sanitize them before any external logging/receipt.
Ordinary flag-gated mint/PAT fallback and mail source/TTL/template/retry paths retain
their existing behavior.

**Holder selection is not authentication or drain proof.** Installation tokens are
derived credentials, not the App signing key; unknown older token/key associations
remain null. A selected transport object and its recorded source observations do
not attest its mutable internal auth/configuration, SMTP sockets, accepted mail or
recipient delivery. No native pool/socket drain or replacement authentication is
certified. All snapshot identity/pool/operational flags remain false.

These callbacks are not authorization capabilities, remote receivers or complete
runtime proofs. Approved identity/source/reference mapping, callback timeouts and
full operation/body settlement, native bounded functional/authentication/pool
checks, signed responses, instance discovery and continuity acceptance remain
required. Callbacks must keep material/transport references/results private and
must not retain them or detach work. No token/key retirement or transport closing
is introduced. Tests use fake caches/transports and a generated local RSA key with
mocked token exchange only; external HTTP, native bindings and DB reads are disabled.
QA closure recheck requires no new copy/barrel/dependency or generated bundle change.

Verification: **964 passed, one skipped across 50 scoped files**, including 24 new
holder-access tests. Three JS syntax checks, strict OpenSpec and whitespace checks
passed; redacted Gitleaks passed across all seven changed files. Structural diff and
focused safeguard review found no blocking issue; final targeted/progress rerun:
40 passed across four files. Existing CAP served-listener warning remains unsuppressed. No model/CAP API
change or new lint/native acceptance claim. No live credential/config/key read,
token exchange/mail send/DB operation, transport close/cancel, endpoint/identity/
signer/fixture provision, reload, provider mutation or deployment occurred. Task 4.4
remains partial, formal progress **14/28**.

## Remaining scope and acceptance gates

Task 4.4 remains open: implement/review actual CF/runtime instance discovery and
routing, remaining resolver/pool instrumentation and identity/response authority,
functional probes and safe reload/drain/continuity semantics. Recheck instance and
epoch changes before retirement and after restart through the admitted runner;
stored receipt metadata alone cannot detect later scaling.

No new default environment/binding lookup, CLI/HTTP probe, public management trigger,
key provisioning or operational registration is introduced. All new tests use
fake instance sets/cached materials, generated keys and mocked transports. Keep
unmapped and unsupported consumers blocked. See [progress](credential-rotation-progress.md).

## Controlled per-process state helper

`createRuntimeCredentialState` in `scripts/lib/credential-runtime-state.mjs` adds
the local cache/epoch/old-work state behind those proofs. It is **not wired into
the live backend/approuter resolvers or pools**, has no public endpoint/default
source, and creates no keys or credentials. It requires explicit instance identity,
scoped `readSource`, functional `authenticate`, `assertAdmission`, actual `drainPool`
and approved `signResponse` callbacks.

| Method | Contract |
|---|---|
| `initialize({expectedSourceVersion})` | Read/authenticate/recheck the exact approved source version and material, then establish an in-memory cache epoch; no tracking timestamp or automatic pool-drain claim. |
| `withCredential(action)` | Trusted in-process use of the current cached material; track its full awaited lifetime against that cache entry. No HTTP credential getter is provided. |
| `reload({expectedSourceVersion})` | Serialize the switch, verify admission/authentication and re-read source version/material. Preserve old cached availability on pre-switch failure; invalidate drain on a successful switch. |
| `drain()` | Refuse a drained result while old tracked uses remain. Verify actual old pools through the required callback and recheck admission before advancing pool epoch/clearing old-version metadata. |
| `snapshot()` / `status()` | Instance/epoch or count/boolean metadata only, never material/value fingerprints. |
| `prove(ticket)` | Authenticate and compare using the **actual cached entry**, sign only the private proof response, and reject an instance/cache/pool change during proof creation. |

Old tracked work retains its captured value until it finishes; new work uses the
new cached value. A source update alone cannot make an old cache's proof look new.
Old material references are cleared after their tracked use count reaches zero,
while old source-version metadata remains until the pool check succeeds. Current
replacement work need not be canceled just to retire old pool/use state.

This requires proper wrapping of **all** credential-bearing request/connection
lifetimes: returning before work finishes, retaining material for later untracked
use or lying about pools cannot certify drain. Actual source-version authority,
in-flight/pool instrumentation, native runtime identity, signed-response authority
and admitted mutation ownership must be implemented/reviewed in the live adapter.
The callback mocks in tests do not supply that authority. Remote/source write
fencing is still required; repeated reads are not a distributed CAS transaction.

Same-version identical reloads preserve cache epoch; changed material under the
same version, a newer source/version during admission or authentication, concurrent
switches and lost admission are rejected. A failed pool check leaves drain false.
Restart creates a new incarnation/state that must initialize and pass fresh proofs.
The helper does not persist material, manufacture before-history, create dual-token
backend acceptance, restore a retired key or choose its own scope/signing authority.

Task 4.4 remains partial: the local state/proof implementation is testable, but
actual backend/approuter source/resolver/pool wiring, identity discovery/routing,
safe provider continuity, fencing and full isolated DEV acceptance remain open.

The local state helper adds 15 tests; the final scoped regression passes 643 tests
across 31 files with one skipped. Generated local keys and fake source/pool/admission
functions only. Syntax/OpenSpec/whitespace checks pass; no new CDS model/lint/native
runtime acceptance result is claimed. Existing CAP served-listener warning remains
unsuppressed.

The final regression passes **628 tests across 30 scoped files**, with one skipped;
20 runtime-specific tests pass. Three changed JS files pass syntax checks; strict
OpenSpec and whitespace checks pass. The existing combined CAP served-listener
warning remains unsuppressed. No CDS model changes or new passing lint/CF/runtime
acceptance result is claimed.
