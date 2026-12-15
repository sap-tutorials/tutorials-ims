import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import {
  parseTurtleToModel,
  extractClasses,
  extractObjectProperties,
  extractDatatypeProperties,
  getInheritedProperties,
  computeModelStats,
} from '@tutorials/ontology/rdf-model.js';
import { validateOntology } from '@tutorials/ontology/validator.js';
import OntologyClassCard, { formatCardinality } from '../components/canvas/OntologyClassCard';
import SearchFocusModal from '../components/canvas/SearchFocusModal';
import CreateClassDialog from '../components/canvas/CreateClassDialog';
import CreateEdgeDialog from '../components/canvas/CreateEdgeDialog';
import { mergeProjectedNodes } from '../components/OntologyCanvas';
import { useOntologyStore } from '../store/useOntologyStore';
import {
  computeD3ForceLayout,
  computeFallbackLayeredLayout,
} from '../lib/d3-force-layout';
import { ontologyLayoutClient } from '../lib/layout-client';
import type { OntologyClassNode, OntologyClassNodeData } from '../lib/graph-projection';

const KG = 'https://developers.sap.com/kg/';

const CARD_TEST_TURTLE = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix skos: <http://www.w3.org/2004/02/skos/core#> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

kg:LearningResource
  a owl:Class, sh:NodeShape ;
  kg:isAbstract true ;
  rdfs:label "Learning Resource" ;
  sh:property [
    a sh:PropertyShape ;
    sh:path kg:slug ;
    sh:datatype xsd:string ;
    sh:minCount 1 ;
    sh:maxCount 1 ;
  ] .

kg:Tutorial
  a owl:Class, sh:NodeShape ;
  rdfs:subClassOf kg:LearningResource ;
  rdfs:label "Tutorial" ;
  sh:property [
    a sh:PropertyShape ;
    sh:path kg:timeToComplete ;
    sh:datatype xsd:integer ;
    sh:minCount 0 ;
  ] .

skos:Concept
  a owl:Class ;
  rdfs:label "SKOS Concept" .

kg:TechEdSession
  a owl:Class ;
  rdfs:subClassOf kg:LearningResource ;
  rdfs:label "TechEd Session" .

kg:covers
  a owl:ObjectProperty ;
  rdfs:label "covers" ;
  rdfs:domain kg:TechEdSession ;
  rdfs:range skos:Concept .
