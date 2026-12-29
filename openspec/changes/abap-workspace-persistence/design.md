## Context

`developers.sap.com` hosts an educational pure-Rust **ABAP Cloud** (Language Version 5) & **ABAP CDS** playground (`sap-tutorials/abap-cloud-rs`) across two interactive IDE surfaces:
1. **Web IDE (`/abap-playground/`):** Runs `abap-cloud-wasm` client-side in a Web Worker and autosaves drafts only in browser IndexedDB/`localStorage`.
2. **SAP ADT for VS Code (`SAPSE.adt-vscode`):** Connects via `/sap/bc/adt/*` through `approuter/lib/abap-adt-proxy.js` to the standalone pure-Rust `abap-cloud-mcp` Cloud Foundry microservice (`crates/abap-cloud-adt`, `instances: 1`, `128M`, zero BTP bindings). Sessions live solely in server RAM with a 30-minute idle TTL (`MAX_EPHEMERAL_SESSIONS = 256`).

This design implements **Option A** (tracking issue `sap-tutorials/tutorials-ims#3664`): per-user persistent sandboxes stored in `tutorials-hana` via CAP, shared across VS Code ADT and `/abap-playground/`, with `ImsConfig`-backed configurable limits, a two-phase nightly cleanup job with pre-deletion email warnings (`deletion date - 5 days`), and self-service stats / backup / keep-alive / reset on `/me/#abap-sandbox`.

## Goals / Non-Goals

**Goals:**
- Persist one AFF workspace per authenticated `Users` record across days and across VS Code ADT and `/abap-playground/`.
- Keep `abap-cloud-mcp` zero-BTP-binding (no HANA/XSUAA service bindings required on the Rust MTA).
- Make all usage limits and lifecycle knobs runtime-configurable via `ImsConfig` and AdminService without redeploying.
- Warn users with customized workspaces by email (`warningDaysBeforeDelete`, default 5 days) before inactivity purge, with a grace-period safeguard preventing unwarned deletions.
- Provide storage statistics, object inventory, keep-alive, abapGit `.zip` export, and reset-to-default on `/me/#abap-sandbox`.
- Maintain strict GDPR/DPP erasure, personal-data export, and account-merge compliance.
- Fail open to ephemeral/local mode if persistence is disabled, secret is absent, or global capacity is hit.

**Non-Goals:**
- Persisting mutated `/DMO/*` runtime database rows across days (runtime DB remains ephemeral per F9/ABAP Unit run).
- Relaxing any compile-time Rust sandbox ceiling (`MAX_WORKSPACE_FILES = 20`, `256 KiB` source, `HARD_MAX_FUEL = 1_000_000`, `CLOUD_SAP_NAMESPACE`).
- Persisting anonymous users' workspaces on the server.
- Replacing the local `--workspace` CLI/MCP mode.

## Decisions

### 1. Storage Schema & HANA BLOB Separation
- **Decision:** Add `AbapPlaygroundWorkspaces` in `db/schema.cds` (journaled in `db/persistence.cds` so HDI emits `.hdbmigrationtable`) with `user : Association to Users` (unique on `user_ID`), metadata columns (`revision`, `fileCount`, `rawBytes`, `compressedBytes`, `objectSummaryJson`, `lastClient`, `isCustomized`, `lastAccessedAt`, `expiresAt`, `expiryWarningSentAt`, `flushesToday`, `flushDay`), and `bundleGzip : LargeBinary`.
- **Rationale:** Storing metadata separately from `bundleGzip` lets `/me/` stats, Admin metrics, and the nightly cleanup job query pure scalar columns without touching HANA LOB locators. Reads/writes of `bundleGzip` use `srv/lib/abap-workspace-store.js` with raw `db.run()` on HANA (matching `packages/content/content-store.js`) and standard CDS QL on SQLite unit tests.
- **Alternative considered:** Direct HANA binding from `abap-cloud-mcp` via `hdbconnect` or BTP Object Store. Rejected because Option A keeps `abap-cloud-mcp` zero-binding and reuses CAP's `Users`, `ImsConfig`, `CronService`, `mail-client.js`, DPP erasure/export, and account merge.

