import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import cds from '@sap/cds';
import { gzipSync } from 'node:zlib';

cds.test('serve', '--project', '.', '--in-memory');

// Fixture: 3-step tutorial HTML in the Hugo-emitted shape.
const FIXTURE_HTML = `
<main class="tutorial-body">
  <section class="step" data-step-number="1">
    <h2 class="step-title">Install CAP</h2>
    <p>Run <code>npm install -g @sap/cds-dk</code>.</p>
  </section>
  <section class="step" data-step-number="2">
    <h2 class="step-title">Init the project</h2>
    <p>Run <code>cds init bookshop</code>.</p>
  </section>
  <section class="step" data-step-number="3">
    <h2 class="step-title">Start the server</h2>
    <p>Run <code>cds watch</code>.</p>
  </section>
</main>`;

const NS = 'com.sap.developers.ims';

// Fixture: the SAME 3-step tutorial as source markdown (parser-v2 `###` steps),
// so the markdown slice must agree with the HTML slice on numbering/titles/count.
const FIXTURE_MD = [
  '---',
  'title: Hello CAP',
  'parser: v2',
  '---',
  '',
  'Intro before the first step.',
  '',
  '### Install CAP',
  '',
  'Run `npm install -g @sap/cds-dk`.',
  '',
  '### Init the project',
  '',
  '<!-- border -->',
  '![diagram](init.png)',
  '',
  'Run `cds init bookshop`.',
  '',
  '### Start the server',
  '',
  'Run `cds watch`.',
].join('\n');

