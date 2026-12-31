// test/unit/cap-native-wave2-callers.test.js
// Comprehensive unit tests for all 6 Wave-2 `@sap-tutorials/cap-native` caller
// integrations (compat with cap-native@0.1.8 JS fallback AND cap-native@0.2.0
// native Rust fast paths):
//   Item #1:  srv/lib/analytics-sql-validator.cjs + packages/ontology/sparql-guard.js
//   Item #3:  packages/ontology/format-converters.js + srv/lib/rss-parse.js
//             + scripts/parsers/sanitize-html.ts + srv/developer-service.js
//   Item #4:  srv/lib/prompt-optimizer/input-guard.js
//   Item #5:  packages/core/safe-fetch.js + approuter/lib/safe-fetch.js
//   Item #7:  packages/mcp/tutorial-step-slicer.js
//   Item #11: packages/kg/kg-cycles.js + srv/lib/native-export-builders.js

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import path from 'node:path';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import yauzl from 'yauzl';
import ExcelJS from 'exceljs';

import {
  guardPublicSparql,
  SparqlGuardError,
  MAX_PUBLIC_SPARQL_OFFSET,
  MAX_PUBLIC_TRIPLE_PATTERNS,
  _setNativeSparqlGuardLoaderForTest,
  _isNativeSparqlGuardActiveForTest,
} from '../../packages/ontology/sparql-guard.js';
import {
  CORE_ONTOLOGY_IRI,
  PORTAL_ABOX_GRAPH_IRI,
  DEFAULT_PREFIXES,
  NS,
} from '../../packages/ontology/constants.js';
import {
  convertRdfFormat,
  parseRdfFormat,
  _setNativeRdfConverterLoaderForTest,
  _isNativeRdfConverterActiveForTest,
} from '../../packages/ontology/format-converters.js';
import {
  parseRss,
  _setNativeRssParserLoaderForTest,
  _isNativeRssParserActiveForTest,
} from '../../srv/lib/rss-parse.js';
import {
  stripDangerousHtml,
  ALLOWED_IFRAME_HOSTNAMES,
  _setNativeHtmlSanitizerLoaderForTest,
  _isNativeHtmlSanitizerActiveForTest,
} from '../../scripts/parsers/sanitize-html.ts';
import {
  sanitizeComment,
  _setNativeCommentSanitizerLoaderForTest,
  _isNativeCommentSanitizerActiveForTest,
} from '../../srv/developer-service.js';
import {
  redactSecretsFromText,
  guardPromptInput,
  _setNativeSecretRedactorLoaderForTest,
  _isNativeSecretRedactorActiveForTest,
} from '../../srv/lib/prompt-optimizer/input-guard.js';
import {
  isLiteralPrivateAddress as coreIsPrivateIp,
  resolveAndCheckHost as coreResolveAndCheckHost,
  safeFetch as coreSafeFetch,
  _setLookupForTests as coreSetLookupForTests,
  _setNativeSafeFetchLoaderForTest as coreSetNativeSafeFetchLoader,
  _isNativeSafeFetchActiveForTest as coreIsNativeSafeFetchActive,
} from '../../packages/core/safe-fetch.js';
import {
  parseHtmlStepsFromGzip,
  _setNativeStepSlicerLoaderForTest,
  _isNativeStepSlicerActiveForTest,
} from '../../packages/mcp/tutorial-step-slicer.js';
import {
  findCycles,
  _setNativeGraphCyclesLoaderForTest,
  _isNativeGraphCyclesActiveForTest,
} from '../../packages/kg/kg-cycles.js';
import {
  buildCsvZip,
  buildAnalyticsXlsx,
  _setNativeExportBuildersLoaderForTest,
  _isNativeCsvZipBuilderActiveForTest,
  _isNativeXlsxBuilderActiveForTest,
  _isNativeExportBuildersActiveForTest,
} from '../../srv/lib/native-export-builders.js';

const require = createRequire(import.meta.url);
const sqlValidator = require(path.resolve(import.meta.dirname, '../../srv/lib/analytics-sql-validator.cjs'));
const approuterSafeFetch = require(path.resolve(import.meta.dirname, '../../approuter/lib/safe-fetch.js'));

const ORIGINAL_GUARDRAILS_BYPASS = process.env.CAP_NATIVE_GUARDRAILS_BYPASS;
const ORIGINAL_COMPUTE_BYPASS = process.env.CAP_NATIVE_COMPUTE_BYPASS;

beforeEach(() => {
  delete process.env.CAP_NATIVE_GUARDRAILS_BYPASS;
  delete process.env.CAP_NATIVE_COMPUTE_BYPASS;
});

