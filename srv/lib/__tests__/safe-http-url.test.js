// srv/lib/__tests__/safe-http-url.test.js
import { describe, it, expect } from 'vitest';
import { parseSafeHttpUrl, isSafeHttpUrl, validateChannelUrls } from '../safe-http-url.js';

describe('safe-http-url (#3613)', () => {
  describe('parseSafeHttpUrl / isSafeHttpUrl', () => {
    it.each([
      'https://developers.sap.com/tutorials/foo?bar=1#step-2',
      'http://example.org/feed.xml',
      '  https://community.sap.com/t5/blogs  ',
    ])('accepts valid HTTP(S) URL: %s', (raw) => {
      expect(isSafeHttpUrl(raw)).toBe(true);
      expect(parseSafeHttpUrl(raw)).toBe(raw.trim());
    });

    it.each([
      'javascript:alert(1)',
      'JavaScript:alert(document.domain)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      '//evil.com/phish',
      '/\\evil.com/phish',
      '/relative/path',
      'http:evil.com',
      'https://',
      'https://user:pass@evil.com/path',
      'https://user@evil.com/path',
      'https://:pass@evil.com/path',
      'https://evil.com/\u0000path',
      'https://evil.com/\npath',
      '\thttps://evil.com/path',
      'https://evil.com/\u007fpath',
      'https://good.example\\@evil.example',
      `https://example.com/${'a'.repeat(2040)}`,
      '',
      '   ',
      null,
      undefined,
      42,
      {},
    ])('rejects unsafe or malformed URL: %s', (raw) => {
      expect(isSafeHttpUrl(raw)).toBe(false);
      expect(parseSafeHttpUrl(raw)).toBeNull();
    });
  });

  describe('validateChannelUrls', () => {
    it('requires url when requireUrl=true', () => {
      expect(validateChannelUrls({}, { requireUrl: true })).toMatchObject({
        ok: false,
        field: 'url',
      });
    });

    it('allows omitted url when requireUrl=false, but rejects invalid url if present', () => {
      expect(validateChannelUrls({ purpose: 'updated' }, { requireUrl: false })).toEqual({
        ok: true,
        normalized: {},
      });
      expect(validateChannelUrls({ url: '' }, { requireUrl: false })).toMatchObject({
        ok: false,
        field: 'url',
      });
      expect(validateChannelUrls({ url: 'javascript:alert(1)' }, { requireUrl: false })).toMatchObject({
        ok: false,
        field: 'url',
      });
    });

    it('validates optional feedUrl (allows null/empty, rejects unsafe schemes & credentials)', () => {
      expect(validateChannelUrls({ feedUrl: '' })).toEqual({
        ok: true,
        normalized: { feedUrl: null },
      });
      expect(validateChannelUrls({ feedUrl: null })).toEqual({
        ok: true,
        normalized: { feedUrl: null },
      });
      expect(validateChannelUrls({ feedUrl: 'https://sap.com/rss.xml' })).toEqual({
        ok: true,
        normalized: { feedUrl: 'https://sap.com/rss.xml' },
      });
      expect(validateChannelUrls({ feedUrl: 'data:text/xml,<rss/>' })).toMatchObject({
        ok: false,
        field: 'feedUrl',
      });
      expect(validateChannelUrls({ feedUrl: 'https://user:secret@sap.com/rss' })).toMatchObject({
        ok: false,
        field: 'feedUrl',
      });
    });

    it('validates relatedUrls passed as array or JSON string', () => {
      expect(
        validateChannelUrls({
          relatedUrls: ['https://a.example/1', ' https://b.example/2 '],
        }),
      ).toEqual({
        ok: true,
        normalized: { relatedUrls: ['https://a.example/1', 'https://b.example/2'] },
      });

      expect(
        validateChannelUrls({
          relatedUrls: JSON.stringify(['https://a.example/1']),
        }),
      ).toEqual({
        ok: true,
        normalized: { relatedUrls: ['https://a.example/1'] },
      });

      for (const bad of [
        ['https://ok.example', 'javascript:alert(1)'],
        ['//evil.com'],
        ['https://admin:pw@evil.com'],
        JSON.stringify(['vbscript:msgbox(1)']),
        'not-json',
        JSON.stringify({ url: 'https://ok.example' }),
        123,
      ]) {
        expect(validateChannelUrls({ relatedUrls: bad })).toMatchObject({
          ok: false,
          field: 'relatedUrls',
        });
      }
    });
  });
});
