## ADDED Requirements

### Requirement: AppRouter signed user-identity forwarding on ADT logon
The AppRouter (`approuter/lib/abap-adt-proxy.js` and `approuter/server.js`) SHALL verify authenticated user identity on `/sap/bc/adt/core/http/reentranceticket` and forward an HMAC-SHA256 signed `X-Abap-User-Id` + `X-Abap-User-Ts` + `X-Abap-User-Sig` header tuple to `abap-cloud-mcp`, while preserving verbatim `Set-Cookie` and `302` forwarding on all `/sap/bc/adt/*` requests.

#### Scenario: Authenticated browser logon forwards signed user identity
- **WHEN** an authenticated SAP Universal ID user's browser hits `GET /sap/bc/adt/core/http/reentranceticket?redirect-url=http://localhost:<port>/adt/redirect`
- **THEN** AppRouter computes an HMAC-SHA256 signature over `<userId>:<timestamp>` using `ABAP_WORKSPACE_API_KEY` and forwards it to `abap-cloud-mcp`

#### Scenario: Unauthenticated or missing-secret logon falls back cleanly
- **WHEN** `ABAP_WORKSPACE_API_KEY` is not configured or the user is unauthenticated
- **THEN** AppRouter strips any untrusted client-supplied `X-Abap-User-*` headers and forwards the request so `abap-cloud-mcp` issues an anonymous ephemeral session

### Requirement: Remote CAP persistence backend in abap-cloud-adt
`crates/abap-cloud-adt` SHALL support a `RemoteCapBackend` (activated when `ABAP_WORKSPACE_API_URL` and `ABAP_WORKSPACE_API_KEY` are configured) that binds authenticated ADT sessions to their `user_ID`, hydrates objects from CAP on session open, flushes edits via write-behind debounce and immediately on Activate/Logoff/eviction, caps concurrent RAM sessions per user, and supports remote session eviction.

#### Scenario: Authenticated VS Code logon hydrates Day 1 objects on Day 2
- **WHEN** `abap-cloud-adt` exchanges a reentrance ticket bound to a verified `user_ID`
- **THEN** `SessionStore` fetches the user's persisted AFF objects and `revision` from `GET <CAP>/internal/abap-workspace/:userId` and populates the `AdtSession` (falling back to starter objects if none exist or CAP is unreachable)

#### Scenario: Edits flush debounced and on Activate/Logoff without writing every keystroke
- **WHEN** a user edits source in VS Code (`PUT`) and later activates (`POST /sap/bc/adt/activation`) or logs off
- **THEN** `PUT` schedules a debounced write-behind flush (skipping unchanged SHA-256 content) and `Activate`/`Logoff`/RAM eviction triggers an immediate flush to `PUT <CAP>/internal/abap-workspace/:userId`

#### Scenario: Per-user RAM session limit prevents memory exhaustion
- **WHEN** the same `user_ID` opens more than the configured per-user active RAM session limit (default `2`)
- **THEN** `SessionStore` flushes and evicts that user's oldest in-RAM `AdtSession` before inserting the new session

#### Scenario: Remote eviction endpoint clears active VS Code session on /me/ reset
- **WHEN** CAP sends a validly HMAC-signed `POST /internal/adt/evict-user` with `{ "userId": "<id>" }`
- **THEN** `abap-cloud-adt` immediately removes all in-RAM sessions belonging to that `userId` without flushing stale buffers back to CAP
