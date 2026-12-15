import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import CanvasPlaceholder from '../components/CanvasPlaceholder';
import PrefixManagerDialog from '../components/PrefixManagerDialog';
import StudioShellBar from '../components/StudioShellBar';
import TurtleEditor from '../components/TurtleEditor';
import { useOntologyStore } from '../store/useOntologyStore';
import {
  parseTurtleToModel,
  extractClasses,
  extractObjectProperties,
  extractDatatypeProperties,
  computeModelStats,
} from '@tutorials/ontology/rdf-model.js';
import { validateOntology } from '@tutorials/ontology/validator.js';

// Mock Monaco editor & worker so TurtleEditor can mount and run sync tests in happy-dom
let mockModelValue = '';
let mockChangeListener: (() => void) | null = null;
const mockSetModelMarkers = vi.fn();
const mockExecuteEdits = vi.fn();
const mockUpdateOptions = vi.fn();

vi.mock('monaco-editor/esm/vs/editor/editor.worker?worker', () => ({
  default: class MockWorker {
    terminate() {}
  },
}));

vi.mock('monaco-editor/esm/vs/editor/edcore.main.js', () => ({
  MarkerSeverity: { Error: 8, Warning: 4, Info: 2 },
  languages: {
    CompletionItemKind: { Module: 1, Class: 2, Reference: 3, Property: 4, Keyword: 5, Snippet: 6 },
    CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
    register: vi.fn(),
    setMonarchTokensProvider: vi.fn(),
    setLanguageConfiguration: vi.fn(),
    registerCompletionItemProvider: vi.fn(() => ({ dispose: vi.fn() })),
  },
  editor: {
    defineTheme: vi.fn(),
    setTheme: vi.fn(),
    setModelMarkers: (...args: unknown[]) => mockSetModelMarkers(...args),
    create: vi.fn((_el: HTMLElement, opts: { value: string }) => {
      mockModelValue = opts.value;
      const model = {
        getValue: () => mockModelValue,
        setValue: (v: string) => {
          mockModelValue = v;
        },
        getLineCount: () => mockModelValue.split('\n').length,
        getLineLength: (line: number) => (mockModelValue.split('\n')[line - 1] || '').length,
        getLineContent: (line: number) => mockModelValue.split('\n')[line - 1] || '',
      };
      return {
        getModel: () => model,
        onDidChangeModelContent: (cb: () => void) => {
          mockChangeListener = cb;
          return { dispose: vi.fn() };
        },
        executeEdits: (...args: unknown[]) => mockExecuteEdits(...args),
        updateOptions: (...args: unknown[]) => mockUpdateOptions(...args),
        revealLineInCenter: vi.fn(),
        setPosition: vi.fn(),
        focus: vi.fn(),
        layout: vi.fn(),
        dispose: vi.fn(),
      };
    }),
  },
}));

const TEST_TURTLE = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

kg:Concept
  a owl:Class, sh:NodeShape ;
  rdfs:label "Concept" ;
  sh:property [ a sh:PropertyShape ; sh:path kg:slug ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ] .

kg:Tutorial
  a owl:Class, sh:NodeShape ;
  rdfs:label "Tutorial" .

kg:teaches
  a owl:ObjectProperty ;
  rdfs:label "teaches" ;
  rdfs:domain kg:Tutorial ;
  rdfs:range kg:Concept .
