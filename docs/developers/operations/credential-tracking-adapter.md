# Credential tracking adapter — private history and reconciliation

**Code/in-memory tests only; operational rotation remains blocked.** This adds a
private CDS table and an explicit-database client/adapter. It creates no public
service/action, connects to no default database, reads no workstation hybrid binding,
and adds no management credentials to the backend. No live HANA rows, schema,
bindings, fixtures, provider credentials or deployments were changed.

## Selected persistence model

`db/credential-rotation.cds` defines `com.sap.developers.ims.CredentialRotationTracking`.
It is imported by `db/schema.cds`, has no service projection/association/auto-exposure
or seed CSV, and uses the composite key **core run UUID + approved target ID**.
Existing `Secrets` fields and public API annotations are unchanged.

The row stores public metadata only:

- Immutable manifest identity, alias, target/environment and concrete space/service/
  binding/schema/`Secrets` row IDs.
- Old/replacement **opaque references**, never credential values or fingerprints.
- Original `lastRotatedAt`, `rotationOwner`, `expiresAt`, `modifiedAt` as immutable
  before-history; separately, the last expected values/version owned by this run.
- Verified cutover time, target reconciliation stage and a bounded typed receipt
  ledger containing only operation, intent/challenge/reference, time and proof UUID.

Stages are `baseline-recorded`, `cutover-reconciled`, `original-restored` and
`post-retirement-reconciled`. They are **not whole-run completion**. The existing
coordinator still needs every destination/consumer/drain/tracking proof, retirement
approval, old-key rejection, final reconciliation and cleanup. Durable mirroring of
that full coordinator checkpoint/status and monitoring integration remain open.

## CAP contracts checked before implementation

The CDS MCP model lookup was attempted first. Full-project lookup still fails on
the pre-existing duplicate `DeveloperService.get_my_tutorials` artifact, so the
scoped `Secrets` definition in `db/schema.cds` was inspected after that failure.
CAP guidance was retrieved through CDS MCP and the SAP developer context server.

Relevant official references:

