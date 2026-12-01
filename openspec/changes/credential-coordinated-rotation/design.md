## Context

`credential-rotation-ai-author.mjs` coordinates a CF AI Core key and one GitHub repository secret using leases, workflow proofs, queue draining, and baseline checks. Its completion records CF annotations, not HANA `Secrets` history. Admin `setSecretValue`/`rotateSecretValue` writes Credential Store, verifies read-back, invalidates local caches, emits audit events, and then stamps HANA; a later HANA failure cannot roll back the external store. This is not a distributed transaction. Registered consumer file paths do not prove which deployed instances or external secret copies exist.

The requirement is operational readiness before further real use, not a promise that discovery can find arbitrary hidden copies. Operator-approved changes, 21/30-day policy, no secret logging, environment isolation, and availability preservation remain mandatory. The existing DEV deployment installs monitoring only and is not acceptance of the coordinated tool.

## Goals / Non-Goals

**Goals:**
- Make completion mean verified propagation to the entire approved dependency scope, reconciled tracking, and proven retirement.
- Fail before mutation if any destination, consumer, provider capability, or recovery path is unimplemented/unmapped.
- Preserve independent old/new credentials through verification and recover partial writes without blind overwrites.
- Prevent Admin or legacy CLI paths from bypassing the same readiness policy.

**Non-Goals:**
- Unattended changes, broad CF credentials in the backend, automatic PROD cutovers, or discovery asserted as proof of no hidden consumers.
- Copying credentials to every environment by default. Only destinations that actually share the selected credential belong to the transaction scope.
- Generic automatic rotation of encryption keys, salts, signing keys, HANA bindings, or credentials without provider-specific continuity support.
- Writing values or credential-derived fingerprints into checkpoints, logs, manifests, or source control. Secret destinations are explicitly approved; local file writers are not implicitly authorized.

## Decisions

### 1. Approved dependency manifest, separate from the alias catalogue

Keep the existing public registry as discovery hints. Introduce a validated metadata-only manifest containing credential identity, provider/service identifiers, scope/environment, owner approval, concrete destinations and consumer instances, required operations/probes, tracking targets, continuity/drain policy, and evidence validity rules. Each store target specifies its namespace/alias or GitHub repository/environment/organization scope explicitly. Model relationships rather than assuming every instance uses the same credential.

Discovery compares approved scope with live metadata and reviewed source references. Missing destinations, indirect workflow forwarding, unreviewed local copies, unmapped bindings, unknown owners, and drift invalidate readiness. Exclusions require owner-backed evidence that the resource does not consume this credential, not a generic override flag.

Alternative: treat registry paths or `--confirm-consumers ci-only` as exhaustive. Rejected because neither proves deployed/external copy coverage. Approval is necessary for discovery limits but never substitutes for a required executable verification.

### 2. Small coordinator with explicit adapter capabilities

Reuse existing AI provider/GitHub proofs and locking where possible; do not rewrite working lease and queue protections. Adapters expose narrowly scoped readiness, prepare, propagate, verify, recover, and retirement capabilities. Only available capabilities can satisfy a manifest. Begin with Credential Store destinations, GitHub repository-secret destinations, environment-specific CAP metadata reconciliation, and reviewed runtime verification/reload. A provider lacking overlap, revocation, or an implementable drain protocol stays plan-only.

Credential Store credentials come from approved runner bindings; namespace and environment are verified before access. GitHub write-only secrets require a trusted consumer proof, not a secret update timestamp. Local copies, org/environment secrets, service bindings and provider-specific keys are explicit required targets when discovered; unsupported targets block the entire selected rotation.

Alternative: a generic loop setting strings in stores. Rejected because a write does not prove consumption, cache flush is instance-local, and provider retirement/rollback semantics differ.

GitHub proof transport uses a controlled-runner-only receiver with short-lived, one-use audiences/challenges. Verify signed GitHub OIDC identity (immutable repository/owner IDs, workflow and commit pins, ref, run/attempt, runner/environment/reusable policy) and an in-memory keyed comparison bound to the core request and reported authentication result. Persist only the core metadata receipt, never JWTs or comparison bytes/artifacts. Receiver restart expires pending proof requests; replay uses a new challenge. Allocated requests must be bound to an authenticated dispatch run before acceptance. No public backend management credentials or live receiver is introduced by the primitive implementation.

