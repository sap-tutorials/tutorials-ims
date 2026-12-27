// test/unit/srv/kg-explore-registry-lockstep.test.js
//
// Lockstep guard (#3497 Phase 1):
//   - All 19 entity types in kg-explore-registry.js match KG_IRI_PREFIXES.
//   - All 21 relationship predicates match EXPLORE_GRAPH_BULK in KG_QUERY.hdbprocedure.
//   - db-qa/src/procedures/KG_QUERY.hdbprocedure remains untouched (signals 10002).
//   - All 6 curated lenses reference only valid types and predicates.
//   - buildEntityUrl resolves a safe non-null URL for every single one of the 19 types.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { KG_IRI_PREFIXES } from '../../../srv/lib/kg-projection.js';
import {
  EXPLORE_ENTITY_TYPES,
  EXPLORE_SHORT_BY_TYPE,
  EXPLORE_TYPE_BY_SHORT,
  EXPLORE_PREDICATES,
  EXPLORE_ENTITY_META,
  EXPLORE_PREDICATE_META,
  EXPLORE_LENSES,
  buildEntityUrl,
  parseExploreNodeId,
  buildOntologyLinks,
} from '../../../srv/lib/kg-explore-registry.js';

const ROOT = path.resolve(__dirname, '../../..');

describe('kg-explore-registry lockstep (#3497)', () => {
  it('covers all 19 entity types in lockstep with KG_IRI_PREFIXES', () => {
    const iriTypes = Object.keys(KG_IRI_PREFIXES).sort();
    expect([...EXPLORE_ENTITY_TYPES].sort()).toEqual(iriTypes);
    expect(Object.keys(EXPLORE_SHORT_BY_TYPE).sort()).toEqual(iriTypes);
    expect(Object.keys(EXPLORE_ENTITY_META).sort()).toEqual(iriTypes);
    expect(Object.keys(EXPLORE_TYPE_BY_SHORT)).toHaveLength(19);
  });

  it('matches all 21 predicates in db/src/procedures/KG_QUERY.hdbprocedure EXPLORE_GRAPH_BULK', () => {
    const procSql = fs.readFileSync(
      path.join(ROOT, 'db/src/procedures/KG_QUERY.hdbprocedure'),
      'utf8',
    );
    const bulkIdx = procSql.indexOf("query_name = 'EXPLORE_GRAPH_BULK'");
    expect(bulkIdx).toBeGreaterThan(-1);
    const bulkSection = procSql.slice(bulkIdx, bulkIdx + 3500);
    const filterMatch = bulkSection.match(/FILTER\(\?p IN \(([\s\S]*?)\)\)/);
    expect(filterMatch).toBeTruthy();

    const procPredicates = [...filterMatch[1].matchAll(/kg:([a-zA-Z0-9_]+)/g)].map((m) => m[1]);
    expect(procPredicates.sort()).toEqual([...EXPLORE_PREDICATES].sort());
    expect(EXPLORE_PREDICATES).toHaveLength(21);
    expect(Object.keys(EXPLORE_PREDICATE_META).sort()).toEqual([...EXPLORE_PREDICATES].sort());

    // Verify flat label UNION (kg:name, kg:title, rdfs:label) is present and
    // no Cartesian-multiplying OPTIONAL joins exist in EXPLORE_GRAPH_BULK.
    expect(bulkSection).toContain('FILTER(?p IN (kg:name, kg:title, rdfs:label))');
    expect(bulkSection).not.toContain('OPTIONAL {');
  });

  it('leaves db-qa KG_QUERY.hdbprocedure signaling 10002 untouched', () => {
    const qaSql = fs.readFileSync(
      path.join(ROOT, 'db-qa/src/procedures/KG_QUERY.hdbprocedure'),
      'utf8',
    );
    expect(qaSql).toContain('10002');
    expect(qaSql).not.toContain('EXPLORE_GRAPH_BULK');
  });

  it('defines 6 curated lenses referencing only valid entity types and predicates', () => {
    expect(EXPLORE_LENSES).toHaveLength(6);
    expect(EXPLORE_LENSES.map((l) => l.key)).toEqual([
      'topic-galaxies',
      'core-learning',
      'naming-portfolio',
      'external-ecosystem',
      'events-teched',
      'full',
    ]);
    const validTypes = new Set(EXPLORE_ENTITY_TYPES);
    const validPreds = new Set(EXPLORE_PREDICATES);
    for (const lens of EXPLORE_LENSES) {
      for (const t of lens.nodeTypes) expect(validTypes.has(t), `${lens.key} invalid type ${t}`).toBe(true);
      for (const p of lens.predicates) expect(validPreds.has(p), `${lens.key} invalid pred ${p}`).toBe(true);
    }
  });

  it('resolves safe non-null outbound URLs for all 19 entity types and blocks javascript: URLs', () => {
    for (const type of EXPLORE_ENTITY_TYPES) {
      const url = buildEntityUrl(type, 'sample-slug');
      expect(url, `missing fallback URL for ${type}`).toBeTruthy();
      expect(url).toMatch(/^(\/|https?:\/\/)/);
    }
    expect(buildEntityUrl('blog-post', 'my-post', 'javascript:alert(1)')).toBe('/channels/?q=my-post');
    expect(buildEntityUrl('help-doc', 'my-doc', 'https://help.sap.com/docs/cap')).toBe('https://help.sap.com/docs/cap');
  });

  it('parses valid typed node IDs (including percent-encoded tag slugs) and rejects traversal/malformed ones', () => {
    expect(parseExploreNodeId('c:cap-cds')).toEqual({ type: 'concept', short: 'c', slug: 'cap-cds', id: 'c:cap-cds' });
    expect(parseExploreNodeId('tes:te26-ad100')).toEqual({ type: 'teched-session', short: 'tes', slug: 'te26-ad100', id: 'tes:te26-ad100' });
    expect(parseExploreNodeId('x:topic%3Emachine-learning')).toEqual({
      type: 'tag',
      short: 'x',
      slug: 'topic%3Emachine-learning',
      id: 'x:topic%3Emachine-learning',
    });
    // buildEntityUrl must NOT double-encode %3E into %253E
    expect(buildEntityUrl('tag', 'topic%3Emachine-learning')).toBe('/browse/?tag=topic%3Emachine-learning');
    expect(parseExploreNodeId('unknown:foo')).toBeNull();
    expect(parseExploreNodeId('c:../etc/passwd')).toBeNull();
    expect(parseExploreNodeId('c:%2e%2e%2fetc')).toBeNull();
    expect(parseExploreNodeId('x:bad%ZZ')).toBeNull();
    expect(parseExploreNodeId('')).toBeNull();
  });

  it('builds Ontology Studio class and SPARQL links', () => {
    const links = buildOntologyLinks('concept', 'cap');
    expect(links.classIri).toBe('kg:Concept');
    expect(links.studioUrl).toContain('/ontology/?lens=core-learning&focus=kg%3AConcept');
    expect(links.sparqlUrl).toContain('/ontology/?lens=core-learning&sparql=');
  });
});
