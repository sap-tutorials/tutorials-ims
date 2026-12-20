// test/unit/cap-native-compute-offload.test.js
// Verifies @sap-tutorials/cap-native off-heap compute & HTML-extraction offload
// across all 4 callers (Track 5, #3534):
//   1. packages/core/step-text-extractor.js (extractStepText)
//   2. srv/jobs/materialize-co-completions.js (aggregateCoCompletionPairs)
//   3. srv/jobs/kg-pagerank-job.js (computePageRank)
//   4. srv/jobs/kg-wcc-job.js (computeWcc)
//
// Covers native mock invocation + return-shape preservation, graceful JS
// fallback when @sap-tutorials/cap-native@0.1.1 lacks the export or throws,
// and both instant kill-switches (CAP_NATIVE_COMPUTE_BYPASS=true and
// CAP_NATIVE_GUARDRAILS_BYPASS=true).

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import { gzipSync } from 'node:zlib';
import {
  extractStepText,
  MAX_CHUNK_CHARS,
  _setNativeStepTextExtractorLoaderForTest,
  _isNativeStepTextExtractorActiveForTest,
} from '../../packages/core/step-text-extractor.js';
import {
  aggregateCoCompletionPairs,
  _setNativeCoCompletionsLoaderForTest,
  _isNativeCoCompletionsActiveForTest,
} from '../../srv/jobs/materialize-co-completions.js';
import {
  computePageRank,
  _setNativePagerankLoaderForTest,
  _isNativePagerankActiveForTest,
} from '../../srv/jobs/kg-pagerank-job.js';
import {
  computeWcc,
  _setNativeWccLoaderForTest,
  _isNativeWccActiveForTest,
} from '../../srv/jobs/kg-wcc-job.js';

const ORIGINAL_GUARDRAILS_BYPASS = process.env.CAP_NATIVE_GUARDRAILS_BYPASS;
const ORIGINAL_COMPUTE_BYPASS = process.env.CAP_NATIVE_COMPUTE_BYPASS;

beforeEach(() => {
  delete process.env.CAP_NATIVE_GUARDRAILS_BYPASS;
  delete process.env.CAP_NATIVE_COMPUTE_BYPASS;
});

afterEach(() => {
  delete process.env.CAP_NATIVE_GUARDRAILS_BYPASS;
  delete process.env.CAP_NATIVE_COMPUTE_BYPASS;
  _setNativeStepTextExtractorLoaderForTest(null);
  _setNativeCoCompletionsLoaderForTest(null);
  _setNativePagerankLoaderForTest(null);
  _setNativeWccLoaderForTest(null);
});

afterAll(() => {
  if (ORIGINAL_GUARDRAILS_BYPASS === undefined) {
    delete process.env.CAP_NATIVE_GUARDRAILS_BYPASS;
  } else {
    process.env.CAP_NATIVE_GUARDRAILS_BYPASS = ORIGINAL_GUARDRAILS_BYPASS;
  }
  if (ORIGINAL_COMPUTE_BYPASS === undefined) {
    delete process.env.CAP_NATIVE_COMPUTE_BYPASS;
  } else {
    process.env.CAP_NATIVE_COMPUTE_BYPASS = ORIGINAL_COMPUTE_BYPASS;
  }
});

