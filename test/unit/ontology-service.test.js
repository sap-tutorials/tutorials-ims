// test/unit/ontology-service.test.js
// CAP service-level unit tests for KnowledgeGraphService Ontology Studio endpoints (#3473).
// Boots the real CAP server against in-memory SQLite via cds.test().

import { describe, it, expect, beforeAll } from 'vitest';
import cds from '@sap/cds';
import { seedPortalOntology } from '../../srv/lib/ontology/seed-portal-ontology.js';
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
  });

  function asAnon() {
    return kgSrv.tx({ user: new cds.User.Anonymous() });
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
    });
    expect(saved.revisionNumber).toBe(2);
    expect(saved.classCount).toBe(bundle1.workspace.classCount + 1);

    const rolled = await asAdmin().send('rollbackOntologyRevision', {
      slug: 'core',
      revisionNumber: 1,
    });
    expect(rolled.revisionNumber).toBe(3);
    expect(rolled.classCount).toBe(bundle1.workspace.classCount);

    const revs = await asAdmin().send('listOntologyRevisions', { slug: 'core', limit: 10 });
    expect(revs.map((r) => r.revisionNumber)).toEqual([3, 2, 1]);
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

    // Admin sees both
    const adminList = await asAdmin().send('listOntologies');
    expect(adminList.some((w) => w.slug === 'staging-ktt')).toBe(true);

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
});
