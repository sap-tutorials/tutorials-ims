# QA IoT tutorial retirement, 2026-12-03

The maintainer requested QA cleanup after merging [Tutorials-Contribution#42219](https://github.com/sap-tutorials/Tutorials-Contribution/pull/42219), plus verification that the ten tutorials are inaccessible on developers.sap.com.

## Scope and result

Both QA author-preview containers were cleaned: `tutorial-system/dev/tutorials-hana-qa` and `tutorial-system/prod/tutorials-hana-qa`. These are separate from the public production content database. All ten requested slugs now have `INACTIVE` records in `com.sap.developers.ims.qa.Tutorials` in both containers:

- `iot-cf-consume-measures`
- `iot-cf-create-device-model-api`
- `iot-cf-create-user-tenant`
- `iot-cf-enable-iot-service`
- `iot-cf-install-curl`
- `iot-cf-install-openssl`
- `iot-cf-install-paho-client`
- `iot-cf-send-commands-mqtt`
- `iot-cf-send-data-mqtt`
- `iot-cf-send-data-rest`

Before maintenance, seven slugs still had stored HTML in each QA container; the consume-measures, create-user-tenant, and enable-iot-service slugs had no stored HTML. None of the ten had QA tutorial metadata. QA exposes no orphan-purge endpoint. The full QA rebuild published version 945 in the prod-space QA container and refreshed its versioned navigation, but its mutable `ContentCurrent` navigation still contained seven retired entries and seven references. The dev-space QA container remained at version 5, with the same stale entries in its versioned navigation.

The [maintenance script](./retire-qa-iot-tutorials-20261203.cjs) created ten inactive markers in each container and removed the seven navigation entries and seven references from each stale navigation BLOB. It checks both active versioned and mutable navigation, updates BLOB hashes and sizes, and adjusts the versioned manifest size when needed. The shared serving handler checks status before cached HTML and returns 404 for inactive markers. Other tutorial records, the retired tutorials' HTML and rollback history, and manifest versions/statuses were verified unchanged. Fresh read-only checks verified the committed markers and absence of retired navigation entries/references in both QA containers.

QA `PipelineLog` audit entries, stage `qa-tutorial-retirement`, source PR `Tutorials-Contribution#42219`:

| QA container | Operation | Audit ID |
| --- | --- | --- |
| dev | Ten inactive markers | `4adcbc42-8959-45f9-a4fb-556e7c87867e` |
| dev | Navigation cleanup | `8abfd8fb-7376-4452-b895-e3462e9b282e` |
| prod | Ten inactive markers and mutable navigation cleanup | `4d98da9e-c939-46a0-9ca0-8e21c00fa14a` |

## Validation

- `node --check scripts/retire-qa-iot-tutorials-20261203.cjs` passed.
- Dry-runs identified each exact QA target, the ten slugs, and the stale navigation entries/references without writes.
- `--apply` committed the markers/navigation cleanup and passed the preservation assertions in both QA containers.
- Fresh `--verify` runs checked all ten inactive markers and zero retired navigation entries/references in both containers.
- All 30 public requests (each slug with `.html`, no suffix, and trailing `/`) ended with HTTP 404 and the SAP Developer Center not-found page. Legacy `.html` URLs redirected to the clean URL before the 404.
- The full [QA rebuild](https://github.com/sap-tutorials/tutorials-ims/actions/runs/47168861927) succeeded and published version 945; the subsequent maintenance handled the stale mutable navigation left after that rebuild.

Authenticated QA HTTP verification was unavailable with the existing service-broker credential: it has `InternalWrite` and `Everyone`, but lacks `Tutorial.Author`. The QA database verification succeeded; authorization configuration was not changed.

## Rechecking

The script is dry-run by default. `--verify` asserts all ten inactive markers and clean navigation. `--apply` is an idempotent, explicitly scoped maintenance operation and requires authorization for a live QA write. `--qa-space=dev` (default) or `--qa-space=prod` selects the exact QA app binding in `tutorial-system`; the script does not change the shared CF target. It rejects other orgs and does not accept arbitrary slugs, service names, or public production database targets.

```powershell
./scripts/quiet-run.ps1 node scripts/retire-qa-iot-tutorials-20261203.cjs --qa-space=dev --verify
./scripts/quiet-run.ps1 node scripts/retire-qa-iot-tutorials-20261203.cjs --qa-space=prod --verify
```
