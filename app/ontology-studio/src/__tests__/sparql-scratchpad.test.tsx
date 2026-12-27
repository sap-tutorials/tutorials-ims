import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import SparqlScratchpadDrawer from '../components/drawers/SparqlScratchpadDrawer';
import ConstructMiniGraph, { buildMiniGraphLayout } from '../components/drawers/ConstructMiniGraph';
import { useOntologyStore } from '../store/useOntologyStore';
import {
  SPARQL_PRESETS,
  generateClassSparqlQuery,
  generateEdgeSparqlQuery,
  classifySparqlQuery,
  detectSparqlUpdate,
  parseSparqlRows,
  formatResultsAsCsv,
  formatResultsAsJson,
} from '../lib/sparql-presets';
import { buildSparqlCompletions } from '../editor/sparql-language';
import {
  parseTurtleToModel,
  extractClasses,
  extractObjectProperties,
  extractDatatypeProperties,
} from '@tutorials/ontology/rdf-model.js';
import * as api from '../api/ontology-api';

// Mock Monaco editor & worker for happy-dom unit tests
let mockSparqlValue = '';

vi.mock('monaco-editor/esm/vs/editor/editor.worker?worker', () => ({
  default: class MockWorker {
    terminate() {}
  },
}));

vi.mock('monaco-editor/esm/vs/editor/edcore.main.js', () => ({
  KeyMod: { CtrlCmd: 2048 },
  KeyCode: { Enter: 3 },
  MarkerSeverity: { Error: 8, Warning: 4, Info: 2 },
  languages: {
    CompletionItemKind: {
      Module: 1,
      Class: 2,
      Reference: 3,
      Property: 4,
      Keyword: 5,
      Function: 6,
      Snippet: 7,
    },
    CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
    register: vi.fn(),
    setMonarchTokensProvider: vi.fn(),
    setLanguageConfiguration: vi.fn(),
    registerCompletionItemProvider: vi.fn(() => ({ dispose: vi.fn() })),
  },
  editor: {
    defineTheme: vi.fn(),
    setTheme: vi.fn(),
    create: vi.fn((_el: HTMLElement, opts: { value: string }) => {
      mockSparqlValue = opts.value;
      const model = {
        getValue: () => mockSparqlValue,
        setValue: (v: string) => {
          mockSparqlValue = v;
        },
        getLineContent: (line: number) => mockSparqlValue.split('\n')[line - 1] || '',
      };
      return {
        getModel: () => model,
        onDidChangeModelContent: () => ({ dispose: vi.fn() }),
        addCommand: vi.fn(),
        layout: vi.fn(),
        dispose: vi.fn(),
      };
    }),
  },
}));

const SAMPLE_TURTLE = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

kg:Concept a owl:Class ; rdfs:label "Concept" .
kg:Tutorial a owl:Class ; rdfs:label "Tutorial" .
kg:partOfPortfolio a owl:ObjectProperty ;
  rdfs:label "part of portfolio" ;
  rdfs:domain kg:Concept ;
  rdfs:range kg:Concept .
kg:altLabel a owl:DatatypeProperty ;
  rdfs:label "alternative label" ;
  rdfs:domain kg:Concept .
