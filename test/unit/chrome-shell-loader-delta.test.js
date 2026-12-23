import { describe, it, beforeAll, beforeEach, afterAll, expect, vi } from 'vitest';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import cds from '@sap/cds';

// #3595 regression tests:
//   1. createShellLoader must read __shell__ from ContentCurrent under Option B
//      (isDeltaRead()=true) even when callers omit `hanaCurrentTableName`
//      (concept-list-page, topic-list-page, puzzle-page, publish-*).
//   2. createShellLoader.getForSession(sessionId) must prefer a freshly-appended
//      __shell__ in the open PUBLISHING session, falling back to ContentCurrent
//      -> ContentFiles@activeVersion when the session has none.
//   3. loadPriorTopicHashesFor + loadPriorChannelHashesFor must read from
//      ContentCurrent under Option B (sparse ContentFiles@activeVersion).
vi.mock('@tutorials/core/content-delta-flags.js', async (orig) => {
  const actual = await orig();
  return {
    ...actual,
    isDeltaRead: () => globalThis.__TEST_DELTA_READ_3595__ === true,
    isDeltaSkipCarryForward: () => globalThis.__TEST_DELTA_READ_3595__ === true,
  };
});

import { createShellLoader } from '@tutorials/content/chrome-shell.js';
import { loadPriorTopicHashesFor } from '../../srv/lib/publish-topics.js';
import { loadPriorChannelHashesFor } from '@tutorials/channels/publish-channels.js';

const NS = 'com.sap.developers.ims';
const gz = (s) => gzipSync(Buffer.from(s, 'utf-8'));

const SHELL_ACTIVE =
  '<!DOCTYPE html><html lang="en" data-page-kind="generic" data-page-slug="" data-page-title="">' +
  '<head><title>_shell</title><meta name="description" content=""></head>' +
  '<body><header>active-chrome</header><!-- MAIN --><footer>active-foot</footer></body></html>';

const SHELL_SESSION =
  '<!DOCTYPE html><html lang="en" data-page-kind="generic" data-page-slug="" data-page-title="">' +
  '<head><title>_shell</title><meta name="description" content=""></head>' +
  '<body><header>session-chrome</header><!-- MAIN --><footer>session-foot</footer></body></html>';

