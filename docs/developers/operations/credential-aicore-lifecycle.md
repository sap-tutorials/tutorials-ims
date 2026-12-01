# AI Core prepared-key lifecycle component

**Internal component, not enabled for live rotation.**
`scripts/lib/credential-aicore-adapter.mjs` connects explicitly prepared old and
replacement references to the coordinator's provider operations. It creates no
service/key/runner, reads no environment credentials and supplies no default CF
client or operational command. Passing mocks is not native acceptance or authority.

## Implemented contract

| Operation | Evidence/action |
|---|---|
| `provider-old`, `provider-new` | Exact native managed-service/key mapping, distinct binding-secret OAuth clients, fresh token **and** AI Core resource-group read. |
| `provider-post-retire` | Replacement still present/succeeded and authenticates with a fresh read-only API check; original material mapping is still required. |
| `retire-old` | Core full-scope/overlap/separate retirement-approval gates, fresh survivor/old authentication and admission, one-use local reconciliation ticket, deletion of only the pinned old UUID, then native absence **and** fresh `invalid_client` rejection **and** replacement authentication. |
| `old-rejected` | Fresh old-client token rejection (HTTP 400/401 with `invalid_client`), exact native absence and replacement functionality; deletion success alone is insufficient. |
| `remove-unused-replacement` | Core full-scope rollback gates before revocation; old functionality, exact replacement deletion/rejection, survivor preserved. |
| `cleanup` | Read-only absence/rejection/survivor checks plus explicit provider-work quiescence. No generic key/runner/lease cleanup or replacement deletion. |

Receipts contain only core run/scope/operation/intent/challenge/reference/time and a
random proof UUID. No native payload, credential, access token, comparison result
artifact or credential-derived fingerprint is stored. Material comparison is in
memory; temporary comparison buffers are cleared (JavaScript strings cannot be
guaranteed erased). Errors carry sanitized codes, never raw transport causes/bodies.

## Required injected dependencies (not implementations of live authority)

- **Frozen manifest/run/reference mapping:** provider type `ai-core`; resource is
  the exact approved service UUID. Reference UUIDs are opaque metadata, not native
  credentials. The private approved mapping must pin both distinct native key UUIDs
  and their service/space/environment; labels or names alone cannot establish it.
- **Explicit client scope:** `environment`, `spaceGuid`, `serviceGuid`,
  `oldKeyGuid`, `replacementKeyGuid`. Mutating this scope invalidates the adapter.
- **`client.readSnapshot()`:** returns `{ service, keys }` with native CF service
  and key metadata. The client must establish actual AI Core service offering,
  managed-service/space/binding identity and authorized complete paginated inventory
  under current native authority. Direct-key 404/permission errors cannot be mapped
   to absence; CF documents that 404 can also mean unreadable. An explicit native
   transport is now implemented/tested below, not live-admitted. Identity/type/relationship/duplicate/operation-state checks and
  post-authentication native rechecks are performed by the component.
- **`readMaterial(reference, expectedMapping)`:** transiently resolves
  `{ keyGuid, serviceGuid, credentials }` from approved sources/handoff. It must
  authenticate the mapping to the actual key—not attach fabricated metadata to
  arbitrary same-service credentials. Both original and replacement material must
  remain resolvable through final rejection/cleanup (and after process restart).
  Since CF details disappear after key deletion, a reviewed transient recovery
  path is mandatory **before** deletion. Missing old material blocks proof; the
  adapter never reconstructs it from a checkpoint or value fingerprint.
- **`assertAdmission(metadata)`:** exact run/frozen manifest/reference/native key
  map, current identity/ownership/lease epoch and operation-specific authority must
  be checked before and after each client/material/probe call. Retirement-time
  full-scope/drain/approval revalidation and external fencing are runner obligations;
  returning `true` from a callback is not their implementation. The core retains
  its original readiness/ownership guards. No JSON assertion enables CLI/Admin.
- **`fetcher`:** explicit async transport; there is no ambient default. Existing
  verified binding-secret validation/probe logic is reused: allowlisted HTTPS,
  manual redirects, bounded fresh OAuth client-credentials request and read-only
  `/v2/admin/resourceGroups`. X.509/instance-secret modes remain unsupported.
- **`client.deleteKey(nativeUuid)`:** explicitly authorized asynchronous deletion,
  without internal automatic retry, name lookup, wildcard or alternate-key adoption.
  Must integrate real provider job/work tracking and supervision. Managed-service
  deletion can return 202/job acceptance; the component does not treat that as proof.
