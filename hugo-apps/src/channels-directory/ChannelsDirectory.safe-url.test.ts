// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import ChannelsDirectory from './ChannelsDirectory.vue';
import { safeHttpUrl } from '@shared/safe-http-url';

describe('ChannelsDirectory — URL scheme allowlist (#3613)', () => {
  it('safeHttpUrl allows only well-formed http(s) URLs without credentials', () => {
    expect(safeHttpUrl('https://developers.sap.com/channels')).toBe('https://developers.sap.com/channels');
    expect(safeHttpUrl('  http://example.org/path  ')).toBe('http://example.org/path');
    expect(safeHttpUrl('javascript:alert(1)')).toBeUndefined();
    expect(safeHttpUrl('data:text/html,<script>alert(1)</script>')).toBeUndefined();
    expect(safeHttpUrl('vbscript:msgbox(1)')).toBeUndefined();
    expect(safeHttpUrl('//evil.example/phish')).toBeUndefined();
    expect(safeHttpUrl('https://user:pass@evil.example')).toBeUndefined();
    expect(safeHttpUrl('https://evil.example/\u0000x')).toBeUndefined();
  });

  it('neutralizes javascript:, data:, protocol-relative, and credentialed URLs in channel cards, relatedUrls, and collections', () => {
    const wrapper = mount(ChannelsDirectory, {
      props: {
        channels: [
          {
            name: 'Unsafe JS Channel',
            url: 'javascript:alert(1)',
            purpose: 'Attempted XSS',
            relatedUrls: [
              'javascript:alert(2)',
              'data:text/html,<script>alert(3)</script>',
              '//evil.example/rel',
              'https://community.sap.com/safe-related',
            ],
          },
          {
            name: 'Unsafe Data Channel',
            url: 'data:text/html,<h1>boom</h1>',
            purpose: 'Data URI channel',
            relatedUrls: ['vbscript:msgbox(1)'],
          },
          {
            name: 'Safe SAP Channel',
            url: 'https://developers.sap.com',
            purpose: 'Official portal',
            isSapOwned: true,
          },
        ],
        collections: [
          {
            slug: 'featured',
            title: 'Featured',
            items: [
              { name: 'Bad Collection Item', url: 'javascript:alert(9)' },
              { name: 'Good Collection Item', url: 'https://learning.sap.com' },
            ],
          },
        ],
      },
    });

    const cards = wrapper.findAll('.channel-card');
    expect(cards).toHaveLength(3);

    // Unsafe JS channel renders title as <span>, never <a href="javascript:...">, and keeps only safe relatedUrl
    expect(cards[0].find('span.channel-card__title').text()).toBe('Unsafe JS Channel');
    const card0Links = cards[0].findAll('a');
    expect(card0Links).toHaveLength(1);
    expect(card0Links[0].attributes('href')).toBe('https://community.sap.com/safe-related');
    expect(card0Links[0].attributes('rel')).toBe('noopener noreferrer');

    // Unsafe data: channel has zero <a> links at all (both url and relatedUrls neutralized)
    expect(cards[1].find('span.channel-card__title').text()).toBe('Unsafe Data Channel');
    expect(cards[1].findAll('a')).toHaveLength(0);

    // Safe https:// channel renders clickable <a> with rel="noopener noreferrer"
    const safeCardLink = cards[2].find('a');
    expect(safeCardLink.exists()).toBe(true);
    expect(safeCardLink.attributes('href')).toBe('https://developers.sap.com');
    expect(safeCardLink.attributes('rel')).toBe('noopener noreferrer');

    // Collection items: unsafe item falls back to <span>, valid item renders <a>
    const colLinks = wrapper.findAll('.channel-collections a');
    expect(colLinks).toHaveLength(1);
    expect(colLinks[0].attributes('href')).toBe('https://learning.sap.com');
    expect(wrapper.find('.channel-collections').text()).toContain('Bad Collection Item');

    // No unsafe href exists anywhere in the rendered DOM
    for (const a of wrapper.findAll('a')) {
      const href = a.attributes('href') || '';
      expect(href).not.toMatch(/^(javascript|data|vbscript):/i);
      expect(href.startsWith('//')).toBe(false);
    }
  });
});
