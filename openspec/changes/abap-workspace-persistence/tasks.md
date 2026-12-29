## 1. Database Schema & Config Foundation (`tutorials-ims`)

- [x] 1.1 Add `AbapPlaygroundWorkspaces` entity to `db/schema.cds` (1:1 `user : Association to Users`, metadata columns, `bundleGzip : LargeBinary`, `isCustomized`, `expiryWarningSentAt`, `flushesToday`, `flushDay`), journal it in `db/persistence.cds`, and add `@PersonalData` annotations in `db/audit-logging.cds`
- [x] 1.2 Create `srv/lib/abap-workspace-config.js` resolving all `abap.workspace.*` keys from `ImsConfig` with defaults, upper clamps, PROD/DEV warning-email default, and 60s cache with invalidation
- [x] 1.3 Expose `AbapWorkspaceConfig` virtual entity + `setValue` / `resetToDefault` actions in `srv/admin-service.cds` and `srv/admin-service.js`
- [x] 1.4 Register `ABAP_WORKSPACE_API_KEY` in `srv/lib/credential-policy.js` (and `packages/core/secret-resolver.js` if applicable)

## 2. Core Workspace Store, HMAC Auth & CAP Endpoints (`tutorials-ims`)

- [x] 2.1 Create `srv/lib/abap-workspace-hmac.js` implementing constant-time HMAC-SHA256 signing and verification (5-min replay window) for both AppRouter user-identity headers and service-to-service `/internal/*` calls
- [x] 2.2 Create `srv/lib/abap-workspace-store.js` implementing HANA-safe BLOB read/write (raw `db.run` on HANA, CDS QL on SQLite), default starter objects, `isCustomized` detection, metadata-only stats read, quota & daily-flush enforcement, global capacity circuit breaker, optimistic `revision` concurrency (`409 Conflict`), keep-alive, reset-to-default + best-effort ADT eviction call
- [x] 2.3 Add authenticated `DeveloperService` actions/functions in `srv/developer-service.cds` & `srv/developer-service.js` (`getAbapWorkspaceIdentity`, `getMyAbapWorkspaceStats`, `getMyAbapWorkspace`, `saveMyAbapWorkspace`, `keepAliveMyAbapWorkspace`, `resetMyAbapWorkspace`) resolving canonical `Users.ID` via `packages/core/resolve-db-user.js`
- [x] 2.4 Mount HMAC-authenticated Express routes `GET /internal/abap-workspace/:userId` and `PUT /internal/abap-workspace/:userId` in `srv/server.js`

## 3. Two-Phase Nightly Cleanup Job & Pre-Deletion Warning Email (`tutorials-ims`)

- [x] 3.1 Create HTML email template `srv/templates/notification/abap-workspace-expiry-warning.html` showing object count, size, exact UTC deletion date, and links to `/me/#abap-sandbox` and `/abap-playground/`
- [x] 3.2 Create `srv/jobs/cleanup-abap-workspaces-job.js` implementing Phase 1 (pre-deletion warning emails at `expiresAt - warningDaysBeforeDelete` for customized unwarned workspaces via `sendNotificationEmail`) and Phase 2 (batched deletion of expired rows with grace-period safeguard for unwarned customized workspaces)
- [x] 3.3 Register `cleanup-abap-workspaces` nightly job (`34 3 * * *`) in `srv/jobs/scheduler.js`

## 4. Data Privacy (DPP) & Account Merge (`tutorials-ims`)

- [x] 4.1 Register `AbapPlaygroundWorkspaces` in `srv/dpp-retention-service.js` (`ILM_OBJECTS`), `srv/dpp-information-service.cds`, and `srv/lib/anonymization-cascade.js`
- [x] 4.2 Update `srv/lib/account-merge.js` to transfer `AbapPlaygroundWorkspaces` when target lacks a workspace (or retain target and delete source row when both exist)

## 5. AppRouter ADT Identity Forwarding (`tutorials-ims`)

