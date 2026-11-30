# Credential inventory and rotation policy

This is the monitoring companion to [Repeatable credential rotation](credential-rotation.md).
**Inventory and policy checks do not rotate, expire, or revoke a credential.** They
identify evidence gaps and due work for an authorized operator.

## Capabilities and boundaries

| Capability | Current behavior |
|---|---|
| CF inventory | Read-only service-key/app-binding metadata for project/shared services in visible selected spaces. |
| GitHub inventory | Repository-secret names/update dates; no secret values. Org/environment secrets are outside this source. |
| Runtime inventory | 30 known aliases with storage/consumer/guide metadata; not a live Credential Store dump. |
| Daily server check | Existing 04:11 UTC job checks registered `Secrets` rows for age, expiry, history and applicable presence. |
| Admin notifications | Same policy as the job, with reason-aware text and external-store value presence shown as Unknown. |
| Real automated rotation | New real apply/resume/retire paths are gated pending coordinated propagation and acceptance; isolated canaries and existing-run rollback remain available. |
| Other provider rotation | Inventory plan/continuity guidance only. `rotationPlan.adapter` is a classification, **not** a supported CLI consumer flag. |

The new server/Admin behavior requires deployment after review/merge. There is no
database migration for age tracking: `Secrets.lastRotatedAt`, `expiresAt`, and ownership
fields already exist. Admin-shell changes require a **full DEV deploy**, not a backend-only
deploy, so the new formatter ships with the backend. No deployment is performed by this guide.

The November 29 DEV monitoring deployment and manual notification/Unknown-presence
checks passed. The subsequent [coordinated-rotation safeguards](coordinated-credential-rotation.md)
are a separate implementation increment, not yet deployed; monitoring success does
not enable operational rotation.

## Run a read-only inventory

Prerequisites: Node.js 22+, installed project dependencies, authenticated CF/GitHub
CLIs, CF metadata access, and repository secret-metadata permission. The API/org must
be the approved `tutorial-system` target; the tool never retargets CF. It accepts the
current selected space but addresses the requested spaces by GUID, using GET-only
metadata endpoints. It never calls binding details, service credentials, parameters,
or app environment endpoints. Keep HTTP/process tracing disabled.

```text
npm run credentials:inventory -- --help
npm run credentials:inventory -- --env dev
npm run credentials:inventory -- --env prod --check
npm run credentials:inventory -- --env all --output .credential-rotation/inventory-NEW_TIMESTAMP.json --check
```

`dev`, `qa`, `prod` select a visible CF space; `all` selects all visible spaces in the
approved org. QA can also be a channel deployed inside DEV/PROD. An empty QA space is
not evidence that QA-channel consumers do not exist: those app bindings appear under
their hosting space. Project-prefix services and services bound to `tutorials-*` apps
are included; shared outside-project consumers are explicitly surfaced.

`relatedServiceApps` gives service-level context, **not named-key consumers**: each
app binding normally has separate credentials. `knownConsumers` for an app binding
names its own app; a named key's external consumers remain unknown unless separately
mapped (the AI CI adapter provides known workflow paths, not proof of no other users).
Do not use the list of service-bound apps as a service-key consumer inventory.

Use a new output filename on every run. Reports are metadata-only, ignored when placed
under `.credential-rotation/`, and created without overwriting an existing file. For
repeatable PowerShell usage:

```powershell
$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
npm run credentials:inventory -- --env all --output ".credential-rotation/inventory-$stamp.json" --check
```

When using the quiet-run PowerShell wrapper, quote the npm separator so PowerShell
does not consume it:

```powershell
& ./scripts/quiet-run.ps1 npm run credentials:inventory '--' --env all --check
```

## Interpret results and exit codes

- **0:** the requested metadata operation/check passed. This is **not** an attestation
  that every project credential is inventoried or that every credential still authenticates.
- **2 with `--check`:** age/expiry/history findings in the selected CF/repository records.
  Expected during initial adoption; no credential is changed.
- **1:** authentication, API, pagination, output, or validation failure. No partial report
  should be treated as complete coverage.

`unknownHistory` is deliberately distinct from proven `overdue`. Key-object creation
and secret-store update timestamps do not prove credential issuance, last rotation, or
revocation. No verified history means review—not an invented compliant date. Provider
certificate/password expiry is unknown unless separately recorded; an age check is
not a live credential-health check. Inaccessible subaccounts/spaces, org/environment
GitHub secrets, local/external copies, and live runtime values are explicit coverage gaps.

The AI CI repository secret can be linked to exactly one active CF rotation annotation
only when its store-update timestamp is not newer than that recorded verification.
A newer store update invalidates the linkage. The annotation is operator evidence,
not a fresh provider probe. Use the guarded rotation verifier for actual authentication.

Reports include the remaining consumer/owner work and provider-specific continuity
notes. Never delete an old key based only on age, name, or an inventory row.

## Daily policy checks and approval

After deployment, both the daily job and `/admin/secretWarnings()` use:

- Provider expiry at or before today: critical; upcoming expiry keeps the existing
  7-day warning/14-day information thresholds.
