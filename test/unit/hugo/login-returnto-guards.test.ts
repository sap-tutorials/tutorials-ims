// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const HUGO_LOGIN_REDIRECT = readFileSync(
  path.join(ROOT, 'hugo/static/login-redirect.html'),
  'utf8',
);
const SIGNIN_LAYOUT = readFileSync(path.join(ROOT, 'hugo/layouts/signin.html'), 'utf8');

function extractFirstScript(html: string): string {
  const match = html.match(/<script>([\s\S]*?)<\/script>/i);
  if (!match) throw new Error('No inline <script> found');
  return match[1];
}

const LOGIN_REDIRECT_SCRIPT = extractFirstScript(HUGO_LOGIN_REDIRECT);
const SIGNIN_SCRIPT = extractFirstScript(SIGNIN_LAYOUT);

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

function runSigninReturnTo(search: string, origin = 'https://developers.sap.com'): string[] {
  const anchors = [
    { href: '/login?sap_idp=sap.default' },
    { href: '/login?sap_idp=sap.custom,GitHub' },
  ];
  const sandbox = {
    URL,
    URLSearchParams,
    encodeURIComponent,
    window: {
      location: {
        origin,
        search,
        href: `${origin}/signin${search}`,
      },
    },
    document: {
      documentElement: { dataset: {} },
      getElementById: () => null,
      addEventListener: () => {},
      querySelectorAll: (selector: string) =>
        selector === 'a[data-signin-idp]' ? anchors : [],
    },
  };
  vm.runInNewContext(SIGNIN_SCRIPT, sandbox);
  return anchors.map((a) => a.href);
}

describe('Hugo signin.html & static login-redirect.html returnTo guards (#3613)', () => {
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

  describe('hugo/static/login-redirect.html', () => {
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

  describe('hugo/layouts/signin.html', () => {
    it.each(unsafePayloads)('drops unsafe returnTo (%s) without appending to IdP links', (bad) => {
      const search = `?returnTo=${encodeURIComponent(bad)}`;
      expect(runSigninReturnTo(search)).toEqual([
        '/login?sap_idp=sap.default',
        '/login?sap_idp=sap.custom,GitHub',
      ]);
    });

    it('leaves IdP links unchanged when returnTo is absent or empty', () => {
      expect(runSigninReturnTo('')).toEqual([
        '/login?sap_idp=sap.default',
        '/login?sap_idp=sap.custom,GitHub',
      ]);
      expect(runSigninReturnTo('?returnTo=')).toEqual([
        '/login?sap_idp=sap.default',
        '/login?sap_idp=sap.custom,GitHub',
      ]);
    });

    it('carries valid relative returnTo with query and hash onto IdP links', () => {
      const valid = '/tutorials/foo?bar=1#step-2';
      const encoded = encodeURIComponent(valid);
      expect(runSigninReturnTo(`?returnTo=${encoded}`)).toEqual([
        `/login?sap_idp=sap.default&returnTo=${encoded}`,
        `/login?sap_idp=sap.custom,GitHub&returnTo=${encoded}`,
      ]);
    });
  });
});
