// test/unit/kg-run-sparql.test.js
// Unit tests for KnowledgeGraphService.runSparql input bindings, validation,
// audit logging, and SELECT/UPDATE dispatch (#3615).

import { describe, it, expect, afterEach, vi } from 'vitest';
import cds from '@sap/cds';

process.env.KNOWLEDGE_GRAPH_ENABLED = 'true';

cds.test('serve', '--project', '.', '--in-memory');

describe('KnowledgeGraphService.runSparql (#3615)', () => {
  const adminUser = new cds.User({ id: 'kg-admin-user', roles: { 'KnowledgeGraph.Admin': true } });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects empty or missing query with 400', async () => {
    const db = await cds.connect.to('db');
    const spy = vi.spyOn(db, 'run');
    const srv = await cds.connect.to('KnowledgeGraphService');

    await expect(
      srv.tx({ user: adminUser }, (tx) => tx.send('runSparql', { query: '' }))
    ).rejects.toThrow(/Query required/i);

    const kgeCalls = spy.mock.calls.filter(([q]) => typeof q === 'string' && q.includes('KG_ADMIN_RUNSPARQL'));
    expect(kgeCalls).toHaveLength(0);
  });

  it('rejects queries exceeding 8KB with 400', async () => {
    const db = await cds.connect.to('db');
    const spy = vi.spyOn(db, 'run');
    const srv = await cds.connect.to('KnowledgeGraphService');

    const huge = 'SELECT ?s WHERE { ?s ?p "' + 'x'.repeat(8200) + '" }';
    await expect(
      srv.tx({ user: adminUser }, (tx) => tx.send('runSparql', { query: huge }))
    ).rejects.toThrow(/Query too long/i);

    const kgeCalls = spy.mock.calls.filter(([q]) => typeof q === 'string' && q.includes('KG_ADMIN_RUNSPARQL'));
    expect(kgeCalls).toHaveLength(0);
  });

  it('executes SELECT query with isUpdate=false and formats SPARQL JSON bindings', async () => {
    const db = await cds.connect.to('db');
    const origRun = db.run.bind(db);
    const captured = [];

    vi.spyOn(db, 'run').mockImplementation(async (q, params, ...rest) => {
      if (typeof q === 'string' && q.includes('KG_ADMIN_RUNSPARQL')) {
        captured.push({ q, params });
        return [{
          RESPONSE: JSON.stringify({
            head: { vars: ['s', 'label'] },
            results: {
              bindings: [
                {
                  s: { type: 'uri', value: 'https://developers.sap.com/kg/Concept' },
                  label: { type: 'literal', value: 'Concept' },
                },
              ],
            },
          }),
          HEADERS: '',
        }];
      }
      return origRun(q, params, ...rest);
    });

    const srv = await cds.connect.to('KnowledgeGraphService');
    const query = 'SELECT ?s ?label WHERE { ?s <http://www.w3.org/2000/01/rdf-schema#label> ?label } LIMIT 5';
    const res = await srv.tx({ user: adminUser }, (tx) => tx.send('runSparql', { query }));

    expect(captured).toHaveLength(1);
    expect(captured[0].params).toEqual([query, 'N']);
    expect(res).toEqual({
      columns: ['s', 'label'],
      rows: [JSON.stringify(['https://developers.sap.com/kg/Concept', 'Concept'])],
    });
  });

  it('detects SPARQL UPDATE (including after PREFIX prologue) with isUpdate=true and handles empty response cleanly', async () => {
    const db = await cds.connect.to('db');
    const origRun = db.run.bind(db);
    const captured = [];

    vi.spyOn(db, 'run').mockImplementation(async (q, params, ...rest) => {
      if (typeof q === 'string' && q.includes('KG_ADMIN_RUNSPARQL')) {
        captured.push({ q, params });
        return [{ RESPONSE: '', HEADERS: '' }];
      }
      return origRun(q, params, ...rest);
    });

    const srv = await cds.connect.to('KnowledgeGraphService');
    const query = 'PREFIX kg: <https://developers.sap.com/kg/> INSERT DATA { GRAPH <https://developers.sap.com/kg/ontology/core> { kg:A a kg:Concept } }';
    const res = await srv.tx({ user: adminUser }, (tx) => tx.send('runSparql', { query }));

    expect(captured).toHaveLength(1);
    expect(captured[0].params).toEqual([query, 'Y']);
    expect(res).toEqual({ columns: [], rows: [] });
  });
});
