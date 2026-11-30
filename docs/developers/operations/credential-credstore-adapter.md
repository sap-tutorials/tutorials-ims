# Credential Store adapter — implementation and limits

**Internal adapter only; live rotation remains blocked.** The controlled-runner
client and adapter have no operational CLI registration. They do not select
credentials from VCAP, hybrid profiles or the process environment, create service
keys/identities/aliases, delete credentials, or change production resources.
Live admission, distributed ownership, remaining store/consumer adapters and full
DEV acceptance must be completed before use.

## Authoritative API verification

The curated SAP MCP resources/samples did not contain Credential Store API details.
Implementation was then checked against SAP's published documentation source:

- [Service features and conditional operations](https://github.com/SAP-docs/btp-credential-store/blob/57abf898b7591f65fd72c963068b2213de8c63f9/docs/concepts/service-features-1d7da76.md)
- [Node.js credential management example](https://github.com/SAP-docs/btp-credential-store/blob/57abf898b7591f65fd72c963068b2213de8c63f9/docs/rest-api/credential-management-example-node-js-decad8f.md)
- [Payload encryption](https://github.com/SAP-docs/btp-credential-store/blob/57abf898b7591f65fd72c963068b2213de8c63f9/docs/rest-api/encrypting-payloads-7202e7a.md)
- [mTLS](https://github.com/SAP-docs/btp-credential-store/blob/57abf898b7591f65fd72c963068b2213de8c63f9/docs/rest-api/mutual-tls-14c3419.md)
- [Basic authentication](https://github.com/SAP-docs/btp-credential-store/blob/57abf898b7591f65fd72c963068b2213de8c63f9/docs/rest-api/basic-authentication-64d56ea.md)
- [REST API for Applications](https://api.sap.com/api/credentials_api_for_applications/resource/)

SAP documents `GET /password?name=...` and `POST /password` with namespace header
`sapcp-credstore-namespace`. **`If-Match: <id>` updates only if the resource has not
changed.** An unconditional POST is an upsert; `If-Match: *` is not a version check.
Neither is used by this adapter. Only existing password-value resources are supported.

## Per-binding client

`scripts/lib/credential-credstore-client.mjs` requires explicit public binding scope,
private binding material and a binding-verification callback. The callback must
authenticate current service/binding/environment identity; a caller-written JSON
descriptor is not itself authority. It is checked before and after each request.

- Scope binds environment, space, service, binding and namespace. Each client has
  independent keys/TLS agent; it does not mutate global VCAP or a global dispatcher.
- Binding URL must be a documented HTTPS `/api/v1/credentials` endpoint on the SAP
  domain, without embedded credentials, query or fragment. Namespace/alias lengths
  are constrained. Unsupported authentication/encryption modes fail closed.
- Supports Basic with encrypted payloads, and direct mTLS. Per SAP's mTLS guidance,
  **no Authorization username header is sent for mTLS**. Node native fetch uses the
  per-client dispatcher ([Node reference](https://nodejs.org/api/globals.html#custom-dispatcher)).
- JWE is compact `RSA-OAEP-256` / `A256GCM`, with RSA keys 2048–8192 bits, fresh `iat`,
  bounded response bodies and no credential/plaintext payload logging. Transport
  errors/bodies/causes are sanitized. Debug tracing or disabled TLS verification
  is refused; request timeout is 15 seconds and redirects are not followed.
- Reads return value/version/attributes **in memory only**. Updates require an exact
  strong quoted UUID version ID; wildcards, weak tags and undocumented forms are
  refused. Missing aliases are not provisioned. The API has no create/delete method.
- The password value limit is 4096 characters. Binary keys/keyrings, OAuth binding
  authentication and unsupported namespace/endpoint layouts remain outside this client.

The existing public backend Credential Store module is deliberately not refactored
or used as a multi-namespace singleton. Its legacy configuration-write paths are
separate; direct credential mutation remains gated by the deployed safeguard.

## Coordinator adapter and private material

`scripts/lib/credential-credstore-adapter.mjs` binds one approved manifest destination
to the exact client service/namespace/environment and alias. It requires an explicit
immutable-reference material resolver, not an environment-variable fallback. Before
retirement, old and replacement strings must be available and distinct; comparisons
are in memory and comparison buffers are cleared. No value or value hash enters a
receipt, checkpoint, error or manifest.

The adapter reads before execution, preserves documented username/metadata attributes,
and sends the **saved version condition**. If the second read changed, it stops; if
another actor changes the resource between read and POST, the server's conditional
update rejects it. There is no re-snapshot-to-a-new-version or blind-upsert fallback.
After an acknowledged write, value, changed version and attribute read-back must pass.

Receipts contain only public run/scope/intent/challenge/target/reference identifiers,
verification time and the server's public UUID version ID. They attest this store,
not runtime consumption, cache flush, provider retirement, or HANA reconciliation.
Post-retirement verification resolves only the surviving replacement material; it
does not require reading a revoked/deleted provider credential. Missing, unexpected
or unrelated current values stop without overwrite.

## Lost responses and conditional retry

Coordinator checkpoint schema **version 2** adds `mayHaveExecuted` and the public
`writeVersion` condition to pending intents. The version is durable before entering
the adapter's update method. Internal version-1 protocol fixture files are not
silently upgraded; no real runs used that internal schema. Legacy AI/canary
checkpoints retain their own existing validators and recovery behavior.

- Current replacement value with a fresh changed version can prove the update
  applied; do not repeat the write.
- Unknown/conflicting state retains pending intent. A read of the old value alone
  does not establish that an earlier request cannot arrive late.
- When an attempt may have run and the **same original version** still exists,
  `retry-conditional` permits only an identical saved version condition at a
  Credential Store destination. At most one original/retry request can commit.
  A changed condition or use at another store type is rejected.
- `reconcileOnly` does not execute this retry or declare the original request
  absent; it remains pending. To proceed today, an approved forward conditional
  resume must settle the intended update before a separate verified rollback.
  **Rollback-only fencing/cancellation of an uncertain write is not implemented.**
- Restoring an original value uses a new exact-version conditional step, with the
  coordinator's original-provider proof/direction rules. No key is retired/removed
  by this adapter, and revoked-original material is never treated as a rollback source.

All live use still needs authenticated before-history/material retention and
provider-specific continuity. In particular, the current content API accepts only
one resolved bearer: this client alone does not establish dual-key overlap, keep
queued CI jobs working, update other stores or reload every runtime instance.

## Verification scope

Unit tests use generated fake RSA keys, explicit mocked HTTP and fake material.
They exercise real JWE encryption/decryption and server-like atomic version checks,
binding/namespace isolation, conditional conflicts, missing aliases, value/attribute
read-back, stale/future payload rejection, disabled-TLS/debug guards, lost responses,
and original-versus-retry races with at most one commit. No live API mutation,
identity/key/fixture creation, provider retirement or production access was performed.
The fifteen-file scoped regression passed **324 tests**, with one platform-specific
symlink test skipped. The focused client/adapter/core/store run passed **79 tests**.
Syntax, strict OpenSpec validation and whitespace checks passed. No full docs build,
live binding admission or provider/backend continuity acceptance is claimed.

See [coordinator protocol](credential-coordinator-protocol.md) and
[content-publishing scope](content-publishing-credential-map.md) for remaining gates.