describe('@sap-tutorials/cap-native compute & HTML-extraction offload (#3534)', () => {
  describe('1. step-text-extractor (extractStepText)', () => {
    const sampleHtml = '<section data-step="1"><p>Install   CAP</p></section><section data-step="2"><p>Run cds watch</p></section>';
    const sampleGz = gzipSync(Buffer.from(sampleHtml));

    it('invokes native.extractStepText(gzBuffer, MAX_CHUNK_CHARS) when available', () => {
      const expected = [
        { stepNumber: 1, text: 'Native step 1', charCount: 13 },
      ];
      const spy = vi.fn(() => expected);
      _setNativeStepTextExtractorLoaderForTest(() => ({ extractStepText: spy }));

      expect(_isNativeStepTextExtractorActiveForTest()).toBe(true);
      const res = extractStepText(sampleGz);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(sampleGz, MAX_CHUNK_CHARS);
      expect(res).toEqual(expected);
    });

    it('falls back to Cheerio JS path when native addon is 0.1.1 (missing export)', () => {
      _setNativeStepTextExtractorLoaderForTest(() => ({}));
      expect(_isNativeStepTextExtractorActiveForTest()).toBe(false);

      const res = extractStepText(sampleGz);
      expect(res).toEqual([
        { stepNumber: 1, text: 'Install CAP', charCount: 11 },
        { stepNumber: 2, text: 'Run cds watch', charCount: 13 },
      ]);
    });

    it('falls back to Cheerio JS path when loader throws or native call throws', () => {
      _setNativeStepTextExtractorLoaderForTest(() => {
        throw new Error('missing .node binary');
      });
      expect(_isNativeStepTextExtractorActiveForTest()).toBe(false);
      expect(extractStepText(sampleGz)).toHaveLength(2);

      const throwingSpy = vi.fn(() => {
        throw new Error('native panic');
      });
      _setNativeStepTextExtractorLoaderForTest(() => ({ extractStepText: throwingSpy }));
      const res = extractStepText(sampleGz);
      expect(throwingSpy).toHaveBeenCalledTimes(1);
      expect(res).toEqual([
        { stepNumber: 1, text: 'Install CAP', charCount: 11 },
        { stepNumber: 2, text: 'Run cds watch', charCount: 13 },
      ]);
    });

    it.each(['CAP_NATIVE_COMPUTE_BYPASS', 'CAP_NATIVE_GUARDRAILS_BYPASS'])(
      'honors %s=true kill-switch and skips native mock',
      (envVar) => {
        const spy = vi.fn(() => [{ stepNumber: 99, text: 'native', charCount: 6 }]);
        _setNativeStepTextExtractorLoaderForTest(() => ({ extractStepText: spy }));
        process.env[envVar] = 'true';

        expect(_isNativeStepTextExtractorActiveForTest()).toBe(false);
        const res = extractStepText(sampleGz);
        expect(spy).not.toHaveBeenCalled();
        expect(res).toEqual([
          { stepNumber: 1, text: 'Install CAP', charCount: 11 },
          { stepNumber: 2, text: 'Run cds watch', charCount: 13 },
        ]);
      },
    );
  });

  describe('2. materialize-co-completions (aggregateCoCompletionPairs)', () => {
    const sampleRecords = [
      { userId: 'u1', slug: 'tut-a' },
      { userId: 'u1', slug: 'tut-b' },
      { userId: 'u1', slug: 'tut-c' },
      { userId: 'u2', slug: 'tut-a' },
      { userId: 'u2', slug: 'tut-b' },
    ];

    it('invokes native.aggregateCoCompletions(records, topN) when available', () => {
      const expected = [
        { sourceSlug: 'tut-a', targetSlug: 'tut-b', score: 2 },
        { sourceSlug: 'tut-b', targetSlug: 'tut-a', score: 2 },
      ];
      const spy = vi.fn(() => expected);
      _setNativeCoCompletionsLoaderForTest(() => ({ aggregateCoCompletions: spy }));

      expect(_isNativeCoCompletionsActiveForTest()).toBe(true);
      const res = aggregateCoCompletionPairs(sampleRecords, 5);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(sampleRecords, 5);
      expect(res).toEqual(expected);
    });

    it('falls back to JS aggregation when loader returns {} (0.1.1), throws, or native call throws', () => {
      _setNativeCoCompletionsLoaderForTest(() => ({}));
      expect(_isNativeCoCompletionsActiveForTest()).toBe(false);
      const resFromEmpty = aggregateCoCompletionPairs(sampleRecords, 1);
      // With topN=1: tut-a→tut-b (2), tut-b→tut-a (2), tut-c→tut-a (1, tie-break alpha)
      expect(resFromEmpty).toEqual([
        { sourceSlug: 'tut-a', targetSlug: 'tut-b', score: 2 },
        { sourceSlug: 'tut-b', targetSlug: 'tut-a', score: 2 },
        { sourceSlug: 'tut-c', targetSlug: 'tut-a', score: 1 },
      ]);

      _setNativeCoCompletionsLoaderForTest(() => {
        throw new Error('missing .node binary');
      });
      expect(_isNativeCoCompletionsActiveForTest()).toBe(false);
      expect(aggregateCoCompletionPairs(sampleRecords, 1)).toEqual(resFromEmpty);

      const throwingSpy = vi.fn(() => {
        throw new Error('native error');
      });
      _setNativeCoCompletionsLoaderForTest(() => ({ aggregateCoCompletions: throwingSpy }));
      expect(aggregateCoCompletionPairs(sampleRecords, 1)).toEqual(resFromEmpty);
      expect(throwingSpy).toHaveBeenCalledTimes(1);
    });

    it.each(['CAP_NATIVE_COMPUTE_BYPASS', 'CAP_NATIVE_GUARDRAILS_BYPASS'])(
      'honors %s=true kill-switch and skips native mock',
      (envVar) => {
        const spy = vi.fn(() => [{ sourceSlug: 'native', targetSlug: 'x', score: 99 }]);
        _setNativeCoCompletionsLoaderForTest(() => ({ aggregateCoCompletions: spy }));
        process.env[envVar] = 'true';

        expect(_isNativeCoCompletionsActiveForTest()).toBe(false);
        const res = aggregateCoCompletionPairs(sampleRecords, 1);
        expect(spy).not.toHaveBeenCalled();
        expect(res).toEqual([
          { sourceSlug: 'tut-a', targetSlug: 'tut-b', score: 2 },
          { sourceSlug: 'tut-b', targetSlug: 'tut-a', score: 2 },
          { sourceSlug: 'tut-c', targetSlug: 'tut-a', score: 1 },
        ]);
      },
    );
  });

  describe('3. kg-pagerank-job (computePageRank)', () => {
    const vertices = ['hub', 'leaf1', 'leaf2'];
    const edges = [['hub', 'leaf1'], ['hub', 'leaf2']];

    it('invokes native.computePagerank and converts scores array to Map preserving return contract', () => {
      const spy = vi.fn(() => ({
        scores: [
          { vertexKey: 'hub', score: 0.48 },
          { vertexKey: 'leaf1', score: 0.26 },
          { vertexKey: 'leaf2', score: 0.26 },
        ],
        iterations: 12,
        converged: true,
      }));
      _setNativePagerankLoaderForTest(() => ({ computePagerank: spy }));

      expect(_isNativePagerankActiveForTest()).toBe(true);
      const res = computePageRank(vertices, edges, {
        damping: 0.85,
        maxIterations: 50,
        tolerance: 1e-5,
      });

      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(
        vertices,
        [
          { source: 'hub', target: 'leaf1' },
          { source: 'hub', target: 'leaf2' },
        ],
        { damping: 0.85, maxIterations: 50, tolerance: 1e-5 },
      );
      expect(res.rank).toBeInstanceOf(Map);
      expect(res.rank.get('hub')).toBe(0.48);
      expect(res.rank.get('leaf1')).toBe(0.26);
      expect(res.rank.get('leaf2')).toBe(0.26);
      expect(res.iterations).toBe(12);
      expect(res.converged).toBe(true);
      expect(res.selfLoops).toBe(0);
      expect(res.danglingOrphans).toBe(0);
    });

    it('falls back to JS PageRank when loader returns {} (0.1.1), throws, or native call throws', () => {
      _setNativePagerankLoaderForTest(() => ({}));
      expect(_isNativePagerankActiveForTest()).toBe(false);
      const jsRes = computePageRank(vertices, edges);
      expect(jsRes.rank).toBeInstanceOf(Map);
      expect(jsRes.converged).toBe(true);
      expect(jsRes.rank.get('hub')).toBeGreaterThan(jsRes.rank.get('leaf1'));

      _setNativePagerankLoaderForTest(() => {
        throw new Error('missing .node binary');
      });
      expect(_isNativePagerankActiveForTest()).toBe(false);
      const afterLoaderThrow = computePageRank(vertices, edges);
      expect(afterLoaderThrow.rank.get('hub')).toBeCloseTo(jsRes.rank.get('hub'), 12);

      const throwingSpy = vi.fn(() => {
        throw new Error('native error');
      });
      _setNativePagerankLoaderForTest(() => ({ computePagerank: throwingSpy }));
      const afterCallThrow = computePageRank(vertices, edges);
      expect(throwingSpy).toHaveBeenCalledTimes(1);
      expect(afterCallThrow.rank.get('hub')).toBeCloseTo(jsRes.rank.get('hub'), 12);
    });

    it.each(['CAP_NATIVE_COMPUTE_BYPASS', 'CAP_NATIVE_GUARDRAILS_BYPASS'])(
      'honors %s=true kill-switch and skips native mock',
      (envVar) => {
        const spy = vi.fn(() => ({
          scores: [{ vertexKey: 'hub', score: 0.99 }],
          iterations: 1,
          converged: true,
        }));
        _setNativePagerankLoaderForTest(() => ({ computePagerank: spy }));
        process.env[envVar] = 'true';

        expect(_isNativePagerankActiveForTest()).toBe(false);
        const res = computePageRank(vertices, edges);
        expect(spy).not.toHaveBeenCalled();
        expect(res.rank).toBeInstanceOf(Map);
        expect(res.rank.size).toBe(3);
        expect(res.rank.get('hub')).toBeGreaterThan(res.rank.get('leaf1'));
      },
    );
  });

  describe('4. kg-wcc-job (computeWcc)', () => {
    const vertices = ['a', 'b', 'c'];
    const edges = [['a', 'b']];

    it('invokes native.computeWcc(vertices, edges) and preserves exact return shape', () => {
      const expected = {
        components: [
          { vertexKey: 'a', componentId: 'a', componentSize: 2 },
          { vertexKey: 'b', componentId: 'a', componentSize: 2 },
          { vertexKey: 'c', componentId: 'c', componentSize: 1 },
        ],
        componentCount: 2,
      };
      const spy = vi.fn(() => expected);
      _setNativeWccLoaderForTest(() => ({ computeWcc: spy }));

      expect(_isNativeWccActiveForTest()).toBe(true);
      const res = computeWcc(vertices, edges);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(vertices, [{ source: 'a', target: 'b' }]);
      expect(res).toEqual(expected);
    });

    it('falls back to JS union-find when loader returns {} (0.1.1), throws, or native call throws', () => {
      _setNativeWccLoaderForTest(() => ({}));
      expect(_isNativeWccActiveForTest()).toBe(false);
      const jsRes = computeWcc(vertices, edges);
      expect(jsRes.componentCount).toBe(2);
      expect(jsRes.components).toHaveLength(3);

      _setNativeWccLoaderForTest(() => {
        throw new Error('missing .node binary');
      });
      expect(_isNativeWccActiveForTest()).toBe(false);
      expect(computeWcc(vertices, edges)).toEqual(jsRes);

      const throwingSpy = vi.fn(() => {
        throw new Error('native error');
      });
      _setNativeWccLoaderForTest(() => ({ computeWcc: throwingSpy }));
      expect(computeWcc(vertices, edges)).toEqual(jsRes);
      expect(throwingSpy).toHaveBeenCalledTimes(1);
    });

    it.each(['CAP_NATIVE_COMPUTE_BYPASS', 'CAP_NATIVE_GUARDRAILS_BYPASS'])(
      'honors %s=true kill-switch and skips native mock',
      (envVar) => {
        const spy = vi.fn(() => ({ components: [], componentCount: 999 }));
        _setNativeWccLoaderForTest(() => ({ computeWcc: spy }));
        process.env[envVar] = 'true';

        expect(_isNativeWccActiveForTest()).toBe(false);
        const res = computeWcc(vertices, edges);
        expect(spy).not.toHaveBeenCalled();
        expect(res.componentCount).toBe(2);
        const byKey = new Map(res.components.map((c) => [c.vertexKey, c]));
        expect(byKey.get('a').componentSize).toBe(2);
        expect(byKey.get('b').componentSize).toBe(2);
        expect(byKey.get('c').componentSize).toBe(1);
      },
    );
  });
});
