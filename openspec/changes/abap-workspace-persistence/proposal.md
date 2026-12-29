## Why

Authenticated SAP Developers learning ABAP Cloud via **SAP ADT for VS Code (`SAPSE.adt-vscode`)** or the browser **ABAP Cloud Playground (`/abap-playground/`)** currently lose their VS Code sandbox after 30 minutes of inactivity (ephemeral RAM sessions in `abap-cloud-mcp`) and cannot seamlessly pick up the same ABAP/CDS artifacts on Day 2 or move between the browser IDE and VS Code. Providing per-user persistent sandboxes backed by SAP HANA Cloud via CAP — paired with configurable quotas, automated pre-deletion email warnings, and self-service visibility/reset on `/me/` — turns the playground into a practical multi-day learning workspace while keeping storage cost bounded and preserving the non-production educational sandbox scope.

## What Changes

- **Per-user workspace persistence in CAP (`tutorials-ims`):**
  - Add `AbapPlaygroundWorkspaces` entity in `db/schema.cds` keyed 1:1 by `user_ID` (`Association to Users`), storing metadata columns (`fileCount`, `rawBytes`, `compressedBytes`, `objectSummaryJson`, `revision`, `lastClient`, `isCustomized`, `lastAccessedAt`, `expiresAt`, `expiryWarningSentAt`, `flushesToday`, `flushDay`) alongside a gzipped AFF bundle BLOB (`bundleGzip`).
  - Expose authenticated user endpoints under `DeveloperService` (`/me/abap-workspace`, `/me/abap-workspace/stats`, `/me/abap-workspace/reset`, `/me/abap-workspace/keep-alive`) with optimistic concurrency (`revision` / `If-Match`) and abapGit `.zip` export support.
  - Expose HMAC-authenticated internal service-to-service endpoints on `srv/server.js` (`/internal/abap-workspace/:userId` GET/PUT) using a Credential Store secret (`ABAP_WORKSPACE_API_KEY`) so `abap-cloud-mcp` remains zero-BTP-binding.
- **Configurable limits & circuit breakers (`ImsConfig` + Admin UI):**
  - Register configurable runtime settings (`abap.workspace.enabled`, `ttlDays`, `warningDaysBeforeDelete`, `warningEmailEnabled`, `maxFiles`, `maxRawBytes`, `maxFlushesPerDay`, `globalMaxWorkspaces`, `globalMaxStorageMb`, `debounceMs`) editable at runtime without redeploy.
- **Two-phase nightly cleanup job with pre-deletion email warning:**
  - Add `srv/jobs/cleanup-abap-workspaces-job.js` registered on `CronService`.
  - Phase 1 emails users with customized workspaces (`isCustomized = true`, `expiryWarningSentAt IS NULL`) at `deletion date - warningDaysBeforeDelete` (default 5 days before deletion) using `srv/lib/mail-client.js` (`sendNotificationEmail`) and a new HTML email template.
  - Phase 2 purges expired workspaces (`expiresAt <= NOW()`) with a grace-period safety check so customized workspaces are never deleted without first receiving their warning window.
- **My Completions (`/me/#abap-sandbox`) UI:**
  - Add a collapsible `ABAP Cloud Sandbox` `ui5-panel` on `/me/` showing file/byte quota bars, last client & activity, expiry countdown, expiry warning strip with **Keep Sandbox Active**, object list table (read without touching the HANA BLOB), **Download abapGit `.zip`**, and **Reset Sandbox to Default** with confirmation dialog.
- **Browser Web IDE (`/abap-playground/`) cloud sync:**
  - Authenticated users automatically load/save their shared CAP workspace (with `revision` conflict handling, `#ws=z...` share-link protection, optional one-time import of local IndexedDB draft, and sync/quota badge); anonymous users remain 100% browser IndexedDB/localStorage.
- **AppRouter & `abap-cloud-rs` ADT persistence bridge:**
  - Forward HMAC-signed authenticated user identity from AppRouter on `/sap/bc/adt/core/http/reentranceticket` (keeping anonymous ephemeral fallback when unauthenticated).
  - Add `RemoteCapBackend` to `crates/abap-cloud-adt` (hydrate on session open, write-behind debounced flush + immediate flush on Activate/Logoff/eviction, per-user RAM session cap, and HMAC-protected `POST /internal/adt/evict-user` for `/me/` reset invalidation).
- **Data Privacy (DPP) & Account Merge compliance:**
  - Register `AbapPlaygroundWorkspaces` in GDPR erasure, personal-data export, and account-merge workflows.

## Capabilities

### New Capabilities
- `abap-workspace-persistence`: Per-user persistent ABAP Cloud workspace storage in CAP/HANA, configurable quotas/circuit-breakers, optimistic concurrency, internal HMAC bridge for `abap-cloud-mcp`, and DPP/account-merge integration.
- `abap-workspace-lifecycle`: Two-phase nightly cleanup job sending pre-deletion warning emails (`warningDaysBeforeDelete` before `expiresAt`) and purging expired sandboxes with grace-period protection.
- `abap-workspace-user-ui`: Self-service storage statistics, object inventory, keep-alive, abapGit backup, and reset-to-default controls on `/me/#abap-sandbox`, plus authenticated cloud sync in `/abap-playground/`.
- `abap-adt-remote-persistence`: AppRouter identity forwarding on ADT reentrance-ticket logon and `RemoteCapBackend` persistence + eviction in `abap-cloud-adt` (`sap-tutorials/abap-cloud-rs`).

### Modified Capabilities
<!-- No pre-existing openspec/specs/ entries exist in this repository. -->

## Impact

- **Tracking Issue:** `sap-tutorials/tutorials-ims#3664`
- **`sap-tutorials/tutorials-ims`:**
  - `db/schema.cds`, `srv/developer-service.cds`, `srv/developer-service.js`, `srv/server.js`, `srv/lib/abap-workspace-store.js` (new), `srv/lib/abap-workspace-config.js` (new), `srv/lib/credential-policy.js`, `srv/admin-service.cds` / `srv/admin-service.js` (or `srv/lib/runtime-settings.js`), `srv/cron-service.cds`, `srv/cron-service.js`, `srv/jobs/scheduler.js`, `srv/jobs/cleanup-abap-workspaces-job.js` (new), email template for `mail-client.js`, DPP & account-merge handlers, `approuter/lib/abap-adt-proxy.js`, `approuter/server.js`, `hugo/layouts/me/list.html`, `hugo-apps/src/me/`, `app/abap-playground/src/`.
- **`sap-tutorials/abap-cloud-rs`:**
  - `crates/abap-cloud-adt/` (`Cargo.toml`, `src/hmac.rs`, `src/remote.rs`, `src/store.rs`, `src/handlers.rs`, `src/lib.rs`), `bins/abap-cloud-mcp/src/runner.rs`, `mta/abap-cloud-mcp/mta.yaml`, `docs/ADT_VSCODE_SUPPORT.md`.
- **Secrets / Operations:** New optional Credential Store secret `ABAP_WORKSPACE_API_KEY` shared between `tutorials-srv`, `approuter`, and `abap-cloud-mcp` (system fails open to ephemeral mode when unset).
