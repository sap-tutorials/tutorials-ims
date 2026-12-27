// test/unit/ontology-sparql-guard.test.js
// Unit tests for AST-level SPARQL 1.1 guard on public Ontology Studio queries (#3473).

import { describe, it, expect } from 'vitest';
import sparqljs from 'sparqljs';
import {
  guardPublicSparql,
  inspectAdminSparql,
  SparqlGuardError,
  MAX_PUBLIC_TRIPLE_PATTERNS,
  CORE_ONTOLOGY_IRI,
  PORTAL_ABOX_GRAPH_IRI,
} from '../../srv/lib/ontology/core.js';
import {
  SPARQL_PRESETS,
  generateClassSparqlQuery,
  generateEdgeSparqlQuery,
} from '../../app/ontology-studio/src/lib/sparql-presets.ts';

const { Parser: SparqlParser } = sparqljs;

const BASE_OPTS = {
  tboxGraphIri: CORE_ONTOLOGY_IRI,
  aboxGraphIri: PORTAL_ABOX_GRAPH_IRI,
};

describe('guardPublicSparql — allowed read-only queries & dataset rewriting', () => {
  it('allows SELECT, injects FROM <tbox> + FROM <abox>, and adds default LIMIT 100', () => {
    const res = guardPublicSparql({
      ...BASE_OPTS,
      query: 'PREFIX kg: <https://developers.sap.com/kg/> SELECT ?c ?l WHERE { ?c a kg:Concept . ?c kg:altLabel ?l }',
    });
    expect(res.queryType).toBe('SELECT');
    expect(res.limitApplied).toBe(100);
    const reparsed = new SparqlParser().parse(res.safeQuery);
    const defaultFromIris = (reparsed.from?.default || []).map((n) => n.value);
    expect(defaultFromIris).toEqual([CORE_ONTOLOGY_IRI, PORTAL_ABOX_GRAPH_IRI]);
    expect(reparsed.limit).toBe(100);
  });

  it('clamps excessive LIMIT > 100 down to 100', () => {
    const res = guardPublicSparql({
      ...BASE_OPTS,
      query: 'SELECT ?s WHERE { ?s ?p ?o } LIMIT 5000',
    });
    expect(res.originalLimit).toBe(5000);
    expect(res.limitApplied).toBe(100);
    expect(res.safeQuery).toContain('LIMIT 100');
    expect(res.safeQuery).not.toContain('5000');
  });

  it('preserves smaller LIMIT <= 100', () => {
    const res = guardPublicSparql({
      ...BASE_OPTS,
      query: 'SELECT ?s WHERE { ?s ?p ?o } LIMIT 15',
    });
    expect(res.limitApplied).toBe(15);
    expect(res.safeQuery).toContain('LIMIT 15');
  });

  it('allows CONSTRUCT queries and clamps LIMIT', () => {
    const res = guardPublicSparql({
      ...BASE_OPTS,
      query: 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }',
    });
    expect(res.queryType).toBe('CONSTRUCT');
    expect(res.limitApplied).toBe(100);
  });

  it('allows ASK queries without adding LIMIT', () => {
    const res = guardPublicSparql({
      ...BASE_OPTS,
      query: 'ASK { ?s a <https://developers.sap.com/kg/Concept> }',
    });
    expect(res.queryType).toBe('ASK');
    expect(res.limitApplied).toBeNull();
  });

  it('allows explicit GRAPH clauses targeting the workspace TBox or ABox graph', () => {
    const res = guardPublicSparql({
      ...BASE_OPTS,
      query: `SELECT ?s WHERE { GRAPH <${PORTAL_ABOX_GRAPH_IRI}> { ?s a <https://developers.sap.com/kg/Concept> } } LIMIT 10`,
    });
    expect(res.queryType).toBe('SELECT');
    expect(res.limitApplied).toBe(10);
  });
});

