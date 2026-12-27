// test/unit/srv/kg-explore-data.test.js
//
// Unit tests for buildExplorePayload — the helper that converts the
// EXPLORE_GRAPH_BULK SPARQL result into the JSON shape consumed by the
// /graph/explore-data endpoint and the /explore/ Hugo page's inline
// hydration payload.
//
// We mock kgQuery() to avoid any DB dependency; the SPARQL response is
// a JSON string with results.bindings (see srv/knowledge-graph-service.js
// parseNeighborhoodSparqlResponse for the canonical shape).

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Helper — build a SPARQL JSON response with bindings (var → IRI/literal).
function sparqlResponse(bindings) {
  return JSON.stringify({
    head: { vars: ['s', 'p', 'o', 'sName', 'oName'] },
    results: { bindings },
  });
}

// Build a SPARQL binding row from the (s, p, o, sName, oName) shape.
function row({ s, p, o, sName, oName }) {
  const r = {
    s: { type: 'uri', value: s },
    p: { type: 'uri', value: p },
    o: { type: 'uri', value: o },
  };
  if (sName !== undefined) r.sName = { type: 'literal', value: sName };
  if (oName !== undefined) r.oName = { type: 'literal', value: oName };
  return r;
}

const KG = 'https://developers.sap.com/kg/';