- Recorded rotation age **21 days**: warning to begin the approved procedure.
- Recorded rotation age **30 days**: critical, matching the maximum-age policy.
- Missing/invalid/future rotation history: warning, even with `expiresAt = null`.
- Missing/unavailable required Credential Store value: critical, taking precedence.
- Confirmed configuration identifiers (App/client IDs, SMTP configuration, known
  endpoint/model identifiers): exempt from age rotation, not from applicable presence checks.

Only one highest-severity warning is shown per row; expiry and age cannot duplicate
the same credential in the popover. Missing history is not rendered as “Expires in null days.”
Warnings also feed existing `SecretExpiringSoon` alerting and PipelineLog summaries.
Alert delivery retains the existing feature/DB configuration gates.

`AI_AUTHOR_AICORE_SERVICE_KEY` is external CI storage: the server never probes or marks
it missing in Credential Store, and `hasValue` remains Unknown. Its Credential Store
set/rotate/clear/reveal actions return **409** and direct the operator to the CLI. Generic
metadata edits (owner/date/guide) remain available to Admin users.

The server checks **registered metadata**, not all CF/GitHub resources. CLI inventory
does not automatically import those resources into HANA. `lastRotatedAt` must be recorded
after the approved rotation procedure. Direct credential mutation is blocked by the
coordinated-rotation safeguard increment; permitted configuration writes do not stamp
a rotation. The legacy store-write timestamp alone never proved provider-side revocation
or that every consumer was updated.

## Registry, optional features, and recording history

`scripts/lib/credential-registry.cjs` is the public metadata source for 30 known aliases.
Never put a value, password, token, or private key there. The original 15 entries remain
default tracked; 15 newly discovered aliases are opt-in so inactive features do not
automatically produce missing-value alarms. Confirm activation/ownership before registration.

Use `/admin-ui/#secrets` to add/edit metadata, including `rotationOwner`, guide URL,
`lastRotatedAt`, and real provider expiry. A timestamp must describe a real, verified
procedure, not merely a date chosen to clear an alert. Complete consumer mapping and
retain the tool's secret-free checkpoints/proof references as evidence.

The seed script supports explicit `--keys` for scoped inserts and metadata sync. It
never changes existing `lastRotatedAt`, `expiresAt`, or values. **It is not an inventory
import or a rotation command.** Verify the DB binding before any `--commit`; a CF CLI
target does not override a stored hybrid DB binding. This project previously had a
local hybrid profile pointing to PROD, so never assume a workstation metadata write is DEV.
See [Secrets tracking](secrets-tracking.md) for registration and binding safeguards.

## Provider rollout and recurring monitoring

Before enabling any additional rotation adapter, obtain its owner and complete consumer
mapping, verify independent credentials and provider revocation semantics, and rehearse
fresh access/rollback in DEV. Priority: XSUAA/IAS, HANA, Credential Store access, content
publishing, then remaining integrations. Runtime binding changes need verified blue-green
continuity; PSEs, connection pools, state encryption, and JWKS caches need their own plans.

The daily CAP metadata check already exists; this change adds age/history policy to it.
Unattended CF/GitHub inventory scheduling additionally needs an approved **read-only**
automation identity on a controlled runner. This change does not provision an identity,
restore retired human `CF_*` secrets, or schedule privileged automatic rotation. Keep
real mutations operator-approved. A future Admin UI trigger should dispatch an approved
allowlisted job, never put broad CF management credentials into the public application.

## Initial read-only baseline — November 29, 2026

The visible inventory contained **124 CF service-key/app-binding records** (DEV 70,
PROD 54, QA 0), **15 repository secrets**, and the **30-alias runtime catalog**. It found
**129 unknown histories** and **127 unassigned secret owners**. Zero *proven* overdue
records is not compliance: most dates are unknown. The completed AI CI rotation was
recognized with its recorded November 29 verification and December 29 deadline.

Shared service consumers include `tutorials-hana`, `tutorials-aicore`,
`tutorials-credstore`, `tutorials-xsuaa`, `devtoberfest-planner-db`, and `xsuaa-imsprod`.
Coordinate all affected teams before any binding/credential changes.

## Scoped verification

```text
npx vitest run --project unit test/unit/credential-policy.test.js test/unit/credential-inventory.test.js test/unit/jobs/secret-expiry-check.test.js test/unit/alert-builders.test.js test/unit/admin-secret-value-handlers.test.js
npx vitest run --project e2e test/e2e/admin-credential-warnings.test.js
```

The browser regression uses synthetic read-only warnings and requires a deployed
updated admin shell plus smoke authentication; it self-skips without that setup.
Fresh worktrees may need `npm run prebuild:shared-bundle` before AdminService integration tests.

The combined scoped regression run on November 29 passed **186 tests**, with one
platform-specific symlink test skipped. The browser regression was not executed locally
because deployed smoke authentication was unavailable. No new credential rotation or
application deployment was performed while building/testing this inventory/policy change.
`cds lint srv/admin-service.cds` was attempted but could not run because ESLint is not
installed in this checkout; this is a verification limitation, not a suppressed lint result.
