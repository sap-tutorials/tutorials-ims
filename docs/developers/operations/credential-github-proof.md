# GitHub credential proof and repository-secret adapter

**Code/tests only; not deployed or enabled for live rotation.** This implementation
adds a controlled-runner receiver, prover, native HTTPS sender, OIDC verifier,
explicit GitHub client, dispatch bridge and internal coordinator destination adapter.
No listener, workflow, identity, live registration or operational command is added.
The internal client can dispatch/write **only when explicitly invoked with approved
credentials and guards**; tests mock every external CLI/HTTP boundary. No live
workflow dispatch, secret write, provisioning or production change was performed.
The legacy artifact/fingerprint proof remains historical; it is not reused by this path.

## Trust and proof contract

Source: [GitHub OIDC reference](https://docs.github.com/en/actions/reference/security/oidc)
and the [published issuer configuration](https://token.actions.githubusercontent.com/.well-known/openid-configuration).
The issuer is fixed to `https://token.actions.githubusercontent.com`, with its fixed
JWKS endpoint and `RS256`. No token-supplied signing-key URL is trusted.

`scripts/lib/credential-github-proof.mjs` provides:

- `createGitHubOIDCVerifier`: signature verification with fixed issuer, exact
  request-specific audience and subject; bounded validity and required timing/JTI claims.
- `createGitHubProofReceiver`: private-control issuance/run binding, bounded
  in-memory requests, one-time submission and metadata receipt wait; optional Web
  Request/Response handler only (no server startup).
- `buildGitHubCredentialProof`: explicit secret/probe inputs, no environment lookup;
  builds a transient keyed comparison, not a persisted fingerprint.
- `sendGitHubCredentialProof`: explicit approved HTTPS origin and OIDC token callback,
  native POST with private Bearer/body, no redirects or raw error/body logging.

Every accepted JWT must match immutable repository ID and owner ID **as well as**
repository name, exact workflow/ref/workflow SHA, selected commit SHA, dispatched
run ID/attempt, runner type and exact subject. Only `workflow_dispatch` branch jobs
are supported initially. Pull/fork context, wrong issuer/audience, expired/future
tokens, attempts, unreviewed environments and reusable workflow claims are rejected.
Configured environment/reusable pins must match exactly; they are not implicit trust.

Subjects are supplied from approved OIDC policy. Both legacy and GitHub's newer
immutable subject format can be pinned; the verifier does not guess a subject or
fall back between formats. `id-token: write` is needed by a future worker to request
an OIDC token; it is not write permission for Credential Store/GitHub secret management.

The comparison uses HMAC-SHA256 over domain-separated public request metadata and
the reported authentication result, keyed by the expected credential. The result
exists **only in short-lived process memory and the private HTTPS submission**.
The ticket contains no credential or comparison. Submitted comparison buffers are
cleared after processing; no JWT/comparison enters a receipt, file, workflow output,
log or artifact. Expected comparison buffers are cleared on authenticated terminal
failure/consumption/expiry/close; unauthenticated attempts do not consume a valid
pending request. Proxies/hosts must also disable request-body/header logging before
any deployment; helper code alone cannot guarantee infrastructure logging policy.

This still relies on reviewed, pinned worker/probe code to perform fresh actual
authentication. OIDC identity plus a caller-written boolean alone is not a trusted
health check. Consumer proofs must originate from the **actual approved workflow**
resource and require successful authentication; a dedicated store verifier cannot
stand in for every other workflow consumer.

## Allocation, dispatch binding and one-use lifetime

1. The admitted runner issues a request for one core run/scope/intent/challenge,
   target and expected reference. It supplies material in memory, a reviewed
   GitHub identity policy and an authentication requirement.
2. The public ticket has a fresh request ID/nonce, exact audience URL and expiry.
   The runner may allocate before a GitHub run is known, but must bind it to the
   authenticated dispatched run/attempt through the **private control method**.
   Public HTTP cannot issue/bind requests or retrieve receipts.
3. The worker uses the ticket and its actual supplied secret/probe, requests a token
   for that exact audience, and submits via HTTPS. The approved receiver origin must
   come from reviewed configuration, never unchecked workflow inputs.
4. The receiver verifies identity and current runner admission again, compares only
   in memory, consumes the nonce, and releases a core metadata receipt.
5. The coordinator persists that receipt only after its own freshness/ownership
   checks. It still needs all other store/instance/tracking/drain/retirement evidence.

Unbound runs cannot submit. Run binding cannot be overwritten and admission sees
the proposed run ID/attempt. Simultaneous submissions cannot consume a nonce twice.
Default TTL is 120 seconds, maximum 300; requests and receipts are capacity bounded
and expired by unref'ed timers. A restart discards pending proof state and must
request a new proof; it does not reconstruct private comparisons from disk.

Successful replay is rejected. If an HTTPS acknowledgement is lost, the runner may
already have the receipt, but the worker must not treat arbitrary replay as new proof.
Any required re-verification uses a new request/challenge. A failed authenticated
comparison consumes that request; an unauthenticated attacker cannot consume it.

## Remaining integration and approval gates

- No live receiver identity, hostname, deployment, durable owner admission or worker
  is configured. Code/tests do not authorize provisioning or fixture creation.
- The private `authorize` callback must authenticate owner/scope/lease/admission and
  bind dispatch metadata. A hand-written JSON policy is not authorization.
- The client/adapter/drain contracts below are mock-tested, not operationally admitted.
  Task 4.2 remains incomplete: authenticated distributed lease/exclusive-writer and
  consumer-admission integration, complete reviewed dependency mapping, actual
  consumer/drain receipt adapters, controlled worker and full acceptance remain open.
  Supplying callbacks returning `true` is not proof of these guarantees.
- No GitHub or CF management credentials are put into the public application. The
  Web handler must be hosted only by the approved controlled-runner boundary.
- HANA history/reconciliation, backend/approuter instance/cache proofs, content-token
  overlap/drain and isolated DEV acceptance remain separate blockers.

Tests use generated fake signing keys/local JWKS and mocked transport only. They
cover signature/claim pins, wrong subjects/identities, replay, concurrent consume,
expiry/restart, dispatch binding, capacity/admission revocation, body bounds,
authentication-result tampering and private error/receipt exclusion.
The sixteen-file scoped regression passed **359 tests**, with one platform-specific
symlink test skipped. Syntax, strict OpenSpec validation and sidebar registration
checks passed; no live GitHub OIDC token, host/listener, workflow dispatch, credential
write or provider/backend continuity acceptance was used.

## Explicit client and source trust

`scripts/lib/credential-github-client.mjs` requires the exact repository, immutable
repository/owner IDs, a private `tokenProvider` and shared `assertLease` callback.
There is no default `gh auth token`, token environment lookup, repository, generic
request API, delete method or artifact/fingerprint reader.

API verification on November 30 used GitHub's official contracts:

- [Repository-secret metadata and update](https://docs.github.com/en/rest/actions/secrets)
- [Workflow dispatch](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event)
- [Workflow runs and status filtering](https://docs.github.com/en/rest/actions/workflow-runs)
- [Official OpenAPI definition](https://github.com/github/rest-api-description/blob/main/descriptions/api.github.com/api.github.com.json)
- [GitHub CLI secret encryption/stdin implementation](https://github.com/cli/cli/blob/trunk/pkg/cmd/secret/set/set.go)

Requests use public `https://api.github.com`, explicit Bearer auth and API version
`2026-03-10`, bounded request timeouts, no redirects and sanitized errors. This API
version returns `workflow_run_id` from dispatch; a legacy empty response stays
uncertain, with no selection of an arbitrary recent run.

`verifySources` checks repository identity/no fork, branch commit before/after
inspection, active proof workflow, the complete workflow-directory file set and
reviewed workflow/script Git blob IDs at the pinned commit. `github.sha` and
`github.workflowSha` must equal that commit for this direct branch-workflow adapter.
Blob IDs identify public source only, not credential-derived data.

This check does **not** discover or review transitive imports, mutable action/reusable
workflow dependencies, other secret writers, organization/environment overrides,
external callers or hidden copies. The approved dependency review must supply
complete immutable source pins and actual alias wiring before live admission.
Unsupported/unreviewed paths stay blocked; a matching source snapshot is not that review.

The secret writer uses `gh secret set` with exact repository/alias and explicit
public-host token. Credential material goes through stdin only, never argv, shell
interpolation, environment, files, output or receipts. Child environment is narrowed
to OS/path/home/temp settings plus explicit GitHub auth; inherited unrelated secrets
and enterprise tokens are not forwarded. Debugging/insecure TLS is rejected.
GitHub CLI performs sealed-box encryption before the API update. It trims terminal
CR/LF from stdin, so this writer **rejects credentials ending in CR/LF** before writing
rather than silently changing them. Such credentials need a separately tested writer.

Secret metadata `updated_at` is only a drift detector. The client requires both
`assertExclusiveWriter` and an exact previously observed metadata record before a
write, then rechecks ownership afterward. This is **not CAS**: GitHub has no native
version-conditioned repository-secret update. The approved distributed writer
protocol must cover every automation/human writer, retain ownership across uncertain
requests and prevent a late writer after ownership transfer. Without that protocol,
live writes remain unavailable.

## Dispatch-to-receipt bridge

`obtainGitHubCredentialProof` in `scripts/lib/credential-github-dispatch.mjs`:

1. Checks shared lease, exact client/identity/source pins and fresh source metadata.
2. Allocates a short-lived memory-only comparison and journals the public ticket
   **before** dispatch. Rechecks guards after journaling and before dispatch.
3. Uses the API-returned run ID, verifies immutable repository/owner IDs, exact
   workflow path, branch/SHA, event, attempt `1` and unique request-bound display title.
4. Privately binds that exact run, journals the binding and waits for its signed
   callback. `waitForRun` receives the ticket expiry and must implement a bounded
   monitor; its reported success is not trusted as evidence.
5. Re-reads the run through the scoped client and requires completed/success **plus**
   the receiver's matching core receipt, then rechecks lease/source and journals only
   receipt metadata.

The reviewed worker must declare dispatch inputs `request_id` and `ticket` and use
the exact title `Credential coordination proof <request_id>`. It must request OIDC
only for the approved origin/audience, use the actual reviewed alias, perform fresh
authentication and never log ticket comparisons, tokens or material. No such live
worker has been added. A callback arriving before private run binding is rejected;
worker/control synchronization and bounded retry of that pre-binding condition must
be reviewed before acceptance, not bypassed by allowing unbound submissions.

Lost dispatch replies stay uncertain; the bridge performs no automatic redispatch.
The journal must track every dispatched/requested proof job, including failed or
uncertain runs. A new proof uses a fresh request and challenge as directed by the
coordinator, not replayed comparison state. Receiver restart discards private state.

## Coordinator destination adapter and recovery

`createGitHubRepositorySecretAdapter` in `scripts/lib/credential-github-adapter.mjs`
implements the core `reconcile`/`execute` contract for an **existing repository secret**.
It freezes the validated manifest, references and source/identity pins, rejects
expired/future approval windows before and after source checks, and requires
explicit material resolution, receiver, client, journal, monitor and lease/writer/
closed-admission guards. No org/environment/local-file writer or implicit creation
is supported.

- Reconciliation proves the expected value through the bridge. A successful receipt
  can settle the intent without another write. Before/after metadata must be stable.
- A failed expected proof is not evidence of another value. A separate fully
  authenticated alternate-value proof can establish the old/replacement value;
  neither proof succeeding leaves the state unknown, with no overwrite.
- An initial, never-executed intent may write only after the alternate value is
  proven, a public write intent is durably journaled, guards are rechecked and metadata
  still matches. A successful CLI exit is followed by a fresh replacement proof.
- After an uncertain write, proving the replacement can settle the core pending
  intent. **Proving the old value cannot authorize retry or read-only abort** because
  it cannot fence a still-in-flight write. Preserve pending state and both provider
  credentials; require a separately reviewed fencing/recovery procedure.
- Approved rollback before retirement proves the current replacement, writes the
  original and returns its authenticated receipt. It does not roll back other
  destinations/consumers/tracking automatically. After retirement it never reads or
  restores original material; post-retirement verification never writes.

The surrounding coordinator still requires fresh provider proofs, every other
destination, actual consumer-instance checks, drain, tracking, operator retirement
approval, old-key rejection and final reconciliation. A destination proof alone
does not complete rotation or establish backend dual-token overlap.

## Stable consumer drain

`verifyStableGitHubDrain` requires the complete reviewed workflow set, shared lease,
an authenticated **closed consumer-admission** guard and durable tracked-run IDs.
Admission must stop new credential-capturing consumer work while allowing the
controlled verification jobs; this is not workflow cancellation or indiscriminate
restarting. A lease alone does not close admission.

Each snapshot lists `queued`, `in_progress`, `waiting`, `pending` and `requested`
runs without a creation-time filter, so very recent, old waiting and rerun jobs
cannot disappear behind a cutoff. All pages are checked; totals above the supported
1,000-per-filter limit, changing totals, duplicates, missing pages, unknown statuses,
API/journal failures and lease/admission loss fail closed. Previously tracked runs
are rechecked independently even if listing endpoints omit them. Two empty snapshots
and final ownership/admission checks are required. Do not release admission or
retire on this helper result alone: source/manifest/evidence must remain current.

The helper returns public drain metadata, not a core consumer receipt. Binding
drain evidence to each approved consumer/intent and maintaining the admission fence
through retirement remain integration work, so task 4.2 stays unchecked.

## Current verification limits

The four GitHub-focused unit files cover **106 tests**: explicit mocked CLI/HTTP,
repository/source drift, dispatch binding, negative/pending proofs, real coordinator
checkpoint/restart semantics, conditional recovery refusal, rollback direction,
all active-run drain statuses and a locally signed OIDC callback. Fake fixture
credentials/generated signing keys only; no workstation token or live destination
was used. Full live lease/admission, encryption/API round-trip, worker timing,
receiver hosting and multi-consumer acceptance remain separately approval-gated.

The final nineteen-file scoped regression passed **427 tests**, with one
platform-specific symlink test skipped. The combined CAP test harness emitted a
`MaxListenersExceededWarning` for served listeners; it was not suppressed and tests
passed. Syntax checks passed for nine changed JavaScript modules/tests, strict
OpenSpec validation and whitespace checks passed. No CDS/CAP handler/model/API was
changed in this increment, so no new CDS lint result is claimed.