describe('tutorial-step-slicer', () => {
  let sliceStep, sliceAllSteps, invalidateSlug, sliceStepMarkdown;

  beforeAll(async () => {
    // In-memory caching store so the `caching` service resolves — the slice
    // cache is now backed by cds-caching, not lru-cache (issue #1180).
    cds.env.requires = cds.env.requires || {};
    cds.env.requires.caching = { impl: 'cds-caching', namespace: 'slicer-test', store: 'memory' };
    await cds.connect.to('caching');

    const { ContentManifest, ContentFiles, Tutorials } = cds.entities(NS);
    await INSERT.into(Tutorials).entries({ ID: 'slicer-public', slug: 'hello-cap', title: 'Hello CAP', status: 'ACTIVE' });
    await INSERT.into(ContentManifest).entries({
      version: 1, status: 'ACTIVE'
    });
    await INSERT.into(ContentFiles).entries({
      version: 1,
      slug: 'hello-cap',
      content: gzipSync(Buffer.from(FIXTURE_HTML)),
      sourceContent: gzipSync(Buffer.from(FIXTURE_MD)),
      mimeType: 'text/html'
    });
    const mod = await import('../../srv/lib/tutorial-step-slicer.js');
    ({ sliceStep, sliceAllSteps, invalidateSlug, sliceStepMarkdown } = mod);
    mod._resetConnection();
  });

  it('returns the correct step for a valid stepNumber', async () => {
    const slice = await sliceStep('hello-cap', 2);
    expect(slice).not.toBeNull();
    expect(slice.stepTitle).toBe('Init the project');
    expect(slice.html).toContain('cds init bookshop');
    expect(slice.text).toContain('cds init bookshop');
    expect(slice.text).not.toContain('<code>');
    expect(slice.totalSteps).toBe(3);
  });

  it('a cache hit returns an identical shape (Map rebuilt from the serialized entries array, #1180)', async () => {
    // The value is stored as a serializable entries array, NOT a live Map — a
    // production store (Redis/HANA) cannot round-trip a Map. This asserts the
    // hit path rebuilds the Map so sliceStep/sliceAllSteps behave identically
    // on a hit vs. a miss.
    const first = await sliceStep('hello-cap', 3);   // miss → parse + cache
    const second = await sliceStep('hello-cap', 3);  // hit  → rebuilt from entries
    expect(second).toEqual(first);
    expect(second.stepTitle).toBe('Start the server');
    // sliceAllSteps iterates the rebuilt Map on a hit.
    const meta = await sliceAllSteps('hello-cap');
    expect(meta).toEqual([
      { stepNumber: 1, title: 'Install CAP' },
      { stepNumber: 2, title: 'Init the project' },
      { stepNumber: 3, title: 'Start the server' }
    ]);
  });

  it('returns null for a step out of range', async () => {
    expect(await sliceStep('hello-cap', 99)).toBeNull();
  });

  it('returns null for an unknown slug', async () => {
    expect(await sliceStep('no-such-slug', 1)).toBeNull();
  });

  it('authorizes HTML, markdown, and step-list reads before shared cache hits', async () => {
    const { Tutorials, ContentFiles } = cds.entities(NS);
    await INSERT.into(Tutorials).entries({ ID: 'slicer-private', slug: 'secret-cap', title: 'Secret CAP', status: 'ACTIVE', visibility: 'ROLE_GATED' });
    await INSERT.into(ContentFiles).entries({ version: 1, slug: 'secret-cap', mimeType: 'text/html',
      content: gzipSync(Buffer.from(FIXTURE_HTML)), sourceContent: gzipSync(Buffer.from(FIXTURE_MD)) });
    const author = new cds.User({ id: 'author', roles: ['Tutorial.PreRelease'] });
    const reader = new cds.User({ id: 'ordinary', roles: ['authenticated-user'] });
    expect(await sliceStep('secret-cap', 1, reader)).toBeNull();
    expect(await sliceStepMarkdown('secret-cap', 1, undefined, reader)).toBeNull();
    expect(await sliceStep('secret-cap', 1, author)).not.toBeNull();
    expect(await sliceStepMarkdown('secret-cap', 1, undefined, author)).not.toBeNull();
    expect(await sliceAllSteps('secret-cap', author)).toHaveLength(3);
    // The authorized reads warmed both shared caches; neither can grant access.
    expect(await sliceStep('secret-cap', 1, reader)).toBeNull();
    expect(await sliceStepMarkdown('secret-cap', 1, undefined, reader)).toBeNull();
    expect(await sliceAllSteps('secret-cap', reader)).toBeNull();
    expect(await sliceStep('secret-cap', 1, new cds.User('anonymous'))).toBeNull();
  });

  it('rechecks visibility after a public cache entry becomes role-gated', async () => {
    const { Tutorials } = cds.entities(NS);
    const reader = new cds.User('anonymous');
    await sliceStep('hello-cap', 1, reader);
    await sliceStepMarkdown('hello-cap', 1, undefined, reader);
    try {
      await UPDATE(Tutorials).where({ slug: 'hello-cap' }).set({ visibility: 'ROLE_GATED' });
      expect(await sliceStep('hello-cap', 1, reader)).toBeNull();
      expect(await sliceStepMarkdown('hello-cap', 1, undefined, reader)).toBeNull();
    } finally {
      await UPDATE(Tutorials).where({ slug: 'hello-cap' }).set({ visibility: 'UNLISTED' });
    }
    expect(await sliceStep('hello-cap', 1, reader)).not.toBeNull();
  });

  it('does not put restricted fallback or client-supplied tutorial text into Joule prompts', async () => {
    const { buildSystemPrompt } = await import('../../srv/lib/chat-context.js');
    const reader = new cds.User('anonymous');
    const context = { kind: 'tutorial', slug: 'secret-cap', title: 'Secret title', currentStep: 1 };
    const fallback = await buildSystemPrompt({ ...context }, reader);
    expect(fallback).not.toContain('Install CAP');
    expect(fallback).not.toContain('Secret title');
    const supplied = await buildSystemPrompt({ ...context, currentStepText: 'Private client body' }, reader);
    expect(supplied).not.toContain('Private client body');
    const author = new cds.User({ id: 'author', roles: ['Tutorial.PreRelease'] });
    expect(await buildSystemPrompt({ ...context }, author)).toContain('Install CAP');
  });

  it('sliceAllSteps returns metadata only in order', async () => {
    const meta = await sliceAllSteps('hello-cap');
    expect(meta).toEqual([
      { stepNumber: 1, title: 'Install CAP' },
      { stepNumber: 2, title: 'Init the project' },
      { stepNumber: 3, title: 'Start the server' }
    ]);
  });

  it('invalidateSlug clears the cache for that slug', async () => {
    await sliceStep('hello-cap', 1); // warm cache
    await invalidateSlug('hello-cap');
    // A second call should re-hit the DB — assert by mutating and confirming re-read.
    const { ContentFiles } = cds.entities(NS);
    await UPDATE(ContentFiles).where({ slug: 'hello-cap' }).with({
      content: gzipSync(Buffer.from(FIXTURE_HTML.replace('Install CAP', 'INSTALL CAP')))
    });
    const slice = await sliceStep('hello-cap', 1);
    expect(slice.stepTitle).toBe('INSTALL CAP');
  });

  it('sliceStepMarkdown returns per-step source markdown, agreeing with the HTML slice', async () => {
    const md = await sliceStepMarkdown('hello-cap', 1);
    expect(md).not.toBeNull();
    expect(md.stepTitle).toBe('Install CAP');
    expect(md.markdown.startsWith('### Install CAP')).toBe(true);
    expect(md.markdown).toContain('npm install -g @sap/cds-dk');
    // markdown is source, not rendered HTML.
    expect(md.markdown).not.toContain('<section');
    // totalSteps + titles agree with the HTML slicer for the same tutorial.
    // (Cross-check step 3, which no earlier test mutates.)
    expect(md.totalSteps).toBe(3);
    const html3 = await sliceStep('hello-cap', 3);
    const md3 = await sliceStepMarkdown('hello-cap', 3);
    expect(md3.totalSteps).toBe(html3.totalSteps);
    expect(md3.stepTitle).toBe(html3.stepTitle);
  });

  it('sliceStepMarkdown strips image-directive comments', async () => {
    const md = await sliceStepMarkdown('hello-cap', 2);
    expect(md.stepTitle).toBe('Init the project');
    expect(md.markdown).not.toContain('<!-- border -->');
    expect(md.markdown).toContain('![diagram]');
  });

  it('sliceStepMarkdown returns null for an out-of-range step and unknown slug', async () => {
    expect(await sliceStepMarkdown('hello-cap', 99)).toBeNull();
    expect(await sliceStepMarkdown('no-such-slug', 1)).toBeNull();
  });
});
