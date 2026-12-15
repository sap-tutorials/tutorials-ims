import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useOntologyStore, parseLensViewport } from '../store/useOntologyStore';
import { _clearSandboxMemoryForTests, loadSandboxRecord } from '../lib/sandbox-db';
import { _seedCsrfTokenForTests } from '../api/csrf-fetch';
import type { OntologyBundle, OntologyWorkspaceSummary } from '../api/ontology-api';

const SAMPLE_TURTLE = `# developers.sap.com Knowledge Graph Core Ontology
# Aligned with #3480 SAP Naming Center

@prefix kg:   <https://developers.sap.com/kg/> .
@prefix owl:  <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd:  <http://www.w3.org/2001/XMLSchema#> .
@prefix sh:   <http://www.w3.org/ns/shacl#> .

<https://developers.sap.com/kg/ontology/core>
  a owl:Ontology ;
  rdfs:label "developers.sap.com Knowledge Graph Ontology" .

kg:Concept
  a owl:Class, sh:NodeShape ;
  rdfs:label "Concept" ;
  sh:property [ a sh:PropertyShape ; sh:path kg:slug ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ; sh:order 1 ] .

kg:Tutorial
  a owl:Class, sh:NodeShape ;
  rdfs:label "Tutorial" ;
  rdfs:subClassOf kg:Concept .

kg:teaches
  a owl:ObjectProperty ;
  rdfs:label "teaches" ;
  rdfs:domain kg:Tutorial ;
  rdfs:range kg:Concept .
`;

const SAMPLE_WORKSPACE: OntologyWorkspaceSummary = {
  ID: 'ws-core',
  slug: 'core',
  title: 'Core Portal Ontology',
  description: 'Canonical KG schema',
  ontologyIri: 'https://developers.sap.com/kg/ontology/core',
  tboxGraphIri: 'https://developers.sap.com/kg/ontology/core',
  aboxGraphIri: 'https://developers.sap.com/kg/tutorials-v3',
  defaultPrefix: 'kg',
  defaultNamespace: 'https://developers.sap.com/kg/',
  prefixesJson: null,
  isSystemSeeded: true,
  isPublic: true,
  currentRevision: 1,
  classCount: 2,
  propertyCount: 1,
  tripleCount: 15,
  validationErrors: 0,
  modifiedAt: null,
};

const SAMPLE_BUNDLE: OntologyBundle = {
  workspace: SAMPLE_WORKSPACE,
  revisionNumber: 1,
  turtleSource: SAMPLE_TURTLE,
  commitMessage: 'Initial seed',
  contentHash: 'abc123',
  diagrams: [
    {
      ID: 'd-full',
      lensKey: 'full',
      name: 'Full Knowledge Graph',
      description: 'All classes',
      sortOrder: 10,
      isDefault: true,
      layoutAlgorithm: 'elk-layered',
      positionsJson: JSON.stringify({
        'https://developers.sap.com/kg/Concept': { x: 120, y: 80, pinned: true },
      }),
      viewportJson: JSON.stringify({
        x: 0,
        y: 0,
        zoom: 0.8,
        visibleIris: [
          'https://developers.sap.com/kg/Concept',
          'https://developers.sap.com/kg/Tutorial',
        ],
      }),
    },
    {
      ID: 'd-naming',
      lensKey: 'naming-portfolio',
      name: 'Naming & Portfolio (#3480)',
      description: 'SAP Naming Center concepts',
      sortOrder: 50,
      isDefault: false,
      layoutAlgorithm: 'elk-layered',
      positionsJson: JSON.stringify({}),
      viewportJson: JSON.stringify({
        x: 0,
        y: 0,
        zoom: 1,
        visibleIris: ['https://developers.sap.com/kg/Concept'],
      }),
    },
  ],
  tableMappings: [],
};

