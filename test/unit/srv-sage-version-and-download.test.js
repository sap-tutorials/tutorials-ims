// test/unit/srv-sage-version-and-download.test.js
//
// Issue #3448: Verifies the isolated srv-sage CDS model and Express routes:
// 1. srv-sage's compiled CSN includes BOTH SageReleases AND TutorialAssets +
//    TutorialAssets.content (Attachments composition) so attachment-store.cjs
//    works in deployed tutorials-srv-sage.
// 2. srv-sage serves anonymous GET /api/sage/version, fails closed (401) on
//    unauthenticated GET /api/sage/releases/:version/download, enforces
//    HTTP 426 Upgrade Required on /author/* when X-Sage-Version < minRequiredVersion,
//    and streams .vsix binaries cleanly through attachment-store.cjs.

import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');

describe('srv-sage model & version/download route wiring (#3448)', () => {
  it('includes SageReleases and TutorialAssets.content in srv-sage compiled model', () => {
    const script = String.raw`
      const cds = require('@sap/cds');
      (async () => {
        const m = cds.linked(await cds.load(['srv-sage']));
        const defs = m.definitions;
        process.stdout.write(JSON.stringify({
          hasSageReleases: Boolean(defs['com.sap.developers.ims.SageReleases']),
          hasIsRequired: Boolean(defs['com.sap.developers.ims.SageReleases']?.elements?.isRequired),
          hasTutorialAssets: Boolean(defs['com.sap.developers.ims.TutorialAssets']),
          hasTutorialAssetsContent: Boolean(defs['com.sap.developers.ims.TutorialAssets.content']),
        }));
      })().catch((e) => { console.error(e); process.exitCode = 1; });
    `;
    const out = JSON.parse(execFileSync(process.execPath, ['-e', script], {
      cwd: root,
      encoding: 'utf8',
      timeout: 30_000,
    }));
    expect(out).toEqual({
      hasSageReleases: true,
      hasIsRequired: true,
      hasTutorialAssets: true,
      hasTutorialAssetsContent: true,
    });
  });

  it('serves anonymous /api/sage/version, gates download (401), enforces 426 on /author/*, and streams via attachment-store', () => {
    const script = String.raw`
      const cds = require('@sap/cds');
      const path = require('node:path');
      const fs = require('node:fs');
      const os = require('node:os');
      const { pathToFileURL } = require('node:url');
      process.env.CDS_LOG_LEVEL = 'error';
      (async () => {
        await cds.plugins;
        cds.env.requires.db = { kind: 'sqlite', credentials: { url: ':memory:' } };
        cds.env.requires.auth = { kind: 'mocked', users: { author: { id: 'author', roles: ['authenticated-user', 'Tutorial.Author'] } } };
        cds.env.requires.attachments = { kind: 'attachments-db', impl: '@cap-js/attachments/srv/attachments/basic', scan: false };
        cds.env.requires.malwareScanner = { kind: 'malwareScanner-mocked', impl: '@cap-js/attachments/srv/malware-scanner/malwareScanner-mocked' };

        const model = await cds.load(['srv-sage', 'db', 'db/sqlite']);
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'srv-sage-ver-'));
        const modelFile = path.join(tempDir, 'model.csn');
        fs.writeFileSync(modelFile, JSON.stringify(model));
        await cds.deploy(model).to('sqlite::memory:', { silent: true });

        const startSage = (await import(pathToFileURL(path.resolve('srv-sage/server.js')).href)).default;
        const httpSrv = await startSage({ from: modelFile, port: 0, silent: true });
        try {
          const base = 'http://127.0.0.1:' + httpSrv.address().port;
          const { SageReleases } = cds.entities('com.sap.developers.ims');
          const srcUrl = 'https://developers.sap.com/sage-releases/2.2.0/sage-tutorial-extension-2.2.0.vsix';

          await cds.db.run(cds.ql.INSERT.into(SageReleases).entries({
            ID: '11111111-1111-1111-1111-111111111111',
            version: '2.2.0',
            title: 'SAGE 2.2.0',
            releaseNotes: '**Required** migration',
            isLatest: true,
            isRequired: true,
            hasAsset: true,
            filename: 'sage-tutorial-extension-2.2.0.vsix',
            contentHash: 'a'.repeat(64),
            sourceUrl: srcUrl,
            byteSize: 22,
          }));

          // 1. Anonymous GET /api/sage/version works even with old X-Sage-Version header
          const verRes = await fetch(base + '/api/sage/version?current=2.1.1', {
            headers: { 'X-Sage-Version': '2.1.1' },
          });
          const verJson = await verRes.json();

          // 2. /healthz is exempt even with old X-Sage-Version
          const healthRes = await fetch(base + '/healthz', {
            headers: { 'X-Sage-Version': '2.1.1' },
          });

          // 3. /api/sage/releases/latest/download is exempt from 426 and fails closed 401 without IAS binding
          const dlRes = await fetch(base + '/api/sage/releases/latest/download', {
            headers: { 'X-Sage-Version': '2.1.1' },
          });

          // 4. /author/Tags rejects outdated X-Sage-Version with HTTP 426
          const gateRes = await fetch(base + '/author/Tags', {
            headers: { 'X-Sage-Version': '2.1.1' },
          });
          const gateJson = await gateRes.json();

          // 5. /author/Tags with up-to-date X-Sage-Version passes gate (not 426)
          const okVerRes = await fetch(base + '/author/Tags', {
            headers: { 'X-Sage-Version': '2.2.0' },
          });

          // 6. Verify attachment-store.cjs put/getStream works end-to-end against srv-sage's model
          const attachmentStore = require('./srv-sage/lib/attachment-store.cjs');
          const fakeVsix = Buffer.from('PK\x03\x04SRV-SAGE-VSIX-2.2.0', 'utf8');
          await attachmentStore.put(srcUrl, {
            buffer: fakeVsix,
            mimeType: 'application/octet-stream',
            contentHash: 'a'.repeat(64),
            slug: 'sage-getting-started',
            channel: 'prod',
            filename: 'sage-tutorial-extension-2.2.0.vsix',
            byteSize: fakeVsix.length,
          });
          const got = await attachmentStore.getStream(srcUrl);
          const chunks = [];
          for await (const chunk of got.stream) chunks.push(chunk);
          const roundTripOk = Buffer.concat(chunks).equals(fakeVsix);

          process.stdout.write('\n__RESULT__:' + JSON.stringify({
            verStatus: verRes.status,
            verLatest: verJson.latestVersion,
            verRequired: verJson.updateRequired,
            healthStatus: healthRes.status,
            dlStatus: dlRes.status,
            gateStatus: gateRes.status,
            gateError: gateJson.error,
            gateMinReq: gateJson.minRequiredVersion,
            okVerStatus: okVerRes.status,
            roundTripOk,
          }) + '\n');
        } finally {
          await new Promise((r) => httpSrv.close(r));
          await cds.disconnect();
          fs.rmSync(tempDir, { recursive: true, force: true });
        }
      })().catch((e) => { console.error(e); process.exitCode = 1; });
    `;
    const rawOut = execFileSync(process.execPath, ['-e', script], {
      cwd: root,
      env: { ...process.env, NODE_ENV: 'test', CDS_ENV: 'development' },
      encoding: 'utf8',
      timeout: 60_000,
    });
    const line = rawOut.split(/\r?\n/).find((l) => l.startsWith('__RESULT__:'));
    expect(line).toBeTruthy();
    const out = JSON.parse(line.slice('__RESULT__:'.length));
    expect(out.verStatus).toBe(200);
    expect(out.verLatest).toBe('2.2.0');
    expect(out.verRequired).toBe(true);
    expect(out.healthStatus).toBe(200);
    expect(out.dlStatus).toBe(401);
    expect(out.gateStatus).toBe(426);
    expect(out.gateError).toBe('UPGRADE_REQUIRED');
    expect(out.gateMinReq).toBe('2.2.0');
    expect(out.okVerStatus).not.toBe(426);
    expect(out.roundTripOk).toBe(true);
  }, 60_000);
});
