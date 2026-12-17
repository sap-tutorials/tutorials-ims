// test/unit/ontology-service.test.js
// CAP service-level unit tests for KnowledgeGraphService Ontology Studio endpoints (#3473).
// Boots the real CAP server against in-memory SQLite via cds.test().

import { describe, it, expect, beforeAll, vi } from 'vitest';
import cds from '@sap/cds';
import { seedPortalOntology, buildCanonicalCoreOntology } from '../../srv/lib/ontology/seed-portal-ontology.js';
import { syncTboxToHanaKge } from '../../srv/lib/ontology/kge-sync.js';
import { EXCLUDED_NAMING_COLUMNS } from '../../srv/lib/ontology/ontology-service-handlers.js';

// Ensure KG feature flag is enabled before cds.test boots.
process.env.KNOWLEDGE_GRAPH_ENABLED = 'true';

cds.test('serve', '--project', '.', '--in-memory');

describe('KnowledgeGraphService — Ontology Studio endpoints (#3473)', () => {
  let kgSrv;
  let db;

  beforeAll(async () => {
    db = await cds.connect.to('db');
    kgSrv = await cds.connect.to('KnowledgeGraphService');

    // Seed sample Concepts + ConceptAliases + NamingEntries for previewClassInstances tests
    await db.run(INSERT.into('com.sap.developers.ims.Concepts').entries([
      { ID: 'c-cap', slug: 'cap', name: 'SAP Cloud Application Programming Model', status: 'ACTIVE' },
      { ID: 'c-btp', slug: 'sap-btp', name: 'SAP Business Technology Platform', status: 'ACTIVE' },
      { ID: 'c-vetoed', slug: 'old-vetoed', name: 'Vetoed Concept', status: 'VETOED' },
    ]));
    await db.run(INSERT.into('com.sap.developers.ims.ConceptAliases').entries([
      { ID: cds.utils.uuid(), concept_ID: 'c-btp', alias: 'SAP Cloud Platform', aliasLower: 'sap cloud platform', source: 'NAMING_CENTER' },
    ]));
    await db.run(INSERT.into('com.sap.developers.ims.NamingEntries').entries([
      {
        ID: 'ne-btp',
        requestId: '16248',
        slug: 'sap-business-technology-platform',
        canonicalName: 'SAP Business Technology Platform',
        status: 'Approved',
        nameType: 'Technology',
        productCategory: 'Technology Platform',
        approvedAbbreviation: 'SAP BTP',
        brandUrl: 'https://brand.sap.com/naming-center/requests/16248',
        usageGuidance: 'INTERNAL AUTHOR GUIDANCE DO NOT EXPOSE PUBLICLY',
        concept_ID: 'c-btp',
      },
    ]));
    await db.run(INSERT.into('com.sap.developers.ims.Tutorials').entries([
      { ID: 't-pub', slug: 'public-cap-tut', title: 'Public CAP Tutorial', status: 'ACTIVE', visibility: 'LISTED' },
      { ID: 't-unlisted', slug: 'secret-unlisted', title: 'Secret Unlisted Draft', status: 'ACTIVE', visibility: 'UNLISTED' },
      { ID: 't-gated', slug: 'secret-gated', title: 'Internal Role-Gated Tut', status: 'ACTIVE', visibility: 'ROLE_GATED' },
    ]));
  });

  function asAnon() {
    return kgSrv.tx({ user: new cds.User.Anonymous() });
  }

  function asNonAdmin() {
    return kgSrv.tx({
      user: new cds.User({ id: 'reader@sap.com', roles: ['authenticated-user'] }),
    });
  }

  function asAdmin() {
    return kgSrv.tx({
      user: new cds.User({ id: 'admin@sap.com', roles: ['KnowledgeGraph.Admin', 'Admin'] }),
    });
  }

  it('seeds canonical core ontology idempotently with 5 curated lenses and HANA mappings', async () => {
    // Boot hook in srv/server.js already seeded core; calling seedPortalOntology again is a no-op
    const second = await seedPortalOntology(db);
    expect(second.seeded).toBe(false);
    expect(second.skipped).toBe(true);

    const list = await asAnon().send('listOntologies');
    expect(list.length).toBe(1);
    expect(list[0].slug).toBe('core');
    expect(list[0].isSystemSeeded).toBe(true);

    const bundle = await asAnon().send('getOntologyBundle', { slug: 'core' });
    expect(bundle.workspace.slug).toBe('core');
    expect(bundle.revisionNumber).toBe(1);
    expect(bundle.turtleSource).toContain('kg:partOfPortfolio');
    expect(bundle.turtleSource).toContain('kg:canonicalConcept');
    expect(bundle.diagrams.map((d) => d.lensKey)).toEqual([
      'full',
      'core-learning',
      'external-corpora',
      'events',
      'naming-portfolio',
    ]);
    expect(bundle.tableMappings.length).toBeGreaterThanOrEqual(20);
  });

  it('ontologySession returns zero PII for anonymous callers and admin flags for KnowledgeGraph.Admin', async () => {
    const anonSess = await asAnon().send('ontologySession');
    expect(anonSess).toEqual({ authenticated: false, canEditOntology: false, userId: null });

    const adminSess = await asAdmin().send('ontologySession');
    expect(adminSess).toEqual({ authenticated: true, canEditOntology: true, userId: 'admin@sap.com' });
  });

  it('previewClassInstances works on SQLite fallback and enforces #3384/#3480 Naming visibility boundary', async () => {
    const anonPreview = await asAnon().send('previewClassInstances', {
      slug: 'core',
      classIri: 'https://developers.sap.com/kg/Concept',
      limit: 10,
    });
    expect(anonPreview.source).toBe('cds-fallback');
    expect(anonPreview.totalReturned).toBe(2); // VETOED concept excluded
    const btpAnon = anonPreview.items.find((i) => i.slug === 'sap-btp');
    expect(btpAnon.altLabels).toContain('SAP Cloud Platform');
    expect(btpAnon.governanceBadge).toBeNull(); // Admin-only badge hidden from anonymous callers

    const adminPreview = await asAdmin().send('previewClassInstances', {
      slug: 'core',
      classIri: 'https://developers.sap.com/kg/Concept',
      limit: 10,
    });
    const btpAdmin = adminPreview.items.find((i) => i.slug === 'sap-btp');
    expect(btpAdmin.governanceBadge).toBeTruthy();
    const badge = JSON.parse(btpAdmin.governanceBadge);
    expect(badge.requestId).toBe('16248');
    expect(badge.usageGuidance).toBeUndefined();
    expect(badge.brandUrl).toBeUndefined();
  });

  it('runPublicOntologySparql passes read-only queries through AST guard and rejects UPDATE/SERVICE', async () => {
    const ok = await asAnon().send('runPublicOntologySparql', {
      slug: 'core',
      query: 'SELECT ?c WHERE { ?c a <https://developers.sap.com/kg/Concept> } LIMIT 500',
    });
    expect(ok.queryType).toBe('SELECT');
    expect(ok.limitApplied).toBe(100);
    expect(ok.rewrittenQuery).toContain('FROM <https://developers.sap.com/kg/ontology/core>');

    await expect(
      asAnon().send('runPublicOntologySparql', {
        slug: 'core',
        query: 'CLEAR GRAPH <https://developers.sap.com/kg/ontology/core>',
      })
    ).rejects.toThrow(/UPDATE|not permitted/i);
  });

  it('admin saveOntologyRevision & rollbackOntologyRevision maintain revision history', async () => {
    const bundle1 = await asAdmin().send('getOntologyBundle', { slug: 'core' });
    const modifiedTtl =
      bundle1.turtleSource +
      `\nkg:DemoExtension a owl:Class ;\n  rdfs:label "Demo Extension" ;\n  rdfs:subClassOf kg:LearningResource .\n`;

    const saved = await asAdmin().send('saveOntologyRevision', {
      slug: 'core',
      turtleSource: modifiedTtl,
      commitMessage: 'Add DemoExtension class',
      expectedRevision: 1,
    });
    expect(saved.revisionNumber).toBe(2);
    expect(saved.classCount).toBe(bundle1.workspace.classCount + 1);

    // Stale expectedRevision must be rejected with 409 Conflict (lost-update protection)
    await expect(
      asAdmin().send('saveOntologyRevision', {
        slug: 'core',
        turtleSource: modifiedTtl,
        commitMessage: 'Stale writer',
        expectedRevision: 1,
      })
    ).rejects.toThrow(/Revision conflict/i);

    const rolled = await asAdmin().send('rollbackOntologyRevision', {
      slug: 'core',
      revisionNumber: 1,
    });
    expect(rolled.revisionNumber).toBe(3);
    expect(rolled.classCount).toBe(bundle1.workspace.classCount);

    const revs = await asAdmin().send('listOntologyRevisions', { slug: 'core', limit: 10 });
    expect(revs.map((r) => r.revisionNumber)).toEqual([3, 2, 1]);

    // getOntologyRevision returns full turtleSource for admin diffing
    const rev2Detail = await asAdmin().send('getOntologyRevision', { slug: 'core', revisionNumber: 2 });
    expect(rev2Detail.revisionNumber).toBe(2);
    expect(rev2Detail.turtleSource).toContain('kg:DemoExtension');
    expect(rev2Detail.commitMessage).toBe('Add DemoExtension class');

    const rev1Detail = await asAdmin().send('getOntologyRevision', { slug: 'core', revisionNumber: 1 });
    expect(rev1Detail.revisionNumber).toBe(1);
    expect(rev1Detail.turtleSource).not.toContain('kg:DemoExtension');

    // Missing revision -> 404, invalid/non-integer revision -> 400, unauthenticated -> 401, non-admin -> 403
    await expect(
      asAdmin().send('getOntologyRevision', { slug: 'core', revisionNumber: 999 })
    ).rejects.toMatchObject({ code: 404 });
    await expect(
      asAdmin().send('getOntologyRevision', { slug: 'core', revisionNumber: 0 })
    ).rejects.toMatchObject({ code: 400 });
    await expect(
      asAdmin().send('getOntologyRevision', { slug: 'core', revisionNumber: 1.5 })
    ).rejects.toMatchObject({ code: 400 });
    await expect(
      asAnon().send('getOntologyRevision', { slug: 'core', revisionNumber: 1 })
    ).rejects.toMatchObject({ code: 401 });
    await expect(
      asNonAdmin().send('getOntologyRevision', { slug: 'core', revisionNumber: 1 })
    ).rejects.toMatchObject({ code: 403 });
  });

  it('createOntologyWorkspace / deleteOntologyWorkspace respects isPublic visibility and blocks deleting system core', async () => {
    const created = await asAdmin().send('createOntologyWorkspace', {
      slug: 'staging-ktt',
      title: 'KTT Staging Ontology',
      description: 'Private draft workspace',
      isPublic: false,
      cloneFromSlug: 'core',
    });
    expect(created.slug).toBe('staging-ktt');
    expect(created.isSystemSeeded).toBe(false);

    // Anonymous caller cannot see private draft workspace
    const anonList = await asAnon().send('listOntologies');
    expect(anonList.some((w) => w.slug === 'staging-ktt')).toBe(false);

    // Admin sees both and can read historical revision from a private (isPublic: false) workspace
    const adminList = await asAdmin().send('listOntologies');
    expect(adminList.some((w) => w.slug === 'staging-ktt')).toBe(true);
    const privateRev1 = await asAdmin().send('getOntologyRevision', {
      slug: 'staging-ktt',
      revisionNumber: 1,
    });
    expect(privateRev1.revisionNumber).toBe(1);
    expect(privateRev1.turtleSource).toContain('<https://developers.sap.com/kg/ontology/staging-ktt>');
    await expect(
      asAnon().send('getOntologyRevision', { slug: 'staging-ktt', revisionNumber: 1 })
    ).rejects.toMatchObject({ code: 401 });
    await expect(
      asNonAdmin().send('getOntologyRevision', { slug: 'staging-ktt', revisionNumber: 1 })
    ).rejects.toMatchObject({ code: 403 });

    // System core cannot be deleted
    await expect(
      asAdmin().send('deleteOntologyWorkspace', { slug: 'core' })
    ).rejects.toThrow(/System ontology cannot be deleted/);

    // Custom workspace can be deleted
    const del = await asAdmin().send('deleteOntologyWorkspace', { slug: 'staging-ktt' });
    expect(del).toEqual({ deleted: true, slug: 'staging-ktt' });
  });

  it('introspectHanaMappingTargets excludes PII entities and author-only NamingEntries columns', async () => {
    const targets = await asAdmin().send('introspectHanaMappingTargets');
    const entityNames = targets.map((t) => t.cdsEntityName);

    expect(entityNames).toContain('com.sap.developers.ims.Concepts');
    expect(entityNames).toContain('com.sap.developers.ims.NamingEntries');
    expect(entityNames).not.toContain('com.sap.developers.ims.Users');
    expect(entityNames).not.toContain('com.sap.developers.ims.TaskRecords');
    expect(entityNames).not.toContain('com.sap.developers.ims.PersonalAccessTokens');

    const namingTarget = targets.find((t) => t.cdsEntityName === 'com.sap.developers.ims.NamingEntries');
    const namingCols = namingTarget.columns.map((c) => c.name);
    expect(namingCols).toContain('canonicalName');
    expect(namingCols).toContain('requestId');
    for (const forbidden of EXCLUDED_NAMING_COLUMNS) {
      expect(namingCols).not.toContain(forbidden);
    }
  });

  it('rejects anonymous calls to admin write endpoints with 403', async () => {
    await expect(
      asAnon().send('saveOntologyRevision', { slug: 'core', turtleSource: '@prefix kg: <https://developers.sap.com/kg/> .' })
    ).rejects.toThrow();
    await expect(
      asAnon().send('deleteOntologyWorkspace', { slug: 'core' })
    ).rejects.toThrow();
    await expect(
      asAnon().send('introspectHanaMappingTargets')
    ).rejects.toThrow();
  });

  it('previewClassInstances excludes UNLISTED and ROLE_GATED tutorials on SQLite fallback', async () => {
    const preview = await asAnon().send('previewClassInstances', {
      slug: 'core',
      classIri: 'https://developers.sap.com/kg/Tutorial',
      limit: 25,
    });
    const slugs = preview.items.map((i) => i.slug);
    expect(slugs).toContain('public-cap-tut');
    expect(slugs).not.toContain('secret-unlisted');
    expect(slugs).not.toContain('secret-gated');
  });

  it('createOntologyWorkspace safely handles newlines in title and rewrites cloned owl:Ontology IRI', async () => {
    const wsNewline = await asAdmin().send('createOntologyWorkspace', {
      slug: 'safe-title-ws',
      title: 'Line 1\n"Quoted" \\ Backslash',
      isPublic: false,
    });
    expect(wsNewline.tripleCount).toBeGreaterThanOrEqual(2);

    const wsClone = await asAdmin().send('createOntologyWorkspace', {
      slug: 'cloned-ws',
      title: 'Cloned Workspace',
      isPublic: false,
      cloneFromSlug: 'core',
    });
    const cloneBundle = await asAdmin().send('getOntologyBundle', { slug: 'cloned-ws' });
    expect(cloneBundle.turtleSource).toContain('<https://developers.sap.com/kg/ontology/cloned-ws>');
    expect(cloneBundle.turtleSource).not.toContain('<https://developers.sap.com/kg/ontology/core>\n  a owl:Ontology');

    await asAdmin().send('deleteOntologyWorkspace', { slug: 'safe-title-ws' });
    await asAdmin().send('deleteOntologyWorkspace', { slug: 'cloned-ws' });
  });

  it('saveOntologyRevision rejects hostile prefixesJson injection attempts', async () => {
    const bundle = await asAdmin().send('getOntologyBundle', { slug: 'core' });
    await expect(
      asAdmin().send('saveOntologyRevision', {
        slug: 'core',
        turtleSource: bundle.turtleSource,
        prefixesJson: JSON.stringify({ 'bad>key': 'https://example.org/' }),
      })
    ).rejects.toThrow(/Invalid Turtle prefix/i);
  });

  it('saveOntologyDiagram & deleteOntologyDiagram manage defaults cleanly and reject unknown explicit diagramId', async () => {
    const saved = await asAdmin().send('saveOntologyDiagram', {
      slug: 'core',
      lensKey: 'custom-lens',
      name: 'Custom Lens',
      isDefault: true,
      positionsJson: JSON.stringify({ 'https://developers.sap.com/kg/Concept': { x: 10, y: 20 } }),
      viewportJson: JSON.stringify({ x: 0, y: 0, zoom: 1 }),
    });
    expect(saved.lensKey).toBe('custom-lens');
    expect(saved.isDefault).toBe(true);

    const bundle = await asAdmin().send('getOntologyBundle', { slug: 'core' });
    const defaults = bundle.diagrams.filter((d) => d.isDefault);
    expect(defaults.length).toBe(1);
    expect(defaults[0].lensKey).toBe('custom-lens');

    await expect(
      asAdmin().send('saveOntologyDiagram', {
        slug: 'core',
        diagramId: '00000000-0000-0000-0000-000000000099',
        lensKey: 'full',
        name: 'Missing ID',
      })
    ).rejects.toThrow(/not found/i);

    const del = await asAdmin().send('deleteOntologyDiagram', { diagramId: saved.ID });
    expect(del).toEqual({ deleted: true });
  });

  it('upsertTableMapping & deleteTableMapping enforce non-PII entity allowlist, support updates, and block anonymous callers', async () => {
    await expect(
      asAnon().send('upsertTableMapping', {
        slug: 'core',
        subjectClassIri: 'https://developers.sap.com/kg/Concept',
        cdsEntityName: 'com.sap.developers.ims.Concepts',
      })
    ).rejects.toThrow();

    await expect(
      asAdmin().send('upsertTableMapping', {
        slug: 'core',
        subjectClassIri: 'https://developers.sap.com/kg/Concept',
        cdsEntityName: 'com.sap.developers.ims.Users',
      })
    ).rejects.toThrow(/not in the non-PII mapping allowlist/i);

    await expect(
      asAdmin().send('upsertTableMapping', {
        slug: 'core',
        subjectClassIri: 'https://developers.sap.com/kg/Concept',
        mappingKind: 'INVALID_KIND',
        cdsEntityName: 'com.sap.developers.ims.Concepts',
      })
    ).rejects.toThrow(/Invalid mappingKind/i);

    const created = await asAdmin().send('upsertTableMapping', {
      slug: 'core',
      subjectClassIri: 'https://developers.sap.com/kg/Concept',
      predicateIri: 'https://developers.sap.com/kg/relatedTo',
      mappingKind: 'JOIN_EDGE',
      cdsEntityName: 'com.sap.developers.ims.ConceptEdges',
      keyColumn: 'SOURCE_ID',
      valueColumn: 'TARGET_ID',
      notes: 'Initial edge mapping',
    });
    expect(created.ID).toBeTruthy();
    expect(created.hanaTableName).toBe('COM_SAP_DEVELOPERS_IMS_CONCEPTEDGES');

    // Update existing mapping by mappingId
    const updated = await asAdmin().send('upsertTableMapping', {
      slug: 'core',
      mappingId: created.ID,
      subjectClassIri: 'https://developers.sap.com/kg/Concept',
      predicateIri: 'https://developers.sap.com/kg/relatedTo',
      mappingKind: 'JOIN_EDGE',
      cdsEntityName: 'com.sap.developers.ims.ConceptEdges',
      keyColumn: 'SOURCE_ID',
      valueColumn: 'TARGET_ID',
      notes: 'Updated edge mapping',
    });
    expect(updated.ID).toBe(created.ID);
    expect(updated.notes).toBe('Updated edge mapping');

    // Unknown mappingId returns 404
    await expect(
      asAdmin().send('upsertTableMapping', {
        slug: 'core',
        mappingId: '00000000-0000-0000-0000-000000000099',
        subjectClassIri: 'https://developers.sap.com/kg/Concept',
        cdsEntityName: 'com.sap.developers.ims.ConceptEdges',
      })
    ).rejects.toThrow(/Table mapping not found/i);

    // Anonymous cannot delete
    await expect(
      asAnon().send('deleteTableMapping', { mappingId: created.ID })
    ).rejects.toThrow();

    const del = await asAdmin().send('deleteTableMapping', { mappingId: created.ID });
    expect(del).toEqual({ deleted: true });
  });

  it('runAdminOntologySparql classifies commented/single-line PREFIX UPDATE statements accurately', async () => {
    const res = await asAdmin().send('runAdminOntologySparql', {
      slug: 'core',
      query: '# comment\nPREFIX ont: <https://developers.sap.com/kg/ontology/> INSERT DATA { GRAPH ont:core { <urn:x> <urn:y> <urn:z> } }',
    });
    expect(res.queryType).toBe('UPDATE');
  });

  it('syncTboxToHanaKge bootstraps, clears, inserts skolemized batches, and retries once on transient failure', async () => {
    const { store } = buildCanonicalCoreOntology();
    let callCount = 0;
    const mockHanaDb = {
      kind: 'hana',
      run: vi.fn(async (sql, args) => {
        callCount++;
        // Fail the very first call to exercise the retry path
        if (callCount === 1) throw new Error('Transient HANA lock timeout');
        return [{ RESPONSE: 'ok', HEADERS: '' }];
      }),
    };

    const res = await syncTboxToHanaKge({
      db: mockHanaDb,
      graphIri: 'https://developers.sap.com/kg/ontology/core',
      store,
    });
    expect(res.synced).toBe(true);
    expect(res.tripleCount).toBe(store.size);
    // Attempt 1 failed on bootstrap (1 call) + Attempt 2: bootstrap + clear + insert (3 calls) = 4
    expect(mockHanaDb.run).toHaveBeenCalledTimes(4);
    const insertTriplesArg = mockHanaDb.run.mock.calls[3][1][1];
    expect(insertTriplesArg).not.toMatch(/(?:^|\s)_:/m);
    expect(insertTriplesArg).toContain('<https://developers.sap.com/kg/ontology/core#_bn_1>');
  });

  it('syncTboxToHanaKge runs SET TRANSACTION AUTOCOMMIT DDL OFF inside db.tx during bootstrap (#3503)', async () => {
    const { store } = buildCanonicalCoreOntology();
    const txRunCalls = [];
    const rootRunCalls = [];
    const mockHanaDb = {
      kind: 'hana',
      tx: vi.fn(async (fn) => {
        const tx = {
          run: vi.fn(async (sql, args) => {
            txRunCalls.push({ sql, args });
            return [{ RESPONSE: 'ok', HEADERS: '' }];
          }),
        };
        return fn(tx);
      }),
      run: vi.fn(async (sql, args) => {
        rootRunCalls.push({ sql, args });
        return [{ RESPONSE: 'ok', HEADERS: '' }];
      }),
    };

    const res = await syncTboxToHanaKge({
      db: mockHanaDb,
      graphIri: 'https://developers.sap.com/kg/ontology/staging-test',
      store,
    });
    expect(res.synced).toBe(true);
    expect(res.tripleCount).toBe(store.size);
    expect(mockHanaDb.tx).toHaveBeenCalledTimes(1);
    expect(txRunCalls).toHaveLength(2);
    expect(txRunCalls[0].sql).toBe('SET TRANSACTION AUTOCOMMIT DDL OFF');
    expect(txRunCalls[1].sql).toContain('KG_GRAPH_INSERT');
    expect(txRunCalls[1].args[0]).toBe('https://developers.sap.com/kg/ontology/staging-test');
    // Clear + batched insert run after the committed bootstrap tx
    expect(rootRunCalls).toHaveLength(2);
    expect(rootRunCalls[0].sql).toContain('KG_GRAPH_CLEAR');
    expect(rootRunCalls[1].sql).toContain('KG_GRAPH_INSERT');
  });

  it('seedPortalOntology self-heals a missing HANA KGE TBox graph from the latest revision without overwriting CDS (#3503)', async () => {
    const { turtleSource } = buildCanonicalCoreOntology();
    const calls = [];
    const mockHanaDb = {
      kind: 'hana',
      tx: vi.fn(async (fn) => {
        const tx = {
          run: vi.fn(async (sql, args) => {
            calls.push({ scope: 'tx', sql, args });
            return [{ RESPONSE: 'ok', HEADERS: '' }];
          }),
        };
        return fn(tx);
      }),
      run: vi.fn(async (query, args) => {
        if (typeof query === 'string' && query.includes('KG_ONTOLOGY_SPARQL')) {
          calls.push({ scope: 'probe', sql: query, args });
          throw new Error('generic. Error - https://developers.sap.com/kg/ontology/core: Object does not exist or is inaccessible');
        }
        if (typeof query === 'string') {
          calls.push({ scope: 'root', sql: query, args });
          return [{ RESPONSE: 'ok', HEADERS: '' }];
        }
        const fromEntity = query?.SELECT?.from?.ref?.[0];
        if (String(fromEntity).includes('OntologyWorkspaces')) {
          return { ID: 'ws-core-1', tboxGraphIri: 'https://developers.sap.com/kg/ontology/core' };
        }
        if (String(fromEntity).includes('OntologyRevisions')) {
          return { revisionNumber: 3, turtleSource };
        }
        throw new Error(`Unexpected CQL mutation during self-heal: ${JSON.stringify(query)}`);
      }),
    };

    const res = await seedPortalOntology(mockHanaDb);
    expect(res.seeded).toBe(false);
    expect(res.skipped).toBe(true);
    expect(res.healedKge).toBe(true);
    expect(calls[0].scope).toBe('probe');
    expect(calls[1]).toMatchObject({ scope: 'tx', sql: 'SET TRANSACTION AUTOCOMMIT DDL OFF' });
    expect(calls[2].sql).toContain('KG_GRAPH_INSERT');
    expect(calls[3].sql).toContain('KG_GRAPH_CLEAR');
    expect(calls[4].sql).toContain('KG_GRAPH_INSERT');
  });

  it('seedPortalOntology self-heals when HANA KGE ASK probe returns boolean:false for a missing/empty TBox graph (#3503)', async () => {
    const { turtleSource } = buildCanonicalCoreOntology();
    const calls = [];
    const mockHanaDb = {
      kind: 'hana',
      tx: vi.fn(async (fn) => {
        const tx = {
          run: vi.fn(async (sql, args) => {
            calls.push({ scope: 'tx', sql, args });
            return [{ RESPONSE: 'ok', HEADERS: '' }];
          }),
        };
        return fn(tx);
      }),
      run: vi.fn(async (query, args) => {
        if (typeof query === 'string' && query.includes('KG_ONTOLOGY_SPARQL')) {
          calls.push({ scope: 'probe', sql: query, args });
          return [{ RESPONSE: '{"head":{},"boolean":false}', HEADERS: '' }];
        }
        if (typeof query === 'string') {
          calls.push({ scope: 'root', sql: query, args });
          return [{ RESPONSE: 'ok', HEADERS: '' }];
        }
        const fromEntity = query?.SELECT?.from?.ref?.[0];
        if (String(fromEntity).includes('OntologyWorkspaces')) {
          return { ID: 'ws-core-1', tboxGraphIri: 'https://developers.sap.com/kg/ontology/core' };
        }
        if (String(fromEntity).includes('OntologyRevisions')) {
          return { revisionNumber: 3, turtleSource };
        }
        throw new Error(`Unexpected CQL mutation during self-heal: ${JSON.stringify(query)}`);
      }),
    };

    const res = await seedPortalOntology(mockHanaDb);
    expect(res.seeded).toBe(false);
    expect(res.skipped).toBe(true);
    expect(res.healedKge).toBe(true);
    expect(calls[0].scope).toBe('probe');
    expect(calls[1]).toMatchObject({ scope: 'tx', sql: 'SET TRANSACTION AUTOCOMMIT DDL OFF' });
    expect(calls[2].sql).toContain('KG_GRAPH_INSERT');
    expect(calls[3].sql).toContain('KG_GRAPH_CLEAR');
    expect(calls[4].sql).toContain('KG_GRAPH_INSERT');
  });

  it('seedPortalOntology does not rewrite KGE when the core TBox graph already exists (#3503)', async () => {
    const mockHanaDb = {
      kind: 'hana',
      tx: vi.fn(),
      run: vi.fn(async (query) => {
        if (typeof query === 'string' && query.includes('KG_ONTOLOGY_SPARQL')) {
          return [{ RESPONSE: '{"boolean":true}', HEADERS: '' }];
        }
        return { ID: 'ws-core-1', tboxGraphIri: 'https://developers.sap.com/kg/ontology/core' };
      }),
    };

    const res = await seedPortalOntology(mockHanaDb);
    expect(res.seeded).toBe(false);
    expect(res.skipped).toBe(true);
    expect(res.healedKge).toBeUndefined();
    expect(mockHanaDb.tx).not.toHaveBeenCalled();
  });

  it('seedPortalOntology skips self-heal on unparseable ASK response or non-missing probe error (#3503)', async () => {
    for (const mode of ['bad-json', 'transient-error']) {
      const mockHanaDb = {
        kind: 'hana',
        tx: vi.fn(),
        run: vi.fn(async (query) => {
          if (typeof query === 'string' && query.includes('KG_ONTOLOGY_SPARQL')) {
            if (mode === 'bad-json') return [{ RESPONSE: 'not-json', HEADERS: '' }];
            throw new Error('HANA connection timeout');
          }
          return { ID: 'ws-core-1', tboxGraphIri: 'https://developers.sap.com/kg/ontology/core' };
        }),
      };

      const res = await seedPortalOntology(mockHanaDb);
      expect(res.seeded).toBe(false);
      expect(res.skipped).toBe(true);
      expect(res.healedKge).toBeUndefined();
      expect(mockHanaDb.tx).not.toHaveBeenCalled();
    }
  });
});
