import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
const { readRecord, createTransport, serviceCredentials, logger } = vi.hoisted(() => ({
  readRecord: vi.fn(), createTransport: vi.fn(), serviceCredentials: vi.fn(), logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../../packages/core/credstore.js', () => ({ readSecretRecord: readRecord }));
vi.mock('../../srv/lib/secret-resolver.js', () => import('../../packages/core/secret-resolver.js'));
vi.mock('nodemailer', () => ({ createTransport, default: { createTransport } }));
vi.mock('@sap/cds', () => ({ default: { log: () => logger, entities: () => ({ FailedEmails: { name: 'fixture-FailedEmails' } }) } }));
vi.mock('@sap/xsenv', () => ({ default: { loadEnv: vi.fn(), serviceCredentials } }));
vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }), spawn: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
import * as resolver from '../../packages/core/secret-resolver.js';
import { sendNotificationEmail, retryFailedEmails, mailTransportSnapshot, _resetForTests as resetMail, _getTransporterForTests } from '../../srv/lib/mail-client.js';

const ALIASES = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_FROM', 'SMTP_PASS'];
const PASS = 'fixture-private-smtp-password', NEW = 'fixture-replacement-smtp-password', OLD_ID = randomUUID(), NEW_ID = randomUUID();
const INPUT = { to: ['receiver@example.test'], cc: [], subject: 'fixture subject', level: 0, variables: {} };
let config, clock, queue, updates, deleted, pending;
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
beforeEach(() => {
  resolver._resetForTests(); resetMail(); readRecord.mockReset(); createTransport.mockReset(); serviceCredentials.mockReset();
  logger.info.mockClear(); logger.warn.mockClear(); logger.error.mockClear();
  clock = Date.parse('2026-11-30T12:00:00.000Z'); vi.spyOn(Date, 'now').mockImplementation(() => clock);
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  for (const alias of ALIASES) vi.stubEnv(alias, '');
  config = { SMTP_HOST: 'smtp.example.test', SMTP_PORT: '587', SMTP_USER: 'fixture-user', SMTP_FROM: 'old-from@example.test', SMTP_PASS: PASS };
  readRecord.mockImplementation(async alias => ({ value: config[alias] ?? null, source: { recordId: OLD_ID, value: PASS, bindingIdentityVerified: true } }));
  createTransport.mockImplementation(() => ({ sendMail: vi.fn().mockResolvedValue({ messageId: 'fixture-id' }), close: vi.fn() }));
  serviceCredentials.mockImplementation(() => { throw new Error('No live mail binding permitted'); });
  queue = []; updates = []; deleted = []; pending = [];
  vi.stubGlobal('INSERT', { into: () => ({ entries: async row => { queue.push(row); return 1; } }) });
  vi.stubGlobal('SELECT', { from: () => ({ where: async () => pending }) });
  vi.stubGlobal('UPDATE', (_entity, id) => ({ set: async row => { updates.push({ id, row }); return 1; } }));
  vi.stubGlobal('DELETE', { from: async (_entity, id) => { deleted.push(id); return 1; } });
});
afterEach(() => { resetMail(); resolver._resetForTests(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('actual cached SMTP transport/send/retry lifetime observations', () => {
  it('captures private source observations once without changing config/defaults or the five-minute transport cache', async () => {
    const a = await _getTransporterForTests(), b = await _getTransporterForTests(); expect(a).toBe(b); expect(createTransport).toHaveBeenCalledOnce();
    expect(createTransport.mock.calls[0][0]).toEqual({ host: config.SMTP_HOST, port: 587, secure: false, auth: { user: config.SMTP_USER, pass: PASS } });
    const state = mailTransportSnapshot(); expect(Object.keys(state.sources)).toEqual(ALIASES); expect(state.sources.SMTP_PASS.source.recordId).toBe(OLD_ID);
    expect(JSON.stringify(state)).not.toContain(PASS); expect(state).toMatchObject({ identityVerified: false, poolDrainVerified: false, operationalReady: false });
    expect(readRecord).toHaveBeenCalledTimes(5);
  });
  it('keeps sends linked to the cached old transport even when the password resolver is invalidated', async () => {
    const transport = await _getTransporterForTests(), held = deferred(), began = deferred();
    transport.sendMail.mockImplementation(async () => { began.resolve(); await held.promise; });
    resolver.invalidateSecret('SMTP_PASS'); readRecord.mockImplementation(async alias => ({ value: alias === 'SMTP_PASS' ? NEW : config[alias], source: { recordId: NEW_ID } }));
    await resolver.resolveSecret('SMTP_PASS'); const work = sendNotificationEmail(INPUT); await began.promise;
    const state = mailTransportSnapshot(); expect(state.activeSends[0].sources.SMTP_PASS.source.recordId).toBe(OLD_ID);
    expect(resolver.secretResolutionSnapshot('SMTP_PASS').source.recordId).toBe(NEW_ID); expect(createTransport).toHaveBeenCalledOnce();
    held.resolve(); expect(await work).toEqual({ success: true }); expect(mailTransportSnapshot().activeSends).toEqual([]); expect(transport.close).not.toHaveBeenCalled();
  });
  it('retains old send/from/source metadata while expiry creates a new transport for new work', async () => {
    const oldTransport = await _getTransporterForTests(), held = deferred(), began = deferred();
    oldTransport.sendMail.mockImplementation(async () => { began.resolve(); await held.promise; });
    const oldWork = sendNotificationEmail(INPUT); await began.promise; const old = mailTransportSnapshot().activeSends[0];
    clock += 300001; config.SMTP_PASS = NEW; config.SMTP_FROM = 'new-from@example.test';
    readRecord.mockImplementation(async alias => ({ value: config[alias], source: { recordId: NEW_ID } }));
    expect(await sendNotificationEmail(INPUT)).toEqual({ success: true }); const state = mailTransportSnapshot();
    expect(state.transportEpoch).not.toBe(old.transportEpoch); expect(state.activeSends[0]).toEqual(old);
    expect(oldTransport.sendMail.mock.calls[0][0].from).toBe('old-from@example.test');
    expect(createTransport.mock.results[1].value.sendMail.mock.calls[0][0].from).toBe('new-from@example.test');
    held.resolve(); await oldWork; expect(mailTransportSnapshot().activeSends).toEqual([]); expect(oldTransport.close).not.toHaveBeenCalled();
  });
  it('counts concurrent sends on the same cached transport until each awaited send settles', async () => {
    const transport = await _getTransporterForTests(), a = deferred(), b = deferred(), began = deferred(); let count = 0;
    transport.sendMail.mockImplementation(async () => { const slot = ++count; if (slot === 2) began.resolve(); await (slot === 1 ? a.promise : b.promise); });
    const first = sendNotificationEmail(INPUT), second = sendNotificationEmail(INPUT); await began.promise; expect(mailTransportSnapshot().activeSends[0].count).toBe(2);
    a.resolve(); await first; expect(mailTransportSnapshot().activeSends[0].count).toBe(1); b.resolve(); await second; expect(mailTransportSnapshot().activeSends).toEqual([]);
  });
  it('queues send failures with safe diagnostics instead of a credential-bearing SMTP response', async () => {
    const transport = await _getTransporterForTests(); transport.sendMail.mockRejectedValue(Object.assign(new Error(`AUTH failed for ${PASS}`), { code: 'EAUTH' }));
    const result = await sendNotificationEmail(INPUT); expect(result.success).toBe(false); expect(result.error).toContain('EAUTH'); expect(result.error).not.toContain(PASS);
    expect(queue[0]).toMatchObject({ to: 'receiver@example.test', subject: INPUT.subject, status: 'PENDING', retryCount: 0 });
    expect(JSON.stringify(queue)).not.toContain(PASS); expect(JSON.stringify(logger.error.mock.calls)).not.toContain(PASS); expect(mailTransportSnapshot().activeSends).toEqual([]);
  });
  it('preserves retry/delete/max-retry behavior with the selected transport lifetime', async () => {
    pending = [{ ID: 'fixture-one', to: 'receiver@example.test', subject: 'retry', body: '<p>fixture</p>', retryCount: 0, maxRetries: 3 },
      { ID: 'fixture-expired', retryCount: 3, maxRetries: 3 }];
    const transport = await _getTransporterForTests(), held = deferred(), began = deferred();
    transport.sendMail.mockImplementation(async () => { began.resolve(); await held.promise; });
    const retry = retryFailedEmails(); await began.promise; expect(mailTransportSnapshot().activeSends[0].count).toBe(1);
    held.resolve(); expect(await retry).toBe(1); expect(deleted).toEqual(['fixture-one']); expect(updates[0]).toEqual({ id: 'fixture-expired', row: { status: 'FAILED_PERMANENTLY' } });
    expect(mailTransportSnapshot().activeSends).toEqual([]);
  });
  it('retains retry counters and omits private errors when a retry fails', async () => {
    pending = [{ ID: 'fixture-one', to: 'receiver@example.test', subject: 'retry', body: '<p>fixture</p>', retryCount: 1, maxRetries: 3 }];
    const transport = await _getTransporterForTests(); transport.sendMail.mockRejectedValue(new Error(PASS));
    expect(await retryFailedEmails()).toBe(0); expect(updates[0].row.retryCount).toBe(2); expect(deleted).toEqual([]);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(PASS); expect(mailTransportSnapshot().activeSends).toEqual([]);
  });
  it('preserves no-config retry queueing and legacy binding fallback without claiming known secret sources', async () => {
    readRecord.mockResolvedValue(null); expect(await sendNotificationEmail(INPUT)).toMatchObject({ success: false, error: 'No mail transport configured' });
    expect(queue).toHaveLength(1); expect(createTransport).not.toHaveBeenCalled(); expect(mailTransportSnapshot().activeSends).toEqual([]);
    serviceCredentials.mockReturnValue({ mail_host: 'binding.example.test', mail_port: 465, mail_user: 'fixture', mail_password: PASS });
    expect(await sendNotificationEmail(INPUT)).toEqual({ success: true }); expect(mailTransportSnapshot()).toMatchObject({ sourceKind: 'managed-mail-binding', sources: {}, identityVerified: false });
    expect(JSON.stringify(mailTransportSnapshot())).not.toContain(PASS);
  });
  it('returns defensive metadata, not transporter/auth fields, credentials or fingerprints', async () => {
    await _getTransporterForTests(); const state = mailTransportSnapshot(); state.sources.SMTP_PASS.source.recordId = NEW_ID;
    expect(mailTransportSnapshot().sources.SMTP_PASS.source.recordId).toBe(OLD_ID); expect(state.transport).toBeUndefined();
    expect(state.auth).toBeUndefined(); expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