afterEach(() => {
  delete process.env.CAP_NATIVE_GUARDRAILS_BYPASS;
  delete process.env.CAP_NATIVE_COMPUTE_BYPASS;
  sqlValidator._setNativeSqlValidatorLoaderForTest(null);
  _setNativeSparqlGuardLoaderForTest(null);
  _setNativeRdfConverterLoaderForTest(null);
  _setNativeRssParserLoaderForTest(null);
  _setNativeHtmlSanitizerLoaderForTest(null);
  _setNativeCommentSanitizerLoaderForTest(null);
  _setNativeSecretRedactorLoaderForTest(null);
  coreSetNativeSafeFetchLoader(null);
  coreSetLookupForTests(null);
  approuterSafeFetch._setNativeSafeFetchLoaderForTest(null);
  approuterSafeFetch._setLookupForTests(null);
  _setNativeStepSlicerLoaderForTest(null);
  _setNativeGraphCyclesLoaderForTest(null);
  _setNativeExportBuildersLoaderForTest(null);
  vi.restoreAllMocks();
});

afterAll(() => {
  if (ORIGINAL_GUARDRAILS_BYPASS === undefined) delete process.env.CAP_NATIVE_GUARDRAILS_BYPASS;
  else process.env.CAP_NATIVE_GUARDRAILS_BYPASS = ORIGINAL_GUARDRAILS_BYPASS;
  if (ORIGINAL_COMPUTE_BYPASS === undefined) delete process.env.CAP_NATIVE_COMPUTE_BYPASS;
  else process.env.CAP_NATIVE_COMPUTE_BYPASS = ORIGINAL_COMPUTE_BYPASS;
});

