# Worked operator examples — planning, verification and recovery

**Fictional metadata only. These examples do not authorize provisioning, deployment,
credential writes, receiver dispatches, runtime reloads or retirement.** There is no
accepted operational coordinator command/registry yet. Do not substitute production,
shared or workstation-binding credentials as test fixtures.

All identifiers, email/repository names and snapshots below are fictional. Dates
are fixed to November 30, 2026 for repeatable schema tests; they become stale/expired
on later dates and must not be presented as current live observations. Updating
their dates or approval reference does not authenticate an owner or enable a run.

## Example 1: Credential Store + GitHub + HANA + two runtime instances

The complete copyable planning files are:

- [Composite manifest](examples/credential-composite.manifest.json)
- [Matching fictional observation](examples/credential-composite.observation.json)

| ID | Concrete scope | Required verification |
|---|---|---|
| `provider` | Fictional publishing credential with independently prepared old/new references | Actual replacement authentication, old credential still valid during overlap, later approved rejection/revocation. |
| `credstore` | Exact service UUID + `tutorials` namespace + alias | Conditional version write, in-memory read-back, preserved attributes and reviewed binding identity. |
| `github` | Exact fictional repository + repository-secret alias | Reviewed immutable repository/owner/workflow/source pins, exclusive writer, fresh authenticated callback and stable CI drain. |
| `runtime/instance-0`, `runtime/instance-1` | Exact app + both declared native instance slots/incarnations/cache/pool epochs | Each traffic-serving cache authenticates the actual replacement; old uses/pools drain; scaling/restart invalidates proofs. |
| `publishing-ci/workflow` | Actual approved publishing workflow, not a dedicated verifier pretending to cover it | Fresh run/attempt-bound signed consumer proof and tracked request/run drain. |
| `hana` | Exact service/schema/`Secrets` row UUID | Durable before-history, verified cutover/owner/expiry, atomic target receipt and full-run status persistence. |

### Read-only planning commands

Run from the repo root; these commands read public metadata files only:

```text
node scripts/credential-readiness.mjs --manifest docs/developers/operations/examples/credential-composite.manifest.json
node scripts/credential-readiness.mjs --manifest docs/developers/operations/examples/credential-composite.manifest.json --observation docs/developers/operations/examples/credential-composite.observation.json --check
```

The first command produces a report, not approval. The `--check` command exits
**2** while operational readiness is blocked. At the fixed test time, matching
metadata can make `scopeReady` true, but `operationalReady` is **false** and missing
adapter/acceptance blockers remain. At the current/later wall-clock time, stale
observation/approval blockers may also appear. There is no `--force`, mutation,
provisioning or readiness-override switch.
The direct Node form also avoids npm argument-separator parsing in shell wrappers;
it invokes the same entrypoint as the `credentials:readiness` package script.

### Why this mixed topology is still plan-only

This schema uses `continuity.drain: provider-specific` to identify the need for an
explicit reviewed mixed-runtime/CI continuity plan—not to claim a capability.
The current direct GitHub consumer adapter requires its stable-CI policy; choosing
this scalar label cannot silently enable a mixed topology. Per-consumer policy/
adapter wiring, native authority, source/identity instrumentation, provider overlap
and full acceptance still need implementation/review.

The actual project publishing API currently resolves one bearer. Independent
provider keys do not make that backend accept both. A future rehearsal must first
prove dual acceptance or a complete approved consumer drain/reload plan. Otherwise
stop before replacement issuance/store writes, even if all metadata paths match.

### Future admitted-run sequence (not executable permission)

| Stage | Operator/runner action | Evidence before advancing |
|---|---|---|
| Scope review | Owner verifies every actual copy, source fallback, external/local consumer and exclusion; checks separate environment/binding targets. | Authenticated complete mapping; missing/unsupported copies block the entire scope. |
| Approval/acceptance | Review least-privilege identity, central authority, source pins and isolated fixture/cleanup plan; complete required DEV acceptance first. | Accepted exact scope/capabilities, not a checkbox/JSON assertion or monitoring deploy. |
| Prepare | Persist the run intent, obtain full physical-resource ownership, capture native before-history and initialize proof journals before mutation. | Exact native scope, empty new parent/journal, no other holder, actual authority. |
| Replacement | Use a provider-specific reviewed issuance/overlap path and approved transient material resolution. | Actual independent replacement and old authentication; no material in checkpoints/logs. |
| Propagate | Update Credential Store under the recorded exact version; update GitHub under reviewed exclusive writer/admission; keep both provider credentials. | Both destination receipts. Write count/time/CLI exit alone is insufficient. |
| Consumers | Reviewed reload if needed, then probe both runtime instances and actual CI consumer; drain old uses/pools/jobs under maintained admission. | Every instance/ref receipt, stable epochs/source/run set, resolved proof requests. |
| Tracking | Reconcile the exact HANA row to the verified cutover time/owner/authenticated known expiry (unknown stays null). | Target before-history/receipt and durable whole-run state; never stamp on preparation. |
| Retirement approval | Operator explicitly approves only after current complete-scope/evidence/overlap/drain/tracking checks. | Separate retirement authorization; execution renewal alone cannot satisfy it. |
| Retirement/finalization | Provider-specific retirement and rejection; post-retirement consumer checks, final metadata, cleanup/quiescence and safe lease release. | No pending effects, unknown dispatches or cleanup; only then report completion. |