- [x] 5.1 Split `approuter/lib/abap-adt-proxy.js` to add `createAbapAdtReentranceHandler` running in `beforeRequestHandler`: strips untrusted `X-Abap-User-*` headers, resolves canonical `Users.ID` via CAP `getAbapWorkspaceIdentity` when `req.session?.user?.token?.accessToken` is present, signs `X-Abap-User-Id` / `X-Abap-User-Ts` / `X-Abap-User-Sig`, and fails open to unsigned anonymous ephemeral logon otherwise
- [x] 5.2 Wire `abapAdtReentranceHandler` into `approuter/server.js` (`beforeRequestHandler`) and exclude `/sap/bc/adt/core/http/reentranceticket` from the `insertMiddleware.first` proxy handler

## 6. User UI: `/me/#abap-sandbox` Panel & `/abap-playground/` Cloud Sync (`tutorials-ims`)

- [x] 6.1 Add `<ui5-panel id="abap-sandbox" header-text="ABAP Cloud Sandbox" data-panel="abap-sandbox">` to `hugo/layouts/me/list.html` (including `#abap-sandbox` hash auto-expand)
- [x] 6.2 Create `hugo-apps/src/me/AbapSandbox.vue` (and register in `hugo-apps/src/me/main.ts`): quota bars, last client & activity, expiry countdown, Critical warning strip with **Keep Sandbox Active**, object inventory table, **Download abapGit `.zip`**, and **Reset Sandbox to Default** with confirmation `ui5-dialog`
- [x] 6.3 Update `app/abap-playground/src/` (`lib/cloud-workspace.ts`, `store/usePlaygroundStore.ts`, toolbar/banner UI) to sync authenticated users with `DeveloperService` (`/api/getMyAbapWorkspace`, `saveMyAbapWorkspace`), handle `#ws=` share links without silent overwrite, support one-time local draft import, handle `409 Conflict` cleanly, and keep anonymous users on IndexedDB/`localStorage`

## 7. Rust ADT Remote Persistence Backend (`abap-cloud-rs`)

- [x] 7.1 Implement pure-Rust `#![forbid(unsafe_code)]` SHA-256 + HMAC-SHA256 signing & verification (`crates/abap-cloud-adt/src/hmac.rs`) with RFC 4231 test vectors
- [x] 7.2 Implement `RemoteCapBackend` (`crates/abap-cloud-adt/src/remote.rs`) using workspace `ureq` v3 + `rustls` to call `GET /internal/abap-workspace/:userId` and `PUT /internal/abap-workspace/:userId` with HMAC headers
- [x] 7.3 Extend `crates/abap-cloud-adt/src/store.rs`, `handlers.rs`, and `lib.rs`: verify signed `X-Abap-User-*` on `reentranceticket`, bind `user_id` + `revision` + `content_sha256` to `AdtSession`, hydrate from CAP on `ensure_session`, enforce max `2` active RAM sessions per `user_id`, debounce `PUT` flushes + flush immediately on `Activate`/`Logoff`/eviction, and expose HMAC-protected `POST /internal/adt/evict-user`
- [x] 7.4 Wire `ABAP_WORKSPACE_API_URL`, `ABAP_WORKSPACE_API_KEY`, `ABAP_WORKSPACE_DEBOUNCE_MS`, and `ABAP_ADT_MAX_SESSIONS_PER_USER` into `bins/abap-cloud-mcp/src/runner.rs`, `mta/abap-cloud-mcp/mta.yaml`, and `docs/ADT_VSCODE_SUPPORT.md`

## 8. Verification & Tests

- [x] 8.1 Run `npx cds build --production` in `tutorials-ims` and commit generated `.hdbmigrationtable` + `db/last-dev/csn.json`
- [x] 8.2 Add & run scoped unit tests in `tutorials-ims`: workspace store/config/HMAC, `DeveloperService` + internal routes, two-phase cleanup + warning email + grace-period job, DPP/account-merge, AppRouter reentrance identity proxy, `/me/` `AbapSandbox.vue`, and `app/abap-playground` cloud sync
- [x] 8.3 Add & run Rust unit & integration tests in `abap-cloud-rs` (`cargo test -p abap-cloud-adt -p abap-cloud-mcp` + `cargo clippy --workspace --all-targets -- -D warnings`)
