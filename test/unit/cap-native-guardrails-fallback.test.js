// test/unit/cap-native-guardrails-fallback.test.js
// Verifies @sap-tutorials/cap-native integration, CAP_NATIVE_GUARDRAILS_BYPASS=true
// kill-switch, and graceful JS fallback when native loading throws (#3523 PR 1).

import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  sanitizeMemoryText,
  validateMemoryContent,
  computeMemoryHash,
  tokenJaccardSimilarity,
  _setNativeMemoryGuardrailsLoaderForTest,
  _isNativeMemoryGuardrailsActiveForTest,
} from '../../packages/core/memory-guardrails.js';
import {
  guardPublicSparql,
  SparqlGuardError,
  _setNativeSparqlGuardLoaderForTest,
  _isNativeSparqlGuardActiveForTest,
} from '../../packages/ontology/sparql-guard.js';
import {
  CORE_ONTOLOGY_IRI,
  PORTAL_ABOX_GRAPH_IRI,
} from '../../packages/ontology/constants.js';

const require = createRequire(import.meta.url);
const sqlValidator = require(path.resolve(import.meta.dirname, '../../srv/lib/analytics-sql-validator.cjs'));

const ALLOWED_TABLES = new Set(['TaskRecords', 'Users', 'Tutorials']);
const SPARQL_OPTS = {
  tboxGraphIri: CORE_ONTOLOGY_IRI,
  aboxGraphIri: PORTAL_ABOX_GRAPH_IRI,
};

const ORIGINAL_BYPASS = process.env.CAP_NATIVE_GUARDRAILS_BYPASS;

beforeEach(() => {
  delete process.env.CAP_NATIVE_GUARDRAILS_BYPASS;
});

afterEach(() => {
  delete process.env.CAP_NATIVE_GUARDRAILS_BYPASS;
  _setNativeMemoryGuardrailsLoaderForTest(null);
  sqlValidator._setNativeSqlValidatorLoaderForTest(null);
  _setNativeSparqlGuardLoaderForTest(null);
});

afterAll(() => {
  if (ORIGINAL_BYPASS === undefined) {
    delete process.env.CAP_NATIVE_GUARDRAILS_BYPASS;
  } else {
    process.env.CAP_NATIVE_GUARDRAILS_BYPASS = ORIGINAL_BYPASS;
  }
});

