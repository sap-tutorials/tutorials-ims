import { describe, it, expect, beforeEach } from 'vitest';
import {
  fetchBtpAiBpCorpus,
  extractDocUrlsFromSitemap,
  parseDocHtml,
  _setMockFetcher,
  _resetForTests,
} from '../../../srv/lib/help-docs/btp-ai-bp-fetcher.js';

const SITEMAP_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://btp-ai-bp.docs.sap/about</loc></url>
  <url><loc>https://btp-ai-bp.docs.sap/docs/category/technologies</loc></url>
  <url><loc>https://btp-ai-bp.docs.sap/docs/glossary</loc></url>
  <url><loc>https://btp-ai-bp.docs.sap/docs/technical-view/agentic-ai/concepts/joule-studio-ai-agents</loc></url>
  <url><loc>https://btp-ai-bp.docs.sap/docs/technical-view/agentic-ai/concepts/joule-studio-extending-ai-agents</loc></url>
  <url><loc>https://btp-ai-bp.docs.sap/docs/technical-view/generative-ai/rag/vector-rag-vs-graph-rag</loc></url>
</urlset>`;

const JOULE_STUDIO_HTML = `<!doctype html>
<html lang="en">
<head>
  <title>Joule Studio: Creating AI Agents | SAP Business AI Platform Best Practices</title>
  <meta property="og:title" content="Joule Studio: Creating AI Agents | SAP Business AI Platform Best Practices">
  <meta name="description" content="Best practices for creating, deploying, and governing AI agents with Joule Studio.">
</head>
<body>
  <main>
    <article>
      <nav aria-label="Breadcrumbs">
        <ul class="breadcrumbs">
          <li><span itemprop="name">Technical View</span></li>
          <li><span itemprop="name">Agentic AI</span></li>
          <li><span itemprop="name">Joule Studio: Creating AI Agents</span></li>
        </ul>
      </nav>
      <div class="theme-doc-markdown markdown">
        <div class="hero-header"><h1>Joule Studio: Creating AI Agents</h1></div>
        <p>This best practice focuses on creating AI agents with Joule Studio and deploying them to the SAP-managed Joule Studio runtime.</p>
        <h2 id="1-overview">1 Overview</h2>
        <p>Joule Studio is SAP&#x27;s AI-native development environment for building agents, applications and workflows as part of SAP Business AI Platform. Agents built with Joule Studio are Python-based and use Intent-Based Development (IBD) to start with a user&#x27;s intent and produce a working Python-based AI Agent registered in Joule Work.</p>
      </div>
    </article>
    <div class="col col--3">
      <div class="tableOfContents_bqdL">
        <ul class="table-of-contents">
          <li><a href="#1-overview">1 Overview</a></li>
          <li><a href="#2-business-ai-platform-pre-requisites">2 Business AI Platform Pre-requisites</a></li>
          <li><a href="#3-key-choices-and-guidelines">3 Key Choices and Guidelines</a></li>
          <li><a href="#4-implementation">4 Implementation</a></li>
        </ul>
      </div>
    </div>
  </main>
</body>
</html>`;

describe('btp-ai-bp-fetcher (#3388)', () => {
  beforeEach(() => {
    _resetForTests();
  });

  it('extracts /docs/ URLs from sitemap.xml while skipping /docs/category/*, /docs/glossary, and non-docs routes', () => {
    const urls = extractDocUrlsFromSitemap(SITEMAP_FIXTURE);
    expect(urls).toEqual([
      'https://btp-ai-bp.docs.sap/docs/technical-view/agentic-ai/concepts/joule-studio-ai-agents',
      'https://btp-ai-bp.docs.sap/docs/technical-view/agentic-ai/concepts/joule-studio-extending-ai-agents',
      'https://btp-ai-bp.docs.sap/docs/technical-view/generative-ai/rag/vector-rag-vs-graph-rag',
    ]);
  });

  it('parses title, breadcrumb section, and combined description from Docusaurus HTML', () => {
    const parsed = parseDocHtml(JOULE_STUDIO_HTML);
    expect(parsed.title).toBe('Joule Studio: Creating AI Agents');
    expect(parsed.section).toBe('Technical View > Agentic AI');
    expect(parsed.description).toContain('Best practices for creating, deploying, and governing AI agents with Joule Studio.');
    expect(parsed.description).toContain("Joule Studio is SAP's AI-native development environment");
    expect(parsed.description).toContain('3 Key Choices and Guidelines');
  });

  it('fetches corpus rows with source="btp-ai-bp" and product="btp-ai"', async () => {
    _setMockFetcher(async (url) => {
      if (url.endsWith('/sitemap.xml')) return SITEMAP_FIXTURE;
      return JOULE_STUDIO_HTML;
    });
    const rows = await fetchBtpAiBpCorpus();
    expect(rows).toHaveLength(3);
    expect(rows.every(r => r.source === 'btp-ai-bp')).toBe(true);
    expect(rows.every(r => r.product === 'btp-ai')).toBe(true);
    expect(rows[0].sourceId).toBe('docs/technical-view/agentic-ai/concepts/joule-studio-ai-agents');
    expect(rows[0].url).toBe('https://btp-ai-bp.docs.sap/docs/technical-view/agentic-ai/concepts/joule-studio-ai-agents');
    expect(rows[0].section).toBe('Technical View > Agentic AI');
  });

  it('honors seenSourceIds and limit, and skips per-page fetch failures without aborting', async () => {
    _setMockFetcher(async (url) => {
      if (url.endsWith('/sitemap.xml')) return SITEMAP_FIXTURE;
      if (url.endsWith('/joule-studio-extending-ai-agents')) {
        throw new Error('transient 502');
      }
      return JOULE_STUDIO_HTML;
    });
    const seen = new Set(['docs/technical-view/agentic-ai/concepts/joule-studio-ai-agents']);
    const rows = await fetchBtpAiBpCorpus({ seenSourceIds: seen, limit: 5 });
    expect(rows).toHaveLength(1);
    expect(rows[0].sourceId).toBe('docs/technical-view/generative-ai/rag/vector-rag-vs-graph-rag');
  });

  it('propagates sitemap fetch rejection so orchestrator marks fetcherRejected=true', async () => {
    _setMockFetcher(async () => {
      throw new Error('sitemap 503');
    });
    await expect(fetchBtpAiBpCorpus()).rejects.toThrow(/sitemap 503/);
  });
});