function mockFetchEndpoints(options: { canEditOntology?: boolean } = {}) {
  const canEdit = Boolean(options.canEditOntology);
  const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/graph/ontologySession')) {
      return new Response(
        JSON.stringify({
          authenticated: canEdit,
          canEditOntology: canEdit,
          userId: canEdit ? 'admin@sap.com' : null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/graph/listOntologies')) {
      return new Response(JSON.stringify({ value: [SAMPLE_WORKSPACE] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/graph/getOntologyBundle')) {
      return new Response(JSON.stringify(SAMPLE_BUNDLE), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/graph/saveOntologyRevision') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body || '{}'));
      return new Response(
        JSON.stringify({
          slug: body.slug,
          revisionNumber: 2,
          contentHash: 'def456',
          turtleSource: body.turtleSource,
          classCount: 3,
          propertyCount: 1,
          tripleCount: 18,
          validationErrors: 0,
          syncedToKge: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ error: { message: `Unhandled URL ${url}` } }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  vi.stubGlobal('fetch', fetchSpy);
  return fetchSpy;
}

describe('useOntologyStore (#3473 PR 2)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    _clearSandboxMemoryForTests();
    useOntologyStore.getState().resetForTests();
  });

  it('bootstraps in Public Viewer mode for anonymous callers and hydrates model + layoutMap', async () => {
    mockFetchEndpoints({ canEditOntology: false });
    await useOntologyStore.getState().bootstrap();

    const s = useOntologyStore.getState();
    expect(s.mode).toBe('public');
    expect(s.activeSlug).toBe('core');
    expect(s.activeLensKey).toBe('full');
    expect(s.classes.map((c) => c.curie)).toEqual(['kg:Concept', 'kg:Tutorial']);
    expect(s.objectProperties.map((p) => p.curie)).toEqual(['kg:teaches']);
    expect(s.layoutMap['https://developers.sap.com/kg/Concept']).toEqual({
      x: 120,
      y: 80,
      pinned: true,
    });
    expect(s.diagnostics.valid).toBe(true);
    expect(s.lastOrigin).toBe('load');
    expect(s.rev).toBe(1);
  });

  it('switches lenses and parses viewport visibleIris cleanly', async () => {
    mockFetchEndpoints({ canEditOntology: false });
    await useOntologyStore.getState().bootstrap();

    useOntologyStore.getState().selectLens('naming-portfolio');
    const s = useOntologyStore.getState();
    expect(s.activeLensKey).toBe('naming-portfolio');
    const namingDiagram = s.diagrams.find((d) => d.lensKey === 'naming-portfolio');
    expect(parseLensViewport(namingDiagram).visibleIris).toEqual([
      'https://developers.sap.com/kg/Concept',
    ]);
  });

  it('blocks direct code edits in Public Viewer, then persists to Local Sandbox after forkToSandbox', async () => {
    mockFetchEndpoints({ canEditOntology: false });
    await useOntologyStore.getState().bootstrap();

    // Public viewer ignores direct code edits
    useOntologyStore.getState().applyCodeEdit(SAMPLE_TURTLE + '\nkg:Mission a owl:Class .\n');
    expect(useOntologyStore.getState().classes.length).toBe(2);

    // Fork to Local Sandbox
    await useOntologyStore.getState().forkToSandbox();
    expect(useOntologyStore.getState().mode).toBe('sandbox');

    // Now code edits apply with origin: 'code' while preserving layoutMap coordinates
    const updated = SAMPLE_TURTLE + '\nkg:Mission a owl:Class ; rdfs:label "Mission" .\n';
    useOntologyStore.getState().applyCodeEdit(updated);
    const s = useOntologyStore.getState();
    expect(s.lastOrigin).toBe('code');
    expect(s.parseError).toBeNull();
    expect(s.classes.map((c) => c.curie)).toContain('kg:Mission');
    expect(s.layoutMap['https://developers.sap.com/kg/Concept']).toEqual({
      x: 120,
      y: 80,
      pinned: true,
    });

    const saved = await loadSandboxRecord('core');
    expect(saved?.turtleSource).toContain('kg:Mission');

    // Exit sandbox restores published bundle
    await useOntologyStore.getState().exitSandbox();
    expect(useOntologyStore.getState().mode).toBe('public');
    expect(useOntologyStore.getState().classes.map((c) => c.curie)).not.toContain('kg:Mission');
  });

  it('freezes last valid quadStore and classes when code editor introduces a syntax error (§7.2)', async () => {
    mockFetchEndpoints({ canEditOntology: true });
    await useOntologyStore.getState().bootstrap();
    expect(useOntologyStore.getState().mode).toBe('admin');

    const prevStore = useOntologyStore.getState().quadStore;
    const prevClasses = useOntologyStore.getState().classes;

    useOntologyStore.getState().applyCodeEdit('kg:Broken a owl:Class ;;; INVALID TURTLE');
    const s = useOntologyStore.getState();
    expect(s.parseError).not.toBeNull();
    expect(s.diagnostics.valid).toBe(false);
    expect(s.quadStore).toBe(prevStore);
    expect(s.classes).toEqual(prevClasses);
  });

  it('applies UI semantic commands and prefix updates with origin: ui while preserving header comments', async () => {
    mockFetchEndpoints({ canEditOntology: true });
    await useOntologyStore.getState().bootstrap();

    useOntologyStore.getState().applyCommand({
      type: 'CREATE_CLASS',
      iri: 'kg:Group',
      label: 'Group',
      superClassIri: 'kg:Concept',
    });

    let s = useOntologyStore.getState();
    expect(s.lastOrigin).toBe('ui');
    expect(s.turtleSource).toContain('# developers.sap.com Knowledge Graph Core Ontology');
    expect(s.turtleSource).toContain('kg:Group');
    expect(s.classes.map((c) => c.curie)).toContain('kg:Group');

    // Update prefixes — valid succeeds, invalid throws TypeError
    expect(() =>
      useOntologyStore.getState().updatePrefixes({ '123bad': 'https://example.org/' })
    ).toThrow(TypeError);

    useOntologyStore.getState().updatePrefixes({
      ...s.prefixes,
      sap: 'https://sap.com/vocab/',
    });
    s = useOntologyStore.getState();
    expect(s.prefixes.sap).toBe('https://sap.com/vocab/');
    expect(s.turtleSource).toContain('@prefix sap:');
  });

  it('exports and imports .ttl, .owl, .jsonld, and .nt formats via @tutorials/ontology', async () => {
    mockFetchEndpoints({ canEditOntology: false });
    await useOntologyStore.getState().bootstrap();

    const owlXml = useOntologyStore.getState().exportRdf('owl');
    expect(owlXml).toContain('<rdf:RDF');
    expect(owlXml).toContain('https://developers.sap.com/kg/Concept');

    const jsonLd = useOntologyStore.getState().exportRdf('jsonld');
    expect(jsonLd).toContain('"@context"');
    expect(jsonLd).toContain('kg:Tutorial');

    const nt = useOntologyStore.getState().exportRdf('nt');
    expect(nt).toContain('<https://developers.sap.com/kg/Concept>');

    // Importing in Public Viewer auto-forks to Local Sandbox
    await useOntologyStore.getState().importRdf(jsonLd, 'jsonld');
    const s = useOntologyStore.getState();
    expect(s.mode).toBe('sandbox');
    expect(s.lastOrigin).toBe('import');
    expect(s.classes.map((c) => c.curie)).toEqual(['kg:Concept', 'kg:Tutorial']);
  });

  it('saves Admin revision via CSRF-protected POST /graph/saveOntologyRevision', async () => {
    _seedCsrfTokenForTests('test-csrf-token');
    const fetchSpy = mockFetchEndpoints({ canEditOntology: true });
    await useOntologyStore.getState().bootstrap();

    useOntologyStore.getState().applyCommand({
      type: 'CREATE_CLASS',
      iri: 'kg:Tag',
      label: 'Tag',
    });

    const ok = await useOntologyStore.getState().saveAdminRevision('Add kg:Tag class');
    expect(ok).toBe(true);
    const s = useOntologyStore.getState();
    expect(s.revisionNumber).toBe(2);
    expect(s.isDirty).toBe(false);
    expect(s.notice?.design).toBe('Positive');

    const saveCall = fetchSpy.mock.calls.find(([u]) =>
      String(u).includes('/graph/saveOntologyRevision')
    );
    expect(saveCall).toBeTruthy();
  });
});
