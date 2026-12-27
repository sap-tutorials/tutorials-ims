import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import * as cheerio from 'cheerio';
import { parse } from 'parse5';
import { CronExpressionParser } from 'cron-parser';
import { extractStepText } from '../../packages/core/step-text-extractor.js';

afterEach(() => vi.unstubAllEnvs());

describe('reviewed HTML parser dependency upgrades', () => {
  it.each([
    ['parse5', '8.1.1'], ['parse5-parser-stream', '8.1.1'],
    ['parse5-htmlparser2-tree-adapter', '8.0.2'], ['domutils', '4.1.2'],
    ['css-what', '8.1.0'], ['cron-parser', '5.12.0'], ['hono', '4.13.26'],
  ])('uses the reviewed installed %s version', (name, version) => {
    const installed = JSON.parse(readFileSync(new URL(`../../node_modules/${name}/package.json`, import.meta.url), 'utf8'));
    expect(installed.version).toBe(version);
  });

  it('parses the previously exceptional surrogate sequence safely', () => {
    expect(() => parse(String.fromCharCode(0xdc00, 0xdc00))).not.toThrow();
  });

  it('preserves Cheerio HTML and selector behavior across adapter upgrades', () => {
    const $ = cheerio.load('<section data-step="1"><p class="note">Hello <b>CAP</b></p><img src="x.png"></section>');
    expect($('section[data-step="1"] > p.note').text()).toBe('Hello CAP');
    expect($('img').attr('src')).toBe('x.png');
    expect($.html($('p'))).toContain('<b>CAP</b>');
  });

  it('preserves the XML parser used by build-tool consumers', () => {
    const $ = cheerio.load('<root><item id="one">First</item><item id="two">Second</item></root>', { xml: true });
    expect($('item[id="two"]').text()).toBe('Second');
    expect($.xml()).toContain('<item id="one">First</item>');
  });

  it('extracts text from deeply nested UTF-8 tutorial HTML without stack exhaustion', () => {
    vi.stubEnv('CAP_NATIVE_COMPUTE_BYPASS', 'true');
    const html = '<section data-step="1">' + '<div>'.repeat(5000) + 'Tutorial content' + '</div>'.repeat(5000) + '</section>';
    expect(extractStepText(gzipSync(html))).toEqual([{ stepNumber: 1, text: 'Tutorial content', charCount: 16 }]);
  });

  it('preserves the scheduler cron API and next-run calculation', () => {
    const cron = CronExpressionParser.parse('*/15 * * * *', { tz: 'UTC', currentDate: new Date('2026-12-26T12:00:00Z') });
    expect(cron.next().toDate().toISOString()).toBe('2026-12-26T12:15:00.000Z');
  });
});
