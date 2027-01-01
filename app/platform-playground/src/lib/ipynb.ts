/**
 * Jupyter Notebook (nbformat v4.5) parser, serializer, and `# %%` Python script splitter
 * for the SAP Business AI Platform Playground Notebook Emulator.
 */

export interface NotebookCell {
  id: string;
  kind: 'code' | 'markdown';
  source: string;
}

export interface NotebookTableOutput {
  title?: string;
  columns: string[];
  rows: unknown[][];
  totalRows?: number;
}

export interface NotebookChartOutput {
  title: string;
  kind: 'bar' | 'line' | 'scatter';
  xLabel?: string;
  yLabel?: string;
  series: Array<{ label: string; value: number }>;
}

export interface NotebookCellResult {
  id: string;
  kind: 'code' | 'markdown';
  executionCount?: number | null;
  ok: boolean;
  stdout: string[];
  resultText?: string | null;
  tables?: NotebookTableOutput[];
  charts?: NotebookChartOutput[];
  error?: string | null;
  fuelUsed: number;
}

interface NbFormatCell {
  id?: string;
  cell_type?: string;
  metadata?: Record<string, unknown>;
  source?: string | string[];
  execution_count?: number | null;
  outputs?: unknown[];
}

interface NbFormatDocument {
  nbformat?: number;
  nbformat_minor?: number;
  metadata?: Record<string, unknown>;
  cells?: NbFormatCell[];
}

function normalizeSource(source: string | string[] | undefined): string {
  if (Array.isArray(source)) {
    return source.map((s) => (typeof s === 'string' ? s : String(s ?? ''))).join('');
  }
  if (typeof source === 'string') {
    return source;
  }
  return '';
}

function toNbSourceLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split('\n');
  return lines.map((line, idx) => (idx < lines.length - 1 ? `${line}\n` : line));
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function tableToHtml(table: NotebookTableOutput): string {
  const caption = table.title ? `<caption>${escapeHtml(table.title)}</caption>` : '';
  const head = table.columns.map((c) => `<th>${escapeHtml(c)}</th>`).join('');
  const body = table.rows
    .map(
      (row) =>
        `<tr>${table.columns
          .map((_, idx) => `<td>${escapeHtml(formatCellValue(row[idx]))}</td>`)
          .join('')}</tr>`
    )
    .join('');
  return `<table>${caption}<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function tableToPlainText(table: NotebookTableOutput): string {
  const header = table.columns.join(' | ');
  const divider = table.columns.map(() => '---').join(' | ');
  const rows = table.rows.map((row) =>
    table.columns.map((_, idx) => formatCellValue(row[idx])).join(' | ')
  );
  const titleLine = table.title ? `${table.title}\n` : '';
  return `${titleLine}${header}\n${divider}\n${rows.join('\n')}`;
}

function buildNbOutputs(result: NotebookCellResult | undefined): unknown[] {
  if (!result) return [];
  const outputs: unknown[] = [];

  if (result.stdout.length > 0) {
    outputs.push({
      output_type: 'stream',
      name: 'stdout',
      text: toNbSourceLines(result.stdout.join('\n') + '\n'),
    });
  }

  if (result.resultText !== undefined && result.resultText !== null && result.resultText !== '') {
    outputs.push({
      output_type: 'execute_result',
      execution_count: result.executionCount ?? null,
      metadata: {},
      data: {
        'text/plain': toNbSourceLines(result.resultText),
      },
    });
  }

  if (result.tables && result.tables.length > 0) {
    for (const table of result.tables) {
      outputs.push({
        output_type: 'display_data',
        metadata: {},
        data: {
          'text/plain': toNbSourceLines(tableToPlainText(table)),
          'text/html': toNbSourceLines(tableToHtml(table)),
        },
      });
    }
  }

  if (result.charts && result.charts.length > 0) {
    for (const chart of result.charts) {
      outputs.push({
        output_type: 'display_data',
        metadata: {},
        data: {
          'text/plain': toNbSourceLines(
            `[Chart: ${chart.title} (${chart.kind}, ${chart.series.length} points)]`
          ),
          'application/vnd.sap.chart+json': chart,
        },
      });
    }
  }

  if (!result.ok && result.error) {
    const lines = result.error.split('\n');
    const lastNonEmpty = [...lines].reverse().find((l) => l.trim().length > 0) ?? result.error;
    const colonIdx = lastNonEmpty.indexOf(':');
    const ename =
      colonIdx > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(lastNonEmpty.slice(0, colonIdx).trim())
        ? lastNonEmpty.slice(0, colonIdx).trim()
        : 'RuntimeError';
    const evalue = colonIdx > 0 ? lastNonEmpty.slice(colonIdx + 1).trim() : lastNonEmpty;
    outputs.push({
      output_type: 'error',
      ename,
      evalue,
      traceback: lines,
    });
  }

  return outputs;
}

/**
 * Parse a standard nbformat v4 `.ipynb` JSON string into `NotebookCell[]`.
 */
export function parseIpynb(rawJson: string): NotebookCell[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid .ipynb JSON: ${detail}`);
  }

  if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as NbFormatDocument).cells)) {
    throw new Error('Invalid .ipynb document: expected an object with a "cells" array.');
  }

  const doc = parsed as NbFormatDocument;
  const cells: NotebookCell[] = [];
  const usedIds = new Set<string>();

  doc.cells!.forEach((rawCell, index) => {
    if (!rawCell || typeof rawCell !== 'object') return;
    const cellType = rawCell.cell_type;
    if (cellType !== 'code' && cellType !== 'markdown' && cellType !== 'raw') return;

    const kind: 'code' | 'markdown' = cellType === 'code' ? 'code' : 'markdown';
    let id =
      typeof rawCell.id === 'string' && rawCell.id.trim().length > 0
        ? rawCell.id.trim()
        : `cell-${index + 1}`;
    while (usedIds.has(id)) {
      id = `${id}-${index + 1}`;
    }
    usedIds.add(id);

    cells.push({
      id,
      kind,
      source: normalizeSource(rawCell.source),
    });
  });

  return cells;
}

