import cds from '@sap/cds';
import { createTransport } from 'nodemailer';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { withResolvedSecret } from './secret-resolver.js';
import { randomUUID } from 'node:crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TEMPLATE_DIR = join(__dirname, '..', 'templates', 'notification');
const TEMPLATE_NAMES = ['first', 'second', 'third', 'final'];

const SMTP_TTL_MS = 5 * 60 * 1000;
const DEFAULT_FROM = 'developers@sap.com';

// State on globalThis so the module-singleton-multiplicity issue on Vitest+CDS
// (Windows) doesn't yield divergent caches. Same pattern as credstore.js +
// secret-resolver.js. See feedback_module_singletons_in_vitest_cds memory entry.
const STATE_KEY = Symbol.for('com.sap.developers.ims:mail-client');
const _state = (globalThis[STATE_KEY] ??= {
  transporter: null,
  resolvedAt: 0,
  fromAddress: null,
});
_state.transportEpoch ??= null;
_state.transportSources ??= {};
_state.sourceKind ??= 'unknown';
_state.generation ??= 0;
_state.pendingResolutions ??= 0;
_state.activeSends ??= new Map();
_state.processNonce ??= randomUUID();

const SMTP_ALIASES = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_FROM', 'SMTP_PASS'];

// Opaque observations only; never transport/auth/configuration values or proofs.
function copySources(sources) {
  const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
  return Object.fromEntries(SMTP_ALIASES.filter(alias => sources?.[alias]).map(alias => {
    const entry = sources[alias], kind = ['credstore', 'env', 'test', 'unknown', 'none'].includes(entry.source?.kind) ? entry.source.kind : 'unknown';
    return [alias, { cacheEpoch: uuid(entry.cacheEpoch) ? entry.cacheEpoch : null,
      source: { kind, namespace: kind === 'credstore' ? 'tutorials' : null, recordId: uuid(entry.source?.recordId) ? entry.source.recordId : null, bindingIdentityVerified: false } }];
  }));
}
// Preserve sequential alias resolution and hold each selected source through
// construction. Cached transports retain those observations, not later labels.
async function withSmtpConfig(action) {
  const cfg = {}, sources = {};
  const next = index => index === SMTP_ALIASES.length ? action(cfg, sources)
    : withResolvedSecret(SMTP_ALIASES[index], async (value, metadata) => { cfg[SMTP_ALIASES[index]] = value; sources[SMTP_ALIASES[index]] = metadata; return next(index + 1); }, { ttlMs: SMTP_TTL_MS, logTag: '[mail]' });
  return next(0);
}
async function getTransportRecord() {
  if (_state.transporter && Date.now() - _state.resolvedAt < SMTP_TTL_MS) {
    _state.transportEpoch ??= randomUUID();
    return { transport: _state.transporter, fromAddress: _state.fromAddress, epoch: _state.transportEpoch, sources: copySources(_state.transportSources), sourceKind: _state.sourceKind };
  }
  const generation = _state.generation, previousEpoch = _state.transportEpoch;
  _state.pendingResolutions++;
  try { return await withSmtpConfig(async (cfg, sources) => {
    let record;
    if (cfg.SMTP_HOST) {
      if (!cfg.SMTP_PASS) return null;
      // Default port shifts from 1025 (MailHog dev default) to 587 (SMTP submission).
      // Local dev still works by setting SMTP_PORT=1025 explicitly (env var or
      // credstore row). Spec edge case #8 covers the MailHog flow.
      const port = Number(cfg.SMTP_PORT) || 587;
      const transport = createTransport({
        host: cfg.SMTP_HOST,
        port,
        secure: port === 465,
        auth: { user: cfg.SMTP_USER, pass: cfg.SMTP_PASS },
      });
      record = { transport, fromAddress: cfg.SMTP_FROM || DEFAULT_FROM, epoch: randomUUID(), sources: copySources(sources), sourceKind: 'smtp-resolver' };
    } else {
      // Preserve the existing managed mail-service binding fallback.
      try {
        const xsenv = await import('@sap/xsenv');
        xsenv.default.loadEnv();
        const creds = xsenv.default.serviceCredentials({ tag: 'mail' });
        const transport = createTransport({
          host: creds.mail_host,
          port: creds.mail_port,
          secure: creds.mail_port === 465,
          auth: { user: creds.mail_user, pass: creds.mail_password },
        });
        record = { transport, fromAddress: DEFAULT_FROM, epoch: randomUUID(), sources: {}, sourceKind: 'managed-mail-binding' };
      } catch { return null; }
    }
    if (_state.generation === generation && _state.transportEpoch === previousEpoch) {
      _state.transporter = record.transport; _state.fromAddress = record.fromAddress; _state.resolvedAt = Date.now();
      _state.transportEpoch = record.epoch; _state.transportSources = record.sources; _state.sourceKind = record.sourceKind;
    }
    return record;
  }); } finally { _state.pendingResolutions--; }
}