`;

function seedStore(mode: 'public' | 'sandbox' | 'admin' = 'public') {
  const parsed = parseTurtleToModel(TEST_TURTLE);
  useOntologyStore.setState({
    quadStore: parsed.store,
    turtleSource: TEST_TURTLE,
    prefixes: parsed.prefixes,
    headerComments: parsed.headerComments,
    mode,
    rev: 1,
    lastOrigin: 'load',
    activeSlug: 'core',
    activeLensKey: 'full',
    revisionNumber: 3,
    classes: extractClasses(parsed.store, parsed.prefixes),
    objectProperties: extractObjectProperties(parsed.store, parsed.prefixes),
    datatypeProperties: extractDatatypeProperties(parsed.store, parsed.prefixes),
    stats: computeModelStats(parsed.store),
    diagnostics: validateOntology({
      store: parsed.store,
      prefixes: parsed.prefixes,
      turtleSource: TEST_TURTLE,
    }),
    diagrams: [
      {
        ID: 'd1',
        lensKey: 'full',
        name: 'Full Knowledge Graph',
        description: 'Complete overview',
        sortOrder: 10,
        isDefault: true,
        layoutAlgorithm: 'elk-layered',
        positionsJson: '{}',
        viewportJson: JSON.stringify({
          visibleIris: [
            'https://developers.sap.com/kg/Concept',
            'https://developers.sap.com/kg/Tutorial',
          ],
        }),
      },
      {
        ID: 'd2',
        lensKey: 'naming-portfolio',
        name: 'Naming & Portfolio (#3480)',
        description: 'SAP Naming Center terminology',
        sortOrder: 50,
        isDefault: false,
        layoutAlgorithm: 'elk-layered',
        positionsJson: '{}',
        viewportJson: JSON.stringify({
          visibleIris: ['https://developers.sap.com/kg/Concept'],
        }),
      },
    ],
  });
}

describe('Ontology Studio Horizon Components (#3473 PR 2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockChangeListener = null;
    useOntologyStore.getState().resetForTests();
    seedStore('public');
  });

  it('CanvasPlaceholder displays parsed KPIs, lenses, and filters classes by active lens', () => {
    render(<CanvasPlaceholder />);
    expect(screen.getByText('Classes in Lens (2 of 2)')).toBeTruthy();
    expect(screen.getByText('kg:Concept')).toBeTruthy();
    expect(screen.getByText('kg:Tutorial')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'naming-portfolio' }));
    expect(useOntologyStore.getState().activeLensKey).toBe('naming-portfolio');
    expect(screen.getByText('Classes in Lens (1 of 2)')).toBeTruthy();

    fireEvent.click(screen.getByText('kg:Concept'));
    expect(useOntologyStore.getState().revealLineRequest?.line).toBe(7);
  });

  it('StudioShellBar displays mode indicator and appropriate action button per mode', () => {
    const onPrefix = vi.fn();
    const onSave = vi.fn();

    const { rerender } = render(
      <StudioShellBar onOpenPrefixManager={onPrefix} onOpenSaveDialog={onSave} />
    );
    expect(screen.getByTestId('mode-indicator').textContent).toContain('Public Viewer');
    expect(screen.getByText('Fork to Sandbox')).toBeTruthy();

    seedStore('admin');
    rerender(<StudioShellBar onOpenPrefixManager={onPrefix} onOpenSaveDialog={onSave} />);
    expect(screen.getByTestId('mode-indicator').textContent).toContain('Admin Live Editor');
    expect(screen.getByText('Save Revision')).toBeTruthy();
  });

  it('PrefixManagerDialog renders declared prefixes when open', () => {
    render(<PrefixManagerDialog open={true} onClose={vi.fn()} />);
    expect(screen.getByText('Add Prefix')).toBeTruthy();
    expect(screen.getByText('Apply in Local Sandbox')).toBeTruthy();
  });

  it('TurtleEditor cancels a pending debounced code edit when a UI/workspace update arrives', async () => {
    seedStore('admin');
    render(<TurtleEditor />);

    await waitFor(() => {
      expect(mockChangeListener).not.toBeNull();
    });

    // User types into Monaco — starts 250ms debounce timer
    mockModelValue = TEST_TURTLE + '\nkg:StaleTypedClass a owl:Class .\n';
    act(() => {
      mockChangeListener?.();
    });

    // Before 250ms elapses, a UI command mutates the store (advancing rev)
    act(() => {
      useOntologyStore.getState().applyCommand({
        type: 'CREATE_CLASS',
        iri: 'kg:UiCreatedClass',
        label: 'UI Created',
      });
    });

    // Wait past the 250ms debounce window — stale typed text must NOT overwrite UI edit!
    await new Promise((r) => setTimeout(r, 320));
    const curies = useOntologyStore.getState().classes.map((c) => c.curie);
    expect(curies).toContain('kg:UiCreatedClass');
    expect(curies).not.toContain('kg:StaleTypedClass');
  });
});