/**
 * Serialize `NotebookCell[]` and optional execution results into standard nbformat 4.5 `.ipynb` JSON
 * compatible with SAP Business Application Studio and JupyterLab.
 */
export function serializeIpynb(
  cells: NotebookCell[],
  results?: Record<string, NotebookCellResult>
): string {
  const nbCells = cells.map((cell) => {
    if (cell.kind === 'markdown') {
      return {
        id: cell.id,
        cell_type: 'markdown',
        metadata: {},
        source: toNbSourceLines(cell.source),
      };
    }

    const result = results?.[cell.id];
    return {
      id: cell.id,
      cell_type: 'code',
      execution_count: result?.executionCount ?? null,
      metadata: {},
      source: toNbSourceLines(cell.source),
      outputs: buildNbOutputs(result),
    };
  });

  const notebook = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: {
        display_name: 'Python 3 (SAP Business AI Platform)',
        language: 'python',
        name: 'python3',
      },
      language_info: {
        name: 'python',
        version: '3.12',
        mimetype: 'text/x-python',
        file_extension: '.py',
      },
    },
    cells: nbCells,
  };

  return JSON.stringify(notebook, null, 2);
}

const CELL_MARKER_RE = /^\s*#\s*%%(.*)$/;

function stripMarkdownCommentPrefixes(lines: string[]): string {
  return lines
    .map((line) => {
      if (/^\s*#\s?/.test(line)) {
        return line.replace(/^\s*#\s?/, '');
      }
      return line;
    })
    .join('\n')
    .trim();
}

/**
 * Split a Python `.py` script containing `# %%` cell markers into `NotebookCell[]`.
 * Supports `# %% [markdown]` / `# %% md` cells as well as titled `# %% Section` markers.
 * If no `# %%` markers are present, returns a single code cell containing the script.
 */
export function pyScriptToNotebookCells(source: string): NotebookCell[] {
  const normalized = source.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const hasMarkers = lines.some((line) => CELL_MARKER_RE.test(line));

  if (!hasMarkers) {
    return [
      {
        id: 'cell-1',
        kind: 'code',
        source: normalized,
      },
    ];
  }

  const cells: NotebookCell[] = [];
  let currentKind: 'code' | 'markdown' = 'code';
  let currentLines: string[] = [];
  let hasStarted = false;

  const flush = () => {
    const raw =
      currentKind === 'markdown'
        ? stripMarkdownCommentPrefixes(currentLines)
        : currentLines.join('\n').replace(/^\n+|\n+$/g, '');
    if (raw.length > 0 || hasStarted) {
      if (raw.length > 0) {
        cells.push({
          id: `cell-${cells.length + 1}`,
          kind: currentKind,
          source: raw,
        });
      }
    }
    currentLines = [];
  };

  for (const line of lines) {
    const match = CELL_MARKER_RE.exec(line);
    if (match) {
      if (currentLines.length > 0) {
        flush();
      }
      hasStarted = true;
      const spec = match[1].trim();
      const lower = spec.toLowerCase();
      if (
        lower === '[markdown]' ||
        lower === 'markdown' ||
        lower === '[md]' ||
        lower === 'md' ||
        lower.startsWith('[markdown]')
      ) {
        currentKind = 'markdown';
        const rest = spec.replace(/^\[?(markdown|md)\]?\s*/i, '').trim();
        if (rest) {
          currentLines.push(rest);
        }
      } else {
        currentKind = 'code';
        if (spec) {
          currentLines.push(`# ${spec}`);
        }
      }
    } else {
      currentLines.push(line);
    }
  }

  if (currentLines.length > 0) {
    flush();
  }

  if (cells.length === 0) {
    return [
      {
        id: 'cell-1',
        kind: 'code',
        source: '',
      },
    ];
  }

  return cells;
}