Private `CredentialRotationProofJournals` supplies atomic native-DB backing for logical journal metadata. An existing validated parent run and explicit DB/repository scope authority are mandatory. Initialization is separate and limited to a new empty parent; updates retain tracked runs/bindings and resolve pending requests only through a matching binding. Lost replies use exact revision/read-back under fresh authority without repeating transforms or dispatches. Known unresolved journal requests block recording whole-run completion, not recording an already-irreversible retirement fact. This metadata backend is not a distributed execution lease, external-write fence or live-admission registry.

Private `CredentialRotationProviderJournals` retains exact provider deletion intents/native keys and accepted job UUIDs under the existing parent run and approved DB/provider mapping. A new reservation commits before native HTTP; only an acknowledged first insertion grants dispatch. Existing or ambiguously acknowledged reservations never authorize retry. Accepted job binding is immutable and lost metadata replies use exact revision/read-back; unknown job IDs remain unresolved with no reset/adoption API. AI Core terminal recording requires matching journal coverage, while irreversible retirement facts may still be stored. Native clients hydrate earlier jobs, and release witnesses read provider history without reacquiring ownership. Job identity alone is not native completion/rejection or external fencing; live scope/authority, unknown-job recovery, transient material handoff and HANA acceptance remain open.

### 3. Resumable lifecycle with strict retirement and completion predicates

Lifecycle: `planned → ready → replacement-prepared → propagating → consumers-verified → metadata-reconciled → retirement-approved → retiring → retirement-verified → completed`.

Before each side effect, save metadata-only intent and recheck scope, approval, active-run ownership and drift. Save a receipt afterward. Ambiguous writes enter `reconciliation-required`; they never become successful from an HTTP status alone. Resume re-reads destination state or reruns fresh consumer proofs instead of repeating a blind write. Bind evidence to run, immutable manifest version, destination/consumer identity and fresh challenge. Recheck freshness immediately before retirement and after restart.

The retirement predicate requires every required destination and consumer verified, drain complete, tracking reconciled, replacement authenticated, unchanged scope, and explicit operator approval. The completion predicate additionally requires old credential rejected/retired according to the provider, post-retirement consumer checks, final tracking reconciliation, and no outstanding cleanup or reconciliation intents.

HANA `lastRotatedAt` is written only after verified propagation, not on replacement creation. Completion is an independent run status; `lastRotatedAt` alone is never evidence of retirement. Final status must survive restart and be independently verifiable by monitoring. Select the smallest existing audit/checkpoint or additive metadata representation during implementation after CDS lookup; do not use expiry fields for operational state.

Selected target-history representation: private `CredentialRotationTracking`, keyed by run/target, stores immutable original metadata, expected current metadata/version, concrete DB binding/schema/row identity and a typed receipt ledger. `Secrets` and the corresponding history/receipt update atomically through an explicit admitted DB service. Target stages distinguish baseline, cutover, restored-original and post-retirement reconciliation; none claims whole-run completion. Separate private `CredentialRotationRuns` stores the validated full version-2 checkpoint and manifest with conditional revision/read-back, immutable scope/references, sticky retirement/direction and terminal protection. Independently authorized status reads expose only validated recorded state and never enable operational use. Live persistence/monitoring/admission integration remains follow-up work, not a JSON or timestamp-based completion claim.

The internal execution-renewal contract verifies a dedicated short-lived signed grant against explicit trusted authority/audience and current admitted actor/lease identity. It binds the unchanged run, manifest, original approval/owner and lease epoch, and returns a process-local non-serializable authorization capability with public audit metadata only. Core and adapter approval guards can use it after the original window expires; all ownership, scope, evidence, retirement and acceptance gates remain mandatory. Actual issuer/operator/lease identity registration and distributed admission still require implementation/approval before live use.