- [CAP transactions](https://cap.cloud.sap/docs/node.js/cds-tx)
- [SELECT write locks](https://cap.cloud.sap/docs/node.js/cds-ql#forupdate)
- [CDS query language APIs](https://cap.cloud.sap/docs/node.js/cds-ql)
- [Managed data](https://cap.cloud.sap/docs/cds/common#aspect-managed)
- [Service projections](https://cap.cloud.sap/docs/cds/cdl#service-definitions)

The implementation uses only `cds.ql` SELECT/INSERT/UPDATE and an explicitly
supplied database service's `tx` callback. SELECT write locks are held through
transaction commit/rollback. No raw SQL, generic HTTP endpoint or global `cds.db`
connection lookup is used by the client. Tests deploy only the domain model into
an explicit SQLite memory fixture, with HTTP stubbed before setup and no backend
service/scheduler boot. The private Admin projection check uses a scoped compiled model.

## Explicit physical scope and authority

`createCredentialTrackingClient` in `scripts/lib/credential-tracking-client.mjs`
requires the validated manifest, core run/references/target, an existing DB service,
an immutable scope, `verifyBinding`, `assertOwnership` and `readProviderMetadata`.

Scope has exactly `environment`, `spaceGuid`, `serviceGuid`, `bindingGuid`,
`databaseSchema` and `secretId`. The manifest target's resource must be exactly:

```text
<serviceGuid>/<databaseSchema>/Secrets/<secretId>
```

The alias must match the selected credential. The selected alias must identify
exactly one current `Secrets` row, and it must be that UUID. Another environment,
schema, row, duplicate alias or missing target is not silently selected or repaired.

`verifyBinding(db, scope)` must independently authenticate the **actual connected
database/container/schema and current binding identity**, not inspect `cf target`
or accept a hand-written descriptor. `assertOwnership` must prove the current
admitted runner's shared ownership/approval. Both are checked before DB access,
inside the transaction before committing, and after completion. Current manifest
approval and safe tracing/TLS settings are also required. A binding change needs
reviewed re-admission; it does not authorize re-snapshotting newer history.

These authentication/admission implementations are **not supplied or registered**
in this increment. Returning `true` in a mock is not live authorization. The
workstation's historical PROD hybrid profile was not used or changed.

## Prepare and atomic reconciliation

1. **Prepare before mutation:** the admitted orchestrator must call `prepare()`
   before starting the rotation. It locks the exact `Secrets` row, captures the
   immutable before-history and expected metadata, and verifies the history insert.
   It never changes `Secrets` or stamps `lastRotatedAt`. Repeating prepare checks
   the existing history/current version; it never takes a newer baseline on retry.
   Missing history blocks reconciliation/execution rather than implying success.
2. **Verified cutover:** `tracking-new` receives the core's verified `cutoverAt`.
   The surrounding core requires provider/destination/consumer/drain proofs before
   that time can be established. Tracking writes exactly that timestamp and the
   approved owner, not provider creation time or the tracking write's wall clock.
3. **Provider expiry:** the explicit provider callback returns exactly `reference`,
   `expiresAt` (UTC date or null), `verifiedAt` and `proofReference`. It must be fresh,
   refer to the replacement and originate from authenticated provider metadata.
   Unknown replacement expiry is **null**, not the old credential's expiry or a
   fabricated 30-day provider expiry. Existing age policy still uses `lastRotatedAt`.
4. **One DB transaction:** lock/read the row and history, compare the current
   metadata and `modifiedAt` with the run's expected state, condition the update on
   those exact values, require one affected row and verify read-back. Update the
   expected state/stage and typed receipt ledger in the same transaction, verify
   history read-back, and recheck binding/ownership before commit. Description,
   kind, docs URL and unrelated aliases are not updated.
5. **Ambiguous reply:** if commit succeeded but the reply/core save was lost,
   reconciliation checks the durable stage/ledger **and** exact current metadata,
   then returns a fresh challenge-bound core receipt without repeating the write.
   A write count, timestamp or stage without matching history is not sufficient.

The core must persist its intent before calling this internal adapter. Its complete
proof/freshness/readiness guards remain mandatory; directly calling the low-level
client is not an operational command or a way to authorize incomplete scope.

## Rollback and post-retirement behavior

- Before retirement, `tracking-old` restores the original owner, expiry and rotation
  history from the durable baseline. It does not manufacture a rotation at rollback
  time. `modifiedAt` remains a new managed audit timestamp, not a fabricated old one.
- Any unrelated current metadata/version change blocks overwrite and baseline
  refresh. Keep the core pending/reconciliation state; resolve ownership/drift
  through the approved recovery procedure instead of a force flag.
- After retirement, original-history restoration is refused. `tracking-complete`
  requires retirement context and the **same original verified cutover time**;
  it cannot restamp rotation at final-check time. It records only this target's
  post-retirement reconciliation, never provider rejection or whole-run cleanup.
- Failed/silent `Secrets` or history updates, lost ownership inside the transaction,
  malformed/credential-bearing ledger data or inconsistent stages roll back both
  metadata and history together. Errors contain only sanitized codes, no DB response,
  callback message, binding credentials or raw receipt payload.

Null original owner/history/expiry is preserved as unknown. Malformed dates or
non-email owner metadata block preparation; metadata repair needs separate review.
The adapter does not read Credential Store/GitHub values or prove runtime reload,
provider overlap, old-key rejection or complete mapping by inspecting HANA history.

## Verification and remaining gates

The scoped in-memory CAP tests cover exact scope, duplicate aliases, immutable
before-history, owner/expiry/cutover semantics, read-back, silent writes, transaction
failure/rollback, reply-loss/core resume, concurrent metadata drift, original-history
recovery, final-time restamp rejection and private service exposure.
The final tracking-specific file passes **26 tests**. The twenty-one-file scoped
regression passes **484 tests**, with one platform-specific symlink test skipped.
The existing combined CAP served-listener warning remains unsuppressed.

An initial combined test run failed an exposure assertion because CAP retains old
DB-service objects across boots. The new fixture was changed to isolated domain-model
deployment and compiled service-model checks rather than booting another backend;
the corrected combined regression passed. No live DB or workflow access was involved.

The new private model compiles to HANA DDL with `cds compile ... --profile production`.
That is static compilation, **not live HDI deployment or HANA lock/precision proof**.
Scoped `cds lint` was attempted and is unavailable because ESLint is not installed;
dependencies were not changed and no passing lint result is claimed.

Task 4.3 remains incomplete pending authenticated runner/database admission, full
durable coordinator status/monitoring integration, ownership renewal, HANA-native
locking/timestamp/transaction fault acceptance and isolated complete-scope DEV
acceptance. No schema/fixture provisioning, backend deployment, service-key creation
or live mutation is authorized by these code/tests.
