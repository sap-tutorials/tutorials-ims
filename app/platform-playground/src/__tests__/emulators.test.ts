import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type NotebookCell,
  type NotebookCellResult,
  parseIpynb,
  pyScriptToNotebookCells,
  serializeIpynb,
} from '../lib/ipynb';
import { TerminalEmulator } from '../components/TerminalEmulator';
import { NotebookEmulator } from '../components/NotebookEmulator';
import { Ui5LivePreview } from '../components/Ui5LivePreview';

// Tell React 19 that tests run inside act() environment
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let mountedRoot: Root | null = null;
let mountedContainer: HTMLDivElement | null = null;

function mountElement(element: React.ReactElement): HTMLDivElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  mountedRoot = root;
  mountedContainer = container;
  return container;
}

function setNativeInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

afterEach(() => {
  if (mountedRoot) {
    act(() => {
      mountedRoot!.unmount();
    });
    mountedRoot = null;
  }
  if (mountedContainer) {
    mountedContainer.remove();
    mountedContainer = null;
  }
});

describe('ipynb.ts — Jupyter nbformat v4.5 parser, serializer, and # %% splitter', () => {
  it('round-trips code & markdown cells and preserves nbformat 4.5 outputs and execution_count', () => {
    const cells: NotebookCell[] = [
      { id: 'intro', kind: 'markdown', source: '# SAP HANA Cloud Vector Search\nRun cells below.' },
      { id: 'query', kind: 'code', source: 'x = 21 * 2\nprint("answer:", x)\nx' },
      { id: 'err', kind: 'code', source: '1 / 0' },
    ];

    const results: Record<string, NotebookCellResult> = {
      query: {
        id: 'query',
        kind: 'code',
        executionCount: 1,
        ok: true,
        stdout: ['answer: 42'],
        resultText: '42',
        tables: [
          {
            title: 'Top Vectors',
            columns: ['DOC_ID', 'SCORE'],
            rows: [
              ['DOC-1', 0.94],
              ['DOC-2', 0.88],
            ],
            totalRows: 2,
          },
        ],
        charts: [
          {
            title: 'Similarity Scores',
            kind: 'bar',
            series: [
              { label: 'DOC-1', value: 0.94 },
              { label: 'DOC-2', value: 0.88 },
            ],
          },
        ],
        fuelUsed: 1250,
      },
      err: {
        id: 'err',
        kind: 'code',
        executionCount: 2,
        ok: false,
        stdout: [],
        error: 'Traceback (most recent call last):\nZeroDivisionError: division by zero',
        fuelUsed: 320,
      },
    };

    const json = serializeIpynb(cells, results);
    const parsedDoc = JSON.parse(json) as {
      nbformat: number;
      nbformat_minor: number;
      cells: Array<{ cell_type: string; execution_count?: number | null; outputs?: unknown[] }>;
    };

    expect(parsedDoc.nbformat).toBe(4);
    expect(parsedDoc.nbformat_minor).toBe(5);
    expect(parsedDoc.cells).toHaveLength(3);
    expect(parsedDoc.cells[0].cell_type).toBe('markdown');
    expect(parsedDoc.cells[1].execution_count).toBe(1);
    expect(parsedDoc.cells[1].outputs?.length).toBeGreaterThanOrEqual(4);
    expect(parsedDoc.cells[2].execution_count).toBe(2);
    expect(parsedDoc.cells[2].outputs?.length).toBe(1);

    const roundTripped = parseIpynb(json);
    expect(roundTripped).toEqual(cells);
  });

  it('parses .ipynb cells with string or string[] source and rejects invalid JSON', () => {
    const raw = JSON.stringify({
      nbformat: 4,
      nbformat_minor: 4,
      cells: [
        { cell_type: 'markdown', source: '## Title' },
        { cell_type: 'code', source: ['a = 1\n', 'b = 2'] },
      ],
    });
    const parsed = parseIpynb(raw);
    expect(parsed).toEqual([
      { id: 'cell-1', kind: 'markdown', source: '## Title' },
      { id: 'cell-2', kind: 'code', source: 'a = 1\nb = 2' },
    ]);

    expect(() => parseIpynb('{bad json')).toThrow(/Invalid \.ipynb JSON/);
    expect(() => parseIpynb('{}')).toThrow(/cells/);
  });

  it('splits # %% Python scripts into code and markdown cells, or keeps single cell when unmarked', () => {
    const plain = 'print("hello")\nprint("world")';
    expect(pyScriptToNotebookCells(plain)).toEqual([
      { id: 'cell-1', kind: 'code', source: plain },
    ]);

    const multi = [
      '# %% [markdown]',
      '# # RAG Pipeline',
      '# Uses SAP HANA Cloud Vector Engine.',
      '',
      '# %% Load Embeddings',
      'vectors = [0.1, 0.2, 0.3]',
      'print(len(vectors))',
      '',
      '# %%',
      'sum(vectors)',
    ].join('\n');

    const cells = pyScriptToNotebookCells(multi);
    expect(cells).toHaveLength(3);
    expect(cells[0]).toEqual({
      id: 'cell-1',
      kind: 'markdown',
      source: '# RAG Pipeline\nUses SAP HANA Cloud Vector Engine.',
    });
    expect(cells[1]).toEqual({
      id: 'cell-2',
      kind: 'code',
      source: '# Load Embeddings\nvectors = [0.1, 0.2, 0.3]\nprint(len(vectors))',
    });
    expect(cells[2]).toEqual({
      id: 'cell-3',
      kind: 'code',
      source: 'sum(vectors)',
    });
  });
});