describe('@sap-tutorials/cap-native guardrails integration & fallback (#3523)', () => {
  it('loads the native addon by default across all three guardrail modules', () => {
    expect(_isNativeMemoryGuardrailsActiveForTest()).toBe(true);
    expect(sqlValidator._isNativeSqlValidatorActiveForTest()).toBe(true);
    expect(_isNativeSparqlGuardActiveForTest()).toBe(true);
  });

  describe('CAP_NATIVE_GUARDRAILS_BYPASS=true kill-switch', () => {
    it('bypasses native addon and preserves identical behavior via JS fallback', () => {
      const sampleText = '  Uses SAP CAP with ＜Node.js＞\u200B and TypeScript  ';
      const secretText = `Token ${['eyJ', 'hbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.', 'eyJ', 'zdWIiOiIxMjM0NTY3ODkwIn0.', 'abc123def456ghi789'].join('')}`;

      // Native path
      const nativeSanitized = sanitizeMemoryText(sampleText);
      const nativeHash = computeMemoryHash('Developer uses CAP with TypeScript');
      const nativeSim = tokenJaccardSimilarity(
        'Uses VS Code and SAP Business Application Studio on macOS',
        'Uses VS Code, SAP Business Application Studio, and macOS daily',
      );
      const nativeSecret = validateMemoryContent(secretText, 'tech_stack');

      // Bypass path (JS fallback)
      process.env.CAP_NATIVE_GUARDRAILS_BYPASS = 'true';
      expect(_isNativeMemoryGuardrailsActiveForTest()).toBe(false);
      expect(sqlValidator._isNativeSqlValidatorActiveForTest()).toBe(false);
      expect(_isNativeSparqlGuardActiveForTest()).toBe(false);

      expect(sanitizeMemoryText(sampleText)).toBe(nativeSanitized);
      expect(computeMemoryHash('Developer uses CAP with TypeScript')).toBe(nativeHash);
      expect(tokenJaccardSimilarity(
        'Uses VS Code and SAP Business Application Studio on macOS',
        'Uses VS Code, SAP Business Application Studio, and macOS daily',
      )).toBeCloseTo(nativeSim, 10);
      expect(validateMemoryContent(secretText, 'tech_stack')).toEqual(nativeSecret);

      // SQL validator still enforces SELECT-only + function allowlist under bypass
      expect(sqlValidator.validateSelect('SELECT id FROM TaskRecords', ALLOWED_TABLES).sql).toMatch(/SELECT/i);
      expect(() => sqlValidator.validateSelect('DROP TABLE TaskRecords', ALLOWED_TABLES)).toThrow(/select/i);
      expect(() => sqlValidator.validateSelect("SELECT os_command('ls') FROM TaskRecords", ALLOWED_TABLES))
        .toThrow(/function.*allowlist/i);

      // SPARQL guard still enforces read-only + LIMIT clamping + SERVICE block under bypass
      const sparqlRes = guardPublicSparql({
        ...SPARQL_OPTS,
        query: 'SELECT ?s WHERE { ?s ?p ?o } LIMIT 5000',
      });
      expect(sparqlRes.limitApplied).toBe(100);
      expect(() => guardPublicSparql({
        ...SPARQL_OPTS,
        query: 'SELECT ?s WHERE { SERVICE <https://evil.example/sparql> { ?s ?p ?o } }',
      })).toThrow(SparqlGuardError);
    });
  });

  describe('graceful JS fallback when native addon loading throws', () => {
    it('falls back cleanly in memory-guardrails without throwing', () => {
      _setNativeMemoryGuardrailsLoaderForTest(() => {
        throw new Error('simulated missing .node binary');
      });
      expect(_isNativeMemoryGuardrailsActiveForTest()).toBe(false);

      expect(sanitizeMemoryText('  CAP\u200B  Node.js  ')).toBe('CAP Node.js');
      expect(validateMemoryContent('Uses SAP CAP with TypeScript', 'tech_stack').ok).toBe(true);
      expect(validateMemoryContent('Contact alice@example.com', 'tech_stack')).toMatchObject({
        ok: false,
        reasonCode: 'pii_detected',
        ruleId: 'email_address',
      });
      expect(computeMemoryHash('Uses CAP with TypeScript')).toMatch(/^[0-9a-f]{64}$/);
      expect(tokenJaccardSimilarity('Uses CAP', 'Uses CAP')).toBe(1);
    });

    it('falls back cleanly in analytics-sql-validator without throwing', () => {
      sqlValidator._setNativeSqlValidatorLoaderForTest(() => {
        throw new Error('simulated missing .node binary');
      });
      expect(sqlValidator._isNativeSqlValidatorActiveForTest()).toBe(false);

      const ok = sqlValidator.validateSelect('SELECT id FROM TaskRecords', ALLOWED_TABLES);
      expect(ok.sql).toMatch(/SELECT/i);
      expect(() => sqlValidator.validateSelect('DELETE FROM TaskRecords', ALLOWED_TABLES)).toThrow(/select/i);
      expect(() => sqlValidator.validateSelect("SELECT os_command('ls') FROM TaskRecords", ALLOWED_TABLES))
        .toThrow(/function.*allowlist/i);
    });

    it('falls back cleanly in sparql-guard without throwing', () => {
      _setNativeSparqlGuardLoaderForTest(() => {
        throw new Error('simulated missing .node binary');
      });
      expect(_isNativeSparqlGuardActiveForTest()).toBe(false);

      const ok = guardPublicSparql({
        ...SPARQL_OPTS,
        query: 'SELECT ?s WHERE { ?s ?p ?o } LIMIT 10',
      });
      expect(ok.queryType).toBe('SELECT');
      expect(ok.limitApplied).toBe(10);

      let caught;
      try {
        guardPublicSparql({
          ...SPARQL_OPTS,
          query: 'SELECT ?s WHERE { SERVICE <https://evil.example/sparql> { ?s ?p ?o } }',
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(SparqlGuardError);
      expect(caught.code).toBe('SPARQL_SERVICE_FORBIDDEN');
    });
  });

  describe('native security parity checks', () => {
    it('SQL validator keeps ALLOWED_FUNCTIONS whitelist active when native pre-check passes', () => {
      expect(sqlValidator._isNativeSqlValidatorActiveForTest()).toBe(true);
      expect(() =>
        sqlValidator.validateSelect("SELECT os_command('id') FROM TaskRecords", ALLOWED_TABLES),
      ).toThrow(/function.*allowlist/i);
    });

    it('SPARQL guard maps native rejections to exact SparqlGuardError codes and still clamps LIMIT > 100', () => {
      expect(_isNativeSparqlGuardActiveForTest()).toBe(true);

      const clamped = guardPublicSparql({
        ...SPARQL_OPTS,
        query: 'SELECT ?s WHERE { ?s ?p ?o } LIMIT 5000',
      });
      expect(clamped.originalLimit).toBe(5000);
      expect(clamped.limitApplied).toBe(100);

      const cases = [
        ['SELECT ?s WHERE { SERVICE <https://evil.example/sparql> { ?s ?p ?o } }', 'SPARQL_SERVICE_FORBIDDEN'],
        ['DESCRIBE <https://developers.sap.com/kg/Concept>', 'SPARQL_QUERY_TYPE_FORBIDDEN'],
        ['INSERT DATA { <urn:a> <urn:b> <urn:c> }', 'SPARQL_UPDATE_FORBIDDEN'],
        ['SELECT ??? BROKEN', 'SPARQL_SYNTAX_ERROR'],
      ];
      for (const [query, expectedCode] of cases) {
        let caught;
        try {
          guardPublicSparql({ ...SPARQL_OPTS, query });
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(SparqlGuardError);
        expect(caught.code).toBe(expectedCode);
      }
    });

    it('shared esbuild bundles leave @sap-tutorials/cap-native external', () => {
      const coreBundle = path.resolve(import.meta.dirname, '../../srv/lib/_shared/core.bundle.mjs');
      const ontologyBundle = path.resolve(import.meta.dirname, '../../srv/lib/_shared/ontology.bundle.mjs');
      if (fs.existsSync(coreBundle)) {
        const content = fs.readFileSync(coreBundle, 'utf8');
        expect(content).toContain('@sap-tutorials/cap-native');
        expect(content).not.toContain('cap-native.win32-x64');
      }
      if (fs.existsSync(ontologyBundle)) {
        const content = fs.readFileSync(ontologyBundle, 'utf8');
        expect(content).toContain('@sap-tutorials/cap-native');
        expect(content).not.toContain('cap-native.win32-x64');
      }
    });
  });
});
