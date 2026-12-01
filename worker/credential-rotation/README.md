# Private credential worker host — blocked DEV bootstrap

This is an installable, separate **routeless** Node.js process, not an executing
rotation host yet. `npm start` intentionally exits with
`SCOPE_AUTHORITY_CONTRACT_UNAVAILABLE` **before** credential discovery, job claims,
key preparation, leases or provider calls. No arbitrary JavaScript host plugin,
allow-all authority callback, automatic lease adoption/release or retirement path
is installed. Packaging native adapters does not make their host composition ready.

## Offline verification / packaging

From repository root:

```powershell
scripts/quiet-run.ps1 node --test worker/credential-rotation/test/host.test.mjs
scripts/quiet-run.ps1 node worker/credential-rotation/src/main.mjs --check-config
```

`node build.mjs` from this directory copies the native module dependency closure
and compiles the database model to `dist/model.csn`. It writes only under this
directory, not root `gen/`. The worker's package is independent of the root app.
The separate descriptor is `mta-credential-worker.yaml`, with the DEV extension at
`deploy/credential-worker-dev.mtaext`. **No deployment is approved by these files.**
The default startup will fail its process health check until the genuine admission
and native execution integration is implemented. Do not deploy this as healthy.

## Concrete private discovery

After owner-approved setup, `node src/main.mjs --preflight` in the built package
validates the three managed service bindings and the routeless DEV process. It
opens **two independent CAP HANA pools** for metadata and nested ownership checks,
tests a bounded lease metadata SELECT, then resolves two OAuth destinations. It
disconnects both pools even on failure. This explicitly requests private
Destination Service credentials/tokens; it is not an offline diagnostic and was
not run during implementation. It does not read provider service-key material.
It constructs the existing native CAP control client with a fresh private
destination token provider and native `fetch`, but does not invoke its actions.

* Exactly one worker-only Destination `lite` instance and one **own** XSUAA
  `application` binding; never the shared public `tutorials-destination` instance.
* One explicit existing HANA HDI binding, with separate metadata/control pools.
  Binding GUID/schema/service pins and authorization are still unapproved. The
  connectivity check is deliberately **not** `verifyControlBinding` authority.
* `credential-worker-control-dev`: OAuth2ClientCredentials, Internet, exact URL
  from the metadata profile; private CAP `/credential-worker/` endpoint.
* `credential-worker-cf-dev`: OAuth2ClientCredentials, Internet, exact CF API URL.
  This token must be issued for the dedicated CF technical identity, not a local
  `cf login`. A destination by itself grants no CF rights.
* SDK 4.9.1 uses `getDestinationFromDestinationService`, `useCache:false`, and a
  selector which returns only a unique name match in `provider.instance`.
  Subscriber, subaccount and environment destinations cannot be selected.
* Never put management credentials, token values, destination secrets or private
  signing keys in profiles, source, logs, command arguments or the public backend.

## XSUAA setup contract (owner/main-session action, not performed)

The worker descriptor accepts **only**
`$XSAPPNAME(application,tutorials).CredentialRotationWorker`. It grants no local
scopes or human roles and does not use `$ACCEPT_GRANTED_AUTHORITIES`.
The backend scope owner must explicitly grant this scope to the worker:

```json
"grant-as-authority-to-apps": [
  "$XSAPPNAME(application,tutorials-credential-worker-dev)"
]
```

This belongs on the existing backend `CredentialRotationWorker` scope; it is NOT
a human role template or a worker-side grant to itself. Confirm the actual
DEV backend xsappname before applying the grant; `tutorials` is the current root
descriptor name, not evidence of live DEV issuer configuration. Never grant the
worker authority to human templates or all apps. The backend must enforce its
existing worker role **and system-user** checks on authenticated job control.

Official syntax verified against [SAP's application security descriptor
documentation](https://github.com/SAP-docs/btp-cloud-platform/blob/master/docs/30-development/application-security-descriptor-configuration-syntax-517895a.md).
CAP connection/pool APIs checked with cds-mcp and [CAP cds.connect reference](https://cap.cloud.sap/docs/node.js/cds-connect).
SDK API/selection contracts verified against installed public 4.9.1 declarations
under `@sap-cloud-sdk/connectivity/dist/scp-cf/destination/`.

## Genuine blockers — not satisfied by profile rows or bindings

1. Owner-approved external authority protocol, issuer/JWKS/audience and signed
   scope acceptance are missing. Authenticated Admin submission is necessary but
   does not establish complete executable scope or exclusive provider rights.
2. All copies of the original key, their owners and their admission/write fences
   must be established. Stable visible pagination is not complete inventory.
   `AI_AUTHOR_AICORE_SERVICE_KEY` in `sap-tutorials/tutorials-ims` is the one known
   alias, **not** an accepted single-consumer scope. No accepted manifest is invented.
3. Dedicated CF issuer identity, management rights and complete-inventory authority
   need independent validation, including org/space/plan/offering/broker pins.
4. HANA service/binding/schema/control GUID pins, manifest/reference identities,
   lease authority/registration/read authorization and quiescence/fencing evidence
   are missing. Metadata GUIDs cannot serve as approval.
5. GitHub writer identity, source pins, proof receiver/run journals and closed
   admission/exclusive-writer fencing are missing. `gh` is **not** shipped in this
   Node buildpack package. A verified binary installation or a real bounded REST
   writer is required; never substitute a success fixture or weaken unknown writes.
6. Consequently the native lease and prepared-coordinator bindings are not
   composed into `startServiceKeyWorker` yet. The remaining integration must use
   the existing native clients/stores, real admission callbacks, and
   `bindExecutionBoundary` for outer signal/admission, with no automatic adoption
   or release. Until all dependencies are real, do not prepare a replacement.
7. Retirement is explicitly **not approved**, even after a future verified cutover.

Known source-only metadata is pinned to `tutorials-aicore` DEV service
`78c0840a-3613-4a19-be4f-5cd52760090e`, old key
`ce3afec1-13ea-4577-a8b8-0469549e3ec7`. `pins` and `scopeAuthority` remain null.
No live provisioning, credentials, mutation or deployment was performed.
