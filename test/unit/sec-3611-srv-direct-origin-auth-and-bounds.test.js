// test/unit/sec-3611-srv-direct-origin-auth-and-bounds.test.js
//
// Security regression coverage for #3611:
//   - Direct-origin CAP auth + private no-store caching on /api/qrcode and /api/media-diet/my-picks
//   - Optional JWT/basic auth resolution + anonymous fallback on /api/recommendations
//   - /mcp-admin cross-site Sec-Fetch-Site / Origin rejection
//   - RP_MOUNTS (/mcp/admin, /mcp/graph) wrapped with cds.middlewares.before/after
//     so /mcp-admin and /mcp-pat/admin populate cds.context.user and enforce Admin
//   - Pre-auth contentAuthMiddleware ordering BEFORE express.json(...) on /content/*
//     and /build/repo-catalog in both srv/server.js and srv-qa/server.js, plus
//     64kb limit on /content/rollback
//   - Bounded gunzipSync (MAX_DECOMPRESSED_CONTENT_BYTES = 25 MB) returning 413 on
//     oversized decompressed payloads and 400 on corrupt gzip

import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import cds from '@sap/cds';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createHash, randomBytes } from 'node:crypto';
import { MAX_DECOMPRESSED_CONTENT_BYTES } from '../../packages/content/content-publish-session.js';
import { invalidateSecret } from '../../packages/core/secret-resolver.js';

const project = cds.test('serve', '--project', '.', '--in-memory');

const API_KEY = 'sec-3611-content-api-key';
const ADMIN_AUTH = { auth: { username: 'admin', password: 'admin' } };
const PLAIN_AUTH = { auth: { username: 'bob', password: 'bob' } };

const MCP_HEADERS = {
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
};

const MCP_INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'sec-3611-test', version: '1.0.0' },
  },
};