The native central ownership primitive uses existing public-resource identities plus consumer-resource identities, ignoring logical environment labels for shared physical targets. It atomically acquires the whole registered set, returns a frozen actor/lease/epoch identity, and verifies current ownership/expiry for core guards and heartbeat/release. Expired held rows require separately reviewed fencing rather than automatic takeover, including by the same actor. Release requires authenticated quiescence before/after the transaction. Every participant sharing a target must use the same approved authority/database; separate schemas or callback mocks are not cross-environment coordination. Actual authority, heartbeat/quiescence/fencing wiring and HANA/cluster acceptance remain open.

The supervisor starts bounded heartbeat/deadline tracking only for one explicit action. Failed/hung renewal fences execution and preserves late/in-flight work as unsettled rather than treating abort as rollback. A native read-only quiescence witness binds run/scope/identity/resources and stable core/journal snapshots with no unresolved intents/dispatches, plus required external-work verification. Lease checks inside metadata transactions use a separate approved control service/pool; release must not recursively acquire lease locks through logical-journal readers. Nonblocking adapters and actual external supervision/authority still require live admission/acceptance.

The coordinated GitHub default writer uses an asynchronous child process with stdin-only material and discarded output, preserving event-loop heartbeats. It waits for flush/successful close, sanitizes timeout/process failures and does not retry. Local writer quiescence remains false for an unclosed child after timeout; neither local close nor termination proves an uncertain remote write is fenced. Legacy/injected synchronous paths and actual CLI/API/worker behavior still require separate acceptance.

### 4. Runtime continuity is measured per consumer, not assumed

The local `invalidateSecret` call is insufficient for other processes. Runtime adapters must enumerate approved app/process instances and either verify a safe version-aware reload or enforce bounded cache/connection-pool drain plus replacement-identity probes. Verify instances handling traffic, and handle scale/restart changes by invalidating the previous proof set. CI consumers retain the existing stable queue drain and trusted workflow verification. Do not cancel jobs or restart every app indiscriminately.

Provider-specific signing/JWKS overlap, encryption-key retention, and salt semantics require a tested continuity adapter. No generic string replacement can certify these cases.

The initial runtime adapter is verification-only. It binds one-use transient material comparison proofs to the exact declared slot/incarnation/cache/pool epochs and authenticated response body, and checks the complete snapshot before/after probes. Each consumer receipt covers only its selected instance; aggregate drain probes every instance. Stale/missing/scaled/restarted/changed-epoch instances block progress. Actual native routing/identity, epoch instrumentation and version-aware reload/continuity remain separate implementation/admission requirements, not inferred from signed labels or successful store reads.

The local per-process state helper supplies cache/use/pool epoch mechanics: admitted version/authentication/material rechecks before switch, serialized reload, captured old work retained until settled, and actual pool-drain callback before clearing old-version metadata/advancing epoch. Proofs use the cached entry rather than a fresh source fetch. It does not wire live resolvers/pools or provide remote source fencing, native signing identity or dual-key acceptance; those remain mandatory live-adapter/acceptance work.

The first actual runtime wiring adds approuter cache/source observations and awaited per-entry use tracking to the image-healing POST through response-body settlement. Resolution, fallback, bearer/dedup/fire-and-forget behavior remains unchanged; late pre-invalidation responses cannot re-cache old data, while their original caller's work retains its own epoch. Observations contain only opaque record/cache/process IDs and counts, never material/fingerprints or raw errors. Binding ambiguity/env fallback and bare-string consumers remain unverified, pool drain is never inferred, and no signed probe/reload endpoint is exposed. Backend/pool/native identity/complete-scope integration and live acceptance remain open.

The shared backend resolver also tracks exact selected entries and opaque native record observations. The existing rebuild dispatcher uses an awaited GitHub-token wrapper: PAT fallback binds the resolver entry, while an App installation token has its own cache/use epoch and is not mislabeled as PAT consumption. Late invalidated mints do not re-cache stale tokens. Dispatch-body settlement and sanitized failure alerts preserve local lifetime/privacy without claiming remote fencing, signing-key drain or all-consumer acceptance. Bundle exports and QA closure are checked locally; native identity/source/pool/multi-instance integration and live deployment/acceptance remain open.

