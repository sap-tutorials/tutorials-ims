# BTP Destinations — SCI and NGDS

The platform talks to two SAP-internal systems through BTP Destinations: **SCI** (SAP Cloud Identity, for user-profile lookups during migration / Java IMS parity) and **NGDS** (Next-Generation Data Service, for tutorial-completion analytics events). Each system has separate destinations for the **dev/QA** and **prod** subaccounts.

This runbook documents the destination names, what they're used for, and — most importantly — where to retrieve the user passwords when a destination has to be (re)created or its credentials rotated.

## At a glance

| System | Subaccount scope | BTP Destination name | Used by |
|---|---|---|---|
| SCI  | dev / qa | `IMS_DEV_QA_SCI`  | Java IMS profile enrichment; CAP cutover scripts (`migrate-user-progress.js`) |
| SCI  | prod     | `IMS_PROD_SCI`    | Java IMS profile enrichment; CAP cutover scripts (`migrate-user-progress.js`) |
| NGDS | dev / qa | `ngds-destination` (when configured for that environment) | Explicit OAuth client in `srv/lib/ngds-client.js`; automatic sends are PROD-only |
| NGDS | prod     | `ngds-destination` | Explicit OAuth client → `POST /ngds/developers/ims` |

The NGDS client directly selects the destination named `ngds-destination`; it does not resolve an alias to `IMS_PROD_NGDS` or `IMS_DEV_QA_NGDS`, or use the CAP remote-service credentials in [package.json](../../../package.json). Those IMS names identify the PassVault records below. A differently named QA destination is not selected automatically.

Keep NGDS configured as `OAuth2ClientCredentials`, with `clientId`, `clientSecret`, and `tokenServiceURL`. The client reads configuration through the public Cloud SDK `getAllDestinationsFromDestinationService({ useCache: true })` API, which does not acquire target-system tokens. It selects instance configuration before subaccount configuration; a matching `destinations` environment override takes precedence. It then makes one OAuth `client_credentials` token request with Basic client authentication and sends the payload with the returned Bearer token. Legacy BasicAuthentication destinations remain supported.

Using the ordinary `getDestination()` API here would also trigger BTP's automatic OAuth token request. That request can fail while the client's explicit request succeeds, producing mixed token outcomes even with the same credential.

See also: [External Integrations](../reference/external-integrations.md) for the full integration map and [Authentication](../architecture/authentication.md#user-resolution-cap-nodejs) for why CAP no longer calls SCI on every request (only during migration cutover).

## Where to get the user passwords (PassVault)

Passwords for the technical users behind these destinations are stored in SAP's internal **PassVault** (`cmp.wdf.sap.corp/passvault`). Use the entry that matches the destination you're editing — do **not** copy a password between dev/QA and prod, even if they look interchangeable in the cockpit.

| Credential record | PassVault entry  | Link |
|---|---|---|
| `IMS_DEV_QA_SCI`  | `IMS_DEV_QA_SCI` | <https://cmp.wdf.sap.corp/passvault/#/pwd/0000633975> |
| `IMS_PROD_SCI`    | `IMS_PROD_SCI`   | <https://cmp.wdf.sap.corp/passvault/#/pwd/0000633988> |
| `IMS_DEV_QA_NGDS` | `IMS_DEV_QA_NGDS`| <https://cmp.wdf.sap.corp/passvault/#/pwd/0000633995> |
| `IMS_PROD_NGDS`   | `IMS_PROD_NGDS`  | <https://cmp.wdf.sap.corp/passvault/#/pwd/0000633977> |

The PassVault record IDs (`0000633975` etc.) are stable across rotations — the URL points at the **record**, not at a specific password version. After a rotation, the same URL surfaces the new value; bookmark these, not the secret itself.

Access to PassVault requires being on the SAP corporate network (or VPN) and membership in the IMS team's PassVault group. If you get a 403, ping the team lead for group membership; the records themselves don't need to be re-created.

## When to touch a destination

You normally only edit these destinations in three situations:

1. **Initial setup of a new subaccount** (e.g. a fresh dev landscape, or the prod cutover) — create the required SCI and NGDS destinations using the matching environment's PassVault credentials.
2. **Password rotation by the SCI / NGDS owner** — PassVault is updated by the upstream team; copy the new value into the destination's `Password` field for SCI or `clientSecret` field for NGDS and Save. NGDS configuration is cached by the SDK for five minutes per process, and each process separately caches its Bearer token until 60 seconds before expiry (one-hour default). Allow for these caches during rotation; a lookup is not guaranteed to return freshly saved credentials immediately.
3. **Subaccount export / import** — the BTP cockpit's "Export" / "Import" buttons on the Destinations page **redact the password field** in the exported JSON (written as `<removed>`). When importing, you MUST paste the real password from PassVault back into each destination before the connection works. See the matching gotcha in [docs/developers/reference/external-integrations.md](../reference/external-integrations.md) and `feedback_btp_destination_export_redacts_password.md` in the project memory.

## Steps — editing a destination

1. Open the BTP cockpit for the target subaccount → **Connectivity** → **Destinations**.
2. Select the destination used by the target client (`ngds-destination` for NGDS, or the environment-specific SCI destination).
3. Open the matching PassVault entry from the table above. Copy the password.
4. Paste into **Password** for SCI or **clientSecret** for an OAuth NGDS destination. Preserve URL, identity, token URL, and Proxy Type. Keep NGDS's Authentication as **OAuth2ClientCredentials**.
5. Click **Save**.
6. For NGDS, validate a token-only request using the client's OAuth flow; a cockpit connection check uses a different acquisition path and does not prove this client can authenticate. An HTTP 401 or 405 from a connection check alone is not proof that the credential works.

## Verifying end-to-end

- **NGDS** — start with a token-only probe and inspect `ngds.failed_messages.pending` metrics and NGDS's token logs. An authorized admin retry from `/admin-ui/#ngds-failed-messages` sends a real completion event; successful replay removes its row from `NGDSFailedMessages`, while failure retains retry/error information.
- **SCI** — run `node scripts/migrate-user-progress.js --probe-sci` (cutover-window only) against the target IMS REST endpoint. A 200 with a populated profile confirms SCI resolution is working through the destination.

## Cross-links

- [External Integrations](../reference/external-integrations.md) — NGDS / SCI roles in the broader integration map
- [Migration from IMS](migration-from-ims.md) — when the SCI destinations are still on the critical path
- [Authentication](../architecture/authentication.md) — why CAP doesn't call SCI per request
- [Secrets tracking](secrets-tracking.md) — for adding these passwords to the `Secrets` HANA entity so they surface in the admin notifications popover before they expire