`;

function seedSparqlStore(mode: 'public' | 'sandbox' | 'admin' = 'public') {
  const parsed = parseTurtleToModel(SAMPLE_TURTLE);
  useOntologyStore.setState({
    quadStore: parsed.store,
    turtleSource: SAMPLE_TURTLE,
    prefixes: parsed.prefixes,
    activeSlug: 'core',
    mode,
    session: {
      authenticated: mode === 'admin',
      canEditOntology: mode === 'admin',
      userId: mode === 'admin' ? 'admin@sap.com' : null,
    },
    classes: extractClasses(parsed.store, parsed.prefixes),
    objectProperties: extractObjectProperties(parsed.store, parsed.prefixes),
    datatypeProperties: extractDatatypeProperties(parsed.store, parsed.prefixes),
  });
}

describe('SPARQL 1.1 Presets, Query Generators & Completions (#3473 PR 5)', () => {
  it('includes #3480 Naming Center presets (altLabel, partOfPortfolio, canonicalConcept) plus TBox, SHACL & CONSTRUCT', () => {
    const ids = SPARQL_PRESETS.map((p) => p.id);
    expect(ids).toEqual([
      'naming-synonyms',
      'portfolio-hierarchy',
      'product-concept-bridges',
      'class-hierarchy',
      'shacl-shapes',
      'construct-concept-subgraph',
    ]);
    expect(SPARQL_PRESETS[0].query).toContain('kg:altLabel');
    expect(SPARQL_PRESETS[0].query).toContain('kg:approvedAbbreviation');
    expect(SPARQL_PRESETS[0].query).toContain('kg:namingRequestId');
    expect(SPARQL_PRESETS[1].query).toContain('kg:partOfPortfolio/kg:partOfPortfolio?');
    expect(SPARQL_PRESETS[2].query).toContain('kg:canonicalConcept');
    expect(SPARQL_PRESETS[5].query).toContain('CONSTRUCT');
  });

  it('generates clean 1-click class & objectProperty SPARQL queries with PREFIX prologues', () => {
    const prefixes = {
      kg: 'https://developers.sap.com/kg/',
      rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
    };
    const clsQ = generateClassSparqlQuery('https://developers.sap.com/kg/Concept', prefixes);
    expect(clsQ).toContain('PREFIX kg: <https://developers.sap.com/kg/>');
    expect(clsQ).toContain('?instance a kg:Concept .');
    expect(clsQ).toContain('kg:altLabel');

    const edgeQ = generateEdgeSparqlQuery(
      'https://developers.sap.com/kg/partOfPortfolio',
      ['https://developers.sap.com/kg/Concept'],
      ['https://developers.sap.com/kg/Concept'],
      prefixes
    );
    expect(edgeQ).toContain('?subject kg:partOfPortfolio ?object .');
    expect(edgeQ).toContain('kg:Concept -> kg:Concept');
  });

  it('detects SPARQL UPDATE mutations accurately (no # IRI bypass and no variable/CURIE false positives)', () => {
    // Regression: `#` inside `<http://...#>` on a single line must NEVER swallow INSERT DATA
    expect(
      detectSparqlUpdate(
        'PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#> INSERT DATA { <urn:a> rdfs:label "x" }'
      )
    ).toBe(true);
    expect(
      classifySparqlQuery(
        'PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#> INSERT DATA { <urn:a> rdfs:label "x" }'
      )
    ).toBe('UPDATE');

    // Regression: `#` inside a quoted literal must NEVER swallow the statement
    expect(
      detectSparqlUpdate(
        'PREFIX kg: <https://developers.sap.com/kg/> INSERT DATA { kg:A rdfs:label "C#" }'
      )
    ).toBe(true);

    // Regression: variables (?add, ?load) and CURIE local names (kg:create, kg:copy) must NOT false-positive
    expect(
      detectSparqlUpdate('SELECT ?add ?load WHERE { ?s kg:create ?add ; kg:copy ?load }')
    ).toBe(false);
    expect(
      detectSparqlUpdate('CONSTRUCT { ?s kg:add ?o } WHERE { ?s kg:load ?o }')
    ).toBe(false);

    // Regression: "construct" inside a string literal must NOT misclassify a SELECT query
    expect(classifySparqlQuery('SELECT ?s WHERE { ?s rdfs:label "construct" }')).toBe('SELECT');

    // Standard cases
    expect(detectSparqlUpdate('SELECT ?s WHERE { ?s ?p "INSERT DATA" }')).toBe(false);
    expect(detectSparqlUpdate('# DELETE old stuff\nSELECT ?s WHERE { ?s ?p ?o }')).toBe(false);
    expect(
      detectSparqlUpdate(
        'PREFIX kg: <https://developers.sap.com/kg/>\nINSERT DATA { GRAPH <urn:g> { kg:A a kg:B } }'
      )
    ).toBe(true);
    expect(
      detectSparqlUpdate('CLEAR GRAPH <https://developers.sap.com/kg/ontology/core>')
    ).toBe(true);
  });

  it('falls back to full <IRI> in 1-click generators when local part contains slash or fragment chars', () => {
    const prefixes = { kg: 'https://developers.sap.com/kg/' };
    const clsQ = generateClassSparqlQuery('https://developers.sap.com/kg/sub/Path#Frag', prefixes);
    expect(clsQ).toContain('?instance a <https://developers.sap.com/kg/sub/Path#Frag> .');
  });

  it('parses CAP JSON-stringified rows and formats CSV & JSON cleanly', () => {
    const rows = parseSparqlRows([
      JSON.stringify(['https://developers.sap.com/kg/Concept', 'Concept, "Core"']),
    ]);
    expect(rows).toEqual([['https://developers.sap.com/kg/Concept', 'Concept, "Core"']]);
    const csv = formatResultsAsCsv(['iri', 'label'], rows);
    expect(csv).toContain('"Concept, ""Core"""');
    const json = JSON.parse(formatResultsAsJson(['iri', 'label'], rows));
    expect(json[0].iri).toBe('https://developers.sap.com/kg/Concept');
  });

  it('builds live SPARQL autocomplete items from workspace prefixes, classes & properties', () => {
    const parsed = parseTurtleToModel(SAMPLE_TURTLE);
    const items = buildSparqlCompletions(
      {
        prefixes: parsed.prefixes,
        classes: extractClasses(parsed.store, parsed.prefixes),
        objectProperties: extractObjectProperties(parsed.store, parsed.prefixes),
        datatypeProperties: extractDatatypeProperties(parsed.store, parsed.prefixes),
      },
      'kg:'
    );
    const labels = items.map((i) => i.label);
    expect(labels).toContain('kg:');
    expect(labels).toContain('kg:Concept');
    expect(labels).toContain('kg:partOfPortfolio');
    expect(labels).toContain('kg:altLabel');
  });
});

