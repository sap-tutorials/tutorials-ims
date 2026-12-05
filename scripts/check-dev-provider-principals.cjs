'use strict';

const fs = require('node:fs');
const CANARY_ZONE = 'd3112154-a234-460b-bc41-b4b0aa07d037';

function evaluateProviderPrincipals(evidence) {
  const errors = [];
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
    errors.push('evidence');
  } else {
    for (const field of ['complete', 'validatedByXssec']) {
      if (evidence[field] !== true) errors.push(field);
    }
    if (evidence.canaryZoneId !== CANARY_ZONE) errors.push('canaryZoneId');
    for (const field of ['sameSubject', 'sameUserId', 'sameUserName', 'sameUserUuid']) {
      if (evidence[field] !== false) errors.push(field);
    }
    for (const provider of ['local', 'github']) {
      const actor = evidence[provider];
      if (!actor || typeof actor !== 'object' || Array.isArray(actor)) {
        errors.push(provider);
        continue;
      }
      if (actor.origin !== 'sap.custom') errors.push(provider + '.origin');
      for (const field of ['subjectIsEmail', 'userNameIsEmail']) {
        if (actor[field] !== false) errors.push(provider + '.' + field);
      }
      for (const field of ['userUuidPresent', 'userUuidCanonical', 'userNameMatchesUserUuid']) {
        if (actor[field] !== true) errors.push(provider + '.' + field);
      }
    }
  }
  return { ok: errors.length === 0, policy: 'separate-provider-uuid-principals',
    liveVerificationRequired: true, errors };
}

module.exports = { evaluateProviderPrincipals };
if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw new Error('input');
    const result = evaluateProviderPrincipals(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.ok ? 0 : 1;
  } catch {
    console.error('Provider principal evidence could not be read; private details withheld.');
    process.exitCode = 2;
  }
}
