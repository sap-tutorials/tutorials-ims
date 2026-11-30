# GitHub credential proof — ephemeral receiver primitives

**Code/tests only; not deployed or enabled for live rotation.** This implementation
adds a controlled-runner receiver, prover, native HTTPS sender and OIDC verifier.
It does not open a listener, dispatch/change workflows, update repository secrets,
provision an identity/service, read environment credentials, or change production.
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
- Actual GitHub write-only secret operations, workflow source trust/snapshots,
  leased writers, stable run drain, immutable material resolution and core adapter
  integration remain open under task 4.2. This does not replace them with HTTP success.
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