describe('ConstructMiniGraph Component (#3473 PR 5)', () => {
  it('parses CONSTRUCT Turtle triples into SVG nodes and edges and handles focus clicks', () => {
    const ttl = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
kg:Concept rdfs:label "Concept" ; kg:partOfPortfolio kg:Tutorial .
`;
    const layout = buildMiniGraphLayout(ttl, { kg: 'https://developers.sap.com/kg/' });
    expect(layout.parseError).toBeNull();
    expect(layout.shownTriples).toBe(2);
    expect(layout.nodes.length).toBeGreaterThanOrEqual(3);

    const onSelect = vi.fn();
    render(
      <ConstructMiniGraph
        turtle={ttl}
        prefixes={{ kg: 'https://developers.sap.com/kg/' }}
        focusableIris={new Set(['https://developers.sap.com/kg/Concept'])}
        onSelectIri={onSelect}
      />
    );
    expect(screen.getByTestId('construct-minigraph')).toBeTruthy();
    const conceptNode = screen.getByTestId('minigraph-node-Concept');
    fireEvent.click(conceptNode);
    expect(onSelect).toHaveBeenCalledWith('https://developers.sap.com/kg/Concept');
  });
});

describe('SparqlScratchpadDrawer Component (#3473 PR 5)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockSparqlValue = '';
    useOntologyStore.getState().resetForTests();
  });

  it('executes public SELECT query, renders clickable ontology IRIs, latency, limit, and expandable rewrittenQuery', async () => {
    seedSparqlStore('public');
    const spy = vi.spyOn(api, 'runPublicOntologySparqlApi').mockResolvedValue({
      queryType: 'SELECT',
      acceptMime: 'application/sparql-results+json',
      columns: ['class', 'label'],
      rows: [
        JSON.stringify(['https://developers.sap.com/kg/Concept', 'Concept']),
        JSON.stringify(['https://developers.sap.com/kg/Tutorial', 'Tutorial']),
      ],
      rawResponse: null,
      latencyMs: 18,
      limitApplied: 25,
      rewrittenQuery:
        'SELECT ?class ?label FROM <https://developers.sap.com/kg/ontology/core> FROM <https://developers.sap.com/kg/tutorials-v3> WHERE { ?class a owl:Class } LIMIT 25',
    });

    render(
      <SparqlScratchpadDrawer
        open={true}
        height={320}
        onResizeHeight={vi.fn()}
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByTestId('sparql-run-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('sparql-results-table')).toBeTruthy();
    });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'core' }),
      expect.any(AbortSignal)
    );
    expect(screen.getByTestId('sparql-row-count').textContent).toContain('2 rows');
    expect(screen.getByTestId('sparql-latency-pill').textContent).toContain('18 ms');
    expect(screen.getByTestId('sparql-limit-pill').textContent).toContain('LIMIT 25');

    // Toggle expandable rewritten query showing FROM <tbox> + FROM <abox>
    fireEvent.click(screen.getByTestId('sparql-toggle-rewritten-btn'));
    expect(screen.getByTestId('sparql-rewritten-query').textContent).toContain(
      'FROM <https://developers.sap.com/kg/ontology/core>'
    );

    // Clicking an ontology class IRI focuses it on the canvas
    fireEvent.click(screen.getByTestId('sparql-focus-iri-kg:Concept'));
    expect(useOntologyStore.getState().selectedIri).toBe('https://developers.sap.com/kg/Concept');
  });

  it('renders semantic boolean badge for ASK queries', async () => {
    seedSparqlStore('public');
    vi.spyOn(api, 'runPublicOntologySparqlApi').mockResolvedValue({
      queryType: 'ASK',
      acceptMime: 'application/sparql-results+json',
      columns: ['result'],
      rows: [JSON.stringify(['true'])],
      rawResponse: null,
      latencyMs: 9,
      limitApplied: null,
      rewrittenQuery: 'ASK FROM <https://developers.sap.com/kg/ontology/core> { ?s ?p ?o }',
    });

    render(
      <SparqlScratchpadDrawer
        open={true}
        height={320}
        onResizeHeight={vi.fn()}
        onClose={vi.fn()}
      />
    );
    fireEvent.click(screen.getByTestId('sparql-run-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('sparql-ask-badge').textContent).toContain('TRUE');
    });
  });

  it('renders dual Turtle + Mini-Graph view for CONSTRUCT queries', async () => {
    seedSparqlStore('public');
    vi.spyOn(api, 'runPublicOntologySparqlApi').mockResolvedValue({
      queryType: 'CONSTRUCT',
      acceptMime: 'text/turtle',
      columns: [],
      rows: [],
      rawResponse: `@prefix kg: <https://developers.sap.com/kg/> .
kg:Concept kg:partOfPortfolio kg:Tutorial .
`,
      latencyMs: 24,
      limitApplied: 40,
      rewrittenQuery: 'CONSTRUCT { ... } LIMIT 40',
    });

    render(
      <SparqlScratchpadDrawer
        open={true}
        height={320}
        onResizeHeight={vi.fn()}
        onClose={vi.fn()}
      />
    );
    fireEvent.click(screen.getByTestId('sparql-run-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('sparql-turtle-output')).toBeTruthy();
    });
    expect(screen.getByTestId('sparql-turtle-output').textContent).toContain('kg:partOfPortfolio');

    fireEvent.click(screen.getByTestId('construct-tab-minigraph'));
    expect(screen.getByTestId('construct-minigraph')).toBeTruthy();
  });

  it('requires explicit confirmation before executing Admin SPARQL UPDATE statements', async () => {
    seedSparqlStore('admin');
    const adminSpy = vi.spyOn(api, 'runAdminOntologySparqlApi').mockResolvedValue({
      queryType: 'UPDATE',
      acceptMime: 'application/sparql-results+json',
      columns: [],
      rows: [],
      rawResponse: 'ok',
      latencyMs: 42,
      limitApplied: null,
      rewrittenQuery: 'INSERT DATA { GRAPH <https://developers.sap.com/kg/ontology/core> { <urn:a> <urn:b> <urn:c> } }',
    });

    render(
      <SparqlScratchpadDrawer
        open={true}
        height={320}
        onResizeHeight={vi.fn()}
        onClose={vi.fn()}
      />
    );

    // Switch to Admin SPARQL 1.1 mode
    fireEvent.click(screen.getByTestId('sparql-mode-admin'));

    // Inject an UPDATE query via store requestSparqlQuery
    act(() => {
      useOntologyStore
        .getState()
        .requestSparqlQuery(
          'INSERT DATA { GRAPH <https://developers.sap.com/kg/ontology/core> { <urn:a> <urn:b> <urn:c> } }',
          'Update Test'
        );
    });

    // First click on Run opens confirmation gate WITHOUT calling backend
    fireEvent.click(screen.getByTestId('sparql-run-btn'));
    expect(screen.getByTestId('sparql-update-confirm')).toBeTruthy();
    expect(adminSpy).not.toHaveBeenCalled();

    // Confirming executes the Admin UPDATE and displays Refresh Workspace banner
    fireEvent.click(screen.getByTestId('sparql-confirm-update-btn'));
    await waitFor(() => {
      expect(adminSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('sparql-update-done-banner')).toBeTruthy();
    });
  });

  it('auto-enforces SPARQL JSON for Admin SELECT and renders N-Triples CONSTRUCT in ConstructMiniGraph', async () => {
    seedSparqlStore('admin');
    const adminSpy = vi
      .spyOn(api, 'runAdminOntologySparqlApi')
      .mockResolvedValueOnce({
        queryType: 'CONSTRUCT',
        acceptMime: 'application/n-triples',
        columns: [],
        rows: [],
        rawResponse:
          '<https://developers.sap.com/kg/Concept> <https://developers.sap.com/kg/partOfPortfolio> <https://developers.sap.com/kg/Tutorial> .\n',
        latencyMs: 15,
        limitApplied: null,
        rewrittenQuery: 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }',
      })
      .mockResolvedValueOnce({
        queryType: 'SELECT',
        acceptMime: 'application/sparql-results+json',
        columns: ['s'],
        rows: [JSON.stringify(['https://developers.sap.com/kg/Concept'])],
        rawResponse: null,
        latencyMs: 11,
        limitApplied: null,
        rewrittenQuery: 'SELECT ?s WHERE { ?s rdfs:label "construct" }',
      });

    render(
      <SparqlScratchpadDrawer
        open={true}
        height={320}
        onResizeHeight={vi.fn()}
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByTestId('sparql-mode-admin'));

    // 1. Run CONSTRUCT returning N-Triples -> tab says "N-Triples Output" & Mini-Graph parses N-Triples
    act(() => {
      useOntologyStore
        .getState()
        .requestSparqlQuery('CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o } LIMIT 5');
    });
    fireEvent.click(screen.getByTestId('sparql-run-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('construct-tab-turtle').textContent).toBe('N-Triples Output');
    });
    fireEvent.click(screen.getByTestId('construct-tab-minigraph'));
    expect(screen.getByTestId('construct-minigraph')).toBeTruthy();

    // 2. Switch to a SELECT query containing "construct" in a literal -> MUST send SPARQL JSON mime!
    act(() => {
      useOntologyStore
        .getState()
        .requestSparqlQuery('SELECT ?s WHERE { ?s <http://www.w3.org/2000/01/rdf-schema#label> "construct" }');
    });
    fireEvent.click(screen.getByTestId('sparql-run-btn'));

    await waitFor(() => {
      expect(adminSpy).toHaveBeenCalledTimes(2);
    });
    expect(adminSpy.mock.calls[1][0].acceptMime).toBe('application/sparql-results+json');
  });

  it('surfaces backend AST-guard or network errors cleanly', async () => {
    seedSparqlStore('public');
    vi.spyOn(api, 'runPublicOntologySparqlApi').mockRejectedValue(
      new Error('SPARQL UPDATE / mutation operations are not permitted on the public endpoint.')
    );

    render(
      <SparqlScratchpadDrawer
        open={true}
        height={320}
        onResizeHeight={vi.fn()}
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByTestId('sparql-run-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('sparql-error-box').textContent).toContain('not permitted');
    });
  });
});
