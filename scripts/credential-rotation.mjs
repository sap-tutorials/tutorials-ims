#!/usr/bin/env node
// DEV-only service-key rehearsal. Credentials stay in memory; checkpoints are metadata only.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync, openSync, closeSync, lstatSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

export const TARGET = Object.freeze({
  api: 'https://api.cf.eu10-005.hana.ondemand.com',
  org: 'tutorial-system', space: 'dev', service: 'tutorials-aicore',
});
export const POLICY = Object.freeze({ maximumAgeDays: 30, targetRotationAgeDays: 21 });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LABEL = 'tutorials.sap.com/rotation-run';
const ROLE_LABEL = 'tutorials.sap.com/rotation-role';
const PHASES = ['created', 'original-verified', 'overlap-verified', 'retiring-original', 'revocation-verified', 'cleaning-up', 'completed', 'aborted'];
const EVIDENCE = ['originalAuthenticated', 'overlapVerified', 'oldCredentialsRejected', 'replacementSurvived', 'baselineUnchanged'];
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export class RotationError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
function fail(code, message) { throw new RotationError(code, message); }
// There is deliberately no bypass flag. Full propagation adapters and DEV acceptance
// must be integrated before enabling another real cutover or retirement.
export function assertOperationalRotationAllowed(options) {
  if (options.consumer === 'ai-author' && !['plan', 'rollback'].includes(options.action)) {
    fail('COORDINATED_ROTATION_REQUIRED', 'Real rotation is blocked until all destinations, consumers and tracking updates are coordinated and verified. Read-only plans, isolated canaries and explicit rollback of existing runs remain available.');
  }
}
function requireGuid(guid) {
  if (typeof guid !== 'string' || !UUID.test(guid)) fail('INVALID_METADATA', 'Invalid resource identifier; raw data withheld.');
  return guid;
}

export function parseArgs(args) {
  const options = { env: 'dev', consumer: 'ai-core-canary', action: 'plan' };
  let actionSeen = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help') return { help: true };
    if (['--plan', '--apply', '--resume', '--abort', '--retire', '--rollback'].includes(arg)) {
      if (actionSeen) fail('USAGE', 'Choose exactly one action.');
      actionSeen = true;
      options.action = arg.slice(2);
      if (['--resume', '--abort', '--retire', '--rollback'].includes(arg)) {
        options.runId = args[++i];
        requireGuid(options.runId);
      }
    } else if (['--env', '--consumer', '--confirm', '--confirm-shared-ci', '--confirm-current-key', '--confirm-consumers', '--confirm-write-coordination', '--recover-executor', '--confirm-prior-execution-stopped'].includes(arg)) {
      const value = args[++i];
      if (!value || value.startsWith('--')) fail('USAGE', 'Missing option value.');
      const key = arg.slice(2);
      if (Object.hasOwn(options, `${key}Seen`)) fail('USAGE', 'Duplicate option.');
      options[`${key}Seen`] = true;
      options[key] = value;
    } else fail('USAGE', 'Unknown option; use --help.');
  }
  if (options.env !== 'dev') fail('UNSUPPORTED_ENV', 'Only DEV is supported; PROD and QA mutations are not implemented.');
  if (!['ai-core-canary', 'ai-author'].includes(options.consumer)) fail('UNSUPPORTED_CONSUMER', 'Unsupported consumer.');
  if (options.consumer === 'ai-author' && options.action !== 'plan'
    && options['confirm-shared-ci'] !== 'sap-tutorials/tutorials-ims') {
    fail('SHARED_CI_BLOCKED', 'Shared CI rotation requires --confirm-shared-ci sap-tutorials/tutorials-ims.');
  }
  if (options.consumer === 'ai-author' && options.action !== 'plan' && options['confirm-write-coordination'] !== 'lease-required') {
    fail('WRITE_COORDINATION_REQUIRED', 'All CI secret writers must honor the shared lease; confirm --confirm-write-coordination lease-required.');
  }
  if (options['recover-executor'] && (!UUID.test(options['recover-executor']) || options['confirm-prior-execution-stopped'] !== 'audit-complete')) {
    fail('RECOVERY_CONFIRMATION_REQUIRED', 'Executor recovery requires its exact invocation UUID and --confirm-prior-execution-stopped audit-complete.');
  }
  if (options.consumer === 'ai-core-canary' && (['retire', 'rollback'].includes(options.action)
    || options['confirm-shared-ci'] || options['confirm-current-key'] || options['confirm-consumers'] || options['confirm-write-coordination']
    || options['recover-executor'] || options['confirm-prior-execution-stopped'])) {
    fail('USAGE', 'CI retirement and rollback options are not valid for canary runs.');
  }
  if (options.action !== 'plan' && options.confirm !== 'tutorial-system/dev') {
    fail('CONFIRMATION_REQUIRED', 'Mutations require --confirm tutorial-system/dev.');
  }
  return options;
}