describe('TerminalEmulator component', () => {
  it('renders transcript, executes commands, navigates history, handles Tab autocomplete and Ctrl+L', async () => {
    const onExecute = vi.fn();
    const onClear = vi.fn();
    const onComplete = vi.fn(async (prefix: string) => {
      if (prefix === 'cf') return ['cf apps', 'cf services'];
      if (prefix === 'mbt') return ['mbt build'];
      return [];
    });

    const container = mountElement(
      React.createElement(TerminalEmulator, {
        mode: 'platform',
        history: ['cf apps', 'mbt build'],
        transcript: [
          {
            command: 'cf apps',
            lines: [
              { text: 'bookshop-srv   started   1/1', ansiKind: 'success' },
              { text: '{"status": "STARTED", "instances": 1}', ansiKind: 'json' },
            ],
          },
        ],
        onExecute,
        onComplete,
        onClear,
      })
    );

    expect(container.textContent).toContain('SAP Business AI Platform CLI');
    expect(container.textContent).toContain('developer@sap-platform:~/workspace $');
    expect(container.textContent).toContain('bookshop-srv   started   1/1');
    expect(container.textContent).not.toMatch(/\bBTP\b/);

    const input = container.querySelector('[data-testid="terminal-input"]') as HTMLInputElement;
    expect(input).not.toBeNull();

    // History ArrowUp -> 'mbt build'
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect(input.value).toBe('mbt build');

    // History ArrowUp -> 'cf apps'
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect(input.value).toBe('cf apps');

    // History ArrowDown -> 'mbt build'
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(input.value).toBe('mbt build');

    // Submit via Enter
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onExecute).toHaveBeenCalledWith('mbt build');

    // Tab completion with single match ('mbt' -> 'mbt build')
    act(() => {
      setNativeInputValue(input, 'mbt');
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    });
    expect(onComplete).toHaveBeenCalledWith('mbt');
    expect(input.value).toBe('mbt build');

    // Tab completion with multiple matches shows suggestions tray
    act(() => {
      setNativeInputValue(input, 'cf');
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    });
    const tray = container.querySelector('[data-testid="terminal-completions"]');
    expect(tray?.textContent).toContain('cf apps');
    expect(tray?.textContent).toContain('cf services');

    // Ctrl+L clears terminal
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', ctrlKey: true, bubbles: true }));
    });
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('supports CAP Interactive REPL mode with cds > prompt', () => {
    const container = mountElement(
      React.createElement(TerminalEmulator, {
        mode: 'cap-repl',
        history: [],
        transcript: [],
        onExecute: vi.fn(),
        onClear: vi.fn(),
      })
    );
    expect(container.textContent).toContain('CAP Interactive REPL');
    expect(container.querySelector('[data-testid="terminal-prompt"]')?.textContent).toBe('cds >');
  });
});

