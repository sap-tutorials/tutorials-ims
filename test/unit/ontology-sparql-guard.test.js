// test/unit/ontology-sparql-guard.test.js
// Unit tests for AST-level SPARQL 1.1 guard on public Ontology Studio queries (#3473).

import { describe, it, expect } from 'vitest';
import sparqljs from 'sparqljs';
import {
  guardPublicSparql,
  SparqlGuardError,
  CORE_ONTOLOGY_IRI,
  PORTAL_ABOX_GRAPH_IRI,
} from '../../srv/lib/ontology/core.js';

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
});
