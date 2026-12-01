# Repeatable credential rotation

> **Operational pause:** new real AI CI apply/resume/retire commands are gated until
> coordinated updates, HANA reconciliation and everywhere-verification pass acceptance.
> Isolated canaries, read-only plans and explicit rollback of existing runs remain available.
> The older cutover commands below document the historical adapter/recovery contract,
> not current permission to perform another real rotation. See
> [Coordinated credential rotation](coordinated-credential-rotation.md) for implementation status.

## Current scope

For cross-environment metadata inventory, 21/30-day checks, and registration procedures,
see [Credential inventory and policy](credential-inventory-and-policy.md). Inventory is
read-only; it does not turn this tool into a generic “rotate every key” command.

`npm run credentials:rotate` defaults to an operator-run **DEV AI Core canary rehearsal**.
It demonstrates create → verify overlap → retire → verify revocation → cleanup.
Its explicit `--consumer ai-author` adapter can rotate the real repository-scoped
`AI_AUTHOR_AICORE_SERVICE_KEY` after the reviewed verifier is published. Neither mode
rotates app bindings, Credential Store values, HANA PSEs, or PROD CF resources. No app
restart or deploy is needed. The real CI secret is shared by DEV/QA/PROD build consumers.

The supported target is `tutorial-system/dev` on
`https://api.cf.eu10-005.hana.ondemand.com`, using the existing `tutorials-aicore`
instance with the `aicore/extended` plan. The tool never retargets the CF CLI.

## One-command rehearsal

Prerequisites: Node.js 22+, authenticated CF CLI, and permission to create/read/delete
service keys in DEV. Run from this repository. Do not enable process/network tracing
or a debugger that captures HTTP request bodies. The tool disables CF CLI tracing in
its child processes, but cannot protect against a compromised workstation or debugger.

First inspect the metadata-only plan:

```text
npm run credentials:rotate -- --env dev --plan
```

Then explicitly authorize the rehearsal:

```text
npm run credentials:rotate -- --env dev --apply --confirm tutorial-system/dev
```

The tool:

1. Checks API/org/space, the service offering/plan, and visible service-key quotas.
2. Records the existing service-key and app-binding GUIDs as a baseline.
3. Creates uniquely named and labelled temporary key **A**.
4. Reads only A's credentials into memory, requests a fresh client-credentials token,
   and calls AI Core's read-only `GET /v2/admin/resourceGroups` endpoint. Broker API
   URLs may contain the host alone or include `/v2`; the tool normalizes either form.
5. Creates temporary key **B** and verifies that both credentials work concurrently.
6. Verifies B again immediately before deleting A.
7. Requests a fresh token with A's in-memory credentials. Only an explicit
   `invalid_client` response with HTTP 400/401 counts as revocation evidence.
   Network failures, server errors, and redirects do not count.
8. Verifies B still authenticates and can access the read-only API after A's deletion.
9. Deletes B and compares the remaining binding GUIDs with the baseline.

A successful verdict has `phase: completed` and every evidence field set to `true`.
No inference/model call, content publish, workflow dispatch, or shared secret write occurs.
This verifies credential replacement, not the AI-authoring workflow's full functionality.

## Resume and cleanup

Each mutating run prints its run UUID and writes a metadata-only checkpoint under
`.credential-rotation/`. It contains identifiers, timestamps, phase, and verification
flags—not client secrets, private keys, OAuth tokens, or credential bundles. Keep the
checkpoint until cleanup is confirmed; it identifies which temporary keys the run owns.
Pending create/delete intent and accepted CF job paths are checkpointed too. Resume
and abort reconcile those jobs before retrying or declaring cleanup complete, so a
late-created key cannot be silently abandoned. If an operation lost its acknowledgment
and is not visible yet, the tool stops with `OPERATION_UNCERTAIN`: inspect the CF job/
audit state and retry reconciliation; do not discard the checkpoint or submit another
creation under a new run ID until the first operation's outcome is known.
Checkpoint files are ignored by git and written with owner-only permissions where
the OS supports them. Existing workstation ACLs still apply on Windows.

Resume the same run, without generating another pair of keys:

```text
npm run credentials:rotate -- --resume RUN_UUID --confirm tutorial-system/dev
```

To abandon a failed rehearsal and delete only its labelled canary keys:

```text
npm run credentials:rotate -- --abort RUN_UUID --confirm tutorial-system/dev
```

Replace `RUN_UUID` with the UUID printed by the tool. No arbitrary checkpoint paths
or key names are accepted. Before reading or deleting a key, the tool requires its
name, GUID (when already recorded), service instance, run label, and role label to match.
A matching name alone is insufficient. Concurrent invocations of the same run are
blocked by a local `.lock` file. After a hard process crash, verify the PID recorded
in that file has exited, then remove **only that run's `.lock` file** before resuming.

