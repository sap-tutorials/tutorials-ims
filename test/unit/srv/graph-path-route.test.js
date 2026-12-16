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

  it('returns connected v2 vertices (tutorial -> concept -> tutorial) alongside backward-compat steps', async () => {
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
      getExplorePayloadCached: vi.fn().mockResolvedValue({ nodes: [], edges: [] }),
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
    expect(res._body.steps.map((s) => s.slug)).toEqual(['cap-setup', 'cap-auth']);
    expect(res.headers['cache-control']).toContain('max-age=60');
  });

  it('falls back to multi-type BFS for concept-to-product paths with exact predicates', async () => {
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
        ],
        edges: [
          { s: 'c:cap', p: 'partOfPortfolio', o: 'c:btp' },
          { s: 'p:sap-btp', p: 'canonicalConcept', o: 'c:btp' },
        ],
      }),
    }));

    const { graphPathHandler } = await import('../../../srv/lib/graph-path-route.js');
    const res = makeRes();
    await graphPathHandler({ query: { from: 'c:cap', to: 'p:sap-btp' } }, res);

    expect(res._status).toBe(200);
    expect(res._body.engine).toBe('bfs');
    expect(res._body.vertices.map((v) => v.id)).toEqual(['c:cap', 'c:btp', 'p:sap-btp']);
    expect(res._body.edges.map((e) => e.p)).toEqual(['partOfPortfolio', 'canonicalConcept']);
  });
});