### 2. Canonical User Identity Across AppRouter, CAP, and ADT
- **Decision:** Resolve `Users.ID` exclusively in CAP via `packages/core/resolve-db-user.js` (`resolveUser()`).
  - `/me/` and `/abap-playground/` call authenticated `DeveloperService` actions/functions where CAP resolves `req.user` directly.
  - For VS Code ADT, split `approuter/lib/abap-adt-proxy.js` into two middlewares:
    - `abapAdtProxyHandler` in `insertMiddleware.first` handles `/sap/bc/adt/*` (except `reentranceticket`) and `/sap/public/bc/icf/logoff`, preserving raw `Set-Cookie` headers.
    - `abapAdtReentranceHandler` in `beforeRequestHandler` (after `@sap/approuter` session hydration) handles `/sap/bc/adt/core/http/reentranceticket`: strips any untrusted `X-Abap-User-*` headers, checks `req.session?.user?.token?.accessToken`, calls CAP `GET /api/getAbapWorkspaceIdentity()` with that Bearer token to obtain the canonical `Users.ID`, signs `X-Abap-User-Id` + `X-Abap-User-Ts` + `X-Abap-User-Sig` (HMAC-SHA256 using `ABAP_WORKSPACE_API_KEY`), and forwards to `abap-cloud-mcp`. If unauthenticated or CAP/secret unavailable, forwards unsigned so anonymous users still receive ephemeral sessions.
- **Rationale:** `req.user.id` in XSUAA is **not** `Users.ID` (durable `(issuer, subject)` identity links and `Users.sapId` mapping live in CAP). Resolving in CAP guarantees VS Code ADT, `/abap-playground/`, and `/me/` always map to the exact same row.

### 3. Shared HMAC Protocol (Zero New Rust Crates)
- **Decision:** Use a single Credential Store secret `ABAP_WORKSPACE_API_KEY` (resolved via `packages/core/secret-resolver.js` in CAP, env var in AppRouter and `abap-cloud-mcp`) with HMAC-SHA256 signatures and 5-minute timestamp replay window:
  - AppRouter → `abap-cloud-mcp` (`reentranceticket`): `HMAC-SHA256(key, "<userId>:<ts>")` in `X-Abap-User-Id`, `X-Abap-User-Ts`, `X-Abap-User-Sig`.
  - `abap-cloud-mcp` ↔ CAP (`/internal/abap-workspace/:userId` and `/internal/adt/evict-user`): `X-Abap-Auth-Ts`, `X-Abap-Auth-Sig` = `HMAC-SHA256(key, "<METHOD>:<path>:<ts>:<sha256(body)>")`.
- **Rationale:** Implemented in ~90 lines of `#![forbid(unsafe_code)]` pure Rust (`crates/abap-cloud-adt/src/hmac.rs`) + Node `node:crypto`, adding zero external crates to `abap-cloud-rs` and using existing `ureq` v3 + `rustls` workspace dependencies for outbound HTTPS.

### 4. Configurable Limits via `ImsConfig`
- **Decision:** Add `srv/lib/abap-workspace-config.js` following the `srv/lib/semaphore-sync/config-keys.js` + `AdminService` virtual entity pattern (`AbapWorkspaceConfig` with `setValue` / `resetToDefault` actions in `srv/admin-service.cds` & `srv/admin-service.js`), cached 60s with cache-bust on admin write.
- **Keys:** `abap.workspace.enabled` (`true`), `abap.workspace.ttlDays` (`30`), `abap.workspace.warningDaysBeforeDelete` (`5`), `abap.workspace.warningEmailEnabled` (`false` outside PROD, `true` in PROD unless overridden), `abap.workspace.maxFiles` (`20`), `abap.workspace.maxRawBytes` (`262144`), `abap.workspace.maxFlushesPerDay` (`200`), `abap.workspace.globalMaxWorkspaces` (`25000`), `abap.workspace.globalMaxStorageMb` (`1024`), `abap.workspace.debounceMs` (`4000`).