If a DELETE lost its acknowledgment and its key remains present, resume/abort also
fail closed. After an authorized operator confirms from CF job/audit state that no
broker operation remains pending, manually delete **only that run's exactly named
and labelled canary key** in CF, then retry resume/abort. The tool intentionally does
not assume a network failure meant a DELETE was never accepted.

If execution stops after A was deleted but before its rejection was recorded, its
old secret is deliberately not recoverable from the checkpoint. The tool refuses to
invent a revocation verdict: abort to clean up B, then start a fresh rehearsal.

Failures retain any not-yet-retired canaries for investigation. Use `--abort` to clean
them up promptly; do not leave failed canaries accumulating. Aborted runs are not
successful rotation proofs. A baseline mismatch can reflect concurrent deployment or
another operator's changes; investigate it rather than deleting unfamiliar resources.

## 30-day policy

The approved maximum credential age is **30 days**, with a target rotation age of
**21 days** to leave recovery time. A service's shorter credential/certificate validity
takes precedence. The plan flags old **key objects** for review; their creation dates
do not establish the current validity or rotation history of credentials stored elsewhere.

For real credentials, record the last **verified** rotation and a policy deadline:

```text
rotation deadline = earlier of (last verified rotation + 30 days, provider expiry)
```

The updated `secret-expiry-check` job checks recorded age/history as well as expiry and
applicable presence after deployment. It warns at day 21 and is critical at day 30; it
does **not** revoke credentials automatically. Recurring privileged rotation is not
scheduled by these tools. Configuration identifiers
such as client IDs, SMTP hostnames, and GitHub App IDs are not secrets to rotate.

## Real CI cutover

### Prerequisites and shared write coordination

Merge the reviewed verifier workflow and scripts into `main` through a PR before
cutover. The tool refuses credential mutations until published verifier source matches
the local source. It requires the existing secret to be repository scoped and checks
all workflow sources for direct/bracket secret references, rejecting unreviewed
consumers, indirect secret access, and reusable/environment overrides.

**Every manual and automated writer of this shared GitHub secret must honor the
same lease.** Restrict/coordinate secret-management access before confirming
`--confirm-write-coordination lease-required`. A privileged administrator bypassing
the lease cannot be fenced by GitHub's secret API, which has no compare-and-swap.
Do not run this adapter if that coordination precondition cannot be met.

The tool acquires a fixed-name CF key, `tutorials-ai-author-rotation-lease`, using
atomic service-key name uniqueness. Its run-labelled ownership serializes tool
operators across machines/checkouts, and it remains held across cutover, overlap,
drain, and retirement or rollback. This is a credential-bearing **unused** lease key:
its credential material is never retrieved or exported. It is deleted at successful
completion/rollback. Quota checks allow room for this lease and the replacement.
Never delete another run's lease; resume/roll back its owner or follow authorized
incident recovery. A stale lease is a blocker, not permission to start another writer.

A second fixed-name, unused CF key, `tutorials-ai-author-rotation-executor`, protects
**each invocation**, including two machines resuming the same run UUID. Its separate
invocation nonce is checked before every mutation; run ownership alone is insufficient.
The initial quota check allows three keys: executor, persistent lease, and replacement.
Executor credentials are never read. The executor is released between fully settled
commands, while the persistent lease remains held until retirement/rollback finishes.
If a mutating request is unresolved, the executor stays held: a late write must not
undo recovery or revoke a credential selected by another invocation.

GitHub will not return stored secret values through its API. The dedicated main-branch
verifier loads the effective secret, mints a fresh token, and performs read-only AI
Core access. A challenge-bound fingerprint artifact identifies the matching CF key
without exporting its value. Run repository, workflow, source commit, attempt,
request/challenge, artifact shape, and success evidence are validated. Fingerprints
are not printed in operator logs or stored in rotation checkpoints. The verifier has
no CF login, publishing credential, npm install, or model call; Actions are SHA-pinned.

### Plan and verified cutover

```text
npm run credentials:rotate -- --consumer ai-author --plan
```

The plan is metadata-only and reports a publication blocker until the verifier is ready.
To identify the current key, create a distinct replacement, and update the shared secret:

```text
npm run credentials:rotate -- --consumer ai-author --apply --confirm tutorial-system/dev --confirm-shared-ci sap-tutorials/tutorials-ims --confirm-write-coordination lease-required
```

