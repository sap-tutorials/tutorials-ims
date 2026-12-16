// test/unit/srv/graph-path-route.test.js
//
// Unit tests for upgraded GET /graph/path (#3497 Phase 1):
//   - Uses findPathV2OrV1 returning connected vertices (including bridging concepts)
//     alongside backward-compatible steps
//   - Supports multi-type typed node IDs (e.g. c:cap -> p:sap-btp) via BFS fallback
//   - Preserves 400 validation guards & 404 on disconnected nodes

import { describe, it, expect, vi, beforeEach } from 'vitest';

function makeRes() {
  return {
    _status: 200,
    _body: null,
    headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(s) { this._status = s; return this; },
    json(b) { this._body = b; return this; },
  };
}

describe('graphPathHandler (#3497)', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('rejects missing, invalid, or identical endpoints with 400', async () => {
    vi.doMock('@sap/cds', () => ({
      default: {
        log: () => ({ warn: vi.fn(), error: vi.fn() }),
        connect: { to: vi.fn().mockResolvedValue({}) },
      },
    }));
    vi.doMock('../../../srv/lib/build-explore-data.js', () => ({
      getExplorePayloadCached: vi.fn().mockResolvedValue({ nodes: [], edges: [] }),
    }));
    const { graphPathHandler } = await import('../../../srv/lib/graph-path-route.js');

    for (const query of [
      { to: 'b' },
      { from: 'a' },
      { from: 'BAD SLUG!', to: 'b' },
      { from: 'same-slug', to: 'same-slug' },
      { from: 't:same-slug', to: 'same-slug' },
    ]) {
      const res = makeRes();
      await graphPathHandler({ query }, res);
      expect(res._status).toBe(400);
    }
  });

  it('returns connected v2 vertices enriched with labels & predicates alongside backward-compat steps', async () => {
    vi.doMock('@sap/cds', () => ({
      default: {
        log: () => ({ warn: vi.fn(), error: vi.fn() }),
        connect: { to: vi.fn().mockResolvedValue({}) },
      },
    }));
    vi.doMock('../../../srv/lib/kg-path.js', () => ({
      findPathV2OrV1: vi.fn().mockResolvedValue({
        engine: 'v2',
        vertices: [
          'https://developers.sap.com/kg/tutorial/cap-setup',
          'https://developers.sap.com/kg/concept/cds-views',
          'https://developers.sap.com/kg/tutorial/cap-auth',
        ],
      }),
    }));
    vi.doMock('../../../srv/lib/build-explore-data.js', () => ({
      getExplorePayloadCached: vi.fn().mockResolvedValue({
        nodes: [
          { id: 't:cap-setup', type: 'tutorial', slug: 'cap-setup', label: 'Set Up CAP' },
          { id: 'c:cds-views', type: 'concept', slug: 'cds-views', label: 'CDS Views' },
          { id: 't:cap-auth', type: 'tutorial', slug: 'cap-auth', label: 'Secure CAP Services' },
        ],
        edges: [
          { s: 't:cap-setup', p: 'teaches', o: 'c:cds-views' },
          { s: 't:cap-auth', p: 'teaches', o: 'c:cds-views' },
        ],
      }),
    }));

    const { graphPathHandler } = await import('../../../srv/lib/graph-path-route.js');
    const res = makeRes();
    await graphPathHandler({ query: { from: 'cap-setup', to: 'cap-auth' } }, res);

    expect(res._status).toBe(200);
    expect(res._body.engine).toBe('v2');
    expect(res._body.vertices.map((v) => v.id)).toEqual([
      't:cap-setup',
      'c:cds-views',
      't:cap-auth',
    ]);
    expect(res._body.vertices.map((v) => v.label)).toEqual([
      'Set Up CAP',
      'CDS Views',
      'Secure CAP Services',
    ]);
    expect(res._body.edges.map((e) => e.p)).toEqual(['teaches', 'teaches']);
    expect(res._body.steps.map((s) => s.slug)).toEqual(['cap-setup', 'cap-auth']);
    expect(res.headers['cache-control']).toContain('max-age=60');
  });

  it('falls back to multi-type BFS for concept-to-product and encoded tag IDs (case-insensitive)', async () => {
    vi.doMock('@sap/cds', () => ({
      default: {
        log: () => ({ warn: vi.fn(), error: vi.fn() }),
        connect: { to: vi.fn().mockResolvedValue({}) },
      },
    }));
    vi.doMock('../../../srv/lib/kg-path.js', () => ({
      findPathV2OrV1: vi.fn(),
    }));
    vi.doMock('../../../srv/lib/build-explore-data.js', () => ({
      getExplorePayloadCached: vi.fn().mockResolvedValue({
        nodes: [
          { id: 'c:cap', type: 'concept', slug: 'cap', label: 'CAP' },
          { id: 'c:btp', type: 'concept', slug: 'btp', label: 'SAP BTP' },
          { id: 'p:sap-btp', type: 'product', slug: 'sap-btp', label: 'SAP Business Technology Platform' },
          { id: 'x:topic%3Emachine-learning', type: 'tag', slug: 'topic%3Emachine-learning', label: 'Machine Learning' },
        ],
        edges: [
          { s: 'c:cap', p: 'partOfPortfolio', o: 'c:btp' },
          { s: 'p:sap-btp', p: 'canonicalConcept', o: 'c:btp' },
          { s: 'c:cap', p: 'taggedWith', o: 'x:topic%3Emachine-learning' },
        ],
      }),
    }));

    const { graphPathHandler } = await import('../../../srv/lib/graph-path-route.js');
    const res = makeRes();
    await graphPathHandler({ query: { from: 'c:CAP', to: 'p:sap-btp' } }, res);
    expect(res._status).toBe(200);
    expect(res._body.engine).toBe('bfs');
    expect(res._body.vertices.map((v) => v.id)).toEqual(['c:cap', 'c:btp', 'p:sap-btp']);
    expect(res._body.edges.map((e) => e.p)).toEqual(['partOfPortfolio', 'canonicalConcept']);

    // Encoded tag endpoint is accepted and finds path
    const resTag = makeRes();
    await graphPathHandler({ query: { from: 'x:topic%3Emachine-learning', to: 'c:cap' } }, resTag);
    expect(resTag._status).toBe(200);
    expect(resTag._body.vertices.map((v) => v.id)).toEqual(['x:topic%3Emachine-learning', 'c:cap']);
  });

  it('returns 404 when no path exists, handles v1 fallback, respects maxDepth, handles cycles, and avoids tag transit hubs', async () => {
    vi.doMock('@sap/cds', () => ({
      default: {
        log: () => ({ warn: vi.fn(), error: vi.fn() }),
        connect: { to: vi.fn().mockResolvedValue({}) },
      },
    }));
    const findPathV2OrV1 = vi.fn()
      // 1st call: completely disconnected -> 404
      .mockResolvedValueOnce({ engine: 'v1', candidates: [] })
      // 2nd call: v1 returns candidate without BFS connection
      .mockResolvedValueOnce({
        engine: 'v1',
        candidates: [{ slug: 'mid-tut', pathType: 'SHARED_CONCEPT', pathTypeRank: 3, hopCount: 1 }],
      });
    vi.doMock('../../../srv/lib/kg-path.js', () => ({ findPathV2OrV1 }));
    vi.doMock('../../../srv/lib/build-explore-data.js', () => ({
      getExplorePayloadCached: vi.fn().mockResolvedValue({ nodes: [], edges: [] }),
    }));

    const { graphPathHandler, findBfsPath } = await import('../../../srv/lib/graph-path-route.js');

    const res404 = makeRes();
    await graphPathHandler({ query: { from: 'tut-a', to: 'tut-z' } }, res404);
    expect(res404._status).toBe(404);

    const resV1 = makeRes();
    await graphPathHandler({ query: { from: 'tut-a', to: 'tut-b' } }, resV1);
    expect(resV1._status).toBe(200);
    expect(resV1._body.engine).toBe('v1');
    expect(resV1._body.vertices.map((v) => v.id)).toEqual(['t:mid-tut']);

    // Direct findBfsPath checks: cycle safety, depth cap (7 hops > 6), and tag-hub avoidance
    const chainPayload = {
      nodes: [
        ...Array.from({ length: 8 }, (_, i) => ({ id: `c:n${i}`, type: 'concept', slug: `n${i}`, label: `N${i}` })),
        { id: 'x:shared-tag', type: 'tag', slug: 'shared-tag', label: 'Shared Tag' },
      ],
      edges: [
        // 7-hop concept chain with a cycle n0 <-> n1
        ...Array.from({ length: 7 }, (_, i) => ({ s: `c:n${i}`, p: 'relatedTo', o: `c:n${i + 1}` })),
        { s: 'c:n1', p: 'relatedTo', o: 'c:n0' },
        // Shortcut through a generic tag hub — MUST be avoided as intermediate transit
        { s: 'c:n0', p: 'taggedWith', o: 'x:shared-tag' },
        { s: 'c:n7', p: 'taggedWith', o: 'x:shared-tag' },
      ],
    };
    expect(findBfsPath(chainPayload, 'c:n0', 'c:n6')?.vertices).toHaveLength(7); // 6 hops: OK
    expect(findBfsPath(chainPayload, 'c:n0', 'c:n7')).toBeNull(); // 7 hops exceeds maxDepth & tag hub skipped!
  });
});
