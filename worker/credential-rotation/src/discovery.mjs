import { privateBindings } from './bindings.mjs';
import { privateOAuthDestination } from './destinations.mjs';
import { fileURLToPath } from 'node:url';
import { createPrivateControlClient } from './control.mjs';

// Explicitly invoked connectivity preflight only. It never claims/registers jobs,
// lists provider keys, reads key material, acquires/releases leases or writes data.
export async function discoverPrivateResources(profile) {
  const bindings = privateBindings(profile);
  const { default: cds } = await import('@sap/cds');
  const model = fileURLToPath(new URL('../model.csn', import.meta.url));
  const pools = [];
  try {
    // Separate instances/pools even when both use the same pinned HDI binding.
    // Nested ownership checks must not borrow a transaction's sole connection.
    for (let i = 0; i < 2; i++) pools.push(await cds.connect.to({ kind: 'hana', model,
      credentials: bindings.hana.credentials,
      pool: { min: 0, max: 2, acquireTimeoutMillis: 5000 } }));
    for (const db of pools) {
      await db.run(cds.ql.SELECT.from('com.sap.developers.ims.CredentialRotationResourceLeases')
        .columns('resourceId').limit(1));
    }
    await privateOAuthDestination(profile.destinations.control, profile.controlUrl);
    await privateOAuthDestination(profile.destinations.cf, profile.cfApi);
    await createPrivateControlClient(profile); // Construct only: never claim or register.
    // Connectivity is not scope acceptance, issuer rights or inventory completeness.
    return { privateConnectivityVerified: true, scopeAccepted: false, executionReady: false };
  } finally { await Promise.allSettled(pools.map(db => db.disconnect())); }
}
