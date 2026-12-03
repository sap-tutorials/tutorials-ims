'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateProviderPrincipals } = require('../check-dev-provider-principals.cjs');

function proof() {
  const actor = { origin: 'sap.custom', subjectIsEmail: false, userNameIsEmail: false,
    userUuidPresent: true, userUuidCanonical: true, userNameMatchesUserUuid: true };
  return { complete: true, validatedByXssec: true, canaryZoneId: 'd3112154-a234-460b-bc41-b4b0aa07d037',
    sameSubject: false, sameUserId: false, sameUserName: false, sameUserUuid: false,
    local: { ...actor }, github: { ...actor } };
}

test('distinct validated UUID principals pass while retaining live-verification requirements', () => {
  const result = evaluateProviderPrincipals(proof());
  assert.equal(result.ok, true);
  assert.equal(result.liveVerificationRequired, true);
});

test('same-subject, user, name or global UUID reuse fails', () => {
  for (const field of ['sameSubject', 'sameUserId', 'sameUserName', 'sameUserUuid']) {
    for (const value of [true, null, undefined]) {
      const data = proof(); data[field] = value;
      assert.equal(evaluateProviderPrincipals(data).ok, false);
    }
  }
});

test('both actors require canonical global UUIDs and UUID user names rather than email', () => {
  for (const provider of ['local', 'github']) {
    for (const field of ['userUuidPresent', 'userUuidCanonical', 'userNameMatchesUserUuid']) {
      const data = proof(); data[provider][field] = false;
      assert.equal(evaluateProviderPrincipals(data).ok, false);
    }
    for (const field of ['subjectIsEmail', 'userNameIsEmail']) {
      const data = proof(); data[provider][field] = true;
      assert.equal(evaluateProviderPrincipals(data).ok, false);
    }
  }
});

test('incomplete, unsigned, wrong-zone or wrong-origin evidence cannot pass', () => {
  for (const field of ['complete', 'validatedByXssec']) {
    const data = proof(); data[field] = false;
    assert.equal(evaluateProviderPrincipals(data).ok, false);
  }
  const wrongZone = proof(); wrongZone.canaryZoneId = 'other-zone';
  assert.equal(evaluateProviderPrincipals(wrongZone).ok, false);
  for (const provider of ['local', 'github']) {
    const data = proof(); data[provider].origin = 'sap.default';
    assert.equal(evaluateProviderPrincipals(data).ok, false);
  }
});

test('malformed evidence is rejected without echoing arbitrary private values', () => {
  for (const data of [null, [], 'private-fixture-value', {}, { local: 'private-fixture-value' }]) {
    const result = evaluateProviderPrincipals(data);
    assert.equal(result.ok, false);
    assert.equal(JSON.stringify(result).includes('private-fixture-value'), false);
  }
});
