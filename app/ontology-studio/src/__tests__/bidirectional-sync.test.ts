import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  parseTurtleToModel,
  extractClasses,
  extractObjectProperties,
  extractDatatypeProperties,
  computeModelStats,
} from '@tutorials/ontology/rdf-model.js';
import { validateOntology } from '@tutorials/ontology/validator.js';
import {
  useOntologyStore,
  serializeSafeViewportJson,
} from '../store/useOntologyStore';
import { computeVisibleClassIris } from '../lib/graph-projection';
import {
  loadSandboxRecord,
  _clearSandboxMemoryForTests,
} from '../lib/sandbox-db';

const KG = 'https://developers.sap.com/kg/';

const COMMENTED_TURTLE = `# Canonical developers.sap.com Knowledge Graph Ontology
# Preserved across every UI semantic mutation (#3473 §7.2)

@prefix kg:   <https://developers.sap.com/kg/> .
@prefix owl:  <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix sh:   <http://www.w3.org/ns/shacl#> .
@prefix xsd:  <http://www.w3.org/2001/XMLSchema#> .

kg:LearningResource
  a owl:Class, sh:NodeShape ;
  kg:isAbstract true ;
  rdfs:label "Learning Resource" .

kg:Tutorial
  a owl:Class, sh:NodeShape ;
  rdfs:subClassOf kg:LearningResource ;
  rdfs:label "Tutorial" .

kg:Concept
  a owl:Class, sh:NodeShape ;
  rdfs:label "Concept" .
`;

function hydrateTestStore(mode: 'public' | 'sandbox' | 'admin' = 'sandbox') {
  const parsed = parseTurtleToModel(COMMENTED_TURTLE);
  useOntologyStore.setState({
    quadStore: parsed.store,
    turtleSource: COMMENTED_TURTLE,
    prefixes: parsed.prefixes,
    headerComments: parsed.headerComments,
    mode,
    rev: 10,
    lastOrigin: 'load',
    activeSlug: 'core',
    activeLensKey: 'core-learning',
    revisionNumber: 5,
    session: {
      authenticated: mode === 'admin',
      canEditOntology: mode === 'admin',
      userId: mode === 'admin' ? 'admin-user' : null,
    },
    layoutMap: {
      [`${KG}LearningResource`]: { x: 250, y: 40, pinned: true },
      [`${KG}Tutorial`]: { x: 120, y: 260, pinned: true, collapsed: false },
      [`${KG}Concept`]: { x: 520, y: 260, pinned: false, showInherited: true },
    },
    classes: extractClasses(parsed.store, parsed.prefixes),
    objectProperties: extractObjectProperties(parsed.store, parsed.prefixes),
    datatypeProperties: extractDatatypeProperties(parsed.store, parsed.prefixes),
    stats: computeModelStats(parsed.store),
    diagnostics: validateOntology({
      store: parsed.store,
      prefixes: parsed.prefixes,
      turtleSource: COMMENTED_TURTLE,
    }),
    diagrams: [
      {
        ID: 'd-core',
        lensKey: 'core-learning',
        name: 'Core Learning',
        description: 'Tutorials & Concepts',
        sortOrder: 20,
        isDefault: false,
        layoutAlgorithm: 'elk-layered',
        positionsJson: '{}',
        viewportJson: JSON.stringify({
          visibleIris: [`${KG}LearningResource`, `${KG}Tutorial`, `${KG}Concept`],
        }),
      },
      {
        ID: 'd-naming',
        lensKey: 'naming-portfolio',
        name: 'Naming & Portfolio',
        description: 'Naming Center',
        sortOrder: 50,
        isDefault: false,
        layoutAlgorithm: 'elk-layered',
        positionsJson: JSON.stringify({
          [`${KG}Concept`]: { x: 900, y: 120, pinned: false },
        }),
        viewportJson: JSON.stringify({
          visibleIris: [`${KG}Concept`],
        }),
      },
    ],
  });
}