describe('guardPublicSparql — security rejections', () => {
  it('rejects INSERT DATA / DELETE / CLEAR / DROP / LOAD / CREATE / MOVE / COPY / ADD', () => {
    const mutations = [
      'INSERT DATA { <urn:a> <urn:b> <urn:c> }',
      'DELETE WHERE { ?s ?p ?o }',
      `CLEAR GRAPH <${CORE_ONTOLOGY_IRI}>`,
      `DROP GRAPH <${CORE_ONTOLOGY_IRI}>`,
      'CREATE GRAPH <urn:evil>',
      'LOAD <https://evil.example/data.ttl>',
      'COPY DEFAULT TO <urn:evil>',
      'MOVE DEFAULT TO <urn:evil>',
      'ADD DEFAULT TO <urn:evil>',
    ];
    for (const q of mutations) {
      expect(() => guardPublicSparql({ ...BASE_OPTS, query: q })).toThrow(SparqlGuardError);
    }
  });

  it('rejects DESCRIBE queries on the public endpoint', () => {
    expect(() =>
      guardPublicSparql({ ...BASE_OPTS, query: 'DESCRIBE <https://developers.sap.com/kg/Concept>' })
    ).toThrow(/DESCRIBE/);
  });

  it('rejects SERVICE federation blocks', () => {
    expect(() =>
      guardPublicSparql({
        ...BASE_OPTS,
        query: 'SELECT ?s WHERE { SERVICE <https://evil.example/sparql> { ?s ?p ?o } }',
      })
    ).toThrow(/SERVICE/i);
  });

  it('rejects wildcard GRAPH ?g queries', () => {
    expect(() =>
      guardPublicSparql({
        ...BASE_OPTS,
        query: 'SELECT ?g ?s WHERE { GRAPH ?g { ?s ?p ?o } } LIMIT 10',
      })
    ).toThrow(/Wildcard GRAPH/i);
  });

  it('rejects GRAPH <unauthorized-iri> outside workspace scope', () => {
    expect(() =>
      guardPublicSparql({
        ...BASE_OPTS,
        query: 'SELECT ?s WHERE { GRAPH <https://developers.sap.com/kg/private-internal> { ?s ?p ?o } }',
      })
    ).toThrow(/outside this workspace/i);
  });

  it('rejects user-supplied FROM targeting unauthorized graphs', () => {
    expect(() =>
      guardPublicSparql({
        ...BASE_OPTS,
        query: 'SELECT ?s FROM <urn:secret:graph> WHERE { ?s ?p ?o }',
      })
    ).toThrow(/outside this workspace/i);
  });

  it('rejects malformed SPARQL with SparqlGuardError', () => {
    expect(() =>
      guardPublicSparql({ ...BASE_OPTS, query: 'SELECT ??? BROKEN' })
    ).toThrow(SparqlGuardError);
  });

  it('rejects SERVICE and GRAPH ?g inside SELECT, HAVING, and ORDER BY EXISTS expressions', () => {
    const bypasses = [
      'SELECT (EXISTS { SERVICE <http://evil.example/> { ?s ?p ?o } } AS ?b) WHERE { ?s ?p ?o }',
      'SELECT ?s WHERE { ?s ?p ?o } GROUP BY ?s HAVING (EXISTS { SERVICE <http://evil.example/> { ?s ?p ?o } })',
      'SELECT ?s WHERE { ?s ?p ?o } ORDER BY (EXISTS { SERVICE <http://evil.example/> { ?s ?p ?o } })',
      'SELECT (EXISTS { GRAPH ?g { ?s ?p ?o } } AS ?b) WHERE { ?s ?p ?o }',
      'SELECT ?s WHERE { ?s ?p ?o } GROUP BY ?s HAVING (EXISTS { GRAPH <urn:secret:graph> { ?s ?p ?o } })',
      'SELECT ?s WHERE { ?s ?p ?o } ORDER BY (EXISTS { GRAPH ?g { ?s ?p ?o } })',
    ];
    for (const q of bypasses) {
      expect(() => guardPublicSparql({ ...BASE_OPTS, query: q })).toThrow(SparqlGuardError);
    }
  });

  it('caps nested subquery LIMIT even when omitted and rejects huge OFFSET', () => {
    const res = guardPublicSparql({
      ...BASE_OPTS,
      query: 'SELECT ?s WHERE { { SELECT ?s WHERE { ?s ?p ?o } } }',
    });
    const reparsed = new SparqlParser().parse(res.safeQuery);
    const subQuery = reparsed.where.find((w) => w.type === 'group')?.patterns?.find((p) => p.type === 'query')
      || reparsed.where.find((w) => w.type === 'query');
    expect(subQuery?.limit).toBe(100);

    expect(() =>
      guardPublicSparql({
        ...BASE_OPTS,
        query: 'SELECT ?s WHERE { ?s ?p ?o } OFFSET 50000',
      })
    ).toThrow(/OFFSET/i);
  });

  it('rejects unbounded * and + transitive property-path operators everywhere in public queries (#3615)', () => {
    const unboundedQueries = [
      'PREFIX kg: <https://developers.sap.com/kg/> SELECT ?s ?o WHERE { ?s kg:partOfPortfolio+ ?o }',
      'PREFIX kg: <https://developers.sap.com/kg/> SELECT ?s ?o WHERE { ?s kg:relatedTo* ?o }',
      'PREFIX kg: <https://developers.sap.com/kg/> SELECT ?s ?o WHERE { ?s (kg:a/kg:b*) ?o }',
      'PREFIX kg: <https://developers.sap.com/kg/> SELECT ?s ?o WHERE { ?s ^(kg:partOfPortfolio+) ?o }',
      'PREFIX kg: <https://developers.sap.com/kg/> SELECT ?s WHERE { ?s a kg:Concept OPTIONAL { ?s kg:relatedTo+ ?o } }',
      'PREFIX kg: <https://developers.sap.com/kg/> ASK { ?s a kg:Concept FILTER EXISTS { ?s kg:partOfPortfolio* ?o } }',
    ];
    for (const query of unboundedQueries) {
      let caught;
      try {
        guardPublicSparql({ ...BASE_OPTS, query });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(SparqlGuardError);
      expect(caught.code).toBe('SPARQL_UNBOUNDED_PATH_FORBIDDEN');
    }

    // Bounded ?, /, |, ^ property paths remain allowed
    const bounded = guardPublicSparql({
      ...BASE_OPTS,
      query: 'PREFIX kg: <https://developers.sap.com/kg/> SELECT ?s ?o WHERE { ?s (kg:partOfPortfolio/kg:partOfPortfolio?) ?o }',
    });
    expect(bounded.queryType).toBe('SELECT');
  });

  it('caps total BGP/path triple patterns at MAX_PUBLIC_TRIPLE_PATTERNS on public queries (#3615)', () => {
    expect(MAX_PUBLIC_TRIPLE_PATTERNS).toBe(30);

    // Exactly 30 triple patterns passes
    const atCapTriples = Array.from({ length: MAX_PUBLIC_TRIPLE_PATTERNS }, (_, i) => `?s${i} <urn:p${i}> ?o${i} .`).join(' ');
    expect(() =>
      guardPublicSparql({ ...BASE_OPTS, query: `ASK { ${atCapTriples} }` })
    ).not.toThrow();

    // 31 triple patterns (Cartesian ASK fan-out) is rejected
    const overCapTriples = Array.from({ length: MAX_PUBLIC_TRIPLE_PATTERNS + 1 }, (_, i) => `?s${i} <urn:p${i}> ?o${i} .`).join(' ');
    let caughtBgp;
    try {
      guardPublicSparql({ ...BASE_OPTS, query: `ASK { ${overCapTriples} }` });
    } catch (err) {
      caughtBgp = err;
    }
    expect(caughtBgp).toBeInstanceOf(SparqlGuardError);
    expect(caughtBgp.code).toBe('SPARQL_TOO_MANY_TRIPLE_PATTERNS');

    // Deeply chained sequence path (31 hops in a single triple) is also rejected
    const longSeqPath = Array.from({ length: MAX_PUBLIC_TRIPLE_PATTERNS + 1 }, () => '<urn:hop>').join('/');
    let caughtPath;
    try {
      guardPublicSparql({ ...BASE_OPTS, query: `SELECT ?s ?o WHERE { ?s (${longSeqPath}) ?o }` });
    } catch (err) {
      caughtPath = err;
    }
    expect(caughtPath).toBeInstanceOf(SparqlGuardError);
    expect(caughtPath.code).toBe('SPARQL_TOO_MANY_TRIPLE_PATTERNS');
  });
});

describe('inspectAdminSparql — AST-exact UPDATE & prefixed graph detection', () => {
  it('detects UPDATE after leading # comments and single-line PREFIX prologue', () => {
    const q1 = `# admin hotfix\nPREFIX ont: <https://developers.sap.com/kg/ontology/> INSERT DATA { GRAPH ont:core { <urn:a> <urn:b> <urn:c> } }`;
    const r1 = inspectAdminSparql(q1);
    expect(r1.isUpdate).toBe(true);
    expect(r1.queryType).toBe('UPDATE');
    expect(r1.touchesGraph(CORE_ONTOLOGY_IRI)).toBe(true);
    expect(r1.touchesGraph(PORTAL_ABOX_GRAPH_IRI)).toBe(false);
  });

  it('classifies SELECT with # comments as read-only', () => {
    const q = `# read only\nSELECT ?s WHERE { ?s ?p ?o } LIMIT 5`;
    const r = inspectAdminSparql(q);
    expect(r.isUpdate).toBe(false);
    expect(r.queryType).toBe('SELECT');
    expect(r.touchesGraph(CORE_ONTOLOGY_IRI)).toBe(false);
  });

  it('does not restrict transitive +/* paths or large triple counts in admin inspectAdminSparql (#3615)', () => {
    const manyTriples = Array.from({ length: 40 }, (_, i) => `?s <urn:p${i}> ?o${i} .`).join(' ');
    const r = inspectAdminSparql(`PREFIX kg: <https://developers.sap.com/kg/> SELECT ?s WHERE { ?s kg:partOfPortfolio+ ?p . ${manyTriples} }`);
    expect(r.isUpdate).toBe(false);
    expect(r.queryType).toBe('SELECT');
  });
});

describe('Ontology Studio SPARQL presets & 1-click generators pass guardPublicSparql (#3473 PR 5)', () => {
  it('every curated preset passes guardPublicSparql without throwing', () => {
    expect(SPARQL_PRESETS.length).toBeGreaterThanOrEqual(6);
    for (const preset of SPARQL_PRESETS) {
      const guarded = guardPublicSparql({
        ...BASE_OPTS,
        query: preset.query,
      });
      expect(['SELECT', 'ASK', 'CONSTRUCT']).toContain(guarded.queryType);
      const reparsed = new SparqlParser().parse(guarded.safeQuery);
      const defaultFromIris = (reparsed.from?.default || []).map((n) => n.value);
      expect(defaultFromIris).toEqual([CORE_ONTOLOGY_IRI, PORTAL_ABOX_GRAPH_IRI]);
      if (guarded.queryType !== 'ASK') {
        expect(guarded.limitApplied).toBeLessThanOrEqual(100);
      }
    }
  });

  it('generated 1-click class and edge queries (including slash/fragment IRIs) pass guardPublicSparql', () => {
    const prefixes = {
      kg: 'https://developers.sap.com/kg/',
      rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
    };
    const queries = [
      generateClassSparqlQuery('https://developers.sap.com/kg/Concept', prefixes),
      generateClassSparqlQuery('https://developers.sap.com/kg/sub/Path#Frag', prefixes),
      generateEdgeSparqlQuery(
        'https://developers.sap.com/kg/partOfPortfolio',
        ['https://developers.sap.com/kg/Concept'],
        ['https://developers.sap.com/kg/Concept'],
        prefixes
      ),
      generateEdgeSparqlQuery(
        'https://example.org/ns/has/path#rel',
        ['https://developers.sap.com/kg/Concept'],
        ['https://developers.sap.com/kg/Tutorial'],
        prefixes
      ),
    ];
    for (const query of queries) {
      const guarded = guardPublicSparql({ ...BASE_OPTS, query });
      expect(guarded.queryType).toBe('SELECT');
      expect(guarded.limitApplied).toBe(25);
    }
  });
});
