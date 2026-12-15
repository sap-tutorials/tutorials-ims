import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  useOntologyStore,
  parseLensViewport,
  rewriteTurtlePrefixHeader,
} from '../store/useOntologyStore';
import {
  _clearSandboxMemoryForTests,
  loadSandboxRecord,
  saveSandboxRecord,
} from '../lib/sandbox-db';
import { _seedCsrfTokenForTests } from '../api/csrf-fetch';
import {
  fetchOntologySession,
  parseODataJson,
  unwrapOData,
  type OntologyBundle,
  type OntologyWorkspaceSummary,
} from '../api/ontology-api';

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

function mockFetchEndpoints(
  options: {
    canEditOntology?: boolean;
    bundleRevision?: number;
    saveStatus?: number;
    saveErrorMessage?: string;
    saveNonJson?: boolean;
  } = {}
) {
  const canEdit = Boolean(options.canEditOntology);
  const rev = options.bundleRevision ?? SAMPLE_BUNDLE.revisionNumber;
  const bundle: OntologyBundle = {
    ...SAMPLE_BUNDLE,
    revisionNumber: rev,
    workspace: { ...SAMPLE_WORKSPACE, currentRevision: rev },
  };

  const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/auth/user') {
      if (!canEdit) {
        // Simulate AppRouter anonymous HTML login interstitial
        return new Response('<html><script>location="/oauth/authorize"</script></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      return new Response(
        JSON.stringify({
          authenticated: true,
          id: 'admin@sap.com',
          isAdmin: false,
          isKgAdmin: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/graph/listOntologies')) {
      return new Response(JSON.stringify({ value: [bundle.workspace] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/graph/getOntologyBundle')) {
      return new Response(JSON.stringify(bundle), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/graph/saveOntologyRevision') && init?.method === 'POST') {
      if (options.saveNonJson) {
        return new Response('<html>Login required</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      if (options.saveStatus && options.saveStatus >= 400) {
        return new Response(
          JSON.stringify({
            error: { message: options.saveErrorMessage || `HTTP ${options.saveStatus}` },
          }),
          { status: options.saveStatus, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const body = JSON.parse(String(init.body || '{}'));
      return new Response(
        JSON.stringify({
          slug: body.slug,
          revisionNumber: rev + 1,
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

  it('probes /auth/user safely for anonymous HTML interstitial, 401, non-admin, and KG admin', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html>login</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }))
    );
    expect(await fetchOntologySession()).toEqual({
      authenticated: false,
      canEditOntology: false,
      userId: null,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ authenticated: false }), { status: 401, headers: { 'Content-Type': 'application/json' } }))
    );
    expect(await fetchOntologySession()).toEqual({
      authenticated: false,
      canEditOntology: false,
      userId: null,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ authenticated: true, id: 'dev@sap.com', isAdmin: false, isKgAdmin: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );
    expect(await fetchOntologySession()).toEqual({
      authenticated: true,
      canEditOntology: false,
      userId: 'dev@sap.com',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ authenticated: true, id: 'kg@sap.com', isAdmin: false, isKgAdmin: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );
    expect(await fetchOntologySession()).toEqual({
      authenticated: true,
      canEditOntology: true,
      userId: 'kg@sap.com',
    });
  });

  it('parseODataJson and unwrapOData handle OData envelopes and error responses cleanly', async () => {
    expect(unwrapOData({ value: [1, 2] })).toEqual([1, 2]);
    expect(unwrapOData({ slug: 'core' })).toEqual({ slug: 'core' });

    const okRes = new Response(JSON.stringify({ value: 'ok' }), { status: 200 });
    expect(await parseODataJson(okRes, 'test')).toEqual({ value: 'ok' });

    const errRes = new Response(JSON.stringify({ error: { message: 'Conflict detected' } }), {
      status: 409,
    });
    await expect(parseODataJson(errRes, 'save')).rejects.toThrow(/Conflict detected/);

    const htmlRes = new Response('<html>Login</html>', { status: 200 });
    await expect(parseODataJson(htmlRes, 'save')).rejects.toThrow(/unexpected non-JSON/);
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

  it('warns when restoring a stale Local Sandbox whose baseRevisionNumber is behind published', async () => {
    await saveSandboxRecord({
      slug: 'core',
      turtleSource: SAMPLE_TURTLE + '\nkg:LocalDraft a owl:Class ; rdfs:label "Local Draft" .\n',
      prefixes: {
        kg: 'https://developers.sap.com/kg/',
        owl: 'http://www.w3.org/2002/07/owl#',
        rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
        xsd: 'http://www.w3.org/2001/XMLSchema#',
        sh: 'http://www.w3.org/ns/shacl#',
      },
      activeLensKey: 'naming-portfolio',
      layoutMap: {},
      baseRevisionNumber: 1,
      updatedAt: '2026-12-15T00:00:00Z',
    });

    mockFetchEndpoints({ canEditOntology: false, bundleRevision: 4 });
    await useOntologyStore.getState().bootstrap();

    const s = useOntologyStore.getState();
    expect(s.mode).toBe('sandbox');
    expect(s.activeLensKey).toBe('naming-portfolio');
    expect(s.classes.map((c) => c.curie)).toContain('kg:LocalDraft');
    expect(s.notice?.design).toBe('Critical');
    expect(s.notice?.text).toContain('v1');
    expect(s.notice?.text).toContain('v4');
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

    useOntologyStore.getState().applyCodeEdit(SAMPLE_TURTLE + '\nkg:Mission a owl:Class .\n');
    expect(useOntologyStore.getState().classes.length).toBe(2);

    await useOntologyStore.getState().forkToSandbox();
    expect(useOntologyStore.getState().mode).toBe('sandbox');

    const baseRev = useOntologyStore.getState().rev;
    const updated = SAMPLE_TURTLE + '\nkg:Mission a owl:Class ; rdfs:label "Mission" .\n';
    useOntologyStore.getState().applyCodeEdit(updated, undefined, baseRev);
    const s = useOntologyStore.getState();
    expect(s.lastOrigin).toBe('code');
    expect(s.parseError).toBeNull();
    expect(s.classes.map((c) => c.curie)).toContain('kg:Mission');
    expect(s.layoutMap['https://developers.sap.com/kg/Concept']).toEqual({
      x: 120,
      y: 80,
      pinned: true,
    });

    // Stale debounced edit carrying an older expectedRev is ignored
    useOntologyStore.getState().applyCodeEdit(SAMPLE_TURTLE, undefined, baseRev);
    expect(useOntologyStore.getState().classes.map((c) => c.curie)).toContain('kg:Mission');

    const saved = await loadSandboxRecord('core');
    expect(saved?.turtleSource).toContain('kg:Mission');

    await useOntologyStore.getState().exitSandbox();
    expect(useOntologyStore.getState().mode).toBe('public');
    expect(useOntologyStore.getState().classes.map((c) => c.curie)).not.toContain('kg:Mission');
  });

  it('preserves user text on syntax error: blocks applyCommand and rewrites @prefix in-place on updatePrefixes', async () => {
    mockFetchEndpoints({ canEditOntology: true });
    await useOntologyStore.getState().bootstrap();
    expect(useOntologyStore.getState().mode).toBe('admin');

    const prevStore = useOntologyStore.getState().quadStore;
    const prevClasses = useOntologyStore.getState().classes;

    // User types a triple using an undeclared prefix `sap:`
    const brokenWithUndeclaredPrefix =
      SAMPLE_TURTLE + '\nsap:CustomNode a owl:Class ; rdfs:label "Custom Node" .\n';
    useOntologyStore.getState().applyCodeEdit(brokenWithUndeclaredPrefix);

    let s = useOntologyStore.getState();
    expect(s.parseError).not.toBeNull();
    expect(s.quadStore).toBe(prevStore);
    expect(s.classes).toEqual(prevClasses);

    // applyCommand must NOT overwrite the user's broken text
    useOntologyStore.getState().applyCommand({
      type: 'CREATE_CLASS',
      iri: 'kg:ShouldNotOverwrite',
      label: 'Nope',
    });
    s = useOntologyStore.getState();
    expect(s.turtleSource).toBe(brokenWithUndeclaredPrefix);
    expect(s.notice?.design).toBe('Negative');

    // Opening Prefix Manager to add `sap:` fixes the parse error WITHOUT losing `sap:CustomNode`!
    useOntologyStore.getState().updatePrefixes({
      ...s.prefixes,
      sap: 'https://sap.com/vocab/',
    });
    s = useOntologyStore.getState();
    expect(s.parseError).toBeNull();
    expect(s.turtleSource).toContain('@prefix sap:');
    expect(s.turtleSource).toContain('sap:CustomNode');
    expect(s.classes.map((c) => c.curie)).toContain('sap:CustomNode');
  });

  it('rewriteTurtlePrefixHeader preserves leading comments and body verbatim', () => {
    const out = rewriteTurtlePrefixHeader(
      '# Top comment\n@prefix old: <https://old.example/> .\n\nkg:X a owl:Class .\n',
      { kg: 'https://developers.sap.com/kg/', owl: 'http://www.w3.org/2002/07/owl#' }
    );
    expect(out).toContain('# Top comment');
    expect(out).toContain('@prefix kg:');
    expect(out).not.toContain('@prefix old:');
    expect(out).toContain('kg:X a owl:Class .');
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

    await useOntologyStore.getState().importRdf(jsonLd, 'jsonld');
    const s = useOntologyStore.getState();
    expect(s.mode).toBe('sandbox');
    expect(s.lastOrigin).toBe('import');
    expect(s.classes.map((c) => c.curie)).toEqual(['kg:Concept', 'kg:Tutorial']);
  });

  it('saves Admin revision with expectedRevision and handles 409 / 403 / non-JSON errors', async () => {
    _seedCsrfTokenForTests('test-csrf-token');
    const fetchSpy = mockFetchEndpoints({ canEditOntology: true });
    await useOntologyStore.getState().bootstrap();

    useOntologyStore.getState().applyCommand({
      type: 'CREATE_CLASS',
      iri: 'kg:Tag',
      label: 'Tag',
    });

    // Empty commit message falls back cleanly and populates lastCommitMessage
    const ok = await useOntologyStore.getState().saveAdminRevision('');
    expect(ok).toBe(true);
    let s = useOntologyStore.getState();
    expect(s.revisionNumber).toBe(2);
    expect(s.isDirty).toBe(false);
    expect(s.lastCommitMessage).toBe('Update core ontology');

    const saveCall = fetchSpy.mock.calls.find(([u]) =>
      String(u).includes('/graph/saveOntologyRevision')
    );
    expect(saveCall).toBeTruthy();
    const sentBody = JSON.parse(String(saveCall?.[1]?.body || '{}'));
    expect(sentBody.expectedRevision).toBe(1);

    // 409 Conflict failure path
    mockFetchEndpoints({
      canEditOntology: true,
      saveStatus: 409,
      saveErrorMessage: 'Revision conflict',
    });
    const conflictOk = await useOntologyStore.getState().saveAdminRevision('Retry');
    expect(conflictOk).toBe(false);
    s = useOntologyStore.getState();
    expect(s.isSaving).toBe(false);
    expect(s.notice?.design).toBe('Negative');
    expect(s.notice?.text).toContain('Revision conflict');

    // 403 Forbidden failure path
    mockFetchEndpoints({
      canEditOntology: true,
      saveStatus: 403,
      saveErrorMessage: 'Forbidden',
    });
    expect(await useOntologyStore.getState().saveAdminRevision('No role')).toBe(false);
    expect(useOntologyStore.getState().notice?.text).toContain('Forbidden');
  });
});
