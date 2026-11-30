# Legacy SAP Community badge redirects

This standalone SAP Application Router preserves the old SAP Community Activity
Badges hostname and redirects supported URLs to `https://developers.sap.com`.
It has no CAP backend, service bindings, credentials, or upstream HTTP calls.

Build it with [`mta-activity-badges-redirect.yaml`](../mta-activity-badges-redirect.yaml).
Follow the [deployment runbook](../docs/developers/operations/activity-badges-redirect.md)
for preview, cutover, rollback, route mappings, and retirement limits.

From the repository root:

```bash
npm ci --prefix approuter-activity-badges
node --test approuter-activity-badges/test/redirects.test.cjs approuter-activity-badges/test/server.test.cjs
npm start --prefix approuter-activity-badges
```

Local defaults are port 5000, `REDIRECT_ORIGIN=https://developers.sap.com`, and
`REDIRECT_STATUS=302`. `/healthz` returns `200` without redirecting. Tests boot a
real unbound SAP Application Router on an ephemeral port and inspect redirects
without contacting the destination. Only this module needs dependencies; root
setup, CAP bundles, Hugo builds, and HANA bindings are not prerequisites.