describe('NotebookEmulator component', () => {
  it('renders markdown preview, DataFrame table, SVG charts (bar/line/scatter), traceback error, adds cells, and handles Shift+Enter', async () => {
    const onChangeCells = vi.fn();
    const onRunCell = vi.fn();
    const onRunAll = vi.fn();
    const onRestartKernel = vi.fn();
    const onClearOutputs = vi.fn();

    const cells: NotebookCell[] = [
      { id: 'c1', kind: 'markdown', source: '# Vector Analytics\n- **Cosine** `score`' },
      { id: 'c2', kind: 'code', source: 'print("ok")' },
    ];

    const results: Record<string, NotebookCellResult> = {
      c2: {
        id: 'c2',
        kind: 'code',
        executionCount: 3,
        ok: false,
        stdout: ['ok'],
        resultText: '42',
        tables: [
          {
            title: 'SAP_DOCS_VECTORS',
            columns: ['ID', 'TITLE', 'SCORE'],
            rows: [['D1', 'Clean Core Guide', 0.96]],
          },
        ],
        charts: [
          {
            title: 'Cosine Distribution',
            kind: 'bar',
            xLabel: 'Document',
            yLabel: 'Cosine',
            series: [
              { label: 'D1', value: 0.96 },
              { label: 'D2', value: 0.84 },
            ],
          },
          {
            title: 'Latency Trend',
            kind: 'line',
            series: [
              { label: 'T1', value: 12 },
              { label: 'T2', value: 9 },
            ],
          },
          {
            title: 'Cluster Scatter',
            kind: 'scatter',
            series: [
              { label: 'P1', value: 0.5 },
              { label: 'P2', value: 0.9 },
            ],
          },
        ],
        error: 'ValueError: demo error',
        fuelUsed: 4200,
      },
    };

    const container = mountElement(
      React.createElement(NotebookEmulator, {
        title: 'HANA Vector RAG Notebook',
        cells,
        results,
        onChangeCells,
        onRunCell,
        onRunAll,
        onRestartKernel,
        onClearOutputs,
      })
    );

    expect(container.textContent).toContain('Pure-Rust Python 3 WASM · Ready');
    expect(container.textContent).toContain('Vector Analytics');
    expect(container.querySelector('[data-testid="cell-gutter-c2"]')?.textContent).toBe('[3]');
    expect(container.querySelector('[data-testid="notebook-table-output"]')?.textContent).toContain(
      'Clean Core Guide'
    );
    expect(container.querySelectorAll('[data-testid="notebook-chart-output"] svg').length).toBe(3);
    expect(container.querySelector('[data-testid="cell-error-c2"]')?.textContent).toContain(
      'ValueError: demo error'
    );
    expect(container.textContent).not.toMatch(/\bBTP\b/);

    // Shift+Enter in code cell runs cell
    const codeArea = container.querySelector('[data-testid="cell-editor-c2"]') as HTMLTextAreaElement;
    await act(async () => {
      codeArea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true })
      );
    });
    expect(onRunCell).toHaveBeenCalledWith(1);

    // Click markdown preview switches to edit mode
    const mdPreview = container.querySelector('[data-testid="cell-md-preview-c1"]') as HTMLElement;
    act(() => {
      mdPreview.click();
    });
    expect(container.querySelector('[data-testid="cell-editor-c1"]')).not.toBeNull();

    // Add code cell invokes onChangeCells with appended cell
    const addCodeBtn = container.querySelector('[data-testid="notebook-add-code-btn"]') as HTMLElement;
    act(() => {
      addCodeBtn.click();
    });
    expect(onChangeCells).toHaveBeenCalledTimes(1);
    const updatedCells = onChangeCells.mock.calls[0][0] as NotebookCell[];
    expect(updatedCells).toHaveLength(3);
    expect(updatedCells[2].kind).toBe('code');
  });
});