The current proof must match exactly one approved CF candidate (`tutorials-dev`,
`tutorials-aicore-key`, or a previous `tutorials-ai-author-*` credential key). Dates
alone never establish mapping, and the HANA/PSE and lease credentials are not read.
The replacement is verified before its full bundle is passed through captured stdin
to `gh secret set`, which encrypts it locally. No plaintext bundle is written to disk,
placed in command arguments, or logged. Fresh CI proof verifies the effective new value.

Successful apply stops at **`cutover-verified`** and prints the old key name/run UUID.
The old key and lease remain valid. The one repository-secret update supplies
`rebuild-content.yml`, `rebuild-content-qa.yml`, and `mcp-ux-weekly.yml`. These workflows
are **not dispatched by the tool**: rebuilds can publish and MCP UX makes model calls.
Authentication/read-access proof is not a full orchestration or quiz-generation test;
review normal consumer results before retirement. See [AI-author CI setup](ai-author-ci-setup.md).

### Confirm consumers, overlap, then retire

Wait at least **30 minutes after verified cutover**, covering the build-job execution
timeout; queue waiting is not bounded by that timeout. Coordinate reruns/new launches,
inspect the identified old key's external/local uses, and confirm it has **only** the
reviewed CI consumers. Then use the exact UUID/key name printed by apply:

```text
npm run credentials:rotate -- --consumer ai-author --retire RUN_UUID --confirm tutorial-system/dev --confirm-shared-ci sap-tutorials/tutorials-ims --confirm-write-coordination lease-required --confirm-current-key OLD_KEY_NAME --confirm-consumers ci-only
```

Retirement checks all-status runs in frozen creation-time ranges, not separate racing
status filters. It partitions large searches around GitHub's 1,000-result limit and
keeps tracking known run IDs directly. The window covers 36 days because GitHub's
documented hard workflow limit is 35 days, including waiting/approval. Incomplete or
inconsistent inventory blocks deletion. Two empty snapshots, fresh CI proof after
draining, and direct tracked-run rechecks are required while the lease freezes secret
writes. If jobs remain, keep both keys and retry. No jobs are cancelled or workflows disabled.

Only the cryptographically identified, explicitly confirmed old key is retired. Its
in-memory credential must receive `invalid_client`, then CI must still verify the
replacement. Other binding GUIDs must remain unchanged. The new key receives verified
cutover/deadline metadata and stays active; the unused lease is removed. **`completed`**
means retirement and post-retirement verification passed, not merely a secret update.

### Resume or roll back safely

```text
npm run credentials:rotate -- --consumer ai-author --resume RUN_UUID --confirm tutorial-system/dev --confirm-shared-ci sap-tutorials/tutorials-ims --confirm-write-coordination lease-required
npm run credentials:rotate -- --consumer ai-author --rollback RUN_UUID --confirm tutorial-system/dev --confirm-shared-ci sap-tutorials/tutorials-ims --confirm-write-coordination lease-required
```

Real-CI checkpoints have a separate validated schema containing dates, resource IDs,
consumer source hashes, tracked run IDs, and proof/broker references—not credentials.
Resume reconciles interrupted broker and secret writes instead of blindly repeating
them. Read-only dispatches with lost acknowledgments can be retried after searching
for the immutable matching run; retries do not authorize credential writes. Rollback
can abandon an unresolved read-only proof and use a fresh request. A failed auth
artifact can identify a credential for guarded rollback but never authorizes retirement.

Rollback is available only while the original key still exists and authenticates.
It verifies its trusted mapping, restores it to CI, and verifies CI again. The new key
is retained until runs that may use it finish, then only the owned replacement and
lease are removed. `rollback-draining` can be resumed later. Real-CI `--abort` is
intentionally refused: blindly deleting the active replacement would break CI.
Do not restore a compromised credential.

If the original was deleted before its rejection proof was saved, keep the replacement
active and perform manual audit review; the tool cannot recover the old secret or
invent a revocation verdict. Proof artifacts are retained for 35 days. Keep checkpoints
until retirement/rollback and lease cleanup are resolved. A local lock supplements
the shared lease; its stale-lock recovery is the same narrowly scoped procedure as
the canary. Unknown broker operation outcomes require reconciliation, not a new writer.

If the executor remains active after a crash or an unacknowledged write, **first confirm
the previous invocation is stopped on every host and all mutating requests are settled**.
Inspect CF job/audit and GitHub secret-update audit state; do not merely assume a timeout
meant rejection. Use the invocation UUID recorded in the checkpoint's `executor` object:

```text
npm run credentials:rotate -- --consumer ai-author --resume RUN_UUID --confirm tutorial-system/dev --confirm-shared-ci sap-tutorials/tutorials-ims --confirm-write-coordination lease-required --recover-executor INVOCATION_UUID --confirm-prior-execution-stopped audit-complete
```