No CLI invocation for those mutating stages is supplied because the admitted live
runner/registry is not implemented. Component method calls must not be used as a
shortcut around the missing scope/authority/provider/acceptance gates.

## Example 2: an additional local copy is discovered

Use the `local-copy` node in
[Unsupported-target metadata](examples/credential-unsupported-targets.json).

If it is visible in observation but absent from the manifest, report
`UNAPPROVED_TARGET`; add `gaps: ["unreviewed-local-copy"]` to that planning
observation to preserve the explicit discovery gap. Do not open/read the fictional
binding file or include values. Scope readiness is false; no replacement/write
may occur. Do not simply remove the observation entry to make the report green.

If the owner confirms it actually shares the credential, add its exact destination
and an explicit consuming scope to a **new reviewed manifest revision**. That makes
the requirement visible, not executable: local-file adapter, authorization,
continuity and verification/recovery are still missing, so rotation stays blocked.
Only evidence that it does not consume this credential can justify an exclusion.

## Example 3: organization, environment or service-binding copies

The same file contains copyable nodes for `org-copy`, `environment-copy` and
`binding-copy`. For a schema-valid planning variant, add those destination nodes
and this fictional consumer (use the IDs actually added):

```json
{
  "id": "external-copies",
  "type": "external-consumer",
  "environment": "dev",
  "resource": "fictional-external-consumers",
  "destinations": ["local-copy", "org-copy", "environment-copy", "binding-copy"],
  "instances": ["external-runtime"]
}
```

| Copy type | Why it blocks; what owner review must establish |
|---|---|
| Local file | Actual owner/path/consumer, approved writer and recovery; no implicit workstation file updates or secret-value snapshots. |
| GitHub organization | Org scope, repository visibility and every actual consumer; repository-secret writer does not cover it. |
| GitHub environment | Environment overrides/fallback, job identity/pins and protected scope; repository read/write proof does not cover effective environment state. |
| CF service binding | Exact instance/space/app binding and native runtime consumer set; a service-bound app list does not prove value/key consumption or safe pool reload. |
| Foreign/multiple Credential Store bindings | Exact namespace and effective binding/environment per destination; one successful main-binding read cannot prove QA fallback or another binding. |

With a matching planning observation, the expanded schema can be structurally
complete, but required capabilities include those unsupported targets and
`operationalReady` stays false. No generic loop, wildcard update, user-provided
service, alias-only acknowledgement or automatic environment expansion can cover
them. Keep quota/managed-service/least-privilege checks before any future provisioning.

## Example 4: partial write, rollback and post-retirement recovery

| Failure | Safe state/action | What must not happen |
|---|---|---|
| Credential Store replied, read-back differs | Keep pending intent/old-new overlap; re-read exact scope/version. | Stamp success or retire old based on HTTP status. |
| Credential Store reply lost | Resume only under the recorded exact `If-Match` condition and reviewed same-version reconciliation; prove the result. | Re-snapshot a newer ETag, blind upsert, wildcard match or unsupported read-only abort. |
| GitHub reply lost | Preserve write intent/exclusive ownership; fresh replacement consumer proof may settle it. Old-value proof alone cannot fence a late write. | Blind retry, arbitrary recent run selection, artifact/fingerprint recovery or retiring old. |
| HANA failed after destinations succeeded | Keep run reconciliation-required and both provider keys; recover atomic tracking/current version. | Claim “updated everywhere” or cleanup old/replacement prematurely. |
| Second instance stale/restarted | Invalidate affected proof set, resolve approved reload/drain, re-probe current complete instance set. | Accept a first-instance proof or an Admin-only cache invalidation as global flush. |
| Executor/lease expired | Retain durable intent/journal and held lease; require approved fencing/ownership recovery and current execution authority. | Steal/reset expired ownership or treat abort/process close as rollback. |
| Original approval expired | Obtain/reverify a dedicated signed renewal for unchanged run/manifest/native executor/lease. | Edit the frozen hash/timestamps, reconstruct grant JSON or use renewal as retirement approval. |
| Unrelated source/store/tracking change | Stop on conflict and resolve ownership/review scope. | Overwrite it with the run's old/replacement value under a force flag. |

Before revocation, an approved rollback restores **every changed destination** under
its reviewed conditional/conflict rules, verifies the original in every affected
consumer/drain, restores HANA before-history, then removes only the unused replacement.
Original material must be reacquired from approved bindings/provider/transient
handoff—never from checkpoint plaintext or value fingerprints.

After old-key revocation, rollback to that key is impossible: preserve the active
replacement, record the irreversible fact even when other reconciliation is pending,
and use forward recovery. Final rejection, post-retirement function, metadata and
cleanup are separate proofs. Never delete the active replacement to make status
look “rolled back”.

## Validation and limits

The example tests validate the composite schema/topology, planning-only report,
unsupported-target capability expansion, unreviewed copy blockers, and deterministic
readiness command exits with explicit fixture time. They also check the documented
JSON consumer fragment. No actual resource discovery or credentials are represented.

These examples complete documentation task 5.2, **not** adapter wiring, native
acceptance or live enabling. See [Progress](credential-rotation-progress.md) and
[Implementation status](coordinated-credential-rotation.md) for the remaining work.

Verification: nine example-specific tests passed; the 32-file scoped regression
passed 652 tests with one skipped. The documented direct Node command returned
the expected blocked exit 2. A first npm-through-PowerShell-wrapper invocation
failed separator parsing before reaching the entrypoint; the shared wrapper was
not modified. No credentials/cloud/DB/runtime operations occurred.
