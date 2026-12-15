// test/hybrid/kg-ontology-sparql.hybrid.test.js
// Hybrid tests for KG_ONTOLOGY_SPARQL DEFINER procedure (#3473).
//
// HOW TO RUN:
//   ALLOW_HYBRID_WRITES=true \
//     npx cds bind --exec -- \
//     npx vitest run --project hybrid test/hybrid/kg-ontology-sparql.hybrid.test.js

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import cds from '@sap/cds';
import {
  kgGraphClear,
  kgGraphInsert,
  kgOntologySparql,
} from '../../srv/lib/kg-sparql-client.js';
import { BOOTSTRAP_TRIPLE } from '../../srv/lib/kg-graph-rebuild.js';

const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const TEST_TBOX_GRAPH = `urn:test:kg-ontology-sparql:${RUN_ID}`;

describe('KG_ONTOLOGY_SPARQL DEFINER procedure (issue #3473)', () => {
  let db;

  beforeAll(async () => {
    process.env.ALLOW_HYBRID_WRITES = 'true';
    db = await cds.connect.to('db');
    const isHana = db.options?.kind === 'hana' || db.constructor?.name === 'HANAService';
    if (!isHana) {
      throw new Error('kg-ontology-sparql.hybrid.test.js must run against HANA via `npm run test:hybrid`.');
    }

    // Bootstrap + clear + seed a minimal OWL class triple under #OO ownership
    await kgGraphInsert({ db, graphIri: TEST_TBOX_GRAPH, triples: BOOTSTRAP_TRIPLE });
    await kgGraphClear({ db, graphIri: TEST_TBOX_GRAPH });
    await kgGraphInsert({
      db,
      graphIri: TEST_TBOX_GRAPH,
      triples: [
        '<https://developers.sap.com/kg/TestConcept> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <http://www.w3.org/2002/07/owl#Class> .',
        '<https://developers.sap.com/kg/TestConcept> <http://www.w3.org/2000/01/rdf-schema#label> "Test Concept" .',
      ].join('\n'),
    });
  });

  afterAll(async () => {
    if (!db) return;
    try {
      await kgGraphClear({ db, graphIri: TEST_TBOX_GRAPH });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[kg-ontology-sparql afterAll] cleanup failed:', err?.message);
    }
  });

  it('executes SELECT with Accept: application/sparql-results+json', async () => {
    const res = await kgOntologySparql({
      db,
      sparql: `SELECT ?c ?l WHERE { GRAPH <${TEST_TBOX_GRAPH}> { ?c a <http://www.w3.org/2002/07/owl#Class> ; <http://www.w3.org/2000/01/rdf-schema#label> ?l } }`,
      acceptMime: 'application/sparql-results+json',
      isUpdate: false,
    });
    const parsed = JSON.parse(res.response);
    expect(parsed.results.bindings.length).toBe(1);
    expect(parsed.results.bindings[0].l.value).toBe('Test Concept');
  });

  it('executes CONSTRUCT with Accept: text/turtle (breaking limitation of KG_ADMIN_RUNSPARQL)', async () => {
    const res = await kgOntologySparql({
      db,
      sparql: `CONSTRUCT { ?s ?p ?o } WHERE { GRAPH <${TEST_TBOX_GRAPH}> { ?s ?p ?o } }`,
      acceptMime: 'text/turtle',
      isUpdate: false,
    });
    expect(res.response).toContain('TestConcept');
    expect(res.response).toContain('Test Concept');
  });

  it('enforces HANA error code 10020 on unsupported accept_mime directly at the DB layer', async () => {
    const rawDo = `DO (IN s NCLOB => ?, IN m NVARCHAR(120) => ?, IN f NVARCHAR(1) => ?) BEGIN
      DECLARE response NCLOB; DECLARE headers NVARCHAR(5000);
      CALL KG_ONTOLOGY_SPARQL(:s, :m, :f, response, headers);
      SELECT :response AS response, :headers AS headers FROM DUMMY;
    END`;
    await expect(
      db.run(rawDo, ['SELECT (1 AS ?x) WHERE {}', 'text/html', 'N'])
    ).rejects.toThrow(/10020|KG_UNSUPPORTED_ACCEPT_MIME/i);
  });
});