The same recovery flags can accompany `--rollback`. Known pending CF jobs are waited
on before recovery; unknown outcomes require the explicit audited confirmation. Never
recover an executor while its old process can still write. When the old invocation
publishes native executor phase `cleanup`, its business mutations have ended and all
mutating requests are settled; the tool may finish **unused guard cleanup only**.
Persisted finalization phases prevent resuming secret writes after lease release.

For an Admin UI trigger, dispatch an allowlisted rotation request to a controlled
runner with approval. Keep broad CF key-management credentials out of the public
application. No Admin UI execution trigger or scheduled job is included in this change.

## Other adapters require different safeguards

- **App bindings:** separate from service keys. Use verified blue-green binding
  replacement; new binding credentials must reach new processes. Upstream experimental
  rolling binding rotation requires CF CLI 8.18+ and platform/broker support.
- **Credential Store:** rotating stored values does not rotate the binding that lets
  the app access the store. Per-process resolver and transport caches require overlap.
  Its known persistent `update failed` status is not by itself an outage indication;
  use fresh-access verification.
- **HANA AI Core:** `hana-ai-core` credentials are copied into a PSE/remote source.
  Install and verify the new material before revoking the old key.
- **Signing keys:** provenance and the GitHub OIDC shim currently expose one public
  key and cache private keys for process lifetime. Add old/new JWKS overlap before
  attempting disruption-free private-key rotation. Retaining an old **public** verification
  key does not retain its private signing credential.
- **OAuth state encryption:** replacement can interrupt outstanding five-minute
  login flows; use a bounded old/new decryption window or drain those flows.
- **Emergency compromise:** containment may require immediate revocation. Routine
  overlap and rollback to a compromised credential are not appropriate.

## Verification and sources

### Live DEV verification — November 29, 2026

Both runs passed every evidence check and removed their temporary keys:

| Run | Verification |
|---|---|
| `3302a045-4a83-4e17-ac21-b99e4d8eaa49` | Successful resume after the initial API-base-path validation stop; completed at 17:53:26 UTC. |
| `58fde350-e738-4b75-b67c-380dd74891cd` | Fresh one-command rehearsal; completed at 17:54:45 UTC, approximately 28 seconds after its baseline checkpoint. |

A final metadata check found zero canary keys, the original three AI Core service
keys (`tutorials-dev`, `tutorials-aicore-key`, `hana-ai-core`), and the original two
app bindings. No shared CI secret, app binding, or PROD credential was changed.
The scoped unit test passed **54 tests**. Configured Gitleaks stdin checks passed for
the tool, test, and changed runbooks; this is not a full repository/artifact audit.

### Completed real AI CI rotation — November 29, 2026

Run `fb67eb56-1d04-4978-91ec-f6c61415b12e` matched and replaced
`tutorials-aicore-key`, verified CI cutover at **20:12:47 UTC**, then retired the old
key after the overlap/consumer checks. Old credentials received `invalid_client`,
post-retirement CI verification passed, and both unused coordination keys were removed.
The replacement remains active and the original app binding GUIDs stayed unchanged.
No app restart, deployment, or content publish was performed. The next recorded
rotation deadline is **December 29, 2026, 20:12:47 UTC**.

[Successful post-retirement CI proof](https://github.com/sap-tutorials/tutorials-ims/actions/runs/46308293312).
This completes **one CI credential**, not runtime AI Core bindings, `hana-ai-core`,
or every project credential. The tool does not automatically update HANA's
`Secrets.lastRotatedAt`; record the verified rotation metadata through the Admin UI.

Run only this scoped unit test:

```text
npx vitest run --project unit test/unit/credential-rotation.test.js
npx vitest run --project unit test/unit/credential-rotation-ai-author.test.js test/unit/credential-rotation-github.test.js
```

- [CF service credential binding API](https://v3-apidocs.cloudfoundry.org/#service-credential-binding)
- [SAP AI Core: use a service key](https://help.sap.com/docs/sap-ai-core/sap-ai-core-service-guide/use-service-key)
- [SAP AI SDK resource-group GET pattern](https://github.com/SAP/ai-sdk-js/blob/main/packages/ai-api/src/client/AI_CORE_API/resource-group-api.ts)
- [SAP XSUAA binding secrets](https://help.sap.com/docs/authorization-and-trust-management-service/authorization-and-trust-management/service-instance-secrets)
- [CF application binding rotation](https://docs.cloudfoundry.org/devguide/services/application-binding.html#service-credential-binding-rotation)
- [GitHub CLI: locally encrypted secret updates from stdin](https://cli.github.com/manual/gh_secret_set)
- [GitHub workflow execution limits](https://docs.github.com/en/actions/reference/limits)
