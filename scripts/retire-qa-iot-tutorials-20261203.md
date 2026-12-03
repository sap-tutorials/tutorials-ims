# QA IoT tutorial retirement, 2026-12-03

The maintainer requested QA cleanup after merging [Tutorials-Contribution#42219](https://github.com/sap-tutorials/Tutorials-Contribution/pull/42219), plus verification that the ten tutorials are inaccessible on developers.sap.com.

## Scope and result

The maintenance target was `tutorial-system/dev/tutorials-hana-qa`, the QA author-preview container. All ten requested slugs now have `INACTIVE` records in `com.sap.developers.ims.qa.Tutorials`:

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

Before maintenance, seven slugs still had HTML in active manifest version 5; the consume-measures, create-user-tenant, and enable-iot-service slugs had no stored HTML. None of the ten had QA tutorial metadata. A full rebuild alone would retain those seven BLOBs through version carry-forward. QA exposes no orphan-purge endpoint.

The [maintenance script](./retire-qa-iot-tutorials-20261203.cjs) created ten inactive markers in one transaction. The shared serving handler checks status before cached HTML and returns 404 for these markers. Existing HTML and rollback history are retained. The script verified that other tutorial records, content hashes, content history, and manifests were unchanged, then verified the committed marker records through a new database read.

QA audit entry: `PipelineLog.ID = 4adcbc42-8959-45f9-a4fb-556e7c87867e`, stage `qa-tutorial-retirement`, source PR `Tutorials-Contribution#42219`.

## Validation

- `node --check scripts/retire-qa-iot-tutorials-20261203.cjs` passed.
- The default dry-run identified exactly the requested QA target and ten slugs without writes.
- `--apply` committed ten markers and passed the preservation assertions.
- All 30 public requests (each slug with `.html`, no suffix, and trailing `/`) ended with HTTP 404 and the SAP Developer Center not-found page. Legacy `.html` URLs redirected to the clean URL before the 404.
- A fresh full [QA rebuild](https://github.com/sap-tutorials/tutorials-ims/actions/runs/47168861927) was dispatched to refresh QA navigation; its final result is recorded below when available.

Authenticated QA HTTP verification was unavailable with the existing service-broker credential: it has `InternalWrite` and `Everyone`, but lacks `Tutorial.Author`. The QA database verification succeeded; authorization configuration was not changed.

## Rechecking

The script is dry-run by default. `--verify` reads and asserts all ten inactive markers. `--apply` is an idempotent, explicitly scoped maintenance operation and requires authorization for a live QA write. It refuses a different CF org/space and always uses the existing `tutorials-hana-qa` binding. It does not accept arbitrary slugs or a production target.

```powershell
./scripts/quiet-run.ps1 node scripts/retire-qa-iot-tutorials-20261203.cjs --verify
```