- **`client.isWorkQuiescent()`:** must establish actual selected provider-work
  quiescence, including external/late jobs. This receipt does not release central
  leases or certify other adapters; durable run/journal/external-work release
   witnesses remain necessary.

## Native CF transport

**Implemented/tested, not live-admitted.**

`scripts/lib/credential-aicore-cf-client.mjs` exports `createAiCoreCfClient` for the
prepared-key adapter. No default fetch, CF CLI, workstation token/keyring, bindings,
key creation, generic request method or operational command is supplied.

Construction requires the exact five-field client scope above, an explicit SAP CF
HTTPS API origin, `pins` containing `servicePlanGuid`, `serviceOfferingGuid` and
`serviceBrokerGuid`, plus `tokenProvider`, `assertAccess`, `verifyExternalWork` and
`fetcher`. All UUID/host/scope validation happens before access. The returned client
and scope are frozen; unsupported hosts/environments/scopes remain blocked.

| Method | Native behavior and boundary |
|---|---|
| `readSnapshot()` | GET the pinned service/plan/offering chain; require managed/succeeded service in the approved space, pinned plan/offering/broker and offering name `aicore`. Read every key-filtered page (bounded to 2,000 keys), validate next-page scope/counts/duplicates and compare two projected native snapshots. Never follow arbitrary server links, convert a 404 into absence or include annotations/native payloads in returned evidence. |
| `readKeyMaterial(keyGuid)` | Only either pinned key UUID; require present/succeeded key, GET its exact `/details`, validate binding-secret credentials and recheck native snapshots. Return only the private binding material fields/mapping in memory. This does not preserve material after deletion or implement the required restart handoff. |
| `deleteKey(keyGuid)` | Only either pinned UUID under current operation authority, after fresh native scope/key checks. Exactly one DELETE per key per client; accept only managed-service 202 with a same-origin exact `/v3/jobs/<uuid>` Location. Discard the response body, retain job/key metadata in memory, never retry/poll automatically or report provider rejection from job acceptance. |
| `isWorkQuiescent()` | No active local operations/other witness, no uncertain deletion, all remembered jobs re-read as COMPLETE with no errors, affirmative external-work witness and a second job/admission check with unchanged local activity epoch. PROCESSING/POLLING/FAILED, missing/unreadable jobs, new activity or missing external proof block cleanup. |

`assertAccess` is called before token retrieval, before native HTTP dispatch and
after response consumption. It must bind its captured run/actor/lease to the
provided exact API/scope/pins/method/path and authorize that operation—not merely
recognize a service UUID. Transport requests use manual redirects, bounded native
fetch signals and bounded streamed JSON, with debug/insecure TLS rejected and
sanitized errors. The native client remains subject to core/provider admission,
supervision, approved token sourcing and complete-scope retirement gates.
The quiescence `/v3/jobs` access checks are admission markers, not a native job-list
request; only exact remembered job UUIDs are queried. The authority must explicitly
cover that scoped control check as well as the native request paths.

**Visibility is still an authority obligation.** CF explicitly lists only bindings
visible to the caller. Matching total counts and two stable pages prove a stable
visible result, not that the caller can see every binding/consumer. Approved native
identity/role coverage and owner-reviewed complete mapping must establish that.
No broad backend management token or JSON claim replaces those checks.

**Uncertain deletion has a sticky local latch.** Once DELETE dispatch may have
occurred, lost/invalid replies, wrong job Location or post-dispatch admission loss
cannot be cleared by read-back, timeout, process close or `verifyExternalWork:true`.
The adapter can settle its original intent with fresh native absence/client
rejection/survivor proofs, but that client still refuses cleanup and further
deletions. There is no reset/unfence method.

A reviewed restart/recovery must preserve the unchanged durable run/intent/native
reference mapping and reacquire approved authority plus transient old material.
A newly constructed client without the optional journal has no historical job memory; its required external
work verifier must cover durable/external/late jobs from **all earlier executors**,
not infer emptiness from `jobs: []`. Even a known COMPLETE job is not sufficient
to fence unknown earlier requests. The durable metadata component below now retains
attempts/jobs; live external recovery/fencing authority is still unimplemented and
cleanup stays blocked until it is genuinely established. Mocked same-run recovery
is not that authority.

