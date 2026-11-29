#!/usr/bin/env node
// Runs only in the dedicated, read-only GitHub Actions verifier. No CF credentials.
import { createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RotationError, validateCredentials, probeCredentials } from './credential-rotation.mjs';

export const CI_REPO = 'sap-tutorials/tutorials-ims';
export const CI_SECRET = 'AI_AUTHOR_AICORE_SERVICE_KEY';
export const PROOF_WORKFLOW = '.github/workflows/credential-rotation-verify.yml';
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const HEX_PATTERN = /^[0-9a-f]{64}$/;

export function credentialFingerprint(credentials, challenge) {
  if (!HEX_PATTERN.test(challenge)) throw new RotationError('INVALID_CHALLENGE', 'Invalid verification challenge.');
  const c = validateCredentials(credentials);
  // Challenge-bound comparison of authentication identity, not an exported credential bundle.
  return createHmac('sha256', Buffer.from(challenge, 'hex'))
    .update(JSON.stringify([c.clientid, c.clientsecret, c.url, c.api])).digest('hex');
}

export async function generateCiProof(env, { probe = probeCredentials, mask = () => {} } = {}) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REPOSITORY !== CI_REPO || env.GITHUB_REF !== 'refs/heads/main'
    || !UUID_PATTERN.test(env.ROTATION_REQUEST_ID) || !HEX_PATTERN.test(env.ROTATION_CHALLENGE)
    || !/^[0-9a-f]{40}$/.test(env.GITHUB_SHA) || !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID)
    || env.GITHUB_RUN_ATTEMPT !== '1') {
    throw new RotationError('UNTRUSTED_CI_CONTEXT', 'Verification requires the approved main-branch workflow and first run attempt.');
  }
  const raw = env.AICORE_CREDENTIALS_JSON;
  if (typeof raw !== 'string' || !raw) throw new RotationError('CI_SECRET_MISSING', 'AI Core CI secret is missing.');
  mask(raw);
  let credentials;
  try { credentials = JSON.parse(raw); }
  catch { throw new RotationError('CI_SECRET_INVALID', 'AI Core CI secret is not valid JSON; contents withheld.'); }
  if (typeof credentials?.clientsecret === 'string') mask(credentials.clientsecret);
  const fingerprint = credentialFingerprint(credentials, env.ROTATION_CHALLENGE);
  let result;
  let failureCode = null;
  try {
    result = await probe(validateCredentials(credentials));
    if (!result.authenticated) failureCode = 'INVALID_CLIENT';
  } catch (error) {
    if (!(error instanceof RotationError)) throw error;
    failureCode = error.code;
    result = { authenticated: false, tokenStatus: null, apiStatus: null };
  }
  return {
    version: 1, repository: CI_REPO, requestId: env.ROTATION_REQUEST_ID,
    challenge: env.ROTATION_CHALLENGE, runId: env.GITHUB_RUN_ID, sha: env.GITHUB_SHA,
    fingerprint, authenticated: result.authenticated,
    tokenStatus: result.tokenStatus ?? null, apiStatus: result.apiStatus ?? null, failureCode,
  };
}

export async function main() {
  const mask = value => console.log(`::add-mask::${value.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  const proof = await generateCiProof(process.env, { mask });
  mkdirSync('.credential-rotation', { recursive: true, mode: 0o700 });
  writeFileSync('.credential-rotation/proof.json', `${JSON.stringify(proof)}\n`, { flag: 'wx', mode: 0o600 });
  console.log(proof.authenticated
    ? 'Fresh CI authentication and read-only AI Core access verified. No model call or publish performed.'
    : 'CI credential identity recorded, but authentication/read-only access failed. Rotation must not treat this as a successful authentication proof.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof RotationError ? `${error.code}: ${error.message}` : 'CI verification failed; raw details withheld.');
    process.exitCode = 1;
  });
}
