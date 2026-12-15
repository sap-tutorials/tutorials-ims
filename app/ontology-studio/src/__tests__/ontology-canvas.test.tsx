import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';
import {
  parseTurtleToModel,
  extractClasses,
  extractObjectProperties,
  extractDatatypeProperties,
  computeModelStats,
} from '@tutorials/ontology/rdf-model.js';
import { validateOntology } from '@tutorials/ontology/validator.js';

const { mockSetCenter, mockFitView, capturedProps } = vi.hoisted(() => ({
  mockSetCenter: vi.fn(),
  mockFitView: vi.fn(),
  capturedProps: { current: null as Record<string, unknown> | null },
}));

vi.mock('@xyflow/react', async () => {
  const actual = await vi.importActual<typeof import('@xyflow/react')>('@xyflow/react');
  return {
    ...actual,
    ReactFlowProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    useReactFlow: () => ({
      fitView: mockFitView,
      setCenter: mockSetCenter,
      getNode: (id: string) => {
        const nodes = (capturedProps.current?.nodes as Array<{ id: string }>) || [];
        return nodes.find((n) => n.id === id);
      },
      getViewport: () => ({ x: 0, y: 0, zoom: 1 }),
      screenToFlowPosition: (p: { x: number; y: number }) => p,
    }),
    ReactFlow: (props: Record<string, unknown>) => {
      capturedProps.current = props;
      return <div data-testid="mock-react-flow">{props.children as React.ReactNode}</div>;
    },
    Background: () => null,
    Controls: () => null,
    MiniMap: () => null,
    Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  };
});

import OntologyCanvas from '../components/OntologyCanvas';
import { useOntologyStore } from '../store/useOntologyStore';

const KG = 'https://developers.sap.com/kg/';

const CANVAS_TURTLE = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

kg:LearningResource a owl:Class ; rdfs:label "Learning Resource" .
kg:Tutorial a owl:Class ; rdfs:subClassOf kg:LearningResource ; rdfs:label "Tutorial" .
kg:Concept a owl:Class ; rdfs:label "Concept" .
kg:TechEdSession a owl:Class ; rdfs:subClassOf kg:LearningResource ; rdfs:label "TechEd Session" .
`;

function seedCanvasStore() {
  const parsed = parseTurtleToModel(CANVAS_TURTLE);
  useOntologyStore.setState({
    quadStore: parsed.store,
    turtleSource: CANVAS_TURTLE,
    prefixes: parsed.prefixes,
    headerComments: parsed.headerComments,
    mode: 'sandbox',
    rev: 1,
    lastOrigin: 'load',
    activeSlug: 'core',
    activeLensKey: 'core-learning',
    classes: extractClasses(parsed.store, parsed.prefixes),
    objectProperties: extractObjectProperties(parsed.store, parsed.prefixes),
    datatypeProperties: extractDatatypeProperties(parsed.store, parsed.prefixes),
    stats: computeModelStats(parsed.store),
    diagnostics: validateOntology({
      store: parsed.store,
      prefixes: parsed.prefixes,
      turtleSource: CANVAS_TURTLE,
    }),
    layoutMap: {
      [`${KG}LearningResource`]: { x: 200, y: 80, pinned: true },
      [`${KG}Tutorial`]: { x: 200, y: 270, pinned: false },
      // Concept intentionally omitted to exercise partial-layout placement!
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
          visibleIris: [`${KG}LearningResource`, `${KG}Tutorial`, `${KG}Concept`],
        }),
      },
    ],
  });
}

describe('OntologyCanvas Behavior — zoomOnDoubleClick, Multi-Node Drag, Partial Layout & Focus (#3473 PR 3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capturedProps.current = null;
    useOntologyStore.getState().resetForTests();
    seedCanvasStore();
  });

  it('disables zoomOnDoubleClick, places partial unpositioned nodes without disturbing existing ones, and pins all nodes on multi-node drag', async () => {
    render(<OntologyCanvas />);

    // 1. zoomOnDoubleClick must be false so double-click creates class cleanly without zooming
    expect(capturedProps.current?.zoomOnDoubleClick).toBe(false);

    // 2. Partial layout places missing kg:Concept without disturbing existing LearningResource / Tutorial
    await waitFor(() => {
      expect(useOntologyStore.getState().layoutMap[`${KG}Concept`]?.x).toBeTypeOf('number');
    });
    expect(useOntologyStore.getState().layoutMap[`${KG}LearningResource`]).toEqual({
      x: 200,
      y: 80,
      pinned: true,
    });
    expect(useOntologyStore.getState().layoutMap[`${KG}Tutorial`]).toEqual({
      x: 200,
      y: 270,
      pinned: false,
    });

    // 3. Multi-node drag-stop persists & pins ALL moved nodes without incrementing rev
    const prevRev = useOntologyStore.getState().rev;
    const onNodeDragStop = capturedProps.current?.onNodeDragStop as (
      e: unknown,
      node: { id: string; position: { x: number; y: number } },
      nodes: Array<{ id: string; position: { x: number; y: number } }>
    ) => void;
    const n1 = { id: `${KG}LearningResource`, position: { x: 310.4, y: 120.7 } };
    const n2 = { id: `${KG}Tutorial`, position: { x: 310.2, y: 310.8 } };

    act(() => {
      onNodeDragStop({}, n1, [n1, n2]);
    });

    const state = useOntologyStore.getState();
    expect(state.rev).toBe(prevRev);
    expect(state.layoutMap[`${KG}LearningResource`]).toEqual({ x: 310, y: 121, pinned: true });
    expect(state.layoutMap[`${KG}Tutorial`]).toEqual({ x: 310, y: 311, pinned: true });

    // 4. Deterministic focus-after-reveal focuses a previously hidden lens class once rendered
    act(() => {
      useOntologyStore.getState().requestFocusIri(`${KG}TechEdSession`);
    });

    await waitFor(() => {
      expect(mockSetCenter).toHaveBeenCalled();
    });
  });
});