describe('buildExplorePayload', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('converts SPARQL bindings into {nodes, edges, generatedAt}', async () => {
    vi.doMock('@tutorials/kg/kg-sparql-client.js', () => ({
      kgQuery: vi.fn().mockResolvedValue({
        response: sparqlResponse([
          row({
            s: `${KG}tutorial/cap-handlers`,
            p: `${KG}teaches`,
            o: `${KG}concept/cap-handlers`,
            sName: 'CAP handlers',
            oName: 'CAP handlers',
          }),
          row({
            s: `${KG}tutorial/cap-handlers`,
            p: `${KG}partOf`,
            o: `${KG}mission/cap-quickstart`,
            sName: 'CAP handlers',
          }),
        ]),
      }),
    }));

    const { buildExplorePayload } = await import('../../../srv/lib/kg-explore-data.js');
    const payload = await buildExplorePayload({});

    expect(payload).toHaveProperty('nodes');
    expect(payload).toHaveProperty('edges');
    expect(payload).toHaveProperty('generatedAt');
    expect(payload.nodes).toHaveLength(3);
    expect(payload.edges).toHaveLength(2);

    const tutorialNode = payload.nodes.find((n) => n.type === 'tutorial');
    expect(tutorialNode.slug).toBe('cap-handlers');
    expect(tutorialNode.label).toBe('CAP handlers');

    const conceptNode = payload.nodes.find((n) => n.type === 'concept');
    expect(conceptNode.slug).toBe('cap-handlers');

    const missionNode = payload.nodes.find((n) => n.type === 'mission');
    expect(missionNode.slug).toBe('cap-quickstart');
    // No oName in the second row → label falls back to slug.
    expect(missionNode.label).toBe('cap-quickstart');

    expect(payload.edges.find((e) => e.p === 'teaches')).toBeTruthy();
    expect(payload.edges.find((e) => e.p === 'partOf')).toBeTruthy();
  });

  it('deduplicates nodes that appear in multiple edges', async () => {
    vi.doMock('@tutorials/kg/kg-sparql-client.js', () => ({
      kgQuery: vi.fn().mockResolvedValue({
        response: sparqlResponse([
          row({
            s: `${KG}tutorial/a`,
            p: `${KG}teaches`,
            o: `${KG}concept/x`,
            sName: 'A',
            oName: 'X',
          }),
          row({
            s: `${KG}tutorial/a`,
            p: `${KG}teaches`,
            o: `${KG}concept/y`,
            sName: 'A',
            oName: 'Y',
          }),
        ]),
      }),
    }));

    const { buildExplorePayload } = await import('../../../srv/lib/kg-explore-data.js');
    const payload = await buildExplorePayload({});

    expect(payload.nodes).toHaveLength(3); // A, X, Y — A appears in both edges.
    expect(payload.edges).toHaveLength(2);
  });

  it('produces stable node IDs from (type, slug)', async () => {
    vi.doMock('@tutorials/kg/kg-sparql-client.js', () => ({
      kgQuery: vi.fn().mockResolvedValue({
        response: sparqlResponse([
          row({
            s: `${KG}tutorial/cap`,
            p: `${KG}teaches`,
            o: `${KG}concept/cap`,
          }),
        ]),
      }),
    }));

    const { buildExplorePayload } = await import('../../../srv/lib/kg-explore-data.js');
    const payload = await buildExplorePayload({});

    const ids = payload.nodes.map((n) => n.id).sort();
    expect(ids).toEqual(['c:cap', 't:cap']);
  });

  it('returns an empty graph (zero nodes, zero edges) when SPARQL has no bindings', async () => {
    vi.doMock('@tutorials/kg/kg-sparql-client.js', () => ({
      kgQuery: vi.fn().mockResolvedValue({
        response: sparqlResponse([]),
      }),
    }));

    const { buildExplorePayload } = await import('../../../srv/lib/kg-explore-data.js');
    const payload = await buildExplorePayload({});
    expect(payload.nodes).toEqual([]);
    expect(payload.edges).toEqual([]);
    expect(typeof payload.generatedAt).toBe('string');
  });

  it('short-names predicate IRIs by stripping the kg: prefix', async () => {
    vi.doMock('@tutorials/kg/kg-sparql-client.js', () => ({
      kgQuery: vi.fn().mockResolvedValue({
        response: sparqlResponse([
          row({
            s: `${KG}tutorial/a`,
            p: `${KG}coCompletedWith`,
            o: `${KG}tutorial/b`,
          }),
        ]),
      }),
    }));

    const { buildExplorePayload } = await import('../../../srv/lib/kg-explore-data.js');
    const payload = await buildExplorePayload({});
    expect(payload.edges[0].p).toBe('coCompletedWith');
  });

  it('counts dropped bindings when SPARQL returns unrecognized IRIs', async () => {
    vi.doMock('@tutorials/kg/kg-sparql-client.js', () => ({
      kgQuery: vi.fn().mockResolvedValue({
        response: sparqlResponse([
          // Valid binding — kept.
          row({
            s: `${KG}tutorial/a`,
            p: `${KG}teaches`,
            o: `${KG}concept/x`,
          }),
          // Unparseable subject (unknown IRI prefix) — dropped + counted.
          row({
            s: 'https://example.org/unknown/foo',
            p: `${KG}teaches`,
            o: `${KG}concept/x`,
          }),
          // Unparseable object — dropped + counted.
          row({
            s: `${KG}tutorial/a`,
            p: `${KG}teaches`,
            o: 'https://example.org/unknown/bar',
          }),
        ]),
      }),
    }));

    const { buildExplorePayload } = await import('../../../srv/lib/kg-explore-data.js');
    const payload = await buildExplorePayload({});
    expect(payload.droppedBindings).toBe(2);
    expect(payload.edges).toHaveLength(1);
  });

  it('reports zero dropped bindings when every row parses cleanly', async () => {
    vi.doMock('@tutorials/kg/kg-sparql-client.js', () => ({
      kgQuery: vi.fn().mockResolvedValue({
        response: sparqlResponse([
          row({
            s: `${KG}tutorial/a`,
            p: `${KG}teaches`,
            o: `${KG}concept/x`,
          }),
        ]),
      }),
    }));

    const { buildExplorePayload } = await import('../../../srv/lib/kg-explore-data.js');
    const payload = await buildExplorePayload({});
    expect(payload.droppedBindings).toBe(0);
  });

  // --- rank stamping (#2517) ---

  it('omits rank on every node when no rankMaps supplied', async () => {
    vi.doMock('@tutorials/kg/kg-sparql-client.js', () => ({
      kgQuery: vi.fn().mockResolvedValue({
        response: sparqlResponse([
          row({ s: `${KG}tutorial/a`, p: `${KG}teaches`, o: `${KG}concept/b`, sName: 'A', oName: 'B' }),
        ]),
      }),
    }));

    const { buildExplorePayload } = await import('../../../srv/lib/kg-explore-data.js');
    const payload = await buildExplorePayload({}, {});
    for (const n of payload.nodes) {
      expect(n).not.toHaveProperty('rank');
    }
  });

  it('stamps max-normalized rank on tutorial and concept nodes when rankMaps supplied', async () => {
    vi.doMock('@tutorials/kg/kg-sparql-client.js', () => ({
      kgQuery: vi.fn().mockResolvedValue({
        response: sparqlResponse([
          row({ s: `${KG}tutorial/a`, p: `${KG}teaches`, o: `${KG}concept/b`, sName: 'A', oName: 'B' }),
        ]),
      }),
    }));

    const { buildExplorePayload } = await import('../../../srv/lib/kg-explore-data.js');
    const rankMaps = {
      tutorialRank: new Map([['a', 5], ['other', 10]]), // a normalizes to 0.5 (max is 10)
      conceptRank:  new Map([['b', 4]]),                 // b is the only entry → max → 1
    };
    const payload = await buildExplorePayload({}, { rankMaps });
    const a = payload.nodes.find((n) => n.id === 't:a');
    const b = payload.nodes.find((n) => n.id === 'c:b');
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(a.rank).toBeCloseTo(0.5, 5);
    expect(b.rank).toBeCloseTo(1, 5);
  });

  it('omits rank when rankMaps has empty maps', async () => {
    vi.doMock('@tutorials/kg/kg-sparql-client.js', () => ({
      kgQuery: vi.fn().mockResolvedValue({
        response: sparqlResponse([
          row({ s: `${KG}tutorial/a`, p: `${KG}teaches`, o: `${KG}concept/b`, sName: 'A', oName: 'B' }),
        ]),
      }),
    }));

    const { buildExplorePayload } = await import('../../../srv/lib/kg-explore-data.js');
    const payload = await buildExplorePayload({}, { rankMaps: { tutorialRank: new Map(), conceptRank: new Map() } });
    for (const n of payload.nodes) {
      expect(n).not.toHaveProperty('rank');
    }
  });

  it('omits rank for a node whose slug is absent from its map', async () => {
    vi.doMock('@tutorials/kg/kg-sparql-client.js', () => ({
      kgQuery: vi.fn().mockResolvedValue({
        response: sparqlResponse([
          row({ s: `${KG}tutorial/a`, p: `${KG}teaches`, o: `${KG}concept/b`, sName: 'A', oName: 'B' }),
        ]),
      }),
    }));

    const { buildExplorePayload } = await import('../../../srv/lib/kg-explore-data.js');
    // Only concept b has a rank entry; tutorial a does not.
    const payload = await buildExplorePayload({}, { rankMaps: { tutorialRank: new Map(), conceptRank: new Map([['b', 1]]) } });
    const a = payload.nodes.find((n) => n.id === 't:a');
    const b = payload.nodes.find((n) => n.id === 'c:b');
    expect(a).not.toHaveProperty('rank');
    expect(b.rank).toBeCloseTo(1, 5);
  });

  it('never stamps rank on non-tutorial/non-concept nodes even when rankMaps supplied', async () => {
    vi.doMock('@tutorials/kg/kg-sparql-client.js', () => ({
      kgQuery: vi.fn().mockResolvedValue({
        response: sparqlResponse([
          // tutorial → mission edge; mission has no rank map
          row({ s: `${KG}tutorial/a`, p: `${KG}partOf`, o: `${KG}mission/x`, sName: 'A', oName: 'X' }),
        ]),
      }),
    }));

    const { buildExplorePayload } = await import('../../../srv/lib/kg-explore-data.js');
    const rankMaps = {
      tutorialRank: new Map([['a', 1]]),
      conceptRank:  new Map(),
    };
    const payload = await buildExplorePayload({}, { rankMaps });
    const mission = payload.nodes.find((n) => n.type === 'mission');
    expect(mission).toBeTruthy();
    expect(mission).not.toHaveProperty('rank');
    // tutorial still gets its rank
    const tutorial = payload.nodes.find((n) => n.id === 't:a');
    expect(tutorial.rank).toBeCloseTo(1, 5);
  });

  it('resolves kg:title and rdfs:label when kg:name is absent and deduplicates edges (#3497)', async () => {
    vi.doMock('@tutorials/kg/kg-sparql-client.js', () => ({
      kgQuery: vi.fn().mockResolvedValue({
        response: JSON.stringify({
          head: { vars: ['s', 'p', 'o', 'sName', 'oName', 'sTitle', 'oTitle', 'sLabel', 'oLabel'] },
          results: {
            bindings: [
              {
                s: { type: 'uri', value: `${KG}help-doc/cap-docs` },
                p: { type: 'uri', value: `${KG}explains` },
                o: { type: 'uri', value: `${KG}learning-journey/cap-lj` },
                sTitle: { type: 'literal', value: 'CAP Documentation' },
                oLabel: { type: 'literal', value: 'Develop Full-Stack CAP Apps' },
              },
              {
                s: { type: 'uri', value: `${KG}help-doc/cap-docs` },
                p: { type: 'uri', value: `${KG}explains` },
                o: { type: 'uri', value: `${KG}learning-journey/cap-lj` },
                sTitle: { type: 'literal', value: 'CAP Documentation' },
                oLabel: { type: 'literal', value: 'Develop Full-Stack CAP Apps' },
              },
            ],
          },
        }),
      }),
    }));

    const { buildExplorePayload } = await import('../../../srv/lib/kg-explore-data.js');
    const payload = await buildExplorePayload({});
    expect(payload.edges).toHaveLength(1);
    expect(payload.nodes.find((n) => n.id === 'hd:cap-docs')?.label).toBe('CAP Documentation');
    expect(payload.nodes.find((n) => n.id === 'lj:cap-lj')?.label).toBe('Develop Full-Stack CAP Apps');
  });

  it('propagates clusters deterministically by majority vote without cascading through tag/product hubs (#3497)', async () => {
    // Edge order: hana concept first, then TWO cap concepts, plus a tag hub linking to another tutorial
    const bindings = [
      row({ s: `${KG}tutorial/t1`, p: `${KG}teaches`, o: `${KG}concept/hana-1`, sName: 'T1', oName: 'H1' }),
      row({ s: `${KG}tutorial/t1`, p: `${KG}teaches`, o: `${KG}concept/cap-1`, sName: 'T1', oName: 'C1' }),
      row({ s: `${KG}tutorial/t1`, p: `${KG}teaches`, o: `${KG}concept/cap-2`, sName: 'T1', oName: 'C2' }),
      row({ s: `${KG}concept/hana-1`, p: `${KG}taggedWith`, o: `${KG}tag/btp-tag`, sName: 'H1', oName: 'BTP' }),
      row({ s: `${KG}tutorial/t2`, p: `${KG}taggedWith`, o: `${KG}tag/btp-tag`, sName: 'T2', oName: 'BTP' }),
    ];

    vi.doMock('@tutorials/kg/kg-sparql-client.js', () => ({
      kgQuery: vi.fn().mockResolvedValue({ response: sparqlResponse(bindings) }),
    }));
    const fakeSelect = {
      from: (entity) => ({
        columns: () => ({
          where: () => ({ entity }),
        }),
      }),
    };
    vi.doMock('@sap/cds', () => ({
      default: {
        ql: { SELECT: fakeSelect },
        entities: () => ({
          TopicClusters: 'TopicClusters',
          KgCommunity: 'KgCommunity',
          Concepts: null,
        }),
      },
    }));

    const db = {
      run: vi.fn()
        // TopicClusters
        .mockResolvedValueOnce([
          { fingerprint: 'fp-hana', slug: 'hana' },
          { fingerprint: 'fp-cap', slug: 'cap' },
        ])
        // KgCommunity
        .mockResolvedValueOnce([
          { communityFingerprint: 'fp-hana', slug: 'hana-1', vertexType: 'concept' },
          { communityFingerprint: 'fp-cap', slug: 'cap-1', vertexType: 'concept' },
          { communityFingerprint: 'fp-cap', slug: 'cap-2', vertexType: 'concept' },
        ]),
    };

    const { buildExplorePayload } = await import('../../../srv/lib/kg-explore-data.js');
    const payload = await buildExplorePayload(db);

    // t1 has 2 cap neighbors vs 1 hana neighbor -> majority vote picks 'cap' despite hana appearing first
    expect(payload.nodes.find((n) => n.id === 't:t1')?.cluster).toBe('cap');
    // Tag hub does NOT receive a propagated cluster, and t2 does NOT inherit hana via the tag hub
    expect(payload.nodes.find((n) => n.id === 'x:btp-tag')?.cluster).toBeUndefined();
    expect(payload.nodes.find((n) => n.id === 't:t2')?.cluster).toBeUndefined();
  });

  it('hydrates display labels for tutorials (LISTED only), missions, groups, products (software-product> prefix), tags, and categories without overwriting SPARQL labels (#3497)', async () => {
    const bindings = [
      row({ s: `${KG}tutorial/hana-cloud-setup`, p: `${KG}partOf`, o: `${KG}mission/hana-quickstart` }),
      row({ s: `${KG}tutorial/unlisted-tut`, p: `${KG}partOf`, o: `${KG}group/cap-group` }),
      row({ s: `${KG}tutorial/already-named`, p: `${KG}aboutProduct`, o: `${KG}product/sap-btp`, sName: 'SPARQL Authoritative Title' }),
      row({ s: `${KG}tutorial/hana-cloud-setup`, p: `${KG}taggedWith`, o: `${KG}tag/sap%20hana%20cloud` }),
      row({ s: `${KG}tutorial/hana-cloud-setup`, p: `${KG}taggedWith`, o: `${KG}tag/topic%3Eml` }),
      row({ s: `${KG}tutorial/hana-cloud-setup`, p: `${KG}inCategory`, o: `${KG}category/abap-core` }),
    ];

    vi.doMock('@tutorials/kg/kg-sparql-client.js', () => ({
      kgQuery: vi.fn().mockResolvedValue({ response: sparqlResponse(bindings) }),
    }));
    const fakeSelect = {
      from: (entity) => ({
        columns: () => {
          const q = { entity };
          q.where = () => q;
          return q;
        },
      }),
    };
    vi.doMock('@sap/cds', () => ({
      default: {
        ql: { SELECT: fakeSelect },
        entities: () => ({
          Tutorials: 'Tutorials',
          Missions: 'Missions',
          Groups: 'Groups',
          Tags: 'Tags',
          Categories: 'Categories',
        }),
      },
    }));

    const db = {
      run: vi.fn(async (q) => {
        if (q.entity === 'Tutorials') {
          return [
            { slug: 'hana-cloud-setup', title: 'Set Up SAP HANA Cloud', visibility: 'LISTED' },
            { slug: 'unlisted-tut', title: 'Secret Unlisted Title', visibility: 'UNLISTED' },
            { slug: 'already-named', title: 'DB Title Should Not Overwrite', visibility: 'LISTED' },
          ];
        }
        if (q.entity === 'Missions') return [{ slug: 'hana-quickstart', title: 'SAP HANA Cloud Quickstart' }];
        if (q.entity === 'Groups') return [{ slug: 'cap-group', title: 'CAP Getting Started Group' }];
        if (q.entity === 'Tags') {
          return [
            { name: 'topic>ml', label: 'Machine Learning' },
            { name: 'software-product>sap-btp', label: 'SAP Business Technology Platform' },
          ];
        }
        if (q.entity === 'Categories') return [{ slug: 'abap-core', label: 'ABAP Core' }];
        return [];
      }),
    };

    try {
      const { buildExplorePayload } = await import('../../../srv/lib/kg-explore-data.js');
      const payload = await buildExplorePayload(db);

      expect(payload.nodes.find((n) => n.id === 't:hana-cloud-setup')?.label).toBe('Set Up SAP HANA Cloud');
      // UNLISTED tutorial title MUST NOT be exposed
      expect(payload.nodes.find((n) => n.id === 't:unlisted-tut')?.label).toBe('unlisted-tut');
      // Existing non-slug SPARQL label MUST NOT be overwritten
      expect(payload.nodes.find((n) => n.id === 't:already-named')?.label).toBe('SPARQL Authoritative Title');
      expect(payload.nodes.find((n) => n.id === 'm:hana-quickstart')?.label).toBe('SAP HANA Cloud Quickstart');
      expect(payload.nodes.find((n) => n.id === 'g:cap-group')?.label).toBe('CAP Getting Started Group');
      // Product node resolves via `software-product><slug>` in Tags
      expect(payload.nodes.find((n) => n.id === 'p:sap-btp')?.label).toBe('SAP Business Technology Platform');
      expect(payload.nodes.find((n) => n.id === 'x:topic%3Eml')?.label).toBe('Machine Learning');
      // Tag without a DB row still decodes percent-encoding
      expect(payload.nodes.find((n) => n.id === 'x:sap%20hana%20cloud')?.label).toBe('sap hana cloud');
      expect(payload.nodes.find((n) => n.type === 'category' && n.slug === 'abap-core')?.label).toBe('ABAP Core');
    } finally {
      vi.doUnmock('@sap/cds');
    }
  });

  it('fails open cleanly when db.run throws synchronously during label hydration (#3497)', async () => {
    const bindings = [
      row({ s: `${KG}tutorial/t1`, p: `${KG}partOf`, o: `${KG}mission/m1` }),
    ];
    vi.doMock('@tutorials/kg/kg-sparql-client.js', () => ({
      kgQuery: vi.fn().mockResolvedValue({ response: sparqlResponse(bindings) }),
    }));
    const fakeSelect = {
      from: (entity) => ({
        columns: () => {
          const q = { entity };
          q.where = () => q;
          return q;
        },
      }),
    };
    vi.doMock('@sap/cds', () => ({
      default: {
        ql: { SELECT: fakeSelect },
        entities: () => ({ Tutorials: 'Tutorials', Missions: 'Missions' }),
      },
    }));

    const db = {
      run: vi.fn(() => {
        throw new Error('sync DB failure');
      }),
    };

    try {
      const { buildExplorePayload } = await import('../../../srv/lib/kg-explore-data.js');
      const payload = await buildExplorePayload(db);
      expect(payload.nodes).toHaveLength(2);
      expect(payload.nodes.find((n) => n.id === 't:t1')?.label).toBe('t1');
      expect(payload.nodes.find((n) => n.id === 'm:m1')?.label).toBe('m1');
    } finally {
      vi.doUnmock('@sap/cds');
    }
  });

  it('delegates SPARQL JSON parsing to @sap-tutorials/cap-native when available and respects CAP_NATIVE_COMPUTE_BYPASS', async () => {
    const rawJson = sparqlResponse([
      row({ s: `${KG}tutorial/cap-1`, p: `${KG}teaches`, o: `${KG}concept/cds`, sName: 'CAP 1', oName: 'CDS' }),
    ]);
    vi.doMock('@tutorials/kg/kg-sparql-client.js', () => ({
      kgQuery: vi.fn().mockResolvedValue({ response: rawJson }),
    }));

    const nativeSpy = vi.fn(() => ({
      nodes: [
        { id: 't:cap-1', type: 'tutorial', slug: 'cap-1', label: 'Native CAP 1' },
        { id: 'c:cds', type: 'concept', slug: 'cds', label: 'Native CDS' },
      ],
      edges: [{ s: 't:cap-1', p: 'teaches', o: 'c:cds' }],
      droppedBindings: 3,
    }));

    const mod = await import('../../../srv/lib/kg-explore-data.js');
    try {
      mod._setNativeExploreParserLoaderForTest(() => ({ parseSparqlExploreGraph: nativeSpy }));
      expect(mod._isNativeExploreParserActiveForTest()).toBe(true);

      const nativePayload = await mod.buildExplorePayload({});
      expect(nativeSpy).toHaveBeenCalledOnce();
      expect(nativeSpy.mock.calls[0][0]).toBe(rawJson);
      expect(nativeSpy.mock.calls[0][1]).toBe(KG);
      expect(Array.isArray(nativeSpy.mock.calls[0][2])).toBe(true);
      expect(nativePayload.nodes[0].label).toBe('Native CAP 1');
      expect(nativePayload.droppedBindings).toBe(3);

      // Bypass env var falls back cleanly to pure-JS single-pass parser.
      process.env.CAP_NATIVE_COMPUTE_BYPASS = 'true';
      expect(mod._isNativeExploreParserActiveForTest()).toBe(false);
      const jsPayload = await mod.buildExplorePayload({});
      expect(nativeSpy).toHaveBeenCalledOnce();
      expect(jsPayload.nodes[0].label).toBe('CAP 1');
      expect(jsPayload.droppedBindings).toBe(0);
    } finally {
      delete process.env.CAP_NATIVE_COMPUTE_BYPASS;
      mod._setNativeExploreParserLoaderForTest(null);
    }
  });

  it('resolves flat label triples (kg:name > kg:title > rdfs:label) without emitting orphan nodes or droppedBindings', async () => {
    const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
    const rawJson = sparqlResponse([
      { s: { type: 'uri', value: `${KG}concept/c1` }, p: { type: 'uri', value: RDFS_LABEL }, o: { type: 'literal', value: 'Low Prio Label' } },
      { s: { type: 'uri', value: `${KG}tutorial/orphan` }, p: { type: 'uri', value: `${KG}title` }, o: { type: 'literal', value: 'Orphan Tutorial' } },
      row({ s: `${KG}tutorial/t1`, p: `${KG}teaches`, o: `${KG}concept/c1` }),
      { s: { type: 'uri', value: `${KG}concept/c1` }, p: { type: 'uri', value: `${KG}name` }, o: { type: 'literal', value: 'Authoritative Name' } },
      { s: { type: 'uri', value: `${KG}tutorial/t1` }, p: { type: 'uri', value: `${KG}title` }, o: { type: 'literal', value: 'Tutorial One Title' } },
      { s: { type: 'uri', value: `${KG}tutorial/t1` }, p: { type: 'uri', value: RDFS_LABEL }, o: { type: 'literal', value: 'Lower Tutorial Label' } },
    ]);
    vi.doMock('@tutorials/kg/kg-sparql-client.js', () => ({
      kgQuery: vi.fn().mockResolvedValue({ response: rawJson }),
    }));

    const mod = await import('../../../srv/lib/kg-explore-data.js');
    try {
      // Test BOTH native Rust path (cap-native >= 0.1.7) and pure-JS fallback path
      for (const bypass of ['false', 'true']) {
        process.env.CAP_NATIVE_COMPUTE_BYPASS = bypass;
        const payload = await mod.buildExplorePayload({});
        expect(payload.droppedBindings).toBe(0);
        expect(payload.edges).toHaveLength(1);
        expect(payload.nodes).toHaveLength(2);
        expect(payload.nodes.find((n) => n.id === 't:orphan')).toBeUndefined();
        expect(payload.nodes.find((n) => n.id === 'c:c1')?.label).toBe('Authoritative Name');
        expect(payload.nodes.find((n) => n.id === 't:t1')?.label).toBe('Tutorial One Title');
      }
    } finally {
      delete process.env.CAP_NATIVE_COMPUTE_BYPASS;
    }
  });
});