describe('createShellLoader + prior-hash loaders under Option B sparse ContentFiles (#3595)', () => {
  beforeAll(async () => {
    await cds.deploy([path.join(process.cwd(), 'db'), path.join(process.cwd(), 'srv')]).to('sqlite::memory:');
  });

  beforeEach(async () => {
    const { ContentManifest, ContentFiles, ContentCurrent } = cds.entities(NS);
    await DELETE.from(ContentFiles);
    await DELETE.from(ContentCurrent);
    await DELETE.from(ContentManifest);

    // v1 superseded, v2 ACTIVE (sparse: e.g. zero-Hugo webhook with skipCarryForward),
    // v3 PUBLISHING (open session).
    await INSERT.into(ContentManifest).entries([
      { version: 1, status: 'SUPERSEDED', sessionId: 'sess-1' },
      { version: 2, status: 'ACTIVE', sessionId: 'sess-2' },
      { version: 3, status: 'PUBLISHING', sessionId: 'sess-3' },
    ]);

    // ContentFiles @ v2 is SPARSE — has NO __shell__, only one topic/channel/tutorial.
    await INSERT.into(ContentFiles).entries([
      { slug: 'btp-rust-approuter', version: 2, content: gz('<html/>'), contentHash: 'H_TUT', mimeType: 'text/html', sizeBytes: 7, compressedBytes: 7 },
      { slug: 'topic-fresh', version: 2, content: gz('<html/>'), contentHash: 'H_TOPIC_FRESH', mimeType: 'text/html', sizeBytes: 7, compressedBytes: 7 },
      { slug: 'channel-fresh', version: 2, content: gz('<html/>'), contentHash: 'H_CHAN_FRESH', mimeType: 'text/html', sizeBytes: 7, compressedBytes: 7 },
    ]);

    // ContentCurrent holds the COMPLETE set including __shell__ and carried topics/channels.
    await INSERT.into(ContentCurrent).entries([
      { slug: '__shell__', content: gz(SHELL_ACTIVE), contentHash: 'H_SHELL', mimeType: 'text/html', sizeBytes: SHELL_ACTIVE.length, compressedBytes: 10 },
      { slug: 'topic-fresh', content: gz('<html/>'), contentHash: 'H_TOPIC_FRESH', mimeType: 'text/html', sizeBytes: 7, compressedBytes: 7 },
      { slug: 'topic-carried', content: gz('<html/>'), contentHash: 'H_TOPIC_CARRIED', mimeType: 'text/html', sizeBytes: 7, compressedBytes: 7 },
      { slug: 'channel-fresh', content: gz('<html/>'), contentHash: 'H_CHAN_FRESH', mimeType: 'text/html', sizeBytes: 7, compressedBytes: 7 },
      { slug: 'channel-carried', content: gz('<html/>'), contentHash: 'H_CHAN_CARRIED', mimeType: 'text/html', sizeBytes: 7, compressedBytes: 7 },
    ]);
  });

  afterAll(async () => {
    delete globalThis.__TEST_DELTA_READ_3595__;
    await cds.disconnect();
  });

  it('reads __shell__ from ContentCurrent when isDeltaRead() is ON even if hanaCurrentTableName is omitted', async () => {
    globalThis.__TEST_DELTA_READ_3595__ = true;
    const hanaTableName = () => 'COM_SAP_DEVELOPERS_IMS_CONTENTFILES';
    const loader = createShellLoader({
      namespace: NS,
      hanaTableName,
      // Deliberately omit hanaCurrentTableName (the exact bug in concept-list-page,
      // topic-list-page, puzzle-page, publish-concepts, publish-topics, publish-channels).
      getActiveVersion: async () => 2,
    });

    const shell = await loader.get();
    expect(shell).not.toBeNull();
    expect(shell.version).toBe(2);
    expect(shell.before).toContain('<header>active-chrome</header>');
    expect(shell.after).toContain('<footer>active-foot</footer>');
  });

  it('returns null from sparse ContentFiles@activeVersion when isDeltaRead() is OFF', async () => {
    globalThis.__TEST_DELTA_READ_3595__ = false;
    const loader = createShellLoader({
      namespace: NS,
      getActiveVersion: async () => 2,
    });

    const shell = await loader.get();
    expect(shell).toBeNull();
  });

  it('getForSession prefers freshly-appended __shell__ in the open PUBLISHING session over ContentCurrent', async () => {
    globalThis.__TEST_DELTA_READ_3595__ = true;
    const { ContentFiles } = cds.entities(NS);
    await INSERT.into(ContentFiles).entries({
      slug: '__shell__',
      version: 3,
      content: gz(SHELL_SESSION),
      contentHash: 'H_SHELL_3',
      mimeType: 'text/html',
      sizeBytes: SHELL_SESSION.length,
      compressedBytes: 10,
    });

    const loader = createShellLoader({
      namespace: NS,
      getActiveVersion: async () => 2,
    });

    const sessionShell = await loader.getForSession('sess-3');
    expect(sessionShell).not.toBeNull();
    expect(sessionShell.version).toBe(3);
    expect(sessionShell.before).toContain('<header>session-chrome</header>');

    // Calling getForSession must not poison the active-version cache used by get().
    const activeShell = await loader.get();
    expect(activeShell).not.toBeNull();
    expect(activeShell.version).toBe(2);
    expect(activeShell.before).toContain('<header>active-chrome</header>');
  });

  it('getForSession works on a cold DB (activeVersion=null) when the open session appended __shell__', async () => {
    globalThis.__TEST_DELTA_READ_3595__ = false;
    const { ContentFiles } = cds.entities(NS);
    await INSERT.into(ContentFiles).entries({
      slug: '__shell__',
      version: 3,
      content: gz(SHELL_SESSION),
      contentHash: 'H_SHELL_3',
      mimeType: 'text/html',
      sizeBytes: SHELL_SESSION.length,
      compressedBytes: 10,
    });

    const loader = createShellLoader({
      namespace: NS,
      getActiveVersion: async () => null,
    });

    const sessionShell = await loader.getForSession('sess-3');
    expect(sessionShell).not.toBeNull();
    expect(sessionShell.version).toBe(3);
    expect(sessionShell.before).toContain('<header>session-chrome</header>');
  });

  it('getForSession falls back to active ContentCurrent shell when the open session has no __shell__', async () => {
    globalThis.__TEST_DELTA_READ_3595__ = true;
    const loader = createShellLoader({
      namespace: NS,
      getActiveVersion: async () => 2,
    });

    const shell = await loader.getForSession('sess-3');
    expect(shell).not.toBeNull();
    expect(shell.version).toBe(2);
    expect(shell.before).toContain('<header>active-chrome</header>');
  });

  it('loadPriorTopicHashesFor reads complete topic-* map from ContentCurrent when Option B read is ON', async () => {
    globalThis.__TEST_DELTA_READ_3595__ = true;
    const on = await loadPriorTopicHashesFor({ namespace: NS });
    expect(on).toEqual({
      'topic-fresh': 'H_TOPIC_FRESH',
      'topic-carried': 'H_TOPIC_CARRIED',
    });

    globalThis.__TEST_DELTA_READ_3595__ = false;
    const off = await loadPriorTopicHashesFor({ namespace: NS });
    expect(off).toEqual({
      'topic-fresh': 'H_TOPIC_FRESH',
    });
  });

  it('loadPriorChannelHashesFor reads complete channel-* map from ContentCurrent when Option B read is ON', async () => {
    globalThis.__TEST_DELTA_READ_3595__ = true;
    const on = await loadPriorChannelHashesFor({ namespace: NS });
    expect(on).toEqual({
      'channel-fresh': 'H_CHAN_FRESH',
      'channel-carried': 'H_CHAN_CARRIED',
    });

    globalThis.__TEST_DELTA_READ_3595__ = false;
    const off = await loadPriorChannelHashesFor({ namespace: NS });
    expect(off).toEqual({
      'channel-fresh': 'H_CHAN_FRESH',
    });
  });
});
