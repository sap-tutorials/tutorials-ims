import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  parseTurtleToModel,
  extractClasses,
  extractObjectProperties,
  extractDatatypeProperties,
  computeModelStats,
} from '@tutorials/ontology/rdf-model.js';
import { validateOntology } from '@tutorials/ontology/validator.js';
import { useOntologyStore } from '../store/useOntologyStore';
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

  it('preserves user-pinned coordinates when switching curated diagram lenses', () => {
    useOntologyStore.getState().selectLens('naming-portfolio');
    const state = useOntologyStore.getState();
    expect(state.activeLensKey).toBe('naming-portfolio');
    // Saved non-pinned position from naming-portfolio lens loaded for Concept
    expect(state.layoutMap[`${KG}Concept`]).toEqual({ x: 900, y: 120, pinned: false });
    // User-pinned positions from previous lens preserved!
    expect(state.layoutMap[`${KG}LearningResource`]).toEqual({ x: 250, y: 40, pinned: true });
    expect(state.layoutMap[`${KG}Tutorial`]).toEqual({
      x: 120,
      y: 260,
      pinned: true,
      collapsed: false,
    });
  });

  it('persists layout to IndexedDB in sandbox mode and to POST /graph/saveOntologyDiagram in admin mode', async () => {
    // 1. Sandbox mode: persists to IndexedDB with zero server writes
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const sandboxSaved = await useOntologyStore.getState().saveDiagramLayout({ x: 10, y: 20, zoom: 1 });
    expect(sandboxSaved).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    const record = await loadSandboxRecord('core');
    expect(record?.layoutMap[`${KG}LearningResource`]).toEqual({ x: 250, y: 40, pinned: true });

    // 2. Admin mode: calls POST /graph/saveOntologyDiagram
    hydrateTestStore('admin');
    fetchSpy.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('saveOntologyDiagram')) {
        return new Response(
          JSON.stringify({
            ID: 'd-core',
            lensKey: 'core-learning',
            name: 'Core Learning',
            description: 'Tutorials & Concepts',
            sortOrder: 20,
            isDefault: false,
            layoutAlgorithm: 'elk-layered',
            positionsJson: JSON.stringify(useOntologyStore.getState().layoutMap),
            viewportJson: JSON.stringify({ x: 15, y: 25, zoom: 0.9 }),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      // CSRF token HEAD probe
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
    expect(
      fetchSpy.mock.calls.some(([url]) => String(url).includes('/graph/saveOntologyDiagram'))
    ).toBe(true);
  });
});