`;

function seedCardStore() {
  const parsed = parseTurtleToModel(CARD_TEST_TURTLE);
  const classes = extractClasses(parsed.store, parsed.prefixes, { defaultNamespace: KG });
  const objectProperties = extractObjectProperties(parsed.store, parsed.prefixes);
  const datatypeProperties = extractDatatypeProperties(parsed.store, parsed.prefixes);
  useOntologyStore.setState({
    quadStore: parsed.store,
    turtleSource: CARD_TEST_TURTLE,
    prefixes: parsed.prefixes,
    headerComments: parsed.headerComments,
    mode: 'sandbox',
    activeSlug: 'core',
    activeLensKey: 'core-learning',
    classes,
    objectProperties,
    datatypeProperties,
    stats: computeModelStats(parsed.store),
    diagnostics: validateOntology({
      store: parsed.store,
      prefixes: parsed.prefixes,
      turtleSource: CARD_TEST_TURTLE,
    }),
    layoutMap: {
      [`${KG}LearningResource`]: { x: 100, y: 50, pinned: true },
      [`${KG}Tutorial`]: { x: 100, y: 250, pinned: false },
    },
    diagrams: [
      {
        ID: 'd-core',
        lensKey: 'core-learning',
        name: 'Core Learning',
        description: null,
        sortOrder: 20,
        isDefault: true,
        layoutAlgorithm: 'elk-layered',
        positionsJson: '{}',
        viewportJson: JSON.stringify({
          visibleIris: [`${KG}LearningResource`, `${KG}Tutorial`],
        }),
      },
    ],
  });
  return { ...parsed, classes, objectProperties };
}

function makeNodeProps(data: OntologyClassNodeData, selected = false) {
  return {
    id: data.classInfo.iri,
    type: 'ontologyClass' as const,
    data,
    selected,
    dragging: false,
    draggable: true,
    selectable: true,
    deletable: false,
    isConnectable: true,
    zIndex: 1,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
  };
}

describe('OntologyClassCard, ⌘K Search-to-Focus & Layout Pinning (#3473 PR 3)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useOntologyStore.getState().resetForTests();
  });

  it('formats SHACL cardinalities accurately', () => {
    expect(formatCardinality(1, 1)).toBe('[1..1]');
    expect(formatCardinality(0, null)).toBe('[0..*]');
    expect(formatCardinality(null, 1)).toBe('[0..1]');
    expect(formatCardinality(null, null)).toBe('');
  });

  it('renders TopBraid OntologyClassCard with SHACL properties, Show Inherited rollup, badges, and toggles', () => {
    const { store, prefixes, classes } = seedCardStore();
    const tutorial = classes.find((c) => c.curie === 'kg:Tutorial')!;
    const inherited = getInheritedProperties(store, tutorial.iri, prefixes).inherited;

    const baseData: OntologyClassNodeData = {
      classInfo: tutorial,
      pinned: false,
      collapsed: false,
      showInherited: true,
      inheritedProperties: inherited,
      errorCount: 1,
      warningCount: 2,
      infoCount: 0,
      nodeDiagnostics: [
        {
          code: 'SHACL_INVALID_CARDINALITY',
          severity: 'error',
          subjectIri: tutorial.iri,
          predicateIri: null,
          message: 'minCount exceeds maxCount',
          line: 10,
          column: 1,
          quickFix: null,
        },
      ],
      hiddenNeighborCount: 0,
      hiddenSubclassCount: 0,
    };

    render(
      <ReactFlowProvider>
        <OntologyClassCard {...makeNodeProps(baseData, true)} />
      </ReactFlowProvider>
    );

    expect(screen.getByText('kg:Tutorial')).toBeTruthy();
    expect(screen.getByText('Tutorial')).toBeTruthy();
    expect(screen.getByText('SHACL')).toBeTruthy();
    // Own property row with XSD type and [0..*] cardinality
    expect(screen.getByText('kg:timeToComplete')).toBeTruthy();
    expect(screen.getByText('xsd:integer')).toBeTruthy();
    expect(screen.getByText('[0..*]')).toBeTruthy();
    // Inherited property row from kg:LearningResource
    expect(screen.getByText('kg:slug')).toBeTruthy();
    expect(screen.getByText('from kg:LearningResource')).toBeTruthy();
    expect(screen.getByText('[1..1]')).toBeTruthy();
    // Validation badges
    expect(screen.getByTestId('diag-error-kg:Tutorial').textContent).toContain('1');
    expect(screen.getByTestId('diag-warn-kg:Tutorial').textContent).toContain('2');

    // Pin button updates layoutMap in store
    fireEvent.click(screen.getByLabelText('Pin kg:Tutorial'));
    expect(useOntologyStore.getState().layoutMap[tutorial.iri]?.pinned).toBe(true);

    // Collapse button updates layoutMap in store
    fireEvent.click(screen.getByLabelText('Collapse kg:Tutorial properties'));
    expect(useOntologyStore.getState().layoutMap[tutorial.iri]?.collapsed).toBe(true);

    // Jump to Turtle triggers revealLineRequest
    fireEvent.click(screen.getByLabelText('Jump to kg:Tutorial in Turtle editor'));
    expect(useOntologyStore.getState().revealLineRequest?.line).toBeGreaterThan(1);
  });

  it('renders abstract and external visual styling classes on OntologyClassCard', () => {
    const { classes } = seedCardStore();
    const abstractCls = classes.find((c) => c.curie === 'kg:LearningResource')!;
    const externalCls = classes.find((c) => c.curie === 'skos:Concept')!;

    render(
      <ReactFlowProvider>
        <OntologyClassCard
          {...makeNodeProps({
            classInfo: abstractCls,
            pinned: false,
            collapsed: false,
            showInherited: false,
            inheritedProperties: [],
            errorCount: 0,
            warningCount: 0,
            infoCount: 0,
            nodeDiagnostics: [],
            hiddenNeighborCount: 0,
            hiddenSubclassCount: 1,
          })}
        />
        <OntologyClassCard
          {...makeNodeProps({
            classInfo: externalCls,
            pinned: false,
            collapsed: false,
            showInherited: false,
            inheritedProperties: [],
            errorCount: 0,
            warningCount: 0,
            infoCount: 0,
            nodeDiagnostics: [],
            hiddenNeighborCount: 0,
            hiddenSubclassCount: 0,
          })}
        />
      </ReactFlowProvider>
    );

    expect(screen.getByTestId('class-card-kg:LearningResource').className).toContain(
      'ont-class-card-abstract'
    );
    expect(screen.getByTestId('class-card-skos:Concept').className).toContain(
      'ont-class-card-external'
    );
    expect(screen.getByText('abstract')).toBeTruthy();
    expect(screen.getByText('external')).toBeTruthy();
  });

  it('⌘K SearchFocusModal finds classes hidden by current lens, auto-reveals them, focuses canvas, and jumps Monaco', () => {
    seedCardStore();
    const onClose = vi.fn();

    render(<SearchFocusModal open={true} onClose={onClose} />);

    const input = screen.getByLabelText('Search classes and object properties');
    fireEvent.change(input, { target: { value: 'TechEd' } });

    expect(screen.getByText('kg:TechEdSession')).toBeTruthy();
    expect(screen.getAllByText('Hidden in lens · reveal').length).toBeGreaterThanOrEqual(1);

    // Press Enter to select first match
    fireEvent.keyDown(input, { key: 'Enter' });

    const state = useOntologyStore.getState();
    expect(state.selectedIri).toBe(`${KG}TechEdSession`);
    expect(state.expandedIris).toContain(`${KG}TechEdSession`);
    expect(state.focusIriRequest?.iri).toBe(`${KG}TechEdSession`);
    expect(state.revealLineRequest?.line).toBeGreaterThan(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('collision-aware d3-force and fallback layered layouts strictly preserve pinned node coordinates', async () => {
    const nodes = [
      { id: `${KG}LearningResource`, width: 272, height: 140, x: 500, y: 100, pinned: true },
      { id: `${KG}Tutorial`, width: 272, height: 140, x: 500, y: 100, pinned: false },
      { id: `${KG}Mission`, width: 272, height: 140, x: 500, y: 100, pinned: false },
    ];
    const edges = [
      { id: 'e1', source: `${KG}Tutorial`, target: `${KG}LearningResource`, edgeKind: 'subClassOf' },
      { id: 'e2', source: `${KG}Mission`, target: `${KG}LearningResource`, edgeKind: 'subClassOf' },
    ];

    const forcePos = computeD3ForceLayout(nodes, edges);
    expect(forcePos[`${KG}LearningResource`]).toEqual({ x: 500, y: 100 });
    // Unpinned nodes pushed apart by collision force (not stacked at 500,100)
    const distTutMiss = Math.hypot(
      forcePos[`${KG}Tutorial`].x - forcePos[`${KG}Mission`].x,
      forcePos[`${KG}Tutorial`].y - forcePos[`${KG}Mission`].y
    );
    expect(distTutMiss).toBeGreaterThan(100);

    const layeredPos = computeFallbackLayeredLayout(nodes, edges);
    expect(layeredPos[`${KG}LearningResource`]).toEqual({ x: 500, y: 100 });
    // Subclasses placed on a deeper layer (higher Y) than unpinned root layer
    expect(layeredPos[`${KG}Tutorial`].y).toBeGreaterThan(40);

    // Layout client gracefully falls back when Worker is absent
    const clientPos = await ontologyLayoutClient.computeLayout({
      algorithm: 'elk-layered',
      nodes,
      edges,
    });
    expect(clientPos[`${KG}LearningResource`]).toEqual({ x: 500, y: 100 });
    expect(clientPos[`${KG}Tutorial`]).toBeDefined();
  });

  it('keeps progressive-disclosure buttons accessible on collapsed cards and preserves live position when pinning an unpositioned card', () => {
    const { classes } = seedCardStore();
    useOntologyStore.setState({ layoutMap: {} });
    const lr = classes.find((c) => c.curie === 'kg:LearningResource')!;

    render(
      <ReactFlowProvider>
        <OntologyClassCard
          {...{
            ...makeNodeProps({
              classInfo: lr,
              pinned: false,
              collapsed: true,
              showInherited: false,
              inheritedProperties: [],
              errorCount: 0,
              warningCount: 0,
              infoCount: 0,
              nodeDiagnostics: [],
              hiddenNeighborCount: 2,
              hiddenSubclassCount: 1,
            }),
            positionAbsoluteX: 315,
            positionAbsoluteY: 185,
          }}
        />
      </ReactFlowProvider>
    );

    // Progressive disclosure buttons still rendered even when collapsed
    expect(screen.getByText('+2 Neighbors')).toBeTruthy();
    expect(screen.getByText('+1 Subclasses')).toBeTruthy();
    // Property rows hidden when collapsed
    expect(screen.queryByText('kg:slug')).toBeNull();

    // Pinning an unpositioned card records its live (315, 185) coordinates instead of (0, 0)
    fireEvent.click(screen.getByLabelText('Pin kg:LearningResource'));
    expect(useOntologyStore.getState().layoutMap[lr.iri]).toEqual({
      x: 315,
      y: 185,
      pinned: true,
    });
  });

  it('mergeProjectedNodes preserves xyflow v12 measured, width, height, and dragging across projection updates', () => {
    const { classes } = seedCardStore();
    const tutorial = classes.find((c) => c.curie === 'kg:Tutorial')!;
    const prevNode: OntologyClassNode = {
      id: tutorial.iri,
      type: 'ontologyClass',
      position: { x: 100, y: 200 },
      measured: { width: 272, height: 184 },
      width: 272,
      height: 184,
      dragging: true,
      data: {
        classInfo: tutorial,
        pinned: false,
        collapsed: false,
        showInherited: false,
        inheritedProperties: [],
        errorCount: 0,
        warningCount: 0,
        infoCount: 0,
        nodeDiagnostics: [],
        hiddenNeighborCount: 0,
        hiddenSubclassCount: 0,
      },
    };
    const freshNext: OntologyClassNode = {
      ...prevNode,
      position: { x: 140, y: 260 },
      measured: undefined,
      width: undefined,
      height: undefined,
      dragging: undefined,
    };

    const merged = mergeProjectedNodes([prevNode], [freshNext]);
    expect(merged[0].position).toEqual({ x: 140, y: 260 });
    expect(merged[0].measured).toEqual({ width: 272, height: 184 });
    expect(merged[0].width).toBe(272);
    expect(merged[0].height).toBe(184);
    expect(merged[0].dragging).toBe(true);
  });

  it('CreateClassDialog creates & pins class on success, and leaves zero orphan layout entry when applyCommand no-ops', () => {
    seedCardStore();
    const onClose = vi.fn();

    // 1. Simulate syntax error blocking applyCommand → must NOT leave orphan layoutMap entry!
    useOntologyStore.setState({
      parseError: { message: 'Unexpected token', line: 5, column: 1 },
    });
    const { rerender } = render(
      <CreateClassDialog open={true} position={{ x: 420, y: 310 }} onClose={onClose} />
    );

    const curieInput = document.getElementById('create-class-curie') as HTMLElement & {
      value: string;
    };
    curieInput.value = 'kg:BlockedClass';
    fireEvent.input(curieInput);
    fireEvent.click(screen.getByText('Create Class'));

    expect(onClose).not.toHaveBeenCalled();
    expect(useOntologyStore.getState().layoutMap[`${KG}BlockedClass`]).toBeUndefined();

    // 2. Clear syntax error → creates class and pins exact (420, 310) coordinates
    useOntologyStore.setState({ parseError: null });
    rerender(<CreateClassDialog open={true} position={{ x: 420, y: 310 }} onClose={onClose} />);
    curieInput.value = 'kg:CreatedClass';
    fireEvent.input(curieInput);
    fireEvent.click(screen.getByText('Create Class'));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(useOntologyStore.getState().classes.some((c) => c.curie === 'kg:CreatedClass')).toBe(
      true
    );
    expect(useOntologyStore.getState().layoutMap[`${KG}CreatedClass`]).toEqual({
      x: 420,
      y: 310,
      pinned: true,
    });
  });

  it('CreateEdgeDialog displays owl:unionOf warning when extending an existing property and dispatches semantic edge commands', () => {
    seedCardStore();
    const onClose = vi.fn();

    render(
      <CreateEdgeDialog
        open={true}
        sourceIri={`${KG}Tutorial`}
        targetIri={`${KG}TechEdSession`}
        onClose={onClose}
      />
    );

    // Switch relation selector to existingObjectProperty (kg:covers already has domain+range!)
    const relSelect = document.getElementById('edge-relation-kind')!;
    const existingOpt = relSelect.querySelector('[data-rel="existingObjectProperty"]') as HTMLElement;
    fireEvent(
      relSelect,
      new CustomEvent('change', { detail: { selectedOption: existingOpt } })
    );

    expect(screen.getByTestId('extend-prop-union-warning').textContent).toContain('owl:unionOf');

    // Switch to disjointWith and submit
    const djOpt = relSelect.querySelector('[data-rel="disjointWith"]') as HTMLElement;
    fireEvent(relSelect, new CustomEvent('change', { detail: { selectedOption: djOpt } }));
    fireEvent.click(screen.getByText('Add Relation'));

    expect(onClose).toHaveBeenCalledTimes(1);
    const tut = useOntologyStore.getState().classes.find((c) => c.curie === 'kg:Tutorial');
    expect(tut?.disjointClasses).toContain(`${KG}TechEdSession`);
  });
});