The actual App minter wraps its selected signing-key entry through signing and exchange/body completion. Newly minted/cached/in-flight installation tokens retain only the observed signing-source epoch/metadata from that mint, never a later key's labels; older tokens remain unassociated. This is local provenance, not native attestation or proof that key retirement invalidates derived tokens. Other consumers, config/pool lifetimes, native authority, full continuity/drain and live acceptance remain mandatory.

The SMTP client captures source observations at actual transport construction and tracks each selected cached transport through awaited sends/retries, preserving older in-flight transport/From/source associations across refresh. New resolver metadata cannot relabel an old cached transport. Snapshots/counters exclude auth/configuration values; safe diagnostics replace credential-bearing SMTP errors in logs/returns/retry storage. Source/default/template/retry behavior remains, with no transport cancellation or delivery/pool/binding proof. Native identity/source/continuity and full scope acceptance remain open.

Actual resolver cache-only callbacks bind a requested existing cache epoch and tracked private material without refreshing/falling back to a newer source. Invalidation/replacement, expiry or material/source drift before completion rejects the result, while old-use counts remain tracked until settled. Tests connect actual cache material to the transient proof primitive so stale caches cannot masquerade as replacement by directly reading the store. This is not authorization, a public probe, native identity or pool/other-holder certification; live receiver/scope/signing/continuity admission remains open.

Separate cache-only installation-token and SMTP callbacks select actual eligible existing holders without mint/config/PAT/binding fallback or transport rebuild. Their awaited work shares actual holder counters and rejects late epoch/expiry/generation/material identity/observed source changes (including token expiry and SMTP From/resolution-time drift). Installation-token provenance is observed, not signing-key validity/retirement proof; transport identity is not attestation of mutable internal authentication, sockets or delivery. They do not automatically verify/send/close, authorize callers, bound detached work or certify native identity/source/pool/continuity. Approved bounded callbacks, native receiver authority and complete-scope acceptance remain required.

The prepared AI Core lifecycle adapter uses fresh independent binding-secret authentication and exact key UUID deletion/rejection, not deletion status as proof. Its explicit asynchronous CF transport validates the pinned native service/space/plan/offering/broker chain and stable visible key pagination; exact-key details remain transient. Managed-delete jobs and local activity are tracked without automatic retries, and uncertain dispatch has a sticky local cleanup/deletion fence. Quiescence requires native terminal-job rereads and external-work verification even after a new client loses local job memory. Complete visibility, approved unknown-job/transient material recovery, issuance, live identity/admission/fencing and full-scope acceptance remain mandatory unimplemented integration obligations; neither callbacks nor a new client establish them.

### 5. Shared safety policy for CLI and Admin entry points

Read-only inventory, metadata edits, and isolated canary cleanup remain available. Operational CLI apply/retire paths require the new complete-scope readiness contract. Existing completed checkpoints remain readable but do not acquire new evidence automatically.

Admin self-generated rotation and credential clearing remain blocked until managed rotation can use an approved controlled runner. Authorized manual `setSecretValue` updates remain available independently as store-only changes: verify read-back, invalidate local resolver/presence/App-token caches, audit the write and warn that other copies/cached consumers remain the operator's responsibility. Preserve existing verified rotation history; do not stamp `lastRotatedAt` or announce coordinated completion. Existing `@requires`/`@restrict` protections and externally managed alias restrictions remain intact. A future live coordinator must admit/fence these manual writers through the same approved authority; their restored availability is not evidence of closed admission or live readiness. Do not embed CF/GitHub management authority in the public service.

### 6. Recovery rather than fictitious atomicity

Maintain old/new provider overlap until all consumers pass. On partial propagation, retain both, expose the failed destination and safe next step, and stop before retirement. Recovery reacquires run ownership and proves current identity before updating. Where rollback is supported, restore every changed destination, reload/drain every affected consumer, verify the restored identity, reconcile metadata to verified history, then remove the unused replacement. A concurrent unrelated write blocks recovery.

