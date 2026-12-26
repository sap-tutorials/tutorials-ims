import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const APPROUTER_LOGIN_REDIRECT = readFileSync(
  path.join(ROOT, 'approuter/static/login-redirect.html'),
  'utf8',
);

const scriptMatch = APPROUTER_LOGIN_REDIRECT.match(/<script>([\s\S]*?)<\/script>/i);
if (!scriptMatch) throw new Error('No inline <script> found in approuter/static/login-redirect.html');
const LOGIN_REDIRECT_SCRIPT = scriptMatch[1];

function runLoginRedirect(search: string, origin = 'https://developers.sap.com'): string {
  let replacedWith = '';
  const sandbox = {
    URL,
    URLSearchParams,
    encodeURIComponent,
    window: {
      location: {
        origin,
        search,
        replace(target: string) {
          replacedWith = target;
        },
      },
    },
  };
  vm.runInNewContext(LOGIN_REDIRECT_SCRIPT, sandbox);
  return replacedWith;
}

describe('approuter/static/login-redirect.html returnTo open-redirect guard (#3613)', () => {
  const unsafePayloads = [
    '/\\evil.example',
    '/\\evil.example/path',
    '//evil.example',
    '///evil.example',
    '/%5cevil',
    '/%5Cevil.example',
    '/tutorials/%5cevil',
    '/%2fevil.example',
    '/tutorials/\u0000evil',
    '/tutorials/\nevil',
    '\t//evil.example',
    '/tutorials/\u007fevil',
    'https://evil.example/phish',
    'http://evil.example',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    `/${'a'.repeat(2048)}`,
  ];

  it.each(unsafePayloads)('falls back to "/" for unsafe returnTo: %s', (bad) => {
    const search = `?returnTo=${encodeURIComponent(bad)}`;
    expect(runLoginRedirect(search)).toBe('/');
  });

  it('falls back to "/" when returnTo is absent or empty', () => {
    expect(runLoginRedirect('')).toBe('/');
    expect(runLoginRedirect('?returnTo=')).toBe('/');
  });

  it('preserves valid relative returnTo paths with query and hash', () => {
    const valid = '/tutorials/foo?bar=1#step-2';
    expect(runLoginRedirect(`?returnTo=${encodeURIComponent(valid)}`)).toBe(valid);
    expect(runLoginRedirect('?returnTo=%2F')).toBe('/');
  });
});