describe('Bi-Directional Sync & Coordinate Stability Invariants (#3473 §7.2)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    _clearSandboxMemoryForTests();
    useOntologyStore.getState().resetForTests();
    hydrateTestStore('sandbox');
  });

  it('dragging/pinning nodes updates layoutMap ONLY and NEVER mutates quadStore, rev, or turtleSource (zero Monaco loop)', () => {
    const before = useOntologyStore.getState();
    const prevStore = before.quadStore;
    const prevTurtle = before.turtleSource;
    const prevRev = before.rev;

    before.updateLayoutEntry(`${KG}Tutorial`, { x: 333, y: 444, pinned: true });
    before.batchUpdateLayout({
      [`${KG}Concept`]: { x: 777, y: 222, pinned: false },
    });
    before.toggleNodePin(`${KG}Concept`);
    before.toggleNodeCollapsed(`${KG}Tutorial`);
    before.toggleNodeShowInherited(`${KG}Tutorial`);

    const after = useOntologyStore.getState();
    expect(after.quadStore).toBe(prevStore);
    expect(after.turtleSource).toBe(prevTurtle);
    expect(after.rev).toBe(prevRev);
    expect(after.layoutDirty).toBe(true);
    expect(after.layoutMap[`${KG}Tutorial`]).toEqual({
      x: 333,
      y: 444,
      pinned: true,
      collapsed: true,
      showInherited: true,
    });
    expect(after.layoutMap[`${KG}Concept`].pinned).toBe(true);
  });

  it('preserves leading # header comments and @prefix declarations across all UI semantic commands', () => {
    const store = useOntologyStore.getState();

    // Double-click canvas class creation with pre-pinned coordinates
    store.updateLayoutEntry(`${KG}DataProduct`, { x: 640, y: 420, pinned: true });
    store.applyCommand({
      type: 'CREATE_CLASS',
      iri: 'kg:DataProduct',
      label: 'Data Product',
      superClassIri: 'kg:LearningResource',
    });

    // Handle-drag edge creations: ObjectProperty, equivalentClass, disjointWith
    store.applyCommand({
      type: 'CREATE_OBJECT_PROPERTY',
      iri: 'kg:references',
      label: 'references',
      domainIris: ['kg:Tutorial'],
      rangeIris: ['kg:DataProduct'],
    });
    store.applyCommand({
      type: 'ADD_EQUIVALENT_CLASS',
      classIri: 'kg:DataProduct',
      equivalentClassIri: 'kg:Concept',
    });
    store.applyCommand({
      type: 'ADD_DISJOINT_CLASS',
      classIri: 'kg:Tutorial',
      disjointClassIri: 'kg:Concept',
    });

    const state = useOntologyStore.getState();
    expect(state.lastOrigin).toBe('ui');
    expect(state.turtleSource).toContain('# Canonical developers.sap.com Knowledge Graph Ontology');
    expect(state.turtleSource).toContain('# Preserved across every UI semantic mutation (#3473 §7.2)');
    expect(state.turtleSource).toContain('@prefix kg:');
    expect(state.turtleSource).toContain('@prefix owl:');
    expect(state.turtleSource).toContain('kg:DataProduct');
    expect(state.turtleSource).toContain('kg:references');
    expect(state.turtleSource).toContain('owl:equivalentClass');
    expect(state.turtleSource).toContain('owl:disjointWith');

    // Pre-pinned coordinates from double-click were NOT disturbed!
    expect(state.layoutMap[`${KG}DataProduct`]).toEqual({ x: 640, y: 420, pinned: true });
    // Newly created class auto-revealed in filtered lens
    expect(state.expandedIris).toContain(`${KG}DataProduct`);
  });

  it('preserves ALL existing layoutMap coordinates and places ONLY newly added classes near neighbors on code edit', () => {
    const updatedTurtle =
      COMMENTED_TURTLE +
      `
kg:Mission
  a owl:Class, sh:NodeShape ;
  rdfs:subClassOf kg:LearningResource ;
  rdfs:label "Mission" .
`;

    useOntologyStore.getState().applyCodeEdit(updatedTurtle);
    const state = useOntologyStore.getState();

    expect(state.lastOrigin).toBe('code');
    expect(state.parseError).toBeNull();
    // Existing nodes completely untouched
    expect(state.layoutMap[`${KG}LearningResource`]).toEqual({ x: 250, y: 40, pinned: true });
    expect(state.layoutMap[`${KG}Tutorial`]).toEqual({
      x: 120,
      y: 260,
      pinned: true,
      collapsed: false,
    });
    expect(state.layoutMap[`${KG}Concept`]).toEqual({
      x: 520,
      y: 260,
      pinned: false,
      showInherited: true,
    });
    // Newly added class placed near its superclass kg:LearningResource (x=250, y=40+190=230)
    expect(state.layoutMap[`${KG}Mission`]).toEqual({ x: 250, y: 230, pinned: false });
    // Auto-revealed in filtered lens so user sees it immediately
    expect(state.expandedIris).toContain(`${KG}Mission`);
  });

  it('freezes quadStore, projected classes, and layoutMap on Turtle syntax error', () => {
    const before = useOntologyStore.getState();
    const prevLayout = { ...before.layoutMap };
    const prevClassCount = before.classes.length;

    before.applyCodeEdit(COMMENTED_TURTLE + '\nkg:Broken a owl:Class ;;;\n');

    const after = useOntologyStore.getState();
    expect(after.parseError).not.toBeNull();
    expect(after.classes).toHaveLength(prevClassCount);
    expect(after.layoutMap).toEqual(prevLayout);
  });

  it('preserves user-pinned coordinates for unpositioned IRIs while preferring target lens saved positionsJson and resetting layoutDirty', () => {
    // Pin Concept in core-learning AND mark layoutDirty = true
    useOntologyStore.getState().updateLayoutEntry(`${KG}Concept`, { x: 520, y: 260, pinned: true });
    expect(useOntologyStore.getState().layoutDirty).toBe(true);

    useOntologyStore.getState().selectLens('naming-portfolio');
    const state = useOntologyStore.getState();
    expect(state.activeLensKey).toBe('naming-portfolio');
    expect(state.layoutDirty).toBe(false);
    // Target lens's own saved positionsJson for Concept takes precedence over core-learning's pin!
    expect(state.layoutMap[`${KG}Concept`]).toEqual({ x: 900, y: 120, pinned: false });
    // User-pinned positions for IRIs NOT in naming-portfolio's savedPositions are retained
    expect(state.layoutMap[`${KG}LearningResource`]).toEqual({ x: 250, y: 40, pinned: true });
    expect(state.layoutMap[`${KG}Tutorial`]).toEqual({
      x: 120,
      y: 260,
      pinned: true,
      collapsed: false,
    });
  });

  it('persists layout to IndexedDB in sandbox mode and sends exact pruned payload + handles errors in admin mode', async () => {
    // Inject a stale removed class into layoutMap to verify pruning before save
    useOntologyStore.setState((s) => ({
      layoutMap: {
        ...s.layoutMap,
        [`${KG}RemovedGhost`]: { x: 1, y: 2, pinned: true },
      },
      expandedIris: [`${KG}RemovedGhost`],
    }));

    // 1. Sandbox mode: persists pruned layout + expandedIris to IndexedDB with zero server writes
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const sandboxSaved = await useOntologyStore
      .getState()
      .saveDiagramLayout({ x: 10, y: 20, zoom: 1 });
    expect(sandboxSaved).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    const record = await loadSandboxRecord('core');
    expect(record?.layoutMap[`${KG}LearningResource`]).toEqual({ x: 250, y: 40, pinned: true });
    expect(record?.layoutMap[`${KG}RemovedGhost`]).toBeUndefined();
    expect(record?.expandedIris).toEqual([]);

    // 2. Admin mode: verify exact POST /graph/saveOntologyDiagram payload (diagramId, pruned positionsJson, viewportJson with visibleIris)
    hydrateTestStore('admin');
    useOntologyStore.getState().applyCommand({
      type: 'CREATE_CLASS',
      iri: 'kg:NewCourse',
      label: 'New Course',
    });
    const capturedBodies: Array<Record<string, unknown>> = [];

    fetchSpy.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('saveOntologyDiagram')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        capturedBodies.push(body);
        return new Response(
          JSON.stringify({
            ID: 'd-core',
            lensKey: 'core-learning',
            name: 'Core Learning',
            description: 'Tutorials & Concepts',
            sortOrder: 20,
            isDefault: false,
            layoutAlgorithm: 'elk-layered',
            positionsJson: String(body.positionsJson || '{}'),
            viewportJson: String(body.viewportJson || '{}'),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('', {
        status: 200,
        headers: { 'x-csrf-token': 'test-token' },
      });
    });

    const adminSaved = await useOntologyStore
      .getState()
      .saveDiagramLayout({ x: 15, y: 25, zoom: 0.9 });
    expect(adminSaved).toBe(true);
    expect(useOntologyStore.getState().layoutDirty).toBe(false);
    expect(capturedBodies).toHaveLength(1);
    const capturedBody = capturedBodies[0];
    expect(capturedBody.diagramId).toBe('d-core');
    expect(capturedBody.lensKey).toBe('core-learning');
    const savedVp = JSON.parse(String(capturedBody.viewportJson || '{}'));
    expect(savedVp.x).toBe(15);
    expect(savedVp.y).toBe(25);
    expect(savedVp.zoom).toBe(0.9);
    expect(savedVp.visibleIris).toContain(`${KG}NewCourse`);

    // 3. Error path: server returns 500 → returns false, clears isSavingLayout, sets Negative notice
    fetchSpy.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('saveOntologyDiagram')) {
        return new Response(JSON.stringify({ error: { message: 'DB unavailable' } }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('', { status: 200, headers: { 'x-csrf-token': 'test-token' } });
    });

    const failedSave = await useOntologyStore.getState().saveDiagramLayout({ x: 0, y: 0, zoom: 1 });
    expect(failedSave).toBe(false);
    expect(useOntologyStore.getState().isSavingLayout).toBe(false);
    expect(useOntologyStore.getState().notice?.design).toBe('Negative');
    expect(useOntologyStore.getState().notice?.text).toContain('DB unavailable');
  });

  it('prunes stale layoutMap & expandedIris entries when classes are renamed or deleted via code edit or DELETE_CLASS', () => {
    const store = useOntologyStore.getState();
    store.applyCommand({ type: 'CREATE_CLASS', iri: 'kg:TempClass', label: 'Temp' });
    expect(useOntologyStore.getState().layoutMap[`${KG}TempClass`]).toBeDefined();
    expect(useOntologyStore.getState().expandedIris).toContain(`${KG}TempClass`);

    // DELETE_CLASS prunes both layoutMap and expandedIris
    useOntologyStore.getState().applyCommand({ type: 'DELETE_CLASS', iri: 'kg:TempClass' });
    expect(useOntologyStore.getState().layoutMap[`${KG}TempClass`]).toBeUndefined();
    expect(useOntologyStore.getState().expandedIris).not.toContain(`${KG}TempClass`);

    // Incremental typing rename in code edit prunes intermediate kg:Foo when renamed to kg:FooBar
    useOntologyStore.getState().applyCodeEdit(COMMENTED_TURTLE + '\nkg:Foo a owl:Class .\n');
    expect(useOntologyStore.getState().layoutMap[`${KG}Foo`]).toBeDefined();
    useOntologyStore.getState().applyCodeEdit(COMMENTED_TURTLE + '\nkg:FooBar a owl:Class .\n');
    expect(useOntologyStore.getState().layoutMap[`${KG}Foo`]).toBeUndefined();
    expect(useOntologyStore.getState().layoutMap[`${KG}FooBar`]).toBeDefined();
  });

  it('keeps the full lens unfiltered so newly created classes remain visible after lens switch or Reset Lens', () => {
    useOntologyStore.setState((s) => ({
      activeLensKey: 'full',
      diagrams: [
        {
          ID: 'd-full',
          lensKey: 'full',
          name: 'Full KG',
          description: null,
          sortOrder: 10,
          isDefault: true,
          layoutAlgorithm: 'elk-layered',
          positionsJson: '{}',
          viewportJson: JSON.stringify({
            visibleIris: [`${KG}LearningResource`, `${KG}Tutorial`, `${KG}Concept`],
          }),
        },
        ...s.diagrams,
      ],
    }));

    useOntologyStore.getState().applyCommand({
      type: 'CREATE_CLASS',
      iri: 'kg:BrandNewEntity',
      label: 'Brand New Entity',
    });

    // Switch away to naming-portfolio, then back to full, then Reset Lens
    useOntologyStore.getState().selectLens('naming-portfolio');
    useOntologyStore.getState().selectLens('full');
    useOntologyStore.getState().resetLensFilter();

    const state = useOntologyStore.getState();
    const fullDiagram = state.diagrams.find((d) => d.lensKey === 'full');
    const visible = computeVisibleClassIris(state.classes, fullDiagram, state.expandedIris);
    expect(visible.has(`${KG}BrandNewEntity`)).toBe(true);
  });

  it('supports expandNeighbors, expandSubclasses, revealIrisInView, resetLensFilter, and requestFocusIri on hidden classes & object properties', () => {
    useOntologyStore.getState().applyCommand({
      type: 'CREATE_OBJECT_PROPERTY',
      iri: 'kg:teaches',
      label: 'teaches',
      domainIris: ['kg:Tutorial'],
      rangeIris: ['kg:Concept'],
    });
    // Switch to naming-portfolio lens where only kg:Concept is visible
    useOntologyStore.getState().selectLens('naming-portfolio');

    // Expand 1-hop neighbors of kg:Concept → reveals kg:Tutorial
    const addedNeighbors = useOntologyStore.getState().expandNeighbors(`${KG}Concept`);
    expect(addedNeighbors).toBe(1);
    expect(useOntologyStore.getState().expandedIris).toContain(`${KG}Tutorial`);

    // Reset lens restores default filter
    useOntologyStore.getState().resetLensFilter();
    expect(useOntologyStore.getState().expandedIris).toEqual([]);

    // requestFocusIri on an objectProperty reveals both its domain & range endpoints
    useOntologyStore.getState().requestFocusIri(`${KG}teaches`);
    expect(useOntologyStore.getState().selectedIri).toBe(`${KG}teaches`);
    expect(useOntologyStore.getState().expandedIris).toContain(`${KG}Tutorial`);
    expect(useOntologyStore.getState().focusIriRequest?.iri).toBe(`${KG}teaches`);

    // Expand subclasses of kg:LearningResource reveals kg:Tutorial
    useOntologyStore.getState().resetLensFilter();
    const addedSubs = useOntologyStore.getState().expandSubclasses(`${KG}LearningResource`);
    expect(addedSubs).toBe(1);
    expect(useOntologyStore.getState().expandedIris).toContain(`${KG}Tutorial`);
  });

  it('never sets layoutDirty in public mode and never fabricates (0, 0) coordinates on toggle actions', () => {
    hydrateTestStore('public');
    useOntologyStore.getState().updateLayoutEntry(`${KG}Tutorial`, { x: 99, y: 88, pinned: true });
    useOntologyStore.getState().toggleNodePin(`${KG}Concept`);
    expect(useOntologyStore.getState().layoutDirty).toBe(false);

    // Unpositioned node toggled without fallbackPos must NOT fabricate x: 0, y: 0
    useOntologyStore.setState({ layoutMap: {} });
    useOntologyStore.getState().toggleNodeCollapsed(`${KG}Concept`);
    const entry = useOntologyStore.getState().layoutMap[`${KG}Concept`];
    expect(entry.collapsed).toBe(true);
    expect(entry.x).toBeUndefined();
    expect(entry.y).toBeUndefined();

    // serializeSafeViewportJson enforces the 1950-char CAP viewportJson ceiling
    const hugeIris = Array.from({ length: 80 }, (_, i) => `${KG}VeryLongClassNameNumber${i}`);
    const safeJson = serializeSafeViewportJson({ x: 0, y: 0, zoom: 1, visibleIris: hugeIris });
    expect(safeJson.length).toBeLessThanOrEqual(1950);
    expect(() => JSON.parse(safeJson)).not.toThrow();
  });
});