The native API contracts were checked read-only against CF v3 documentation:
[service instance](https://v3-apidocs.cloudfoundry.org/version/3.200.0/index.html#the-service-instance-object),
[plan](https://v3-apidocs.cloudfoundry.org/version/3.200.0/index.html#the-service-plan-object),
[offering](https://v3-apidocs.cloudfoundry.org/version/3.200.0/index.html#the-service-offering-object),
[binding pagination/visibility](https://v3-apidocs.cloudfoundry.org/version/3.200.0/index.html#list-service-credential-bindings),
[deletion/details](https://v3-apidocs.cloudfoundry.org/version/3.200.0/index.html#delete-a-service-credential-binding)
and [job states](https://v3-apidocs.cloudfoundry.org/version/3.200.0/index.html#the-job-object).
SAP knowledge-server CF-resource search returned no match; its current BTP
guidance and the authoritative CF API reference were used. No live CF inspection
or token retrieval was performed.

## Durable provider deletion journal

`credential-provider-journal-store.mjs` supplies an explicit CAP database store for
the strict metadata schema in `credential-provider-journal.mjs`. Private
`CredentialRotationProviderJournals` stores one revisioned journal per parent run;
it has no service projection, credential fields or auto-provisioning path. The core
version-2 checkpoint is unchanged. This is tested with explicit SQLite-memory
fixtures, **not deployed or accepted on HANA**.

Construction pins the existing tracking DB binding/schema/row plus the complete
provider API/native key/plan/offering/broker/reference mapping and frozen run/manifest
identity. DB binding and native scope verification, current execution approval,
ownership and separately authorized reads are required. Live callbacks/lease identity
and binding authority still need approved implementations; a JSON scope is not one.

| Store method | Invariant |
|---|---|
| `initialize()` | Separate initialization for an existing new empty prepared parent only. Existing history is returned, never reset. Missing storage after work began is an error, not an empty journal. |
| `reserveDeletion(keyGuid)` | Requires the exact durable parent intent/operation/key/direction with `mayHaveExecuted:true`. Locks parent/journal and atomically inserts one immutable attempt per key, with `jobGuid:null`, **before HTTP dispatch**. Only an acknowledged new insertion returns `true`; existing reservations return no dispatch grant. A committed-but-lost reply never grants a retry. |
| `recordJob(keyGuid, jobGuid)` | Bind a native accepted job to the same still-pending parent intent and exact key. No fabricated alternate job, rebind or history deletion. A lost metadata reply settles only by exact revision/candidate read-back under fresh authority, without repeating a transform or native DELETE. |
| `read()` | Strict run/native/reference/time/metadata validation through a read-only transaction and separately authorized binding/scope access; no ownership/lease reacquisition. It preserves unknown attempts after process restart. |

The optional `journal` dependency of `createAiCoreCfClient` must match its frozen
native/API/pin scope. When supplied, the client reserves durably before dispatch,
records the native accepted job before returning, hydrates every earlier job at
quiescence and compares journal snapshots before/after verification. Missing or
unknown job identity blocks quiescence even if a caller returns `true` for external
work or the old process remembers an accepted job locally. No DELETE occurs on
reservation failure; failed job persistence retains the already-possible effect.

**No-journal clients remain the earlier local/mock contract, not a live-capable
fallback.** AI Core whole-run completion/rollback now requires an existing valid
provider journal with no unknown job IDs and a recorded attempt matching the terminal
provider receipt's intent. This checks history coverage, **not** provider rejection
or native job completion; those fresh native/consumer/external proofs remain required.
Unknown provider work does not prevent persisting an already-proven irreversible
retirement fact, but it prevents reporting terminal completion.

The release witness now requires the native provider store for AI Core. It reads
the journal without lease-acquiring logical readers, blocks unknown attempts,
passes all earlier provider attempts to the external-work verifier, and requires
stable run/journal snapshots before/after. The verifier must actually cover native
job state, unknown/late work and all relevant executors—not assert that a list is
empty. Use the separate approved control/metadata service pools described in the
lease runbook; read callbacks must not recursively acquire the release lease.

There is deliberately no clear/reset/unknown-job adoption operation. A reservation
with no job ID does not prove dispatch happened, but cannot safely authorize
automatic retry, rollback cleanup or release. Approved external fencing/native
job recovery remains open. Known job IDs survive restart; transient original
credential material does **not** live in this journal and still needs a separately
reviewed recovery path. Issuance, live authority, native HANA/cluster acceptance and
complete-scope enablement remain open. Historical AI CI records are not upgraded.

## Bounded in-process material retention

`credential-aicore-material-session.mjs` provides `createAiCoreMaterialSession` for
the prepared-key adapter's `readMaterial` callback. **Local custody only, not an
authenticated cross-process handoff, durable credential store or live readiness
capability.** It performs no provider mutation, file/DB secret write or environment
credential lookup. A successful warm-up never stamps rotation history.

Construction requires the frozen manifest, native provider journal, explicit native
client, pinned actor/lease/epoch identity, admission callback, explicit OAuth/API
transport and `retentionSeconds` (60–21,600). The session pins the journal's run,
manifest, references and native key/space/service mapping to the client's actual
immutable `source` metadata (`cfApi` and plan/offering/broker pins), not UUID labels
alone. Live client/identity/binding authority still requires reviewed implementation.

| Method | Boundary |
|---|---|
| `warmUp()` | Before any deletion reservation, fetch both exact native binding-secret records, require independent clients/secrets and matching approved endpoints, authenticate each with fresh OAuth and read-only AI Core API calls, and recheck native/journal snapshots before committing either retained copy. Partial failure exposes neither reference; ready sessions never re-snapshot/overwrite originals. |
| `readMaterial(reference, expectedMapping?)` | Only either pinned reference under current admission and matching run/native/role mapping when supplied by the adapter. Return a defensive private copy, not a receipt. Recheck admission/expiry/scope after copying; denied/closed/expired reads do not return the clone. No fallback to arbitrary files, metadata JSON or a newly selected native key. |
| `status()` | Secret-free session/run/manifest IDs, phase, own pending activity, expiry and retained-reference count; `operationalReady:false`. Ready means copies retained, not current provider/consumer authentication or full compliance. |
| `close()` | Clear retained buffers without deleting either provider key. In-flight warm/read callbacks remain busy until settled; late results cannot refill a closed session. |

The deadline is fixed at construction. A bounded unreferenced timer clears retained
buffers even when idle; wall-clock expiry checks also apply, and clock rollback
fences the session rather than extending it. No renewal/reset/import/export endpoint
exists. Warm-up rechecks admission before and after each OAuth/API HTTP call, so
expiry/admission loss during a token reply cannot authorize the subsequent API read.
Debug/insecure TLS paths are rejected before secret access.

The committed session cache uses private Buffers bounded to 64 KiB per record,
overwritten on close/expiry/conflict. In-flight JavaScript/native-response strings and
copies already returned to admitted callers **cannot be guaranteed erased or
revoked**. Callers must protect those copies, disable logging/dumps, fully await
credential-bearing use and integrate real supervisor/pool/request tracking. Session
busy counts its own warm/read methods, not all downstream consumer lifetimes; it is
not a lease-release or remote-quiescence proof. Admission denial blocks reads but
does not overwrite an already-retained original; only the same pinned identity is
presented for later revalidation, never an automatically adopted actor/lease epoch.

Pass `session.readMaterial` to the existing prepared-key lifecycle adapter only
after approved warm-up. The adapter still performs fresh provider authentication,
old-client rejection, native-key and full-scope/retirement guards. A retained original
can support those rejection probes after its native key is removed; it cannot make
the removed credential valid or authorize rollback after revocation.

**Restart remains a blocker.** A new session has no material, and the provider
journal contains only metadata. New warm-up is refused after any deletion reservation;
if the native original disappeared without retained custody, source read fails.
Closing/expiry/process loss can therefore make original rejection unavailable. An
accepted operational scope must establish a separately approved authenticated
handoff/custody host and sufficient lifetime before retirement, not trust this
single-process helper as restart recovery. Approve the holder itself as a sensitive
credential copy in the dependency/custody map; no hidden copy is implicitly approved.

## Uncertainty and restart recovery

The core persists deletion intent before execution. Initial reconciliation grants
one local ticket only while the exact target is present/succeeded and both clients
authenticate. The ticket is consumed before execution; admission and native/material
checks are repeated. There is no unconditional deletion/retry capability.

A lost reply, hanging broker job, read-back error, survivor authentication failure
or receipt-save outage preserves the pending intent. After restart:

1. Rediscover/re-authorize the unchanged native mapping under reviewed ownership.
2. Resolve both original/replacement material through the approved transient path.
3. Reconcile current native absence, fresh token rejection and survivor API success.
4. Only those affirmative proofs can settle the original intent without another
   deletion. A present/authenticating target cannot fence a delayed deletion, so
   `unknown` remains blocked: no automatic retry or read-only pending-intent abort.

If old-key deletion may have executed but cannot yet be proven, do not begin
rollback or delete the replacement. If revocation is proven, forward recovery is
the only valid path. Later metadata/consumer failures must not erase that fact.

## Verified sources and remaining work

The SAP knowledge server had no AI Core resource/sample match; its tutorial search
returned the official
[AI Core OAuth setup tutorial](https://developers.sap.com/tutorials/abap-islm-setup-oauth.html).
The documented service-binding `url` + `/oauth/token`, `clientid`, `clientsecret`
and bearer use were checked before reusing the existing probe. CF contracts were
checked against the
[v3 service-binding deletion API](https://v3-apidocs.cloudfoundry.org/version/3.200.0/index.html#delete-a-service-credential-binding)
and its adjacent details/authorization documentation. These contracts do **not**
promise that deletion instantly invalidates issued tokens or all consumer sessions.
Actual consumer/pool/token drain and provider overlap acceptance remain mandatory.
The official [AI Core setup tutorial](https://developers.sap.com/tutorials/ai-core-setup.html)
confirms the `/v2` API base; the published SAP SDK's
[resource-group API contract](https://unpkg.com/@sap-ai-sdk/ai-api@2.18.0/dist/client/AI_CORE_API/resource-group-api.js)
confirms the `GET /admin/resourceGroups` path. The SDK was inspected read-only,
not installed or used as a new dependency.

These increments cover prepared-key lifecycle/core integration, the explicit native
HTTP client/journal and bounded local material custody with mocked tests only. Task 4.5 remains partial:
issuance, approved unknown-job recovery and transient material-recovery plumbing, live identity/admission/fencing, complete consumer
continuity, executable acceptance registry and isolated DEV acceptance are open.
The historical AI CI lifecycle remains separate and gated; this adapter is not
registered in readiness and no new CLI/Admin operational path is exposed.

See [progress](credential-rotation-progress.md) and
[worked operator examples](credential-rotation-examples.md). Provisioning, live
fixtures/probes/deletion, deployment and production promotion require separate
approval and verified complete scope; no such operation occurred here.

Previous lifecycle verification: 40 provider-specific tests and the full 33-file scoped
credential regression passed (**692 passed, one skipped**). The initial test-hook
return-value issue was fixed without weakening mocked external-access denial.
The pre-existing combined CAP `served` listener warning remains unsuppressed.
No CDS/CAP model change or new CDS-lint/native acceptance result is claimed.

Previous native-client verification: **742 tests passed, one skipped across 34 scoped
files**, including 50 new native scope/pagination/details/delete-job/uncertainty/
quiescence/restart/lifecycle/core tests. All CF/OAuth/API calls use explicit mocked
transports/fake materials. The final provider/client/progress tests and static/
privacy checks are recorded in the [progress dashboard](credential-rotation-progress.md).
No CF target/token/key access, native HANA calls, provisioning, live authority,
credentials, runtime wiring, acceptance, dependencies or deployment was changed.

Previous provider-journal verification: **775 passed, one skipped across 35 scoped
files**, including 33 new provider-journal/schema/native-memory/fault/integration
tests. Five private models compile to HANA DDL; seven JS syntax checks and strict
OpenSpec/whitespace validation passed. Scoped CDS lint was attempted but ESLint is
not installed; that is not a lint pass. Full-model CDS lookup still encounters the
existing duplicate DeveloperService artifact; scoped inspection/compilation followed
the failed lookup. No live HANA/CF operation, credentials, provisioning, authority,
native acceptance, dependencies or deployment changed.

Current material-session verification: **804 passed, one skipped across 36 scoped
files**, including 29 new retention/source/identity/expiry/late-work/lifecycle/core
tests. Four JS syntax checks, strict OpenSpec and whitespace validation passed.
An initial fixture assertion accidentally mutated its own reference along with the
journal scope; the original reference was captured and the strict drift test rerun.
No CDS/CAP model/API/dependency change, credential persistence, real CF/OAuth read,
provider mutation, custody host/handoff, native acceptance or deployment occurred.
