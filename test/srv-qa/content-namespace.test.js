import './_setup.js';
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import cds from '@sap/cds';
import { gzipSync } from 'node:zlib';
import { createSessionHelpers } from '../../packages/content/content-publish-session.js';
import { createContentHandlers } from '../../packages/content/content-store.js';
import { setContentDeltaNamespace, refreshContentDeltaFlags } from '@tutorials/core/content-delta-flags.js';

cds.test('serve', 'srv-qa/search-service.cds', '--in-memory');
const namespace = 'com.sap.developers.ims.qa';
const handlers = createContentHandlers({ namespace, skipMetadataUpsert: true });
const response = () => ({ setHeader() {}, json(body) { this.body = body; return this; }, status(code) { this.statusCode = code; return this; } });

describe('QA content namespace isolation', () => {
  beforeAll(async () => {
    setContentDeltaNamespace(namespace);
    const { Tutorials, ContentFiles, ContentCurrent, ContentManifest } = cds.entities(namespace);
    expect(cds.model.definitions[namespace + '.TaskRecords']).toBeUndefined();
    await INSERT.into(Tutorials).entries([
      { ID: cds.utils.uuid(), slug: 'active-qa', status: 'ACTIVE' },
      { ID: cds.utils.uuid(), slug: 'Inactive-QA', status: 'INACTIVE' }
    ]);
    await INSERT.into(ContentManifest).entries({ version: 777, status: 'ACTIVE', trigger: 'test', hugoVersion: 'test' });
    for (const [slug, sourceHash] of [['active-qa', 'aaa'], ['inactive-qa', 'bbb']]) {
      const entry = { slug, sourceHash, contentHash: 'hash', content: gzipSync('test'), sizeBytes: 4, compressedBytes: 24, mimeType: 'text/html' };
      await INSERT.into(ContentFiles).entries({ ...entry, version: 777 });
      await INSERT.into(ContentCurrent).entries({ ...entry, sourceVersion: 777 });
    }
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([false, true])('reads QA source hashes with delta read=%s and filters inactive mixed-case slugs', async read => {
    const { ImsConfig } = cds.entities(namespace);
    await DELETE.from(ImsConfig).where({ key: 'content.delta.read' });
    await INSERT.into(ImsConfig).entries({ ID: cds.utils.uuid(), key: 'content.delta.read', value: String(read) });
    await refreshContentDeltaFlags();
    const res = response();
    await handlers.sourceHashesHandler({}, res);
    expect(res.statusCode).toBeUndefined();
    expect(res.body).toEqual({ 'active-qa': 'aaa' });
  });

  it('reads excluded slugs from QA Tutorials without a main schema', async () => {
    const res = response();
    await handlers.excludedSlugsHandler({}, res);
    expect(res.body).toEqual({ slugs: ['inactive-qa'] });
  });

  it.each([false, true])('uses QA physical tables for HANA hash reads with delta read=%s', async read => {
    const { ImsConfig } = cds.entities(namespace);
    await UPDATE(ImsConfig).set({ value: String(read) }).where({ key: 'content.delta.read' });
    await refreshContentDeltaFlags();
    const sql = [];
    vi.spyOn(cds.connect, 'to').mockResolvedValue({ options: { kind: 'hana' }, run: async query => { sql.push(query); return []; } });
    await handlers.sourceHashesHandler({}, response());
    await handlers.excludedSlugsHandler({}, response());
    const statements = sql.filter(query => typeof query === 'string');
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain(read ? 'COM_SAP_DEVELOPERS_IMS_QA_CONTENTCURRENT' : 'COM_SAP_DEVELOPERS_IMS_QA_CONTENTFILES');
    for (const query of statements) {
      expect(query).toContain('COM_SAP_DEVELOPERS_IMS_QA_TUTORIALS');
      expect(query).not.toContain('"COM_SAP_DEVELOPERS_IMS_TUTORIALS"');
    }
  });

  it('commits a QA publish for a known tutorial without accessing user-progress tables', async () => {
    const helpers = createSessionHelpers({ namespace });
    const session = await helpers.beginPublishSession({ trigger: 'test', hugoVersion: 'test', expectedSlugCount: 1, initiator: 'test' });
    await helpers.appendToSession({ sessionId: session.sessionId, files: { 'active-qa': gzipSync('<html>updated</html>').toString('base64') } });
    await helpers.commitSession({ sessionId: session.sessionId });
    const { ContentManifest } = cds.entities(namespace);
    const active = await SELECT.one.from(ContentManifest).where({ status: 'ACTIVE' });
    expect(active.version).not.toBe(777);
  });
});