async function withTransport(action) {
  const record = await getTransportRecord();
  if (!record) return action(null, _state.fromAddress || DEFAULT_FROM);
  return useTransportRecord(record, action);
}
async function useTransportRecord(record, action) {
  let use = _state.activeSends.get(record.epoch);
  if (!use) { use = { transportEpoch: record.epoch, sourceKind: record.sourceKind, sources: copySources(record.sources), count: 0 }; _state.activeSends.set(record.epoch, use); }
  use.count++;
  try { return await action(record.transport, record.fromAddress || DEFAULT_FROM); }
  finally { if (--use.count === 0) _state.activeSends.delete(record.epoch); }
}
function transportCacheMismatch() { return Object.assign(new Error('Cached mail transport is not current; probe rejected.'), { code: 'TRANSPORT_CACHE_NOT_CURRENT' }); }
function cachedTransportRecord(epoch) {
  if (typeof epoch !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(epoch)
    || _state.transportEpoch !== epoch || !_state.transporter || !(Date.now() - _state.resolvedAt < SMTP_TTL_MS)) throw transportCacheMismatch();
  return { transport: _state.transporter, epoch, resolvedAt: _state.resolvedAt, generation: _state.generation, fromAddress: _state.fromAddress, sourceKind: _state.sourceKind, sources: copySources(_state.transportSources) };
}
// Private holder-only callback: never resolve aliases, rebuild, send or close by default.
export async function withCachedMailTransport(expectedTransportEpoch, action) {
  if (typeof action !== 'function') throw new TypeError('transport callback required');
  const record = cachedTransportRecord(expectedTransportEpoch), source = JSON.stringify([record.sourceKind, record.sources]);
  return useTransportRecord(record, async transport => {
    const result = await action(transport, { transportEpoch: record.epoch, sourceKind: record.sourceKind, sources: copySources(record.sources) });
    const current = cachedTransportRecord(expectedTransportEpoch);
    if (current.transport !== transport || current.fromAddress !== record.fromAddress || current.resolvedAt !== record.resolvedAt
      || current.generation !== record.generation || JSON.stringify([current.sourceKind, current.sources]) !== source) throw transportCacheMismatch();
    return result;
  });
}
export function mailTransportSnapshot() {
  return { processNonce: _state.processNonce, cached: !!(_state.transporter && Date.now() - _state.resolvedAt < SMTP_TTL_MS), transportEpoch: _state.transportEpoch,
    sourceKind: _state.sourceKind, sources: copySources(_state.transportSources), pendingResolutions: _state.pendingResolutions,
    activeSends: [..._state.activeSends.values()].map(use => ({ ...use, sources: copySources(use.sources) })),
    identityVerified: false, poolDrainVerified: false, operationalReady: false };
}
function safeMailFailure(error) {
  const code = ['EAUTH', 'ESOCKET', 'ETIMEDOUT', 'ECONNECTION', 'ETLS', 'EENVELOPE', 'EMESSAGE', 'ESTREAM'].includes(error?.code) ? ` (${error.code})` : '';
  return `Email send failed${code}; details withheld`;
}

export function loadTemplate(levelOrName) {
  let name;
  if (typeof levelOrName === 'number') {
    name = TEMPLATE_NAMES[levelOrName];
    if (!name) throw new Error(`Invalid notification level: ${levelOrName}`);
  } else if (typeof levelOrName === 'string') {
    if (levelOrName.includes('/') || levelOrName.includes('\\') || levelOrName.includes('..')) {
      throw new Error(`Invalid template name: ${levelOrName}`);
    }
    name = levelOrName;
  } else {
    throw new Error(`loadTemplate requires a number or string, got ${typeof levelOrName}`);
  }
  return readFileSync(join(TEMPLATE_DIR, `${name}.html`), 'utf-8');
}

export function resolveTemplate(html, variables) {
  return html.replace(/\$\{(\w+)\}/g, (_, key) => variables[key] || '');
}