// Never inherit CF tracing: binding-detail responses and OAuth tokens must not reach logs.
export function runCf(args, execute = execFileSync) {
  try {
    return execute('cf', args, {
      encoding: 'utf8', timeout: 30_000, maxBuffer: 2 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CF_TRACE: 'false', CF_COLOR: 'false', CF_LOCALE: 'en-US' },
    }).trim();
  } catch { fail('CF_CLI_FAILED', 'CF CLI failed; check installation/login. Raw output withheld.'); }
}

export function assertTarget(output) {
  const value = label => output.match(new RegExp(`^${label}:\\s+(.+)$`, 'im'))?.[1]?.trim();
  if (value('API endpoint') !== TARGET.api || value('org') !== TARGET.org || value('space') !== TARGET.space) {
    fail('TARGET_MISMATCH', 'CF must already target tutorial-system/dev on the approved eu10-005 API. No automatic retargeting.');
  }
}

async function jsonResponse(response) {
  try { return await response.json(); }
  catch { fail('INVALID_RESPONSE', 'Expected JSON response; body withheld.'); }
}

export function createCfClient({ cf = runCf, fetcher = fetch, sleep = delay } = {}) {
  const guard = () => assertTarget(cf(['target']));
  async function waitJob(path) {
    if (!/^\/v3\/jobs\/[0-9a-f-]{36}$/.test(path)) fail('UNTRUSTED_CF_URL', 'Rejected CF job URL.');
    for (let attempt = 0; attempt < 60; attempt++) {
      const job = await request(path);
      if (['COMPLETE', 'FAILED'].includes(job.state)) return job.state;
      if (!['PROCESSING', 'POLLING'].includes(job.state)) fail('INVALID_RESPONSE', 'Unexpected CF job state.');
      await sleep(2000);
    }
    fail('CF_JOB_TIMEOUT', 'CF broker operation timed out; resume to reconcile its eventual result.');
  }
  async function request(path, method = 'GET', body, onAccepted = () => {}) {
    const url = new URL(path, TARGET.api);
    if (url.origin !== TARGET.api || !url.pathname.startsWith('/v3/')) fail('UNTRUSTED_CF_URL', 'Rejected CF API URL.');
    guard();
    const authorization = cf(['oauth-token']);
    if (!/^bearer [^\s]+$/i.test(authorization)) fail('CF_AUTH_FAILED', 'CF did not supply an access token.');
    let response;
    try {
      response = await fetcher(url, {
        method, redirect: 'manual', signal: AbortSignal.timeout(30_000),
        headers: { authorization, 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch { fail('CF_NETWORK_FAILED', 'CF request failed or timed out; raw details withheld.'); }
    if (!response.ok) fail('CF_REQUEST_FAILED', `CF request returned HTTP ${response.status}; body withheld.`);
    if (response.status === 202) {
      const location = response.headers.get('location');
      if (!location) fail('CF_JOB_MISSING', 'CF did not return an asynchronous job location.');
      const jobUrl = new URL(location, TARGET.api);
      if (jobUrl.origin !== TARGET.api || !/^\/v3\/jobs\/[0-9a-f-]{36}$/.test(jobUrl.pathname) || jobUrl.search) {
        fail('UNTRUSTED_CF_URL', 'Rejected CF job URL.');
      }
      // Save the accepted job before waiting; interrupted runs must reconcile it.
      onAccepted(jobUrl.pathname);
      if (await waitJob(jobUrl.pathname) === 'FAILED') fail('CF_JOB_FAILED', 'CF broker operation failed; job details withheld.');
      return null;
    }
    return response.status === 204 ? null : jsonResponse(response);
  }
  async function list(path) {
    const resources = [];
    const seen = new Set();
    while (path) {
      if (seen.has(path) || seen.size >= 100) fail('INVALID_PAGINATION', 'CF pagination did not terminate.');
      seen.add(path);
      const page = await request(path);
      if (!Array.isArray(page?.resources)) fail('INVALID_RESPONSE', 'Invalid CF resource list.');
      resources.push(...page.resources);
      path = page.pagination?.next?.href ?? null;
    }
    return resources;
  }
  const bindings = serviceGuid => list(`/v3/service_credential_bindings?service_instance_guids=${requireGuid(serviceGuid)}&per_page=200`);
  return { guard, request, list, bindings, waitJob,
    async context() {
      const orgs = await list(`/v3/organizations?names=${TARGET.org}`);
      if (orgs.length !== 1) fail('CONTEXT_MISSING', 'Expected one approved CF organization.');
      const org = orgs[0];
      const spaces = await list(`/v3/spaces?organization_guids=${requireGuid(org.guid)}&names=${TARGET.space}`);
      if (spaces.length !== 1) fail('CONTEXT_MISSING', 'Expected one approved DEV space.');
      const space = spaces[0];
      const services = await list(`/v3/service_instances?space_guids=${requireGuid(space.guid)}&names=${TARGET.service}`);
      if (services.length !== 1 || services[0].type !== 'managed') fail('CONTEXT_MISSING', 'Expected the existing managed AI Core instance.');
      const service = services[0];
      const plan = await request(`/v3/service_plans/${requireGuid(service.relationships.service_plan.data.guid)}`);
      const offering = await request(`/v3/service_offerings/${requireGuid(plan.relationships.service_offering.data.guid)}`);
      if (offering.name !== 'aicore' || plan.name !== 'extended' || service.last_operation?.state !== 'succeeded') {
        fail('SERVICE_NOT_READY', 'Expected a healthy AI Core extended instance.');
      }
      return { org, space, service };
    },
    async quota(context, additional = 2) {
      // Visible counts are a preflight check, not a reservation. CF enforces quotas at creation.
      const spaces = await list(`/v3/spaces?organization_guids=${requireGuid(context.org.guid)}&per_page=200`);
      const services = await list(`/v3/service_instances?space_guids=${spaces.map(s => requireGuid(s.guid)).join(',')}&per_page=200`);
      const all = services.length ? await list(`/v3/service_credential_bindings?type=key&service_instance_guids=${services.map(s => requireGuid(s.guid)).join(',')}&per_page=200`) : [];
      const limits = [];
      const orgQuota = context.org.relationships.quota?.data?.guid;
      if (!orgQuota) fail('QUOTA_UNKNOWN', 'Organization key quota is unavailable.');
      limits.push({ scope: 'organization-visible', quota: await request(`/v3/organization_quotas/${requireGuid(orgQuota)}`), count: all.length });
      const spaceQuota = context.space.relationships.quota?.data?.guid;
      if (spaceQuota) {
        const ids = new Set(services.filter(s => s.relationships.space.data.guid === context.space.guid).map(s => s.guid));
        limits.push({ scope: 'space', quota: await request(`/v3/space_quotas/${requireGuid(spaceQuota)}`), count: all.filter(k => ids.has(k.relationships.service_instance.data.guid)).length });
      }
      return limits.map(({ scope, quota, count }) => {
        const limit = quota.services?.total_service_keys;
        if (limit !== null && (!Number.isInteger(limit) || limit < 0)) fail('QUOTA_UNKNOWN', 'Invalid service-key quota.');
        if (limit !== null && count + additional > limit) fail('QUOTA_EXCEEDED', 'Insufficient visible service-key quota for this rehearsal.');
        return { scope, visibleKeys: count, limit, additionalKeys: additional };
      });
    },
    async createKey(state, role, onAccepted) {
      await request('/v3/service_credential_bindings', 'POST', {
        type: 'key', name: keyName(state.runId, role),
        relationships: { service_instance: { data: { guid: state.serviceGuid } } },
        metadata: { labels: { [LABEL]: state.runId, [ROLE_LABEL]: role } },
      }, onAccepted);
    },
    deleteKey: (key, onAccepted) => request(`/v3/service_credential_bindings/${requireGuid(key.guid)}`, 'DELETE', undefined, onAccepted),
    async credentials(key) {
      return (await request(`/v3/service_credential_bindings/${requireGuid(key.guid)}/details`)).credentials;
    },
  };
}

export function keyName(runId, role) {
  requireGuid(runId);
  if (!['a', 'b'].includes(role)) fail('INVALID_METADATA', 'Invalid canary role.');
  return `tutorials-rotation-canary-${runId}-${role}`;
}
export function assertOwnedKey(key, state, role) {
  if (key.type !== 'key' || key.name !== keyName(state.runId, role)
    || key.relationships?.service_instance?.data?.guid !== state.serviceGuid
    || key.metadata?.labels?.[LABEL] !== state.runId || key.metadata?.labels?.[ROLE_LABEL] !== role
    || (state.keys[role] && state.keys[role] !== key.guid)) {
    fail('OWNERSHIP_MISMATCH', 'Refusing to read or delete a key not owned by this canary run.');
  }
  requireGuid(key.guid);
}

export function validateCredentials(credentials) {
  if (!credentials || credentials['credential-type'] !== 'binding-secret'
    || typeof credentials.clientid !== 'string' || !credentials.clientid
    || typeof credentials.clientsecret !== 'string' || !credentials.clientsecret) {
    fail('UNSUPPORTED_CREDENTIALS', 'Canary requires binding-secret credentials; instance secrets and X.509 are not supported.');
  }
  function trustedUrl(value, hostPattern, pathPattern) {
    let url;
    try { url = new URL(value); } catch { fail('UNTRUSTED_SERVICE_URL', 'Invalid service URL; value withheld.'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash
      || !hostPattern.test(url.hostname) || !pathPattern.test(url.pathname)) {
      fail('UNTRUSTED_SERVICE_URL', 'Service URL is outside the approved HTTPS host/path allowlist.');
    }
    return url.href.replace(/\/$/, '');
  }
  const api = trustedUrl(credentials.serviceurls?.AI_API_URL, /^api\.ai\.[a-z0-9.-]+\.ml\.hana\.ondemand\.com$/, /^\/(?:v2\/?)?$/);
  return {
    clientid: credentials.clientid, clientsecret: credentials.clientsecret,
    url: trustedUrl(credentials.url, /^[a-z0-9-]+\.authentication\.eu10(?:-005)?\.hana\.ondemand\.com$/, /^\/?$/),
    api: api.endsWith('/v2') ? api : `${api}/v2`,
  };
}

export async function probeCredentials(credentials, { fetcher = fetch, rejectionOnly = false } = {}) {
  let response;
  try {
    response = await fetcher(`${credentials.url}/oauth/token`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(30_000),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: credentials.clientid, client_secret: credentials.clientsecret }),
    });
  } catch { fail('AUTH_NETWORK_FAILED', 'Fresh authentication failed or timed out; raw details withheld.'); }
  const body = await jsonResponse(response);
  if ([400, 401].includes(response.status) && body.error === 'invalid_client') return { authenticated: false, tokenStatus: response.status };
  if (!response.ok || typeof body.access_token !== 'string' || !body.access_token) {
    fail('AUTH_FAILED', `Token endpoint did not authenticate the client (HTTP ${response.status}); body withheld.`);
  }
  if (rejectionOnly) return { authenticated: true, tokenStatus: response.status };
  let apiResponse;
  try {
    apiResponse = await fetcher(`${credentials.api}/admin/resourceGroups`, {
      redirect: 'manual', signal: AbortSignal.timeout(30_000), headers: { authorization: `Bearer ${body.access_token}` },
    });
  } catch { fail('AI_NETWORK_FAILED', 'AI Core read-only probe failed or timed out; raw details withheld.'); }
  if (!apiResponse.ok) fail('AI_PROBE_FAILED', `AI Core read-only probe returned HTTP ${apiResponse.status}; body withheld.`);
  const groups = await jsonResponse(apiResponse);
  if (!Array.isArray(groups.resources)) fail('AI_PROBE_FAILED', 'AI Core read-only probe returned an unexpected payload; body withheld.');
  return { authenticated: true, tokenStatus: response.status, apiStatus: apiResponse.status };
}

export function createState(context, baseline, runId = randomUUID(), now = new Date()) {
  return {
    version: 1, runId, env: 'dev', consumer: 'ai-core-canary',
    serviceGuid: context.service.guid, spaceGuid: context.space.guid,
    startedAt: now.toISOString(), updatedAt: now.toISOString(), phase: 'created',
    keys: { a: null, b: null }, baseline: baseline.map(k => requireGuid(k.guid)).sort(),
    pending: null,
    evidence: Object.fromEntries(EVIDENCE.map(key => [key, false])),
  };
}

export function validateState(state, expectedRunId) {
  const fields = ['version', 'runId', 'env', 'consumer', 'serviceGuid', 'spaceGuid', 'startedAt', 'updatedAt', 'phase', 'keys', 'baseline', 'evidence', 'pending'];
  if (!state || Object.keys(state).some(key => !fields.includes(key)) || fields.some(key => !Object.hasOwn(state, key))
    || state.version !== 1 || state.runId !== expectedRunId || state.env !== 'dev' || state.consumer !== 'ai-core-canary'
    || !PHASES.includes(state.phase) || !Array.isArray(state.baseline) || !state.keys || !state.evidence
    || Object.keys(state.keys).sort().join(',') !== 'a,b'
    || Object.keys(state.evidence).sort().join(',') !== [...EVIDENCE].sort().join(',')) {
    fail('INVALID_CHECKPOINT', 'Rejected checkpoint schema; raw contents withheld.');
  }
  [state.runId, state.serviceGuid, state.spaceGuid, ...state.baseline, ...Object.values(state.keys).filter(Boolean)].forEach(requireGuid);
  if (Object.values(state.keys).some(v => v !== null && !UUID.test(v))
    || Object.values(state.evidence).some(v => typeof v !== 'boolean')
    || [state.startedAt, state.updatedAt].some(v => typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) || !Number.isFinite(Date.parse(v)))) {
    fail('INVALID_CHECKPOINT', 'Rejected checkpoint metadata; raw contents withheld.');
  }
  const { originalAuthenticated, overlapVerified, oldCredentialsRejected, replacementSurvived, baselineUnchanged } = state.evidence;
  const bothKeys = Boolean(state.keys.a && state.keys.b && state.keys.a !== state.keys.b);
  if ((state.keys.a && state.keys.a === state.keys.b) || Object.values(state.keys).some(guid => guid && state.baseline.includes(guid))
    || (originalAuthenticated && !state.keys.a)
    || (overlapVerified && (!originalAuthenticated || !bothKeys))
    || (oldCredentialsRejected && (!overlapVerified || !replacementSurvived))
    || (replacementSurvived && !oldCredentialsRejected)
    || (state.phase === 'original-verified' && !originalAuthenticated)
    || (['overlap-verified', 'retiring-original'].includes(state.phase) && !overlapVerified)
    || (['revocation-verified', 'cleaning-up', 'completed'].includes(state.phase) && !oldCredentialsRejected)
    || (['completed', 'aborted'].includes(state.phase) && (!baselineUnchanged || state.pending !== null))) {
    fail('INVALID_CHECKPOINT', 'Checkpoint phase and verification evidence are inconsistent.');
  }
  if (state.pending !== null && (!state.pending || Object.keys(state.pending).sort().join(',') !== 'action,jobPath,role'
    || !['create', 'delete'].includes(state.pending.action) || !['a', 'b'].includes(state.pending.role)
    || (state.pending.jobPath !== null && !/^\/v3\/jobs\/[0-9a-f-]{36}$/.test(state.pending.jobPath)))) {
    fail('INVALID_CHECKPOINT', 'Invalid pending operation metadata.');
  }
  return state;
}

export function stateStore(directory = join(ROOT, '.credential-rotation'), validate = validateState) {
  const file = runId => join(directory, `${requireGuid(runId)}.json`);
  return {
    read(runId) {
      try {
        if (!lstatSync(file(runId)).isFile()) fail('INVALID_CHECKPOINT', 'Checkpoint must be a regular file.');
        return validate(JSON.parse(readFileSync(file(runId), 'utf8')), runId);
      } catch (error) {
        if (error instanceof RotationError) throw error;
        fail('CHECKPOINT_READ_FAILED', 'Cannot read checkpoint; raw details withheld.');
      }
    },
    save(state) {
      validate(state, state.runId);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (!lstatSync(directory).isDirectory()) fail('INVALID_CHECKPOINT', 'Checkpoint directory must not be a symlink.');
      const temporary = `${file(state.runId)}.${process.pid}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      renameSync(temporary, file(state.runId));
    },
    async locked(runId, action) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (!lstatSync(directory).isDirectory()) fail('INVALID_CHECKPOINT', 'Checkpoint directory must not be a symlink.');
      const path = join(directory, `${requireGuid(runId)}.lock`);
      let handle;
      try { handle = openSync(path, 'wx', 0o600); }
      catch { fail('RUN_LOCKED', 'Run is locked. If its process has exited, remove only its .lock file before resuming.'); }
      try {
        writeFileSync(handle, String(process.pid));
        return await action();
      } finally { closeSync(handle); unlinkSync(path); }
    },
  };
}

export async function runCanary({ client, context, state, save, probe = probeCredentials, sleep = delay, abort = false, log = () => {} }) {
  validateState(state, state.runId);
  if (state.serviceGuid !== context.service.guid || state.spaceGuid !== context.space.guid) fail('CONTEXT_CHANGED', 'Checkpoint service or space no longer matches DEV.');
  if (state.phase === 'aborted' || state.phase === 'completed') return state;
  const checkpoint = phase => { state.phase = phase; state.updatedAt = new Date().toISOString(); save(state); log({ runId: state.runId, phase }); };
  async function find(role) {
    const matches = (await client.bindings(state.serviceGuid)).filter(k => k.name === keyName(state.runId, role));
    if (matches.length > 1) fail('OWNERSHIP_MISMATCH', 'Duplicate canary key names.');
    if (!matches.length) return null;
    assertOwnedKey(matches[0], state, role);
    return matches[0];
  }
  async function ensure(role) {
    let key = await find(role);
    if (!key) {
      if (state.keys[role]) fail('CANARY_MISSING', 'A previously recorded canary disappeared; refusing to recreate it silently.');
      await client.quota(context, 1);
      beginOperation('create', role);
      await client.createKey(state, role, acceptedJob);
      key = await find(role);
    }
    if (!key || key.last_operation?.state !== 'succeeded') fail('CANARY_NOT_READY', 'Canary creation is not complete; resume after checking its broker operation.');
    state.keys[role] = key.guid;
    state.pending = null;
    save(state);
    return key;
  }
  async function remove(role) {
    const key = await find(role);
    if (key) {
      client.guard();
      beginOperation('delete', role);
      await client.deleteKey(key, acceptedJob);
    }
    if (await find(role)) fail('CLEANUP_FAILED', 'Canary key still exists after deletion.');
    state.pending = null;
    save(state);
  }
  function beginOperation(action, role) { state.pending = { action, role, jobPath: null }; save(state); }
  function acceptedJob(jobPath) { state.pending.jobPath = jobPath; save(state); }
  async function reconcilePending() {
    if (!state.pending) return;
    const { action, role, jobPath } = state.pending;
    if (jobPath) {
      const outcome = await client.waitJob(jobPath);
      if (outcome === 'FAILED' && !abort && action !== 'delete') fail('CF_JOB_FAILED', 'Pending broker operation failed; abort to clean up its owned resources.');
      if (outcome === 'FAILED') { state.pending = null; save(state); return; }
    }
    const key = await find(role);
    if (action === 'create' && key?.last_operation?.state === 'succeeded') {
      state.keys[role] = key.guid;
    } else if (!(action === 'delete' && !key)) {
      // Missing acknowledgment/visibility is not proof that an accepted create won't arrive later.
      fail('OPERATION_UNCERTAIN', 'Pending operation is not reconciled. Retry resume/abort after inspecting CF jobs; do not discard the checkpoint.');
    }
    state.pending = null;
    save(state);
  }
  async function authenticated(credentials) {
    if (!(await probe(credentials)).authenticated) fail('AUTH_FAILED', 'Canary did not authenticate; existing keys remain untouched.');
  }
  async function baselineCheck() {
    const remaining = (await client.bindings(state.serviceGuid)).map(k => requireGuid(k.guid)).sort();
    state.evidence.baselineUnchanged = JSON.stringify(remaining) === JSON.stringify(state.baseline);
    save(state);
    if (!state.evidence.baselineUnchanged) fail('BASELINE_CHANGED', 'Binding inventory changed during the run; review concurrent activity.');
  }
  await reconcilePending();
  if (abort) {
    await remove('b');
    await remove('a');
    await baselineCheck();
    checkpoint('aborted');
    return state;
  }
  if (state.phase === 'cleaning-up') {
    if (await find('a')) fail('CANARY_REAPPEARED', 'Original canary reappeared during cleanup.');
    const b = await find('b');
    if (b) await authenticated(validateCredentials(await client.credentials(b)));
    await remove('b');
    await baselineCheck();
    checkpoint('completed');
    return state;
  }
  let original;
  if (!state.evidence.oldCredentialsRejected) {
    // Original credentials cannot be recovered after deletion without persisting a secret.
    if (state.phase === 'retiring-original' && !(await find('a'))) {
      fail('REVOCATION_PROOF_LOST', 'Interrupted after original deletion: use --abort to clean up, then start a fresh rehearsal. No false revocation verdict.');
    }
    const a = await ensure('a');
    original = validateCredentials(await client.credentials(a));
    await authenticated(original);
    state.evidence.originalAuthenticated = true;
    checkpoint('original-verified');
  }
  const b = await ensure('b');
  const replacement = validateCredentials(await client.credentials(b));
  await authenticated(replacement);
  if (!state.evidence.oldCredentialsRejected) {
    if (original.url !== replacement.url || original.api !== replacement.api
      || (original.clientid === replacement.clientid && original.clientsecret === replacement.clientsecret)) {
      fail('NOT_INDEPENDENT', 'Canary credentials are not independent on the same approved endpoints.');
    }
    await authenticated(original);
    state.evidence.overlapVerified = true;
    checkpoint('overlap-verified');
    // Verify the replacement immediately before retirement, even on resume.
    await authenticated(replacement);
    checkpoint('retiring-original');
    await remove('a');
    let rejected = false;
    for (let attempt = 0; attempt < 10; attempt++) {
      if (!(await probe(original, { rejectionOnly: true })).authenticated) { rejected = true; break; }
      if (attempt < 9) await sleep(3000);
    }
    if (!rejected) fail('REVOCATION_NOT_CONFIRMED', 'Original credentials still authenticate; replacement retained for investigation.');
    await authenticated(replacement);
    state.evidence.oldCredentialsRejected = true;
    state.evidence.replacementSurvived = true;
    checkpoint('revocation-verified');
  }
  if (await find('a')) fail('CANARY_REAPPEARED', 'Original canary reappeared after verified retirement.');
  checkpoint('cleaning-up');
  await remove('b');
  await baselineCheck();
  checkpoint('completed');
  return state;
}

export async function main(args = process.argv.slice(2)) {
  const options = parseArgs(args);
  if (options.help) {
    console.log('DEV AI Core tools: isolated canary and read-only plans. Real cutover/resume/retirement is blocked pending everywhere-verified coordination. Existing-run rollback remains available. App bindings are never rotated.\n'
      + 'npm run credentials:rotate -- --env dev --plan\n'
      + 'npm run credentials:rotate -- --env dev --apply --confirm tutorial-system/dev\n'
      + 'npm run credentials:rotate -- --resume RUN_UUID --confirm tutorial-system/dev\n'
      + 'npm run credentials:rotate -- --abort RUN_UUID --confirm tutorial-system/dev\n'
      + 'npm run credentials:rotate -- --consumer ai-author --plan\n'
      + 'Legacy real CI apply/resume/retire commands are disabled; old acknowledgements cannot bypass the readiness gate.\n'
      + 'Uncertain executor recovery additionally requires --recover-executor INVOCATION_UUID --confirm-prior-execution-stopped audit-complete (only after stopping/auditing the old writer).');
    return;
  }
  assertOperationalRotationAllowed(options);
  if (options.consumer === 'ai-author') {
    const { mainAiAuthor } = await import('./lib/credential-rotation-ai-author.mjs');
    return mainAiAuthor(options);
  }
  const client = createCfClient();
  const context = await client.context();
  if (options.action === 'plan') {
    const bindings = await client.bindings(context.service.guid);
    const now = Date.now();
    console.log(JSON.stringify({
      action: 'plan', target: TARGET, consumer: options.consumer, policy: POLICY,
      quota: await client.quota(context),
      serviceKeys: bindings.filter(k => k.type === 'key').map(k => ({
        name: k.name, createdAt: k.created_at,
        keyObjectAgeDays: Math.floor((now - Date.parse(k.created_at)) / 86_400_000),
        ageReviewRequired: now - Date.parse(k.created_at) >= POLICY.maximumAgeDays * 86_400_000,
      })),
      existingAppBindings: bindings.filter(k => k.type === 'app').length,
      changes: options.consumer === 'ai-core-canary' ? ['Create temporary A and B', 'Verify fresh token + read-only AI Core access and overlap', 'Retire A; require invalid_client', 'Verify B survives; delete B; compare baseline'] : [],
      blockers: options.consumer === 'ai-author' ? ['Current CI key mapping and full consumer scope must be confirmed; shared CI writes are disabled.'] : [],
      note: 'Key-object age is not proof of underlying credential age/expiry. Plan reads metadata only and writes no checkpoint.',
    }, null, 2));
    return;
  }
  const store = stateStore();
  const runId = options.runId ?? randomUUID();
  console.log(JSON.stringify({ runId, checkpoint: `.credential-rotation/${runId}.json`, target: TARGET }));
  const result = await store.locked(runId, async () => {
    const state = options.runId ? store.read(options.runId) : createState(context, await client.bindings(context.service.guid), runId);
    if (!options.runId) { await client.quota(context); store.save(state); }
    return runCanary({ client, context, state, save: value => store.save(value), abort: options.action === 'abort', log: value => console.log(JSON.stringify(value)) });
  });
  console.log(JSON.stringify({ runId: result.runId, phase: result.phase, evidence: result.evidence, policy: POLICY }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(JSON.stringify({ status: 'failed', code: error instanceof RotationError ? error.code : 'UNEXPECTED', message: error instanceof RotationError ? error.message : 'Unexpected error; raw details withheld. Check the metadata checkpoint and use --resume or --abort.' }));
    process.exitCode = 1;
  });
}
