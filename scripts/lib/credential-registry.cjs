'use strict';
// Public metadata only. Never add a value, password, token, or private key here.
const GUIDE = 'https://github.com/sap-tutorials/tutorials-ims/blob/main/docs/developers/operations/credential-rotation.md';
function record(key, kind, description, consumers, { defaultTracked = true, location = 'credstore', secret = true, docs = GUIDE } = {}) {
  return { key, kind, description, consumers, location, secret, defaultTracked,
    rotationOwner: defaultTracked ? 'thomas.jung@sap.com' : '', rotationDocsUrl: docs, expiresAt: null };
}
const CREDENTIAL_REGISTRY = [
  record('GITHUB_DISPATCH_TOKEN', 'github-pat', 'GitHub workflow-dispatch PAT; runtime resolves Credential Store first.', ['srv/lib/rebuild-trigger.js']),
  record('CONTENT_API_KEY', 'content-api-key', 'Content publish/rollback bearer credential; DEV/PROD CI routing, approuter healing and local copies require coordinated mapping.', [
    'packages/content/content-store.js', 'approuter/lib/img-cdn-heal.js',
    '.github/workflows/rebuild-content.yml', '.github/workflows/rebuild-content-qa.yml', '.github/workflows/deploy.yml',
    'scripts/publish-content.ts', 'scripts/backfill-images.ts', 'scripts/backfill-attachments.ts',
  ], { location: 'credstore+github+local' }),
  record('SUBMISSION_SALT_SECRET', 'salt', 'IP-hash salt for feedback rate limits; rotation changes in-memory buckets.', ['srv/lib/feedback-salt.js']),
  record('SMTP_PASS', 'smtp-credential', 'Outbound contributor-notification SMTP password.', ['srv/lib/mail-client.js']),
  record('SMTP_HOST', 'smtp-config', 'SMTP relay hostname, not secret material.', ['srv/lib/mail-client.js'], { secret: false }),
  record('SMTP_PORT', 'smtp-config', 'SMTP relay port, not secret material.', ['srv/lib/mail-client.js'], { secret: false }),
  record('SMTP_USER', 'smtp-config', 'SMTP account identifier paired with SMTP_PASS; not secret material.', ['srv/lib/mail-client.js'], { secret: false }),
  record('SMTP_FROM', 'smtp-config', 'Authorized SMTP sender address, not secret material.', ['srv/lib/mail-client.js'], { secret: false }),
  record('TUTORIALS_GITHUB_TOKEN', 'github-pat', 'Tutorial org PAT; runtime, CI and local copies require coordinated cutover.', ['srv/jobs/fetch-samples-job.js', 'scripts/parsers/github.ts'], { location: 'credstore+github+local' }),
  record('TUTORIALS_APP_ID', 'github-app-config', 'GitHub App identifier; not a credential to rotate.', ['srv/lib/github-app-token.js'], { secret: false }),
  record('TUTORIALS_APP_INSTALLATION_ID', 'github-app-config', 'GitHub installation identifier; not a credential to rotate.', ['srv/lib/github-app-token.js'], { secret: false }),
  record('TUTORIALS_APP_PRIVATE_KEY', 'github-app-key', 'Builder App private key; update runtime and CI copies before provider revocation.', ['srv/lib/github-app-token.js', '.github/workflows/rebuild-content.yml'], { location: 'credstore+github' }),
  record('AI_AUTHOR_AICORE_SERVICE_KEY', 'service-key', 'CI-only AI Core credential; not a Credential Store value. Use the ai-author rotation adapter.', ['.github/workflows/rebuild-content.yml', '.github/workflows/rebuild-content-qa.yml', '.github/workflows/mcp-ux-weekly.yml'], { location: 'github' }),
  record('YOUTUBE_API_KEY', 'youtube-api-key', 'YouTube Data API key for video content.', ['srv/lib/youtube-fetcher.js']),
  record('PROVENANCE_SIGNING_KEY', 'signing-key', 'Provenance private signing key; old public-key overlap is required.', ['srv/lib/provenance-keys.js']),
  // Discovered aliases are catalogued but not automatically seeded: confirm feature
  // activation and ownership before opting into presence/history monitoring.
  record('CONTENT_API_KEY_QA', 'content-api-key', 'QA publisher credential; store presence and environment fallback must be verified separately.', [
    'srv-qa/server.js', '.github/workflows/rebuild-content-qa.yml', '.github/workflows/rebuild-content.yml',
    'scripts/publish-content.ts',
  ], { defaultTracked: false, location: 'credstore+github+local' }),
  record('AKAMAI_FASTPURGE_EDGERC', 'external-api-key', 'Akamai purge credentials; provider-side rotation and cache consumers require review.', ['packages/content/fast-purge.js'], { defaultTracked: false }),
  record('SEMAPHORE_API_KEY', 'external-api-key', 'Semaphore integration credential.', ['srv/lib/semaphore-sync/client.js'], { defaultTracked: false }),
  record('KHOROS_API_TOKEN', 'external-api-key', 'Khoros transport credential.', ['srv/lib/khoros-transport.js'], { defaultTracked: false }),
  record('AGENT_HMAC_SECRET', 'hmac-key', 'Agent rate-limit-tier signature secret; not authentication.', ['srv/lib/rate-limit/agent-identity.js'], { defaultTracked: false }),
  record('YOUTUBE_OAUTH_CLIENT_ID', 'oauth-client-config', 'YouTube OAuth client identifier, not secret material.', ['srv/lib/youtube-official-transcript.js'], { defaultTracked: false, secret: false }),
  record('YOUTUBE_OAUTH_CLIENT_SECRET', 'oauth-client-secret', 'YouTube OAuth client credential.', ['srv/lib/youtube-official-transcript.js'], { defaultTracked: false }),
  record('YOUTUBE_OAUTH_REFRESH_TOKEN', 'oauth-refresh-token', 'YouTube refresh credential; revocation/reconsent can affect transcripts.', ['srv/lib/youtube-official-transcript.js'], { defaultTracked: false }),
  record('MCP_CONSENT_STATE_SECRET', 'state-encryption-key', 'Five-minute consent-state encryption key; overlap/drain is required.', ['approuter/lib/mcp-consent.js'], { defaultTracked: false }),
  record('GITHUB_CLIENT_ID', 'oauth-client-config', 'GitHub OAuth client identifier, not secret material.', ['approuter/lib/github-oidc-shim.js'], { defaultTracked: false, secret: false }),
  record('GITHUB_CLIENT_SECRET', 'oauth-client-secret', 'GitHub OAuth client credential.', ['approuter/lib/github-oidc-shim.js'], { defaultTracked: false }),
  record('GITHUB_OIDC_IAS_CLIENT_ID', 'oauth-client-config', 'IAS OAuth client identifier, not secret material.', ['approuter/lib/github-oidc-shim.js'], { defaultTracked: false, secret: false }),
  record('GITHUB_OIDC_IAS_CLIENT_SECRET', 'oauth-client-secret', 'IAS OAuth client credential.', ['approuter/lib/github-oidc-shim.js'], { defaultTracked: false }),
  record('GITHUB_OIDC_STATE_SECRET', 'state-encryption-key', 'Five-minute OAuth-state encryption key; overlap/drain is required.', ['approuter/lib/github-oidc-shim.js'], { defaultTracked: false }),
  record('GITHUB_OIDC_SIGNING_KEY', 'signing-key', 'OIDC shim private signing key; IAS/JWKS overlap is required.', ['approuter/lib/github-oidc-keys.js'], { defaultTracked: false }),
];
const FIELDS = ['key', 'description', 'kind', 'rotationOwner', 'rotationDocsUrl', 'expiresAt'];
const seedRecord = item => Object.fromEntries(FIELDS.map(field => [field, item[field]]));
const INITIAL_SECRETS = CREDENTIAL_REGISTRY.filter(item => item.defaultTracked).map(seedRecord);
function parseSeedFlags(args) {
  const options = { commit: false, syncMetadata: false, keysFilter: null };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--commit') options.commit = true;
    else if (args[i] === '--sync-metadata') options.syncMetadata = true;
    else if (args[i] === '--keys') {
      const value = args[++i];
      if (options.keysFilter || typeof value !== 'string' || !value.trim() || value.startsWith('--')) throw new Error('Missing/duplicate --keys scope.');
      const keys = value.split(',').map(key => key.trim());
      if (keys.some(key => !key || !CREDENTIAL_REGISTRY.some(row => row.key === key))) throw new Error('Use only known registry aliases in --keys.');
      options.keysFilter = new Set(keys);
    } else throw new Error('Unknown metadata-seeding option.');
  }
  return options;
}
function seedCommitCommand(options) {
  return 'npx cds bind --exec -- node scripts/seed-secrets.cjs --commit'
    + (options.syncMetadata ? ' --sync-metadata' : '')
    + (options.keysFilter ? ` --keys ${[...options.keysFilter].join(',')}` : '');
}
module.exports = { CREDENTIAL_REGISTRY, INITIAL_SECRETS, seedRecord, parseSeedFlags, seedCommitCommand };