describe('security(#3611): direct-origin CAP auth, MCP compose auth/CSRF, and pre-auth/gzip bounds', () => {
  beforeAll(async () => {
    process.env.CONTENT_API_KEY = API_KEY;
    invalidateSecret('CONTENT_API_KEY');
  });

  afterEach(() => {
    process.env.CONTENT_API_KEY = API_KEY;
    invalidateSecret('CONTENT_API_KEY');
  });

  describe('GET /api/qrcode, /api/media-diet/my-picks, and /api/recommendations', () => {
    it('GET /api/qrcode rejects anonymous callers with 401 and sets private, no-store when authenticated', async () => {
      const anon = await project.axios.get('/api/qrcode?imsId=1&type=TUTORIAL&eventId=10', {
        validateStatus: () => true,
      });
      expect(anon.status).toBe(401);

      const authed = await project.axios.get('/api/qrcode?imsId=1&type=TUTORIAL&eventId=10', {
        ...PLAIN_AUTH,
        responseType: 'arraybuffer',
        validateStatus: () => true,
      });
      expect(authed.status).toBe(200);
      expect(authed.headers['cache-control']).toBe('private, no-store');
      expect(authed.headers['content-type']).toContain('image/png');
    });

    it('GET /api/media-diet/my-picks rejects anonymous callers with 401 and serves private, no-store when authenticated', async () => {
      const anon = await project.axios.get('/api/media-diet/my-picks', {
        validateStatus: () => true,
      });
      expect(anon.status).toBe(401);

      const authed = await project.axios.get('/api/media-diet/my-picks', {
        ...PLAIN_AUTH,
        validateStatus: () => true,
      });
      expect(authed.status).toBe(200);
      expect(authed.headers['cache-control']).toBe('private, no-store');
      expect(authed.data).toEqual(expect.objectContaining({ channels: expect.any(Array) }));
    });

    it('GET /api/recommendations allows anonymous callers and resolves cds.context.user when authenticated', async () => {
      const { Tutorials, ContentManifest } = cds.entities('com.sap.developers.ims');
      const slug = 'sec-3611-rec-tut';
      await DELETE.from(Tutorials).where({ slug });
      await INSERT.into(Tutorials).entries({
        ID: cds.utils.uuid(),
        slug,
        title: 'Sec 3611 Tutorial',
        primaryTag: 'CAP',
        status: 'ACTIVE',
      });
      await DELETE.from(ContentManifest);
      await INSERT.into(ContentManifest).entries({
        version: 9001,
        status: 'ACTIVE',
        slug,
        fileCount: 1,
        totalSizeBytes: 10,
      });

      const anon = await project.axios.get(`/api/recommendations?slug=${slug}`, {
        validateStatus: () => true,
      });
      expect(anon.status).toBe(200);
      expect(anon.headers['cache-control']).toBe('no-store');
      expect(anon.data.personalized).toBe(false);

      const authed = await project.axios.get(`/api/recommendations?slug=${slug}`, {
        ...PLAIN_AUTH,
        validateStatus: () => true,
      });
      expect(authed.status).toBe(200);
      expect(authed.headers['cache-control']).toBe('no-store');
    });
  });

  describe('/mcp-admin CSRF defense-in-depth & RP_MOUNTS CAP auth/PAT enforcement', () => {
    it('rejects cross-site browser POSTs on /mcp-admin via Sec-Fetch-Site or disallowed Origin', async () => {
      const crossSite = await project.axios.post('/mcp-admin', MCP_INITIALIZE, {
        ...ADMIN_AUTH,
        headers: { ...MCP_HEADERS, 'Sec-Fetch-Site': 'cross-site' },
        validateStatus: () => true,
      });
      expect(crossSite.status).toBe(403);

      const evilOrigin = await project.axios.post('/mcp-admin', MCP_INITIALIZE, {
        ...ADMIN_AUTH,
        headers: { ...MCP_HEADERS, Origin: 'https://evil.example' },
        validateStatus: () => true,
      });
      expect(evilOrigin.status).toBe(403);

      const nullOrigin = await project.axios.post('/mcp-admin', MCP_INITIALIZE, {
        ...ADMIN_AUTH,
        headers: { ...MCP_HEADERS, Origin: 'null' },
        validateStatus: () => true,
      });
      expect(nullOrigin.status).toBe(403);
    });

    it('allows /mcp-admin POST when Origin matches req.headers.host or allowedCorsOrigins', async () => {
      const serverUrl = new URL(project.url);
      const sameHost = await project.axios.post('/mcp-admin', MCP_INITIALIZE, {
        ...ADMIN_AUTH,
        headers: { ...MCP_HEADERS, Origin: `${serverUrl.protocol}//${serverUrl.host}` },
        validateStatus: () => true,
      });
      expect(sameHost.status).toBe(200);

      const allowedCors = await project.axios.post('/mcp-admin', MCP_INITIALIZE, {
        ...ADMIN_AUTH,
        headers: { ...MCP_HEADERS, Origin: 'http://localhost:1313' },
        validateStatus: () => true,
      });
      expect(allowedCors.status).toBe(200);
    });

    it('enforces CAP auth + Admin role on both /mcp-admin and direct /mcp/admin', async () => {
      for (const path of ['/mcp-admin', '/mcp/admin']) {
        const anon = await project.axios.post(path, MCP_INITIALIZE, {
          headers: MCP_HEADERS,
          validateStatus: () => true,
        });
        expect(anon.status).toBe(401);

        const nonAdmin = await project.axios.post(path, MCP_INITIALIZE, {
          ...PLAIN_AUTH,
          headers: MCP_HEADERS,
          validateStatus: () => true,
        });
        expect(nonAdmin.status).toBe(403);

        const admin = await project.axios.post(path, MCP_INITIALIZE, {
          ...ADMIN_AUTH,
          headers: MCP_HEADERS,
          validateStatus: () => true,
        });
        expect(admin.status).toBe(200);
      }
    });

    it('populates cds.context.user via pinPatUserToContext on /mcp-pat/admin and enforces Admin', async () => {
      const { Users, AdminGrants, PATs } = cds.entities('com.sap.developers.ims');
      const adminUserId = cds.utils.uuid();
      const plainUserId = cds.utils.uuid();

      await INSERT.into(Users).entries([
        { ID: adminUserId, uuid: cds.utils.uuid(), sapId: 'I993611', email: 'admin3611@sap.example' },
        { ID: plainUserId, uuid: cds.utils.uuid(), sapId: 'I993612', email: 'plain3611@sap.example' },
      ]);
      await INSERT.into(AdminGrants).entries({
        ID: cds.utils.uuid(),
        user_ID: adminUserId,
        grantedBy: 'test',
        grantedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });

      const adminPatRaw = `pat_${randomBytes(4).toString('hex')}_${randomBytes(24).toString('base64url')}`;
      const plainPatRaw = `pat_${randomBytes(4).toString('hex')}_${randomBytes(24).toString('base64url')}`;
      await INSERT.into(PATs).entries([
        {
          ID: cds.utils.uuid(),
          user_ID: adminUserId,
          name: 'admin-pat-3611',
          hashHex: createHash('sha256').update(adminPatRaw).digest('hex'),
          scopes: ['read', 'admin'],
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
        {
          ID: cds.utils.uuid(),
          user_ID: plainUserId,
          name: 'plain-pat-3611',
          hashHex: createHash('sha256').update(plainPatRaw).digest('hex'),
          scopes: ['read'],
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      ]);

      const nonAdminPatRes = await project.axios.post('/mcp-pat/admin', MCP_INITIALIZE, {
        headers: { ...MCP_HEADERS, Authorization: `Bearer ${plainPatRaw}` },
        validateStatus: () => true,
      });
      expect(nonAdminPatRes.status).toBe(403);

      const adminPatRes = await project.axios.post('/mcp-pat/admin', MCP_INITIALIZE, {
        headers: { ...MCP_HEADERS, Authorization: `Bearer ${adminPatRaw}` },
        validateStatus: () => true,
      });
      expect(adminPatRes.status).toBe(200);
    });
  });

  describe('Pre-auth contentAuthMiddleware ordering & /content/rollback 64kb limit', () => {
    it('rejects unauthenticated malformed/oversized JSON with 401 BEFORE express.json parses body, and caps /content/rollback at 64kb', async () => {
      // Malformed JSON without auth: if express.json ran first it would return 400;
      // with contentAuthMiddleware first, unauthenticated requests are rejected 401 immediately.
      for (const path of ['/content/publish', '/content/publish/append', '/content/rollback', '/build/repo-catalog', '/ops/deploy-event']) {
        const res = await fetch(`${project.url}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{"broken-json',
        });
        expect(res.status, `expected pre-auth 401 on ${path}`).toBe(401);
      }

      // Authenticated oversized (>64kb) body on /content/rollback returns 413.
      const bigBody = JSON.stringify({ pad: 'x'.repeat(80 * 1024) });
      const authedTooBig = await fetch(`${project.url}/content/rollback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${API_KEY}`,
        },
        body: bigBody,
      });
      expect(authedTooBig.status).toBe(413);
    });

    it('places contentAuthMiddleware before express.json on every bearer-protected POST in srv/server.js and srv-qa/server.js', () => {
      const root = resolve(import.meta.dirname, '../..');
      for (const rel of ['srv/server.js', 'srv-qa/server.js']) {
        const src = readFileSync(resolve(root, rel), 'utf8');
        // Match every app.post(...) call (possibly multiline) that references contentAuthMiddleware
        const postCalls = src.match(/app\.post\s*\([\s\S]*?\);/g) || [];
        let checked = 0;
        for (const call of postCalls) {
          if (!call.includes('contentAuthMiddleware') || !call.includes('express.json')) continue;
          checked++;
          const authIdx = call.indexOf('contentAuthMiddleware');
          const jsonIdx = call.indexOf('express.json');
          expect(authIdx, `${rel}: contentAuthMiddleware must precede express.json in:\n${call}`).toBeLessThan(jsonIdx);
          if (call.includes("'/content/rollback'")) {
            expect(call, `${rel}: /content/rollback must set 64kb limit`).toMatch(/express\.json\(\s*\{\s*limit:\s*['"]64kb['"]\s*\}\s*\)/);
          }
        }
        expect(checked).toBeGreaterThan(0);
      }
    });
  });

  describe('Bounded gunzipSync (MAX_DECOMPRESSED_CONTENT_BYTES = 25 MB)', () => {
    it('exports MAX_DECOMPRESSED_CONTENT_BYTES = 25 MB and rejects >25 MB gzip bombs with 413 on /content/publish and /content/publish/append', async () => {
      expect(MAX_DECOMPRESSED_CONTENT_BYTES).toBe(25 * 1024 * 1024);

      const { JobLocks, ContentManifest, ContentFiles } = cds.entities('com.sap.developers.ims');
      await DELETE.from(JobLocks);
      await DELETE.from(ContentManifest);
      await DELETE.from(ContentFiles);

      // 25 MB + 1 KB of zeros compresses to ~25 KB in ~5 ms
      const bombB64 = gzipSync(Buffer.alloc(MAX_DECOMPRESSED_CONTENT_BYTES + 1024, 0)).toString('base64');

      const pubRes = await project.axios.post(
        '/content/publish',
        { trigger: 'bomb-test', files: { 'bomb-slug': bombB64 } },
        { headers: { Authorization: `Bearer ${API_KEY}` }, validateStatus: () => true },
      );
      expect(pubRes.status).toBe(413);
      expect(pubRes.data.error).toMatch(/exceeds/i);

      const corruptRes = await project.axios.post(
        '/content/publish',
        { trigger: 'corrupt-test', files: { 'corrupt-slug': Buffer.from('not-gzip-bytes').toString('base64') } },
        { headers: { Authorization: `Bearer ${API_KEY}` }, validateStatus: () => true },
      );
      expect(corruptRes.status).toBe(400);

      // Chunked begin -> append path
      await DELETE.from(JobLocks);
      const beginRes = await project.axios.post(
        '/content/publish/begin',
        { trigger: 'bomb-session', expectedSlugCount: 1 },
        { headers: { Authorization: `Bearer ${API_KEY}` } },
      );
      const { sessionId } = beginRes.data;

      const appendBomb = await project.axios.post(
        '/content/publish/append',
        { sessionId, files: { 'bomb-slug': bombB64 } },
        { headers: { Authorization: `Bearer ${API_KEY}` }, validateStatus: () => true },
      );
      expect(appendBomb.status).toBe(413);
      expect(appendBomb.data.error).toMatch(/exceeds/i);

      const appendCorrupt = await project.axios.post(
        '/content/publish/append',
        { sessionId, files: { 'corrupt-slug': Buffer.from('not-gzip-bytes').toString('base64') } },
        { headers: { Authorization: `Bearer ${API_KEY}` }, validateStatus: () => true },
      );
      expect(appendCorrupt.status).toBe(400);

      await project.axios.post(
        '/content/publish/abort',
        { sessionId, reason: 'test cleanup' },
        { headers: { Authorization: `Bearer ${API_KEY}` }, validateStatus: () => true },
      );
    });
  });
});
