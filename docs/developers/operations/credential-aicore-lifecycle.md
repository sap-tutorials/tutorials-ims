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
  to absence; CF documents that 404 can also mean unreadable. No such live client is
  provided here. Identity/type/relationship/duplicate/operation-state checks and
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

This increment covers local prepared-key lifecycle/core integration and mocked
transport/fault tests only. Task 4.5 remains partial: issuance, native client/job
and material-recovery plumbing, live identity/admission/fencing, complete consumer
continuity, executable acceptance registry and isolated DEV acceptance are open.
The historical AI CI lifecycle remains separate and gated; this adapter is not
registered in readiness and no new CLI/Admin operational path is exposed.

See [progress](credential-rotation-progress.md) and
[worked operator examples](credential-rotation-examples.md). Provisioning, live
fixtures/probes/deletion, deployment and production promotion require separate
approval and verified complete scope; no such operation occurred here.

Local verification: 40 provider-specific tests and the full 33-file scoped
credential regression passed (**692 passed, one skipped**). The initial test-hook
return-value issue was fixed without weakening mocked external-access denial.
The pre-existing combined CAP `served` listener warning remains unsuppressed.
No CDS/CAP model change or new CDS-lint/native acceptance result is claimed.
