## ADDED Requirements

### Requirement: Pre-deletion email warning before inactivity purge
The nightly cleanup job (`srv/jobs/cleanup-abap-workspaces-job.js`) SHALL send a single email warning to users with customized workspaces (`isCustomized = true`, `expiryWarningSentAt IS NULL`) when `expiresAt` falls within `abap.workspace.warningDaysBeforeDelete` (default `5` days) of the current UTC time and `abap.workspace.warningEmailEnabled` is `'true'`.

#### Scenario: Customized workspace entering 5-day warning window receives email
- **WHEN** a workspace has `isCustomized = true`, `expiryWarningSentAt = null`, and `NOW() < expiresAt <= NOW() + 5 days`
- **THEN** the nightly job sends an email via `srv/lib/mail-client.js` (`sendNotificationEmail`) containing file count, raw size, exact UTC deletion date, and links to `/me/#abap-sandbox` and `/abap-playground/`, and records `expiryWarningSentAt = NOW()`

#### Scenario: Default unmodified workspace does not receive warning email
- **WHEN** a workspace has `isCustomized = false` and enters the warning window
- **THEN** the nightly job skips sending a warning email

#### Scenario: Already-warned workspace is not emailed again
- **WHEN** a workspace already has a non-null `expiryWarningSentAt`
- **THEN** the nightly job does not send duplicate warning emails

#### Scenario: User activity resets warning state and extends TTL
- **WHEN** a warned user saves, loads (keep-alive), or activates objects in their workspace
- **THEN** `expiresAt` is extended to `NOW() + ttlDays` and `expiryWarningSentAt` is cleared to `null`

### Requirement: Expired workspace deletion with grace-period protection
The nightly cleanup job SHALL purge workspaces with `expiresAt <= NOW()` in bounded batches under a distributed job lock, while guaranteeing customized workspaces are never deleted without first receiving their configured warning window when warnings are enabled.

#### Scenario: Warned or uncustomized expired workspace is deleted
- **WHEN** a workspace has `expiresAt <= NOW()` and either `isCustomized = false`, `warningEmailEnabled = false`, `warningDaysBeforeDelete = 0`, or `expiryWarningSentAt IS NOT NULL`
- **THEN** the nightly job deletes the `AbapPlaygroundWorkspaces` row and records deleted count and freed bytes

#### Scenario: Unwarned customized workspace gets grace period instead of silent deletion
- **WHEN** a workspace has `expiresAt <= NOW()`, `isCustomized = true`, `warningEmailEnabled = true`, `warningDaysBeforeDelete > 0`, and `expiryWarningSentAt IS NULL`
- **THEN** the nightly job sends the warning email, sets `expiryWarningSentAt = NOW()`, and extends `expiresAt = NOW() + warningDaysBeforeDelete` instead of deleting the row immediately
