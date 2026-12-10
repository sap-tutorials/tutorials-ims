// @vitest-environment happy-dom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import VideoBand from './VideoBand.vue';

// (#1007) The previous VideoBand.vue dispatch treated a null/missing `featured`
// as "no data at all" and wiped `recent`, so the band rendered empty even when
// the srv had delivered three videos through its ext.Videos fallback. These
// tests fail if anyone re-collapses those two branches.

describe('VideoBand.vue', () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('renders the three recent cards even when featured is null (server-side fallback path)', async () => {
    const payload = {
      featured: null,
      recent: [
        { videoId: 'r1', title: 'Fallback newest',  thumbnail: 'https://yt/r1.jpg', publishedAt: '2026-07-01T00:00:00Z' },
        { videoId: 'r2', title: 'Fallback middle',  thumbnail: 'https://yt/r2.jpg', publishedAt: '2026-06-15T00:00:00Z' },
        { videoId: 'r3', title: 'Fallback oldest',  thumbnail: 'https://yt/r3.jpg', publishedAt: '2026-06-01T00:00:00Z' },
      ],
      error: 'YouTube API 400',
    };
    const mockFetch = vi.fn().mockImplementation(async () => new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', mockFetch);

    const wrapper = mount(VideoBand, { attachTo: document.body });
    // Sequence to await: fetch microtask → .json() microtask → Vue re-render
    // scheduler. Six flushes + two nextTicks covers even the pessimistic case
    // where applyVideoFilter yields queued microtasks. Fewer than this leaves
    // the DOM stuck in the loading skeleton state.
    for (let i = 0; i < 6; i++) await flushPromises();
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    const cards = wrapper.findAll('a.hb-video-band__recent-card');
    expect(cards).toHaveLength(3);
    expect(cards[0].text()).toContain('Fallback newest');
    expect(cards[1].text()).toContain('Fallback middle');
    expect(cards[2].text()).toContain('Fallback oldest');

    // Featured column falls back to the "Watch on @sapdevs" placeholder card
    // because featured is null (see VideoBand.vue's v-else).
    expect(wrapper.find('a.hb-video-band__error-card').exists()).toBe(true);
    // No skeleton and no top-level error branch — we DID get data, just no featured.
    expect(wrapper.find('.hb-video-band__skel').exists()).toBe(false);
    expect(wrapper.find('.hb-video-band__error').exists()).toBe(false);
    wrapper.unmount();
  });

  it('renders featured + recent when the shaped response supplies both', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify({
      featured: { videoId: 'feat', title: 'The featured one', thumbnail: 'https://yt/feat.jpg', publishedAt: '2026-07-02T00:00:00Z' },
      recent: [
        { videoId: 'r1', title: 'A', thumbnail: 'https://yt/a.jpg', publishedAt: '2026-06-15T00:00:00Z' },
      ],
      error: null,
    }), { status: 200, headers: { 'content-type': 'application/json' } })));

    const wrapper = mount(VideoBand, { attachTo: document.body });
    for (let i = 0; i < 6; i++) await flushPromises();
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    expect(wrapper.find('a.hb-video-band__featured-link').exists()).toBe(true);
    expect(wrapper.text()).toContain('The featured one');
    expect(wrapper.findAll('a.hb-video-band__recent-card')).toHaveLength(1);
    wrapper.unmount();
  });

  it('shows the error state only when the fetch itself rejects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network')));

    const wrapper = mount(VideoBand, { attachTo: document.body });
    for (let i = 0; i < 6; i++) await flushPromises();
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    // hb-video-band__error is the top-level error rail (only rendered when
    // `error` ref is set — which happens on fetch rejection, not on a live
    // response with error:'…' as one of its fields).
    expect(wrapper.find('.hb-video-band__error').exists()).toBe(true);
    expect(wrapper.findAll('a.hb-video-band__recent-card')).toHaveLength(0);
    wrapper.unmount();
  });

  it('renders 6 tiles when the server returns anchors + rotation with kind field', async () => {
    const payload = {
      featured: { videoId: 'f', title: 'Feat', thumbnail: 'https://yt/f.jpg', publishedAt: '2026-07-06T00:00:00Z' },
      recent: [
        { videoId: 'a1', title: 'Anchor 1', thumbnail: 'https://yt/a1.jpg', publishedAt: '2026-07-05T00:00:00Z', kind: 'anchor' },
        { videoId: 'a2', title: 'Anchor 2', thumbnail: 'https://yt/a2.jpg', publishedAt: '2026-07-04T00:00:00Z', kind: 'anchor' },
        { videoId: 'a3', title: 'Anchor 3', thumbnail: 'https://yt/a3.jpg', publishedAt: '2026-07-03T00:00:00Z', kind: 'anchor' },
        { videoId: 'p1', title: 'Popular 1', thumbnail: 'https://yt/p1.jpg', publishedAt: '2026-05-01T00:00:00Z', kind: 'popular' },
        { videoId: 'p2', title: 'Popular 2', thumbnail: 'https://yt/p2.jpg', publishedAt: '2026-04-01T00:00:00Z', kind: 'popular' },
        { videoId: 'p3', title: 'Popular 3', thumbnail: 'https://yt/p3.jpg', publishedAt: '2026-03-01T00:00:00Z', kind: 'popular' },
      ],
      error: null,
    };
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify(payload), {
      status: 200, headers: { 'content-type': 'application/json' },
    })));

    const wrapper = mount(VideoBand, { attachTo: document.body });
    for (let i = 0; i < 6; i++) await flushPromises();
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    const cards = wrapper.findAll('a.hb-video-band__recent-card');
    expect(cards).toHaveLength(6);
    // Only rotation cards carry the Popular chip.
    const chips = wrapper.findAll('.hb-video-band__chip');
    expect(chips).toHaveLength(3);
    for (const chip of chips) expect(chip.text()).toBe('Popular');
    // First 3 cards must NOT have a chip.
    for (let i = 0; i < 3; i++) {
      expect(cards[i].find('.hb-video-band__chip').exists()).toBe(false);
    }
    wrapper.unmount();
  });

  it('renders anchor-only when server returns rotation of length 0', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify({
      featured: null,
      recent: [
        { videoId: 'a1', title: 'Only anchor', thumbnail: '', publishedAt: '2026-07-05T00:00:00Z', kind: 'anchor' },
      ],
      error: null,
    }), { status: 200, headers: { 'content-type': 'application/json' } })));

    const wrapper = mount(VideoBand, { attachTo: document.body });
    for (let i = 0; i < 6; i++) await flushPromises();
    await wrapper.vm.$nextTick();

    expect(wrapper.findAll('a.hb-video-band__recent-card')).toHaveLength(1);
    expect(wrapper.find('.hb-video-band__chip').exists()).toBe(false);
    wrapper.unmount();
  });

  // Issue #1779 / #3394: right-size the YouTube thumbnails. Recent tiles render
  // at 96x54, so they must request mqdefault (320x180) not hqdefault (480x360);
  // the large featured slot (~720px wide) requests maxresdefault (1280x720) and
  // steps down maxresdefault -> sddefault -> hqdefault if unavailable.
  it('sizes thumbnails to the display box (mqdefault recent, maxresdefault featured)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify({
      featured: { videoId: 'FEAT', title: 'Featured', publishedAt: '2026-07-02T00:00:00Z' },
      recent: [
        { videoId: 'REC1', title: 'Recent one', publishedAt: '2026-06-15T00:00:00Z' },
      ],
      error: null,
    }), { status: 200, headers: { 'content-type': 'application/json' } })));

    const wrapper = mount(VideoBand, { attachTo: document.body });
    for (let i = 0; i < 6; i++) await flushPromises();
    await wrapper.vm.$nextTick();

    const featuredImg = wrapper.find('img.hb-video-band__thumb');
    expect(featuredImg.attributes('src')).toBe('https://i.ytimg.com/vi/FEAT/maxresdefault.jpg');
    expect(featuredImg.attributes('width')).toBe('480');
    expect(featuredImg.attributes('height')).toBe('270');
    // Decorative: the link has aria-label + a visible title, so a titled alt
    // here is redundant (axe image-redundant-alt).
    expect(featuredImg.attributes('alt')).toBe('');

    const recentImg = wrapper.find('img.hb-video-band__recent-thumb');
    expect(recentImg.attributes('src')).toBe('https://i.ytimg.com/vi/REC1/mqdefault.jpg');
    expect(recentImg.attributes('width')).toBe('96');
    expect(recentImg.attributes('height')).toBe('54');
    expect(recentImg.attributes('loading')).toBe('lazy');
    expect(recentImg.attributes('alt')).toBe('');
    wrapper.unmount();
  });

  // (#3394) Existing ext.Videos rows in HANA have hqdefault.jpg stored in
  // thumbnailUrl; featured must upgrade to maxresdefault.jpg while recent
  // right-sizes to mqdefault.jpg, and featured steps down maxresdefault ->
  // sddefault -> hqdefault on error or YouTube's 120x90 placeholder load.
  it('upgrades legacy hqdefault featured thumbnail to maxresdefault and steps down on error/120px placeholder (#3394)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify({
      featured: {
        videoId: '6xnomH65OjQ',
        title: 'SAP Developer News',
        thumbnail: 'https://i.ytimg.com/vi/6xnomH65OjQ/hqdefault.jpg',
        publishedAt: '2026-12-03T22:04:30Z',
      },
      recent: [
        {
          videoId: '6xnomH65OjQ',
          title: 'SAP Developer News',
          thumbnail: 'https://i.ytimg.com/vi/6xnomH65OjQ/hqdefault.jpg',
          publishedAt: '2026-12-03T22:04:30Z',
        },
      ],
      error: null,
    }), { status: 200, headers: { 'content-type': 'application/json' } })));

    const wrapper = mount(VideoBand, { attachTo: document.body });
    for (let i = 0; i < 6; i++) await flushPromises();
    await wrapper.vm.$nextTick();

    const featuredImg = wrapper.find('img.hb-video-band__thumb');
    expect(featuredImg.attributes('src')).toBe('https://i.ytimg.com/vi/6xnomH65OjQ/maxresdefault.jpg');

    const recentImg = wrapper.find('img.hb-video-band__recent-thumb');
    expect(recentImg.attributes('src')).toBe('https://i.ytimg.com/vi/6xnomH65OjQ/mqdefault.jpg');

    // Simulate YouTube returning 404 (or 120x90 placeholder) on maxresdefault -> steps to sddefault
    await featuredImg.trigger('error');
    expect(featuredImg.attributes('src')).toBe('https://i.ytimg.com/vi/6xnomH65OjQ/sddefault.jpg');

    // Simulate 120px placeholder on load -> steps to hqdefault
    Object.defineProperty(featuredImg.element, 'naturalWidth', { value: 120, configurable: true });
    await featuredImg.trigger('load');
    expect(featuredImg.attributes('src')).toBe('https://i.ytimg.com/vi/6xnomH65OjQ/hqdefault.jpg');

    // Does not step past hqdefault
    await featuredImg.trigger('error');
    expect(featuredImg.attributes('src')).toBe('https://i.ytimg.com/vi/6xnomH65OjQ/hqdefault.jpg');
    wrapper.unmount();
  });

  it('starts at sddefault when server already resolved sddefault as highest tier (#3394)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify({
      featured: {
        videoId: '6xnomH65OjQ',
        title: 'SAP Developer News',
        thumbnail: 'https://i.ytimg.com/vi/6xnomH65OjQ/sddefault.jpg',
        publishedAt: '2026-12-03T22:04:30Z',
      },
      recent: [],
      error: null,
    }), { status: 200, headers: { 'content-type': 'application/json' } })));

    const wrapper = mount(VideoBand, { attachTo: document.body });
    for (let i = 0; i < 6; i++) await flushPromises();
    await wrapper.vm.$nextTick();

    const featuredImg = wrapper.find('img.hb-video-band__thumb');
    expect(featuredImg.attributes('src')).toBe('https://i.ytimg.com/vi/6xnomH65OjQ/sddefault.jpg');
    wrapper.unmount();
  });
});