describe('Wave-2 @sap-tutorials/cap-native caller integrations', () => {
  // -------------------------------------------------------------------------
  // Item #1: Full SQL & SPARQL rewriter
  // -------------------------------------------------------------------------
  describe('Item #1a — analytics-sql-validator (validateAndRewriteSelectSql)', () => {
    const ALLOWED = new Set(['TaskRecords', 'Users']);

    it('uses single-pass validateAndRewriteSelectSql and returns canonicalSql directly without node-sql-parser', () => {
      const rewriteSpy = vi.fn(() => ({
        valid: true,
        canonicalSql: 'SELECT "id", "status" FROM "TaskRecords" LIMIT 50',
        selectedColumns: ['id', 'status'],
      }));
      const legacySpy = vi.fn();
      sqlValidator._setNativeSqlValidatorLoaderForTest(() => ({
        validateAndRewriteSelectSql: rewriteSpy,
        validateSelectSql: legacySpy,
      }));

      expect(sqlValidator._isNativeSqlValidatorActiveForTest()).toBe(true);
      const allowedColumnsByTable = new Map([['TaskRecords', new Set(['id', 'status'])]]);
      const res = sqlValidator.validateSelect('SELECT id, status FROM TaskRecords', ALLOWED, {
        allowedColumnsByTable,
        maxLimit: 500,
        defaultLimit: 50,
      });

      expect(rewriteSpy).toHaveBeenCalledTimes(1);
      expect(legacySpy).not.toHaveBeenCalled();
      const [passedSql, passedOpts] = rewriteSpy.mock.calls[0];
      expect(passedSql).toBe('SELECT id, status FROM TaskRecords');
      expect(passedOpts.allowedTables).toEqual(['TaskRecords', 'Users']);
      expect(passedOpts.allowedColumns).toEqual({ TASKRECORDS: ['ID', 'STATUS'] });
      expect(passedOpts.allowedFunctions).toContain('COUNT');
      expect(passedOpts.blockedRegisters).toContain('SYSTEM_USER');
      expect(passedOpts.maxLimit).toBe(500);
      expect(passedOpts.defaultLimit).toBe(50);
      expect(passedOpts.allowSubqueries).toBe(true);
      expect(res).toEqual({
        sql: 'SELECT "id", "status" FROM "TaskRecords" LIMIT 50',
        selectedColumns: ['id', 'status'],
      });
    });

    it('maps native validateAndRewriteSelectSql rejections accurately', () => {
      sqlValidator._setNativeSqlValidatorLoaderForTest(() => ({
        validateAndRewriteSelectSql: () => ({
          valid: false,
          reason: "Function 'OS_COMMAND' is not in the allowed functions",
        }),
      }));
      expect(() => sqlValidator.validateSelect("SELECT os_command('ls') FROM TaskRecords", ALLOWED))
        .toThrow(/Function 'OS_COMMAND' is not in the analytics function allowlist/);

      sqlValidator._setNativeSqlValidatorLoaderForTest(() => ({
        validateAndRewriteSelectSql: () => ({
          valid: false,
          reason: "Blocked register 'SYSTEM_USER' is not permitted",
        }),
      }));
      expect(() => sqlValidator.validateSelect('SELECT SYSTEM_USER FROM TaskRecords', ALLOWED))
        .toThrow(/Identifier 'SYSTEM_USER' is a reserved session-context name/);
    });

    it('falls back to validateSelectSql + node-sql-parser when validateAndRewriteSelectSql is absent (0.1.8)', () => {
      const legacySpy = vi.fn(() => ({ valid: true, tablesReferenced: ['TASKRECORDS'], hasLimit: false }));
      sqlValidator._setNativeSqlValidatorLoaderForTest(() => ({ validateSelectSql: legacySpy }));

      const res = sqlValidator.validateSelect('SELECT id, status FROM TaskRecords', ALLOWED);
      expect(legacySpy).toHaveBeenCalledTimes(1);
      expect(res.sql.toUpperCase()).toContain('SELECT');
      expect(res.selectedColumns).toEqual(['id', 'status']);
    });

    it('honors CAP_NATIVE_GUARDRAILS_BYPASS=true and runs pure JS fallback', () => {
      const rewriteSpy = vi.fn();
      sqlValidator._setNativeSqlValidatorLoaderForTest(() => ({ validateAndRewriteSelectSql: rewriteSpy }));
      process.env.CAP_NATIVE_GUARDRAILS_BYPASS = 'true';

      expect(sqlValidator._isNativeSqlValidatorActiveForTest()).toBe(false);
      const res = sqlValidator.validateSelect('SELECT id FROM TaskRecords', ALLOWED);
      expect(rewriteSpy).not.toHaveBeenCalled();
      expect(res.selectedColumns).toEqual(['id']);
    });
  });

  describe('Item #1b — sparql-guard (validateAndRewriteReadonlySparql)', () => {
    const BASE_OPTS = {
      tboxGraphIri: CORE_ONTOLOGY_IRI,
      aboxGraphIri: PORTAL_ABOX_GRAPH_IRI,
    };

    it('uses single-pass validateAndRewriteReadonlySparql and returns rewrittenSparql directly', () => {
      const rewriteSpy = vi.fn(() => ({
        valid: true,
        queryKind: 'SELECT',
        rewrittenSparql: `SELECT ?s FROM <${CORE_ONTOLOGY_IRI}> FROM <${PORTAL_ABOX_GRAPH_IRI}> WHERE { ?s ?p ?o } LIMIT 100`,
        originalLimit: 5000,
        limitApplied: 100,
      }));
      const legacySpy = vi.fn();
      _setNativeSparqlGuardLoaderForTest(() => ({
        validateAndRewriteReadonlySparql: rewriteSpy,
        validateReadonlySparql: legacySpy,
      }));

      expect(_isNativeSparqlGuardActiveForTest()).toBe(true);
      const res = guardPublicSparql({
        ...BASE_OPTS,
        query: 'SELECT ?s WHERE { ?s ?p ?o } LIMIT 5000',
      });

      expect(rewriteSpy).toHaveBeenCalledTimes(1);
      expect(legacySpy).not.toHaveBeenCalled();
      expect(rewriteSpy).toHaveBeenCalledWith('SELECT ?s WHERE { ?s ?p ?o } LIMIT 5000', {
        allowedGraphs: [CORE_ONTOLOGY_IRI, PORTAL_ABOX_GRAPH_IRI],
        defaultFromGraphs: [CORE_ONTOLOGY_IRI, PORTAL_ABOX_GRAPH_IRI],
        allowServiceFederation: false,
        allowAsk: true,
        allowConstruct: true,
        allowDescribe: false,
        maxLimit: 100,
        maxOffset: MAX_PUBLIC_SPARQL_OFFSET,
        maxTriplePatterns: MAX_PUBLIC_TRIPLE_PATTERNS,
        allowUnboundedPaths: false,
      });
      expect(res.safeQuery).toContain(`FROM <${CORE_ONTOLOGY_IRI}>`);
      expect(res.queryType).toBe('SELECT');
      expect(res.limitApplied).toBe(100);
      expect(res.originalLimit).toBe(5000);
    });

    it('maps native validateAndRewriteReadonlySparql rejections to SparqlGuardError codes', () => {
      _setNativeSparqlGuardLoaderForTest(() => ({
        validateAndRewriteReadonlySparql: () => ({
          valid: false,
          reason: 'Unbounded property path * is not allowed',
        }),
      }));

      let caught;
      try {
        guardPublicSparql({ ...BASE_OPTS, query: 'SELECT ?s WHERE { ?s <urn:p>* ?o }' });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(SparqlGuardError);
      expect(caught.code).toBe('SPARQL_UNBOUNDED_PATH_FORBIDDEN');
    });

    it('falls back to validateReadonlySparql + sparqljs when validateAndRewriteReadonlySparql is absent (0.1.8)', () => {
      const legacySpy = vi.fn(() => ({ valid: true, queryKind: 'SELECT', hasServiceClause: false }));
      _setNativeSparqlGuardLoaderForTest(() => ({ validateReadonlySparql: legacySpy }));

      const res = guardPublicSparql({ ...BASE_OPTS, query: 'SELECT ?s WHERE { ?s ?p ?o } LIMIT 25' });
      expect(legacySpy).toHaveBeenCalledTimes(1);
      expect(res.limitApplied).toBe(25);
      expect(res.safeQuery).toContain(CORE_ONTOLOGY_IRI);
    });

    it('honors CAP_NATIVE_GUARDRAILS_BYPASS=true', () => {
      const rewriteSpy = vi.fn();
      _setNativeSparqlGuardLoaderForTest(() => ({ validateAndRewriteReadonlySparql: rewriteSpy }));
      process.env.CAP_NATIVE_GUARDRAILS_BYPASS = 'true';

      expect(_isNativeSparqlGuardActiveForTest()).toBe(false);
      const res = guardPublicSparql({ ...BASE_OPTS, query: 'ASK { ?s ?p ?o }' });
      expect(rewriteSpy).not.toHaveBeenCalled();
      expect(res.queryType).toBe('ASK');
      expect(res.limitApplied).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // Item #3: RDF/XML, RSS XML, HTML5 Sanitizer, Comment Stripper
  // -------------------------------------------------------------------------
  describe('Item #3a — format-converters (convertRdfFormat & parseRdfQuads)', () => {
    const MINI_TTL = `@prefix kg: <${NS.KG}> .\n@prefix rdfs: <${NS.RDFS}> .\nkg:Cap a kg:Concept ; rdfs:label "CAP"@en .\n`;

    it('delegates convertRdfFormat and parseRdfQuads to native addon when available', () => {
      const convertSpy = vi.fn(() => '<https://developers.sap.com/kg/Cap> <http://www.w3.org/2000/01/rdf-schema#label> "CAP"@en .\n');
      const parseSpy = vi.fn(() => ({
        quads: [
          {
            subject: { termType: 'NamedNode', value: `${NS.KG}Cap` },
            predicate: { termType: 'NamedNode', value: `${NS.RDFS}label` },
            object: { termType: 'Literal', value: 'CAP', language: 'en' },
          },
        ],
        prefixes: { kg: NS.KG },
      }));
      _setNativeRdfConverterLoaderForTest(() => ({
        convertRdfFormat: convertSpy,
        parseRdfQuads: parseSpy,
      }));

      expect(_isNativeRdfConverterActiveForTest()).toBe(true);
      const nt = convertRdfFormat(MINI_TTL, 'ttl', 'nt');
      expect(convertSpy).toHaveBeenCalledWith(MINI_TTL, 'ttl', 'nt', DEFAULT_PREFIXES);
      expect(nt).toContain('"CAP"@en');

      const parsed = parseRdfFormat(MINI_TTL, 'ttl');
      expect(parseSpy).toHaveBeenCalledWith(MINI_TTL, 'ttl');
      expect(parsed.store.size).toBe(1);
      expect(parsed.prefixes.kg).toBe(NS.KG);
    });

    it('falls back to isomorphic JS N3/JSON-LD/RDF-XML implementation when native is absent, throws, or bypassed', () => {
      _setNativeRdfConverterLoaderForTest(() => ({}));
      expect(_isNativeRdfConverterActiveForTest()).toBe(false);
      const owl = convertRdfFormat(MINI_TTL, 'ttl', 'owl');
      expect(owl).toContain('<rdf:RDF');
      expect(parseRdfFormat(owl, 'owl').store.size).toBeGreaterThanOrEqual(2);

      const throwing = vi.fn(() => { throw new Error('native rdf error'); });
      _setNativeRdfConverterLoaderForTest(() => ({ convertRdfFormat: throwing, parseRdfQuads: throwing }));
      const nt = convertRdfFormat(MINI_TTL, 'ttl', 'nt');
      expect(throwing).toHaveBeenCalled();
      expect(nt).toContain('"CAP"@en');

      process.env.CAP_NATIVE_COMPUTE_BYPASS = 'true';
      expect(_isNativeRdfConverterActiveForTest()).toBe(false);
    });
  });

  describe('Item #3b — rss-parse (parseRssXml)', () => {
    const SAMPLE_RSS = `<?xml version="1.0"?><rss><channel><language>en-US</language>` +
      `<item><title>Native RSS</title><link>https://example.com/1</link><pubDate>Tue, 01 Jul 2026 12:00:00 GMT</pubDate><category>CAP</category></item>` +
      `</channel></rss>`;

    it('delegates parseRss to native.parseRssXml when available and normalizes items', () => {
      const spy = vi.fn(() => [
        {
          title: 'From Rust',
          link: 'https://example.com/rust',
          publishedAt: '2026-07-01T12:00:00.000Z',
          description: 'Fast XML',
          author: 'Alice',
          language: 'EN-US',
          guid: 'guid-1',
          categories: ['CAP'],
        },
        { title: 'Incomplete', link: '' },
      ]);
      _setNativeRssParserLoaderForTest(() => ({ parseRssXml: spy }));

      expect(_isNativeRssParserActiveForTest()).toBe(true);
      const items = parseRss(SAMPLE_RSS);
      expect(spy).toHaveBeenCalledWith(SAMPLE_RSS);
      expect(items).toEqual([
        {
          title: 'From Rust',
          link: 'https://example.com/rust',
          publishedAt: '2026-07-01T12:00:00.000Z',
          description: 'Fast XML',
          author: 'Alice',
          language: 'en-us',
          guid: 'guid-1',
          categories: ['CAP'],
        },
      ]);
    });

    it('falls back to JS parser when missing, throwing, or bypassed', () => {
      _setNativeRssParserLoaderForTest(() => ({}));
      expect(_isNativeRssParserActiveForTest()).toBe(false);
      const jsItems = parseRss(SAMPLE_RSS);
      expect(jsItems).toHaveLength(1);
      expect(jsItems[0].title).toBe('Native RSS');
      expect(jsItems[0].language).toBe('en-us');

      const boom = vi.fn(() => { throw new Error('xml panic'); });
      _setNativeRssParserLoaderForTest(() => ({ parseRssXml: boom }));
      expect(parseRss(SAMPLE_RSS)).toEqual(jsItems);
      expect(boom).toHaveBeenCalledTimes(1);

      process.env.CAP_NATIVE_COMPUTE_BYPASS = 'true';
      expect(_isNativeRssParserActiveForTest()).toBe(false);
    });
  });

  describe('Item #3c — sanitize-html (sanitizeTutorialHtml)', () => {
    it('delegates HTML sanitization to native.sanitizeTutorialHtml with allowlist options while preserving code fences & shortcodes', () => {
      const spy = vi.fn((input) => input.replace(/<script[\s\S]*?<\/script>/gi, ''));
      _setNativeHtmlSanitizerLoaderForTest(() => ({ sanitizeTutorialHtml: spy }));

      expect(_isNativeHtmlSanitizerActiveForTest()).toBe(true);
      const md = [
        'Intro {{< tut-ui "Save" >}} <script>alert(1)</script><b>ok</b>',
        '',
        '```html',
        '<script>kept-in-fence()</script>',
        '```',
      ].join('\n');

      const out = stripDangerousHtml(md, { allowDataUrls: true });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][1]).toEqual({
        allowedIframeHostnames: [...ALLOWED_IFRAME_HOSTNAMES],
        allowDataUrls: true,
        lazyEmbedIframes: true,
      });
      expect(out).toContain('{{< tut-ui "Save" >}}');
      expect(out).toContain('<b>ok</b>');
      expect(out).not.toContain('<script>alert(1)</script>');
      expect(out).toContain('<script>kept-in-fence()</script>');
    });

    it('falls back to sanitize-html when native is absent, throws, or bypassed', () => {
      _setNativeHtmlSanitizerLoaderForTest(() => ({}));
      expect(_isNativeHtmlSanitizerActiveForTest()).toBe(false);
      expect(stripDangerousHtml('<script>x()</script><p>Safe</p>')).toBe('<p>Safe</p>');

      const boom = vi.fn(() => { throw new Error('ammonia panic'); });
      _setNativeHtmlSanitizerLoaderForTest(() => ({ sanitizeTutorialHtml: boom }));
      expect(stripDangerousHtml('<script>x()</script><p>Safe</p>')).toBe('<p>Safe</p>');
      expect(boom).toHaveBeenCalledTimes(1);

      process.env.CAP_NATIVE_GUARDRAILS_BYPASS = 'true';
      expect(_isNativeHtmlSanitizerActiveForTest()).toBe(false);
    });
  });

  describe('Item #3d — developer-service sanitizeComment (stripHtmlToText)', () => {
    it('delegates sanitizeComment to native.stripHtmlToText and still enforces control-char stripping & 2000-char cap', () => {
      const spy = vi.fn(() => 'Great tutorial! a < b');
      _setNativeCommentSanitizerLoaderForTest(() => ({ stripHtmlToText: spy }));

      expect(_isNativeCommentSanitizerActiveForTest()).toBe(true);
      const clean = sanitizeComment('<script>alert(1)</script>Great <b>tutorial</b>! a < b');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(clean).toBe('Great tutorial! a &lt; b');
      expect(sanitizeComment('')).toBeNull();
    });

    it('falls back to regex sanitizer when native is absent, throws, or bypassed', () => {
      _setNativeCommentSanitizerLoaderForTest(() => ({}));
      expect(_isNativeCommentSanitizerActiveForTest()).toBe(false);
      expect(sanitizeComment('<script>bad()</script><b>Hello</b> world')).toBe('Hello world');

      const boom = vi.fn(() => { throw new Error('strip panic'); });
      _setNativeCommentSanitizerLoaderForTest(() => ({ stripHtmlToText: boom }));
      expect(sanitizeComment('<b>Hello</b>')).toBe('Hello');

      process.env.CAP_NATIVE_GUARDRAILS_BYPASS = 'true';
      expect(_isNativeCommentSanitizerActiveForTest()).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Item #4: Prompt Optimizer single-pass secret redaction
  // -------------------------------------------------------------------------
  describe('Item #4 — prompt-optimizer input-guard (redactSecrets)', () => {
    it('calls native.redactSecrets in a single pass with expected options', () => {
      const spy = vi.fn(() => ({
        text: 'Use token [REDACTED_GITHUB_TOKEN] for CI',
        redactions: [{ id: 'github_token', label: 'GitHub token', count: 1 }],
      }));
      _setNativeSecretRedactorLoaderForTest(() => ({ redactSecrets: spy }));

      expect(_isNativeSecretRedactorActiveForTest()).toBe(true);
      const fakeGh = 'ghp_' + 'A'.repeat(24);
      const res = guardPromptInput(`Use token ${fakeGh} for CI`);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(`Use token ${fakeGh} for CI`, {
        checkHighEntropy: true,
        checkPaymentCards: true,
        preserveIndentation: true,
      });
      expect(res.ok).toBe(true);
      expect(res.sanitizedPrompt).toBe('Use token [REDACTED_GITHUB_TOKEN] for CI');
      expect(res.redactions).toEqual([{ id: 'github_token', label: 'GitHub token', count: 1 }]);
    });

    it('falls back to JS redaction when absent, throwing, or bypassed', () => {
      _setNativeSecretRedactorLoaderForTest(() => ({}));
      expect(_isNativeSecretRedactorActiveForTest()).toBe(false);
      const fakeGh = 'ghp_' + 'B'.repeat(24);
      const jsRes = redactSecretsFromText(`Token ${fakeGh} on host dev.wdf.sap.corp`);
      expect(jsRes.text).toContain('[REDACTED_GITHUB_TOKEN]');
      expect(jsRes.text).toContain('{{SAP_SYSTEM_HOST}}');
      expect(jsRes.redactions.map((r) => r.id)).toEqual(['github_token', 'internal_sap_host']);

      const boom = vi.fn(() => { throw new Error('redact error'); });
      _setNativeSecretRedactorLoaderForTest(() => ({ redactSecrets: boom }));
      expect(redactSecretsFromText(`Token ${fakeGh}`)).toMatchObject({
        text: 'Token [REDACTED_GITHUB_TOKEN]',
      });

      process.env.CAP_NATIVE_GUARDRAILS_BYPASS = 'true';
      expect(_isNativeSecretRedactorActiveForTest()).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Item #5: DNS-pinning SSRF safeFetch (core + approuter)
  // -------------------------------------------------------------------------
  describe('Item #5 — DNS-pinning SSRF safeFetch (packages/core & approuter/lib)', () => {
    it('packages/core/safe-fetch delegates isLiteralPrivateAddress and safeFetchUrl to native and wraps Response', async () => {
      const ipSpy = vi.fn((ip) => ip === '::ffff:7f00:1' || ip === '127.0.0.1');
      const fetchSpy = vi.fn(async () => ({
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'application/json' },
        body: '{"ok":true}',
        url: 'https://example.com/api',
      }));
      coreSetNativeSafeFetchLoader(() => ({
        isPrivateIpAddress: ipSpy,
        safeFetchUrl: fetchSpy,
      }));

      expect(coreIsNativeSafeFetchActive()).toBe(true);
      expect(coreIsPrivateIp('[::ffff:7f00:1]')).toBe(true);
      expect(ipSpy).toHaveBeenCalledWith('::ffff:7f00:1');

      const res = await coreSafeFetch('https://example.com/api', {
        allowedHosts: new Set(['example.com']),
        allowedProtocols: ['https:'],
        timeoutMs: 5000,
        maxRedirects: 2,
        fetchInit: { method: 'POST', headers: { 'X-Test': '1' }, body: '{"hi":1}' },
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith('https://example.com/api', {
        method: 'POST',
        headers: { 'X-Test': '1' },
        body: '{"hi":1}',
        allowedHosts: ['example.com'],
        allowedProtocols: ['https:'],
        timeoutMs: 5000,
        maxRedirects: 2,
      });
      expect(res).toBeInstanceOf(Response);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    });

    it('packages/core/safe-fetch handles 204 No Content and maps native SSRF/redirect errors fail-closed', async () => {
      coreSetNativeSafeFetchLoader(() => ({
        safeFetchUrl: vi.fn(async () => ({ status: 204, body: '' })),
      }));
      const r204 = await coreSafeFetch('https://example.com/ping');
      expect(r204.status).toBe(204);

      coreSetNativeSafeFetchLoader(() => ({
        safeFetchUrl: vi.fn(async () => { throw new Error('SSRF blocked: resolved to private IP 169.254.169.254'); }),
      }));
      await expect(coreSafeFetch('https://rebind.example/')).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });

      coreSetNativeSafeFetchLoader(() => ({
        safeFetchUrl: vi.fn(async () => { throw new Error('Exceeded max redirects (3)'); }),
      }));
      await expect(coreSafeFetch('https://loop.example/')).rejects.toMatchObject({ code: 'TOO_MANY_REDIRECTS' });
    });

    it('packages/core/safe-fetch skips native safeFetchUrl when custom fetchImpl or _lookup override is active', async () => {
      const fetchSpy = vi.fn();
      coreSetNativeSafeFetchLoader(() => ({ safeFetchUrl: fetchSpy }));
      coreSetLookupForTests(async () => [{ address: '93.184.216.34', family: 4 }]);

      const customTransport = vi.fn(async () => new Response('from-curl', { status: 200 }));
      const r = await coreSafeFetch('https://example.com/feed', { fetchImpl: customTransport });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(customTransport).toHaveBeenCalledTimes(1);
      expect(await r.text()).toBe('from-curl');

      // Even without fetchImpl, custom _lookup keeps JS path active
      const check = await coreResolveAndCheckHost('example.com');
      expect(check).toEqual({ ok: true });
    });

    it('approuter/lib/safe-fetch delegates isPrivateIpAddress and safeFetchUrl to native and honors kill-switch', async () => {
      const ipSpy = vi.fn((ip) => ip === '::ffff:a9fe:a9fe');
      const fetchSpy = vi.fn(async () => ({
        status: 200,
        headers: { 'content-type': 'text/plain' },
        body: 'hello-approuter',
      }));
      approuterSafeFetch._setNativeSafeFetchLoaderForTest(() => ({
        isPrivateIpAddress: ipSpy,
        safeFetchUrl: fetchSpy,
      }));

      expect(approuterSafeFetch._isNativeSafeFetchActiveForTest()).toBe(true);
      expect(approuterSafeFetch.isLiteralPrivateAddress('[::ffff:a9fe:a9fe]')).toBe(true);
      expect(ipSpy).toHaveBeenCalledWith('::ffff:a9fe:a9fe');

      const res = await approuterSafeFetch.safeFetch('https://raw.githubusercontent.com/a/b.png', {
        allowedHosts: new Set(['raw.githubusercontent.com']),
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(res).toBeInstanceOf(Response);
      expect(await res.text()).toBe('hello-approuter');

      process.env.CAP_NATIVE_GUARDRAILS_BYPASS = 'true';
      expect(approuterSafeFetch._isNativeSafeFetchActiveForTest()).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Item #7: Replace Cheerio in tutorial-step-slicer.js
  // -------------------------------------------------------------------------
  describe('Item #7 — tutorial-step-slicer (sliceTutorialSteps)', () => {
    const HTML = `
      <main>
        <section class="step" data-step-number="1">
          <h2 class="step-title">Install CAP</h2>
          <p>Run <code>npm i -g @sap/cds-dk</code></p>
        </section>
        <section class="step" data-step-number="2">
          <h2 class="step-title">Run cds watch</h2>
          <p>Open localhost:4004</p>
        </section>
      </main>`;
    const GZ = gzipSync(Buffer.from(HTML));

    it('invokes native.sliceTutorialSteps(gzBuf) directly on raw gzipped buffer', () => {
      const spy = vi.fn(() => [
        { stepNumber: 1, title: 'Install CAP', html: '<section class="step" data-step-number="1">...</section>', text: 'Install CAP Run npm' },
        { stepNumber: 2, title: 'Run cds watch', html: '<section class="step" data-step-number="2">...</section>', text: 'Run cds watch Open localhost' },
      ]);
      _setNativeStepSlicerLoaderForTest(() => ({ sliceTutorialSteps: spy }));

      expect(_isNativeStepSlicerActiveForTest()).toBe(true);
      const map = parseHtmlStepsFromGzip(GZ, 'hello-cap');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(GZ);
      expect(map).toBeInstanceOf(Map);
      expect(map.size).toBe(2);
      expect(map.get(1)).toEqual({
        title: 'Install CAP',
        html: '<section class="step" data-step-number="1">...</section>',
        text: 'Install CAP Run npm',
      });
    });

    it('falls back cleanly to gunzipSync + Cheerio when native is absent, throws, or bypassed', () => {
      _setNativeStepSlicerLoaderForTest(() => ({}));
      expect(_isNativeStepSlicerActiveForTest()).toBe(false);
      const jsMap = parseHtmlStepsFromGzip(GZ, 'hello-cap');
      expect(jsMap.size).toBe(2);
      expect(jsMap.get(1).title).toBe('Install CAP');
      expect(jsMap.get(2).text).toContain('Open localhost:4004');

      const boom = vi.fn(() => { throw new Error('slicer panic'); });
      _setNativeStepSlicerLoaderForTest(() => ({ sliceTutorialSteps: boom }));
      const afterBoom = parseHtmlStepsFromGzip(GZ, 'hello-cap');
      expect(boom).toHaveBeenCalledTimes(1);
      expect(afterBoom.get(1).title).toBe('Install CAP');

      process.env.CAP_NATIVE_COMPUTE_BYPASS = 'true';
      expect(_isNativeStepSlicerActiveForTest()).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Item #11: Iterative Graph Cycle Detection & Off-Heap Export Builders
  // -------------------------------------------------------------------------
  describe('Item #11a — kg-cycles (findGraphCycles)', () => {
    const EDGES = [
      { id: 'e1', source: 'A', target: 'B', predicate: 'requires', confidence: 0.9 },
      { id: 'e2', source: 'B', target: 'A', predicate: 'requires', confidence: 0.6 },
    ];

    it('delegates findCycles to native.findGraphCycles and preserves full edge objects & weakestEdges parity', () => {
      // Simulate Rust returning edge IDs or stripped edge objects
      const spy = vi.fn(() => ({
        cycles: [[{ id: 'e1', source: 'A', target: 'B', confidence: 0.9 }, { id: 'e2', source: 'B', target: 'A', confidence: 0.6 }]],
        weakestEdges: ['e2'],
      }));
      _setNativeGraphCyclesLoaderForTest(() => ({ findGraphCycles: spy }));

      expect(_isNativeGraphCyclesActiveForTest()).toBe(true);
      const res = findCycles(EDGES);
      expect(spy).toHaveBeenCalledWith(EDGES);
      expect(res.weakestEdges).toEqual(['e2']);
      expect(res.cycles).toHaveLength(1);
      expect(res.cycles[0][0]).toBe(EDGES[0]);
      expect(res.cycles[0][1].predicate).toBe('requires');
    });

    it('falls back to JS DFS when native is absent, throws, or bypassed', () => {
      _setNativeGraphCyclesLoaderForTest(() => ({}));
      expect(_isNativeGraphCyclesActiveForTest()).toBe(false);
      const jsRes = findCycles(EDGES);
      expect(jsRes.cycles).toHaveLength(1);
      expect(jsRes.weakestEdges).toEqual(['e2']);

      const boom = vi.fn(() => { throw new Error('graph panic'); });
      _setNativeGraphCyclesLoaderForTest(() => ({ findGraphCycles: boom }));
      expect(findCycles(EDGES)).toEqual(jsRes);
      expect(boom).toHaveBeenCalledTimes(1);

      process.env.CAP_NATIVE_COMPUTE_BYPASS = 'true';
      expect(_isNativeGraphCyclesActiveForTest()).toBe(false);
    });
  });

  describe('Item #11b — native-export-builders (buildCsvZip & buildAnalyticsXlsx)', () => {
    const SAMPLE_ENTRIES = [
      { name: 'IMS_TASK.csv', headers: ['ID', 'TITLE'], rows: [[1, 'Hello CAP'], [2, 'Second, "quoted"']] },
    ];
    const SAMPLE_SHEETS = [
      { name: 'IMS_TASK', headers: ['ID', 'TITLE'], rows: [[1, 'Hello CAP']] },
    ];

    it('invokes native.buildCsvZip and native.buildAnalyticsXlsx when available', async () => {
      const zipStub = Buffer.from('PK\x03\x04native-zip');
      const xlsxStub = Buffer.from('PK\x03\x04native-xlsx');
      const zipSpy = vi.fn(() => zipStub);
      const xlsxSpy = vi.fn(() => new Uint8Array(xlsxStub));

      _setNativeExportBuildersLoaderForTest(() => ({
        buildCsvZip: zipSpy,
        buildAnalyticsXlsx: xlsxSpy,
      }));

      expect(_isNativeExportBuildersActiveForTest()).toBe(true);
      expect(_isNativeCsvZipBuilderActiveForTest()).toBe(true);
      expect(_isNativeXlsxBuilderActiveForTest()).toBe(true);

      const z = await buildCsvZip(SAMPLE_ENTRIES, { compressionLevel: 6 });
      expect(zipSpy).toHaveBeenCalledWith(
        [{ name: 'IMS_TASK.csv', headers: ['ID', 'TITLE'], rows: [['1', 'Hello CAP'], ['2', 'Second, "quoted"']] }],
        { compressionLevel: 6 },
      );
      expect(z.equals(zipStub)).toBe(true);

      const x = await buildAnalyticsXlsx(SAMPLE_SHEETS);
      expect(xlsxSpy).toHaveBeenCalledWith(
        [{ name: 'IMS_TASK', headers: ['ID', 'TITLE'], rows: [['1', 'Hello CAP']] }],
        {},
      );
      expect(Buffer.isBuffer(x)).toBe(true);
      expect(x.equals(xlsxStub)).toBe(true);
    });

    it('falls back to JS archiver + ExcelJS when native exports are absent, throw, or bypassed', async () => {
      _setNativeExportBuildersLoaderForTest(() => ({}));
      expect(_isNativeExportBuildersActiveForTest()).toBe(false);

      const zipBuf = await buildCsvZip(SAMPLE_ENTRIES);
      const zipEntryNames = await new Promise((resolve, reject) => {
        yauzl.fromBuffer(zipBuf, { lazyEntries: true }, (err, zipfile) => {
          if (err) return reject(err);
          const names = [];
          zipfile.on('entry', (e) => { names.push(e.fileName); zipfile.readEntry(); });
          zipfile.on('end', () => resolve(names));
          zipfile.readEntry();
        });
      });
      expect(zipEntryNames).toEqual(['IMS_TASK.csv']);

      const xlsxBuf = await buildAnalyticsXlsx(SAMPLE_SHEETS);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(xlsxBuf);
      expect(wb.worksheets.map((ws) => ws.name)).toEqual(['IMS_TASK']);
      expect(wb.getWorksheet('IMS_TASK').getRow(2).values.slice(1)).toEqual([1, 'Hello CAP']);

      const boom = vi.fn(() => { throw new Error('export panic'); });
      _setNativeExportBuildersLoaderForTest(() => ({ buildCsvZip: boom, buildAnalyticsXlsx: boom }));
      const fallbackZip = await buildCsvZip(SAMPLE_ENTRIES);
      expect(boom).toHaveBeenCalledTimes(1);
      expect(fallbackZip.subarray(0, 2).toString()).toBe('PK');

      process.env.CAP_NATIVE_COMPUTE_BYPASS = 'true';
      expect(_isNativeExportBuildersActiveForTest()).toBe(false);
    });
  });
});
