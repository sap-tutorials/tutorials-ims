## ADDED Requirements

### Requirement: ABAP Cloud Sandbox management panel on My Completions (/me/)
The `/me/` profile page SHALL include a collapsible `ui5-panel` (`#abap-sandbox`) displaying the authenticated user's persistent ABAP Cloud sandbox storage statistics, object inventory, expiry status, backup export, keep-alive action, and reset-to-default control.

#### Scenario: User views sandbox statistics and object details
- **WHEN** an authenticated user opens `/me/#abap-sandbox`
- **THEN** the panel displays file count vs. `maxFiles`, raw byte usage vs. `maxRawBytes`, last client (`VS Code ADT` or `Web Playground`), last activity timestamp, scheduled expiry date, and a table of stored objects (`type`, `name`, `Active`/`Inactive` status, size)

#### Scenario: User inside pre-deletion warning window keeps sandbox active
- **WHEN** `expiryWarningSentAt` is non-null or expiry is within `warningDaysBeforeDelete`
- **THEN** the panel renders a Critical `ui5-message-strip` with a **Keep Sandbox Active** button that calls `POST /me/abap-workspace/keep-alive`, refreshes `expiresAt`, and clears the warning banner

#### Scenario: User downloads abapGit backup
- **WHEN** the user clicks **Download abapGit `.zip`** on `/me/#abap-sandbox`
- **THEN** the client fetches the workspace files and downloads an abapGit-compatible `.zip` archive

#### Scenario: User resets sandbox to default state with confirmation
- **WHEN** the user clicks **Reset Sandbox to Default** and confirms in the `ui5-dialog`
- **THEN** the backend resets the workspace to default starter objects (`ZCL_DEMO_HELLO`, `ZI_DEMO_FLIGHT`), increments `revision`, requests eviction of any active in-RAM ADT session in `abap-cloud-mcp`, and the UI updates to reflect the reset state

### Requirement: Authenticated cloud sync in /abap-playground/
The `/abap-playground/` Web IDE SHALL synchronize workspaces with CAP for authenticated users while keeping anonymous users on local IndexedDB/localStorage.

#### Scenario: Authenticated user loads persisted workspace on Day 2
- **WHEN** an authenticated user opens `/abap-playground/` without a `#ws=` share hash
- **THEN** the IDE fetches `GET /me/abap-workspace`, loads the user's persisted AFF files and `revision`, and displays a sync/quota indicator linking to `/me/#abap-sandbox`

#### Scenario: Share URL does not overwrite user's cloud workspace silently
- **WHEN** an authenticated user opens `/abap-playground/#ws=z...`
- **THEN** the IDE loads the shared snippet into the editor without auto-overwriting their persisted CAP workspace until they explicitly choose to save it to their sandbox

#### Scenario: Revision conflict prompts user instead of silently clobbering VS Code edits
- **WHEN** `/abap-playground/` receives HTTP `409 Conflict` on `PUT /me/abap-workspace`
- **THEN** the IDE pauses cloud autosave and surfaces a non-destructive conflict banner allowing the user to reload the latest server version or overwrite with local edits

#### Scenario: Anonymous user remains zero-friction local-only
- **WHEN** an unauthenticated user opens `/abap-playground/`
- **THEN** the IDE continues using IndexedDB/`localStorage` autosave without erroring on `401`
