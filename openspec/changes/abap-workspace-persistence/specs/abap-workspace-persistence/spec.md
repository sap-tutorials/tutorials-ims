## ADDED Requirements

### Requirement: Per-user persistent ABAP workspace entity
The CAP backend (`tutorials-ims`) SHALL store at most one persistent ABAP Cloud workspace per authenticated `Users` record in `AbapPlaygroundWorkspaces` (`user_ID` unique foreign key), holding normalized metadata (`fileCount`, `rawBytes`, `compressedBytes`, `objectSummaryJson`, `revision`, `lastClient`, `isCustomized`, `lastAccessedAt`, `expiresAt`, `expiryWarningSentAt`, `flushesToday`, `flushDay`) separately from the gzip-compressed AFF payload BLOB (`bundleGzip`).

#### Scenario: Metadata queries never read the HANA BLOB
- **WHEN** an authenticated user or admin requests workspace statistics (`GET /me/abap-workspace/stats`)
- **THEN** the backend queries only metadata columns (including `objectSummaryJson`) without selecting `bundleGzip`

#### Scenario: First save creates workspace and computes expiry
- **WHEN** an authenticated user saves valid AFF workspace files for the first time
- **THEN** the backend stores the gzip-compressed bundle with `revision = 1`, `fileCount`, `rawBytes`, `compressedBytes`, `objectSummaryJson`, `isCustomized` computed against the default starter files, `lastAccessedAt = NOW()`, and `expiresAt = NOW() + ttlDays`

#### Scenario: Subsequent save bumps revision and clears expiry warning
- **WHEN** an authenticated user updates their workspace with a matching `expectedRevision`
- **THEN** the backend increments `revision`, refreshes `lastAccessedAt` and `expiresAt`, and resets `expiryWarningSentAt = null`

#### Scenario: Optimistic concurrency prevents silent overwrite
- **WHEN** a client attempts to save with an `expectedRevision` that does not match the persisted `revision`
- **THEN** the backend rejects the write with HTTP `409 Conflict` including the current `revision` and `lastClient`

### Requirement: Configurable usage limits and circuit breakers
The system SHALL resolve workspace quotas and lifecycle settings from `ImsConfig` (`abap.workspace.enabled`, `ttlDays`, `warningDaysBeforeDelete`, `warningEmailEnabled`, `maxFiles`, `maxRawBytes`, `maxFlushesPerDay`, `globalMaxWorkspaces`, `globalMaxStorageMb`, `debounceMs`) with safe defaults and hard upper clamps matching the Rust engine ceilings (`<= 20` files, `<= 262144` bytes).

#### Scenario: Per-user file count or raw byte quota exceeded
- **WHEN** a save request contains more files than `abap.workspace.maxFiles` or more UTF-8 bytes than `abap.workspace.maxRawBytes`
- **THEN** the backend rejects the write with HTTP `413 Payload Too Large` and an actionable quota error message

#### Scenario: Daily flush quota exceeded
- **WHEN** a user has already persisted `abap.workspace.maxFlushesPerDay` writes on the current UTC day
- **THEN** the backend rejects additional writes with HTTP `429 Too Many Requests` until the next UTC day

#### Scenario: Global circuit breaker fails open to ephemeral mode
- **WHEN** a new user attempts to create a workspace while total workspace count >= `globalMaxWorkspaces` or total compressed bytes >= `globalMaxStorageMb`
- **THEN** the backend returns an explicit capacity-exceeded indicator (`503` / `ephemeralFallback: true`) so ADT and Web IDE degrade gracefully to ephemeral/local mode rather than blocking learning

#### Scenario: Master kill-switch disables persistence cleanly
- **WHEN** `abap.workspace.enabled` is set to `'false'` in `ImsConfig`
- **THEN** workspace endpoints report persistence disabled and clients operate in ephemeral/local mode

### Requirement: Authenticated internal bridge for abap-cloud-mcp
The CAP Express server SHALL expose internal endpoints (`GET /internal/abap-workspace/:userId` and `PUT /internal/abap-workspace/:userId`) protected by constant-time HMAC-SHA256 / shared-secret verification using Credential Store secret `ABAP_WORKSPACE_API_KEY`, keeping `abap-cloud-mcp` free of direct HANA bindings.

#### Scenario: Unauthenticated or forged internal request is rejected
- **WHEN** a request arrives at `/internal/abap-workspace/:userId` without a valid `ABAP_WORKSPACE_API_KEY` signature/header
- **THEN** the server responds with HTTP `401 Unauthorized`

#### Scenario: Valid internal request hydrates and persists user workspace
- **WHEN** `abap-cloud-mcp` sends a validly authenticated `GET` or `PUT` for a `user_ID`
- **THEN** CAP resolves or persists that user's `AbapPlaygroundWorkspaces` row and enforces all configured quotas

### Requirement: Data privacy and account merge compliance
The system SHALL include `AbapPlaygroundWorkspaces` in GDPR erasure, personal-data export, and account-merge workflows.

#### Scenario: User account deletion erases workspace
- **WHEN** a user's personal data is erased through DPP/DataPrivacy flows
- **THEN** any `AbapPlaygroundWorkspaces` row for that `user_ID` is deleted

#### Scenario: Account merge preserves workspace without data loss
- **WHEN** a source user account is merged into a target user account
- **THEN** if the target has no workspace and the source does, the workspace is reassigned to the target `user_ID`; if both exist, the target workspace is retained and the source row is removed