describe('Ui5LivePreview component', () => {
  it('renders Fiori Elements List Report -> Object Page drill-down, supports Create/Edit/Delete, logs OData calls, and switches to sandboxed SAPUI5 iframe', async () => {
    const sampleRows = [
      { ID: 201, title: 'Wuthering Heights', author: 'Emily Bronte', stock: 12 },
      { ID: 251, title: 'The Raven', author: 'Edgar Allan Poe', stock: 333 },
    ];

    const onODataRequest = vi.fn(async (req: { method: string; path: string; body?: string }) => {
      if (req.method === 'POST') {
        return { status: 201, body: req.body ?? '{}', json: JSON.parse(req.body ?? '{}') };
      }
      if (req.method === 'PATCH') {
        return { status: 200, body: req.body ?? '{}', json: JSON.parse(req.body ?? '{}') };
      }
      if (req.method === 'DELETE') {
        return { status: 204, body: '' };
      }
      return {
        status: 200,
        body: JSON.stringify({ value: sampleRows }),
        json: { value: sampleRows },
      };
    });

    const csn: Record<string, unknown> = {
      definitions: {
        CatalogService: { kind: 'service', '@path': '/odata/v4/catalog' },
        'CatalogService.Books': {
          kind: 'entity',
          '@UI.HeaderInfo': {
            TypeName: 'Book',
            TypeNamePlural: 'Catalog Books',
            Title: { Value: { '=': 'title' } },
            Description: { Value: { '=': 'author' } },
          },
          '@UI.LineItem': [
            { Value: { '=': 'ID' }, Label: 'Book ID' },
            { Value: { '=': 'title' }, Label: 'Title' },
            { Value: { '=': 'author' }, Label: 'Author' },
            { Value: { '=': 'stock' }, Label: 'Stock' },
          ],
          '@UI.SelectionFields': [{ '=': 'author' }],
          elements: {
            ID: { type: 'cds.Integer', key: true },
            title: { type: 'cds.String' },
            author: { type: 'cds.String' },
            stock: { type: 'cds.Integer' },
          },
        },
      },
    };

    const container = mountElement(
      React.createElement(Ui5LivePreview, {
        files: [{ name: 'srv/cat-service.cds', content: 'service CatalogService {}' }],
        entities: ['Books'],
        csn,
        onODataRequest,
      })
    );

    // Flush async OData fetch effect
    await act(async () => {
      await Promise.resolve();
    });

    expect(onODataRequest).toHaveBeenCalledWith({
      method: 'GET',
      path: '/odata/v4/catalog/Books',
    });
    expect(container.textContent).toContain('Catalog Books');
    expect(container.textContent).toContain('Wuthering Heights');
    expect(container.textContent).toContain('The Raven');
    expect(container.querySelectorAll('[data-testid="ui5-odata-log-entry"]').length).toBe(1);
    expect(container.textContent).not.toMatch(/\bBTP\b/);

    // Open Create dialog and submit POST
    const createBtn = container.querySelector('[data-testid="fiori-create-btn"]') as HTMLElement;
    act(() => {
      createBtn.click();
    });
    const titleInput = container.querySelector(
      '[data-testid="fiori-create-field-title"]'
    ) as HTMLInputElement;
    act(() => {
      setNativeInputValue(titleInput, 'Clean Core AI');
    });
    const createForm = container.querySelector('[data-testid="fiori-create-dialog"]') as HTMLFormElement;
    await act(async () => {
      createForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onODataRequest).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'POST', path: '/odata/v4/catalog/Books' })
    );

    // Filter via search input
    const search = container.querySelector('[data-testid="fiori-search-input"]') as HTMLInputElement;
    act(() => {
      setNativeInputValue(search, 'Raven');
    });
    expect(container.textContent).toContain('The Raven');
    expect(container.textContent).not.toContain('Wuthering Heights');

    // Click row to drill into Object Page
    const firstRow = container.querySelector('[data-testid="fiori-row-0"]') as HTMLElement;
    act(() => {
      firstRow.click();
    });
    const objectPage = container.querySelector('[data-testid="fiori-object-page"]');
    expect(objectPage).not.toBeNull();
    expect(objectPage?.textContent).toContain('The Raven');
    expect(objectPage?.textContent).toContain('Edgar Allan Poe');

    // Edit & Save (PATCH) on Object Page
    const editBtn = container.querySelector('[data-testid="fiori-object-edit-btn"]') as HTMLElement;
    act(() => {
      editBtn.click();
    });
    const editStock = container.querySelector(
      '[data-testid="fiori-edit-field-stock"]'
    ) as HTMLInputElement;
    act(() => {
      setNativeInputValue(editStock, '500');
    });
    const editForm = container.querySelector('[data-testid="fiori-object-page"] form') as HTMLFormElement;
    await act(async () => {
      editForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onODataRequest).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'PATCH', path: '/odata/v4/catalog/Books(251)' })
    );

    // Switch to Sandboxed SAPUI5 <iframe> mode
    const iframeToggle = container.querySelector('[data-testid="mode-sapui5-iframe"]') as HTMLButtonElement;
    act(() => {
      iframeToggle.click();
    });
    const iframe = container.querySelector('[data-testid="sapui5-sandbox-iframe"]') as HTMLIFrameElement;
    expect(iframe).not.toBeNull();
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    const srcDoc = iframe.getAttribute('srcdoc') ?? '';
    expect(srcDoc).toContain('ui5-odata-request');
    expect(srcDoc).toContain('https://ui5.sap.com/resources/sap-ui-core.js');
    expect(srcDoc).not.toMatch(/\beval\s*\(/);
    expect(srcDoc).not.toMatch(/\bnew Function\b/);
  });
});