### 5. Write-Behind Debouncing, Optimistic Concurrency & Reset Eviction
- **Decision:**
  - Every `AbapPlaygroundWorkspaces` row carries a monotonic `revision` integer.
  - `abap-cloud-adt` `RemoteCapBackend` hydrates on `ensure_session` (capping active RAM sessions to `2` per `user_ID`), hashes workspace content (SHA-256) to skip no-op writes, debounces `PUT` saves by `debounceMs` on a Tokio background task, and flushes synchronously/immediately on `POST /activation`, `DELETE /sessions/{id}`, `/logoff`, and RAM eviction.
  - `/me/` **Reset to Default** updates the DB row to starter objects (`revision + 1`, `isCustomized = false`) and fires a best-effort HMAC-signed `POST <ABAP_MCP_URL>/internal/adt/evict-user` so any open VS Code session drops its stale RAM buffer immediately without flushing back over the reset.
  - `/abap-playground/` sends `expectedRevision` on autosave; on `409 Conflict`, it pauses cloud autosave and prompts the user to reload or overwrite.

### 6. Two-Phase Nightly Cleanup with Pre-Deletion Warning Email
- **Decision:** Register `cleanup-abap-workspaces` in `srv/jobs/scheduler.js` (off-minute nightly cron `23 3 * * *`) calling `srv/jobs/cleanup-abap-workspaces-job.js`.
  - **Phase 1 (Warnings):** Select customized rows (`isCustomized = true`, `expiryWarningSentAt IS NULL`, `NOW() < expiresAt <= NOW() + warningDays`), send `srv/templates/notification/abap-workspace-expiry-warning.html` via `sendNotificationEmail`, set `expiryWarningSentAt = NOW()`. Bounded batch (100 emails/run) to avoid SMTP spikes.
  - **Phase 2 (Purge):** Select expired rows (`expiresAt <= NOW()`). If `isCustomized = true && warningEmailEnabled && warningDays > 0 && expiryWarningSentAt IS NULL`, send warning now and extend `expiresAt = NOW() + warningDays` (grace-period guarantee); otherwise delete the row.

## Risks / Trade-offs

- **[Risk] Simultaneous editing in VS Code and `/abap-playground/`** → Mitigated by monotonic `revision` optimistic concurrency (`409 Conflict` prompt in Web IDE; dirty-conflict surfacing in ADT).
- **[Risk] Admin shortens `ttlDays` or nightly job is paused for days** → Mitigated by Phase 2 grace-period check: customized unwarned rows get warned and extended by `warningDaysBeforeDelete` instead of silent deletion.
- **[Risk] Rapid VS Code auto-save causing HANA write amplification** → Mitigated by SHA-256 content dedup, 4s write-behind debounce, and `maxFlushesPerDay` quota.
- **[Risk] `abap-cloud-mcp` or `tutorials-srv` restart / network blip** → Mitigated by fail-open design: ADT hydrates from starter objects if CAP is unreachable; Web IDE falls back to IndexedDB; global circuit breaker degrades new users to ephemeral mode.
- **[Risk] Multi-instance `abap-cloud-mcp` eviction** → Currently deployed at `instances: 1`; `revision` check protects against stale flushes even if scaled out later.

## Migration Plan

1. Deploy `tutorials-ims` (to DEV first via PR to `DEV`): HDI creates `com_sap_developers_ims_AbapPlaygroundWorkspaces` via `.hdbmigrationtable`; `ImsConfig` keys default safely (`warningEmailEnabled = false` on DEV).
2. Provision `ABAP_WORKSPACE_API_KEY` in BTP Credential Store (`/admin-ui/#secrets`) and configure `ABAP_WORKSPACE_API_URL` + `ABAP_WORKSPACE_API_KEY` on `abap-cloud-mcp` (`mta/abap-cloud-mcp/mta.yaml` / env).
3. Deploy updated `abap-cloud-mcp` from `sap-tutorials/abap-cloud-rs`.
4. Verify end-to-end on DEV (VS Code ADT Day 1 → Day 2 persistence, `/abap-playground/` shared sync, `/me/#abap-sandbox` stats/backup/keep-alive/reset, dry-run cleanup job).
5. Rollback: set `abap.workspace.enabled = 'false'` in `/admin-ui/` to instantly revert all clients to ephemeral/local mode with zero downtime.