After old-provider revocation, rollback to that credential is impossible: preserve the active replacement and use forward recovery. Re-obtain values only from approved bindings/provider access or an approved transient secret handoff; never persist rollback plaintext. A provider for which recoverability cannot be established blocks readiness.

The local AI Core material session warms both pinned native binding-secret references with fresh authentication and native/journal rechecks before deletion reservation. It pins the run/native transport/lease identity, retains bounded private buffers under a fixed timer, and rechecks admission/expiry around reads and OAuth/API requests. Status is metadata only, not approval; close/expiry/conflict drops buffers without provider mutation, and late work cannot refill a closed session. It cannot survive process loss, import material from checkpoint JSON, adopt a new lease identity or provide authenticated remote handoff. Complete-scope live readiness still requires an approved custody/recovery host and sufficient lifetime before retirement, not an in-memory helper substituted for restart recovery.

## Risks / Trade-offs

- Hidden copies → explicit owner-reviewed scope and discovery limits; unsupported or unknown copies block, rather than claiming global discovery.
- Cross-environment shared credentials → approve each concrete target and test continuity separately; no automatic scope expansion.
- Metadata outage after store write → durable intent, externally verified receipts, explicit reconciliation-required status and blocked retirement/completion.
- Multiple caches/instances or scale changes → per-consumer proof and scope revalidation; one local invalidation is not enough.
- GitHub values cannot be read back → existing trusted challenge proof and drift checks; store update time is not verification.
- Credential Store access could expose values → in-memory comparisons only, redacted error contracts, no tracing or credential hashes in new checkpoints.
- Safety gating disrupts existing manual rotation → preserve read-only/metadata operations and document reviewed provisioning/repair separately; fail visibly instead of silently losing propagation.
- Provider has no overlap/rollback → require a specific reviewed availability/drain plan or leave blocked.
- A frozen manifest's approval expires during interruption → remain fail-closed; add authenticated, identity-bound approval renewal/admission before live use, not a force flag or unaudited manifest-hash rewrite.

- App-owned publishing bearer is currently a single resolved token → prepared provider references alone do not establish backend overlap; require tested dual-key acceptance or complete consumer drain before live propagation.

## Migration Plan

1. Add tests and a fail-closed operational-use gate before enabling further real tool rotations. No feature flag that simply bypasses missing coverage.
2. Build manifest validation and coordinator with fake adapters and injected faults. Keep executable capabilities disabled until corresponding verification/recovery tests pass.
3. Add scoped destination/consumer adapters and guarded metadata reconciliation. Validate environment bindings independently from `cf target`.
4. Update both CLI and Admin safety paths and monitoring language on a development branch from `origin/DEV`; open its PR against `DEV`. After review/merge, deploy fresh `origin/DEV` with the full deploy-watcher flow; deployment itself rotates nothing. Only after DEV testing/approval, promote `DEV` to `main` through a separate PR before any approved production deployment.
5. Rehearse an isolated DEV credential with all relevant store destinations, multiple runtime consumers, CI proof, HANA reconciliation, induced failure/restart and rollback. Obtain separate live-rehearsal approval; never reuse production/shared credentials as test fixtures.
6. Enable operational use only for full manifest scopes with approved acceptance evidence. Unsupported scopes remain blocked. A deploy rollback can remove executable access but must not undo external credential writes; recovery uses recorded intents.

## Open Questions

- Confirm owners and concrete deployed/external copies for every credential proposed for use; the existing inventory has large ownership/history gaps.
- Select the first isolated DEV acceptance fixture and its GitHub/Credential Store/tracking/consumer targets; none is authorized by this proposal.
- Establish least-privilege runner bindings and permission to reconcile the correct environment's metadata; the workstation hybrid profile may target PROD.
- Determine approved runtime identity probes and reload/drain semantics for each active app, QA channel, pool and signer.
- Determine which initial provisioning/emergency repair workflows must remain available without presenting them as coordinated rotation.
- Approve and integrate the authority/operator/lease identity configuration for signed frozen-scope renewal, without accepting user-selected signing keys, weakening scope binding or enabling unsigned JSON overrides.