export async function sendNotificationEmail({ to, cc, subject, level, variables, template }) {
  const LOG = cds.log('mail');
  // template takes precedence over level when provided.
  // Legacy callers passing only level get byte-identical behavior.
  const templateKey = template ?? level;
  const html = resolveTemplate(loadTemplate(templateKey), variables);

  // Build mailOptions inside the try so a throw from getTransporter() (e.g.
  // OOM during transporter construction, unexpected xsenv crash) still funnels
  // through the FailedEmails-queue path the rest of this function provides.
  // _state.fromAddress is populated by getTransporter() in both the credstore
  // path and the legacy mail-binding fallback path; null falls back to
  // DEFAULT_FROM to match pre-refactor behavior.
  let mailOptions;
  try {
    return await withTransport(async (transport, fromAddress) => {
      mailOptions = {
        from: fromAddress,
        to: Array.isArray(to) ? to.join(', ') : to,
        cc: cc?.length ? (Array.isArray(cc) ? cc.join(', ') : cc) : undefined,
        subject,
        html
      };
      if (!transport) {
        LOG.warn('No mail transport configured — email queued for retry');
        const { FailedEmails } = cds.entities('com.sap.developers.ims');
        await INSERT.into(FailedEmails).entries({
          to: mailOptions.to, cc: mailOptions.cc || '',
          subject, body: html, errorMessage: 'No mail transport configured',
          createdAt: new Date().toISOString(), retryCount: 0, status: 'PENDING'
        });
        return { success: false, error: 'No mail transport configured' };
      }
      await transport.sendMail(mailOptions);
      LOG.info(`Email sent to ${mailOptions.to} — subject: ${subject}`);
      return { success: true };
    });
  } catch (err) {
    const safe = safeMailFailure(err);
    LOG.error('Email send failed, storing for retry:', safe);
    const { FailedEmails } = cds.entities('com.sap.developers.ims');
    // mailOptions may be undefined if the throw came from getTransporter()
    // before we built it. Fall back to the inputs in that case.
    const queueTo = mailOptions?.to ?? (Array.isArray(to) ? to.join(', ') : to);
    const queueCc = mailOptions?.cc ?? (cc?.length ? (Array.isArray(cc) ? cc.join(', ') : cc) : '');
    await INSERT.into(FailedEmails).entries({
      to: queueTo,
      cc: queueCc || '',
      subject,
      body: html,
      errorMessage: safe,
      createdAt: new Date().toISOString(),
      retryCount: 0,
      status: 'PENDING'
    });
    return { success: false, error: safe };
  }
}

export async function retryFailedEmails() {
  const LOG = cds.log('mail');
  const { FailedEmails } = cds.entities('com.sap.developers.ims');
  const pending = await SELECT.from(FailedEmails).where({ status: 'PENDING' });

  let retried = 0;
  for (const msg of pending) {
    if (msg.retryCount >= msg.maxRetries) {
      await UPDATE(FailedEmails, msg.ID).set({ status: 'FAILED_PERMANENTLY' });
      continue;
    }
    try {
      await withTransport(async (transport, fromAddress) => {
        await transport.sendMail({
          from: fromAddress,
          to: msg.to,
          cc: msg.cc || undefined,
          subject: msg.subject,
          html: msg.body
        });
        await DELETE.from(FailedEmails, msg.ID);
        retried++;
      });
    } catch (err) {
      const newCount = msg.retryCount + 1;
      const update = { retryCount: newCount };
      if (newCount >= msg.maxRetries) update.status = 'FAILED_PERMANENTLY';
      await UPDATE(FailedEmails, msg.ID).set(update);
      LOG.warn(`Email retry failed (${newCount}/${msg.maxRetries}):`, safeMailFailure(err));
    }
  }
  LOG.info(`Retried ${retried}/${pending.length} failed emails`);
  return retried;
}

/** Test-only: clear cached transporter so unit tests can swap credstore mocks. */
export function _resetForTests() {
  _state.generation++;
  _state.transporter = null;
  _state.resolvedAt = 0;
  _state.fromAddress = null;
  _state.transportEpoch = null; _state.transportSources = {}; _state.sourceKind = 'unknown'; _state.activeSends.clear();
}

/** Test-only: expose getTransporter so unit tests can assert on the resolved transport. */
export async function _getTransporterForTests() {
  return (await getTransportRecord())?.transport ?? null;
}
