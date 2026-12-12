# Production Readiness — Missing Services & Entitlements

This document lists BTP services currently marked `optional: true` in `mta.yaml` that need to be provisioned for production.

---

## Services Marked Optional in DEV

These services are skipped during MTA deployment if the service instance doesn't exist. They are required for full production functionality.

| # | MTA Resource Name | BTP Service | Plan | Purpose |
|---|-------------------|-------------|------|---------|
| 1 | `tutorials-mail` | User-Provided Service | n/a | Outbound email notifications — contributor stale-content alerts, prize fulfillment, account merge confirmations. Provides SMTP credentials (`mail_host`, `mail_port`, `mail_user`, `mail_password`) consumed by `srv/lib/mail-client.js` via `@sap/xsenv`. |
| 2 | `tutorials-audit-log` | Audit Log Service (`auditlog`) | `standard` (the only plan the broker offers in this landscape; `mta.yaml` documents that an earlier `premium` value does not exist) | Compliance logging for `@PersonalData`-annotated entities (Users, UserMetaData, TaskRecords). Captures data access and modification events. |
| 3 | `tutorials-cloud-logging` | SAP Cloud Logging (`cloud-logging`) | `standard` | OpenTelemetry trace/metric export via gRPC. Powers observability dashboards and distributed tracing in production. |
| 4 | `tutorials-aicore` | SAP AI Core (`aicore`) | `extended` | Joule chat, grading, classifiers, embeddings (see [Joule](../architecture/joule.md)). |
| 5 | `tutorials-malware-scanner` | SAP BTP Malware Scanning (`malware-scanner`) | `clamav` | Synchronous ClamAV scan of learner file uploads to `POST /api/codecheck` before AI grading (#3367; fail-closed). |
| 6 | `tutorials-information`, `tutorials-retention` | Data Privacy Integration (`data-privacy-integration-service`) | `data-privacy-internal` | BTP Personal Data Manager (`/dpp/information`) and Data Retention Manager (`/dpp/retention`) (#977). See [NextGen retention provisioning](data-privacy-retention-provisioning.md). |

---

## Entitlements Required in Production Subaccount

Navigate to **BTP Cockpit → Subaccount → Entitlements → Configure Entitlements → Add Service Plans**:

| Service           | Plan to Add | Quota |
|-------------------|-------------|-------|
| Audit Log Service | standard    | 1     |
| SAP Cloud Logging | standard    | 1     |
| SAP AI Core | extended | 1 |
| SAP BTP Malware Scanning | clamav | 1 |
| Data Privacy Integration Service | data-privacy-internal | 2 |

> **Note:** The audit log `oauth2` plan is additionally needed if you want the Audit Log Viewer UI application — that's a separate entitlement.

---

## Service Instance Creation

After entitlements are assigned:

```bash
# Target the production space
cf target -o <org> -s production

# 1. Mail (User-Provided Service — no marketplace entitlement needed)
cf cups tutorials-mail -p '{"mail_host":"smtp.example.com","mail_port":587,"mail_user":"user@example.com","mail_password":"<password>"}'

# 2. Audit Log
cf create-service auditlog standard tutorials-audit-log

# 3. Cloud Logging (with OTLP ingest enabled)
cf create-service cloud-logging standard tutorials-cloud-logging -c '{"ingest_otlp":{"enabled":true}}'
```

---

## MTA Configuration for Production

For production deployments, consider removing `optional: true` so a missing service fails the deploy loudly rather than silently degrading:

**Option A:** Edit `mta.yaml` directly (removes optional for all environments):
```yaml
- name: tutorials-audit-log
  type: org.cloudfoundry.managed-service
  # optional: true  ← remove this line
  parameters:
    service: auditlog
    service-plan: standard
```

**Option B (recommended):** Use an MTA extension file (`deploy/prod.mtaext`):
```yaml
_schema-version: 3.3.0
ID: tutorials-ims-prod
extends: tutorials-ims

resources:
  - name: tutorials-mail
    optional: false
  - name: tutorials-audit-log
    optional: false
  - name: tutorials-cloud-logging
    optional: false
```

Then deploy with:
```bash
cf deploy mta_archives/*.mtar -e deploy/prod.mtaext
```

---

## Post-Provisioning Verification

```bash
# Verify all services exist and are bound
cf services | grep tutorials

# Check srv app has all bindings
cf env tutorials-srv | grep -E "mail|audit|cloud-logging"

# Verify audit logging works (should see entries after any user data access)
cf service tutorials-audit-log  # check status is "create succeeded"

# Verify cloud logging endpoint
cf service-key tutorials-cloud-logging tutorials-cloud-logging-key
# → Should show dashboards-endpoint URL
```

---

## Additional Production Considerations

### Already Provisioned (Non-Optional)

These services are **not** optional and exist in production:

| MTA Resource Name | Service | Plan |
|-------------------|---------|------|
| `tutorials-hana` | SAP HANA Cloud (`hana`) | `hdi-shared` |
| `tutorials-hana-qa` | SAP HANA Cloud (`hana`) | `hdi-shared` |
| `tutorials-xsuaa` | SAP Authorization & Trust Mgmt (`xsuaa`) | `application` |
| `tutorials-identity` | SAP Cloud Identity Services (`identity`) | `application` |
| `tutorials-destination` | SAP Destination Service (`destination`) | `lite` |
| `tutorials-credstore` | SAP Credential Store (`credstore`) | `standard` |
| `tutorials-redis-websocket` | SAP Redis Cache (`redis-cache`) | `standard` |

### Secrets & Environment Configuration for Production

Deploy-time secrets (`CONTENT_API_KEY`, `REBUILD_API_KEY`, `GITHUB_DISPATCH_TOKEN`, `YOUTUBE_API_KEY`, `PROVENANCE_SIGNING_KEY`, SMTP credentials) live in the **BTP Credential Store** (`tutorials-credstore`) and are managed via `/admin-ui/#secrets` — do not set them via `cf set-env`.

Ensure `EXPOSE_CAP_UI` is **not** set in production (keeps `/_dev` and Swagger UI blocked):

```bash
# Verify EXPOSE_CAP_UI is false/unset on production:
cf env tutorials-srv | grep EXPOSE_CAP_UI
```

### XSUAA Configuration

Ensure `xs-security.json` scopes and role collections are created in the production subaccount. The MTA deployer handles this automatically, but verify:

```bash
cf service-key tutorials-xsuaa tutorials-xsuaa-key | grep -A2 "xsappname"
```
