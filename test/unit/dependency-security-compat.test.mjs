import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { patchBackgroundRemovalSource, backgroundRemovalSecurityPatch } from '../../scripts/lib/background-removal-security-patch.mjs';

const appRequire = createRequire(new URL('../../hugo-apps/package.json', import.meta.url));
const { z } = appRequire('zod');
// The application imports the published ESM entry; CJS is never shipped.
const esm = fs.readFileSync(new URL('../../hugo-apps/node_modules/@imgly/background-removal/dist/index.mjs', import.meta.url), 'utf8');
const patched = patchBackgroundRemovalSource(esm);
const schema = patched.slice(patched.indexOf('// src/schema.ts'), patched.indexOf('// src/inference.ts'));
const validate = new Function('z', 'package_default', 'crossOriginIsolated', schema + '\nreturn validateConfig;')(
  z, { name: '@imgly/background-removal', version: '1.7.0' }, true,
);

describe('patched image-processing configuration', () => {
  it('removes the embedded Zod 3 implementation from the shipped ESM', () => {
    expect(patched).not.toContain('/zod@3.24.2/');
    expect(patched).not.toContain('class ZodArray');
    expect(patched).toContain('import { z } from "zod"');
  });
  it('rejects changed upstream bundles pending review', () => {
    expect(() => patchBackgroundRemovalSource(esm + ' ')).toThrow(/Review/);
  });
  it('loads the reviewed module with Vite cache-query URLs', () => {
    const file = fileURLToPath(new URL('../../hugo-apps/node_modules/@imgly/background-removal/dist/index.mjs', import.meta.url));
    expect(backgroundRemovalSecurityPatch().load(file).code).toBe(patched);
    expect(backgroundRemovalSecurityPatch().load(file + '?v=cache').code).toBe(patched);
  });
  it('preserves model and nested output defaults', () => {
    expect(validate({})).toMatchObject({ model: 'isnet_fp16', output: { format: 'image/png', quality: 0.8 } });
    expect(validate(undefined)).toMatchObject({ model: 'isnet_fp16', output: { format: 'image/png', quality: 0.8 } });
  });
  it.each([['large', 'isnet'], ['small', 'isnet_quint8'], ['medium', 'isnet_fp16']])('preserves the %s model alias', (input, output) => {
    expect(validate({ model: input }).model).toBe(output);
  });
  it('preserves explicit image output options', () => {
    expect(validate({ model: 'isnet_quint8', output: { format: 'image/webp', quality: 0.6 } })).toMatchObject({ model: 'isnet_quint8', output: { format: 'image/webp', quality: 0.6 } });
  });
  it('validates callbacks and callback arguments', () => {
    const received = [];
    const config = validate({ progress: (...args) => { received.push(args); } });
    config.progress('model', 2, 4);
    expect(received).toEqual([['model', 2, 4]]);
    expect(() => config.progress('model', '2', 4)).toThrow();
    expect(() => validate({ progress: 'invalid' })).toThrow();
  });
  it('rejects malformed model and output configurations', () => {
    expect(() => validate({ model: 'unsupported' })).toThrow();
    expect(() => validate({ output: { format: 'text/html' } })).toThrow();
    expect(() => validate({ output: { quality: 'high' } })).toThrow();
  });
});

describe('patched runtime dependency compatibility', () => {
  it('uses actual patched upstream bytes inside the developer kit', async () => {
    const root = createRequire(new URL('../../package.json', import.meta.url));
    const kit = createRequire(root.resolve('@sap/cds-dk/package.json'));
    for (const [name, version] of Object.entries({ tar: '8.1.3', ws: '8.23.1' })) {
      expect(kit(name + '/package.json').version).toBe(version);
      expect(fs.readFileSync(kit.resolve(name))).toEqual(fs.readFileSync(root.resolve(name)));
    }
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'granite-dk-archive-'));
    try {
      const input = path.join(directory, 'input'); const output = path.join(directory, 'output');
      fs.mkdirSync(input); fs.mkdirSync(output);
      fs.writeFileSync(path.join(input, 'payload.txt'), 'patched developer kit');
      const archive = path.join(directory, 'payload.tgz');
      await kit('tar').c({ cwd: input, file: archive, gzip: true }, ['payload.txt']);
      await kit('tar').x({ cwd: output, file: archive });
      expect(fs.readFileSync(path.join(output, 'payload.txt'), 'utf8')).toBe('patched developer kit');
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });
  it('supports legacy callback and modern promise glob traversal', async () => {
    const require = createRequire(import.meta.url);
    const glob = require('glob');
    expect(typeof glob, require.resolve('glob')).toBe('function');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'granite-glob-'));
    try {
      fs.writeFileSync(path.join(directory, 'one.txt'), 'one');
      const callback = await new Promise((resolve, reject) => glob('*.txt', { cwd: directory }, (error, files) => error ? reject(error) : resolve(files)));
      expect(callback).toEqual(['one.txt']);
      expect(await glob.glob('*.txt', { cwd: directory })).toEqual(['one.txt']);
      expect(glob.sync('*.txt', { cwd: directory })).toEqual(['one.txt']);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });
  it('round-trips a real ExcelJS workbook through its archive dependencies', async () => {
    const { default: ExcelJS } = await import('exceljs');
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Security').addRow(['patched', 42]);
    const bytes = await workbook.xlsx.writeBuffer();
    const restored = new ExcelJS.Workbook();
    await restored.xlsx.load(bytes);
    expect(restored.getWorksheet('Security').getCell('A1').value).toBe('patched');
    expect(restored.getWorksheet('Security').getCell('B1').value).toBe(42);
  });
  it('blocks sibling-prefix path traversal in unzipper (CVE-2026-59972)', async () => {
    const require = createRequire(import.meta.url);
    expect(require('unzipper/package.json').version).toBe('0.12.5');
    const unzipper = require('unzipper');
    const JSZip = require('jszip');
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'granite-unzipper-'));
    try {
      const zipFile = path.join(parent, 'evil.zip');
      const dest = path.join(parent, 'dest');
      const openDest = path.join(parent, 'open-dest');
      const sibling = path.join(parent, 'dest-evil');
      const openSibling = path.join(parent, 'open-dest-evil');
      fs.mkdirSync(dest);
      fs.mkdirSync(openDest);
      fs.mkdirSync(sibling);
      fs.mkdirSync(openSibling);
      const zip = new JSZip();
      zip.file('safe.txt', 'inside');
      zip.file('../dest-evil/escaped.txt', 'outside');
      zip.file('../open-dest-evil/escaped.txt', 'outside');
      const archive = await zip.generateAsync({ type: 'nodebuffer' });
      fs.writeFileSync(zipFile, archive);

      await fs.createReadStream(zipFile).pipe(unzipper.Extract({ path: dest })).promise();
      expect(fs.readFileSync(path.join(dest, 'safe.txt'), 'utf8')).toBe('inside');
      expect(fs.existsSync(path.join(sibling, 'escaped.txt'))).toBe(false);

      const directory = await unzipper.Open.buffer(archive);
      await directory.extract({ path: openDest });
      expect(fs.readFileSync(path.join(openDest, 'safe.txt'), 'utf8')).toBe('inside');
      expect(fs.existsSync(path.join(openSibling, 'escaped.txt'))).toBe(false);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
  it('executes native Sharp image processing', async () => {
    const { default: sharp } = await import('sharp');
    const image = await sharp({ create: { width: 20, height: 10, channels: 3, background: '#123456' } }).resize(4, 2).png().toBuffer();
    expect(await sharp(image).metadata()).toMatchObject({ format: 'png', width: 4, height: 2 });
  });
});
