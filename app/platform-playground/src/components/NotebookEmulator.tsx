import {
  type ChangeEvent,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { Tag } from '@ui5/webcomponents-react/Tag';
import {
  type NotebookCell,
  type NotebookCellResult,
  type NotebookChartOutput,
  type NotebookTableOutput,
  parseIpynb,
  serializeIpynb,
} from '../lib/ipynb';

export interface NotebookEmulatorProps {
  title?: string;
  cells: NotebookCell[];
  results: Record<string, NotebookCellResult>;
  runningCellId?: string | null;
  busy?: boolean;
  onChangeCells: (cells: NotebookCell[]) => void;
  onRunCell: (cellIndex: number) => Promise<void> | void;
  onRunAll: () => Promise<void> | void;
  onRestartKernel: () => void;
  onClearOutputs: () => void;
  onExportIpynb?: () => void;
  onImportIpynb?: (rawJson: string) => void;
}

const HORIZON_PALETTE = [
  '#0070f2', // SAP Horizon Brand Blue
  '#188918', // Positive Green
  '#c35500', // Warning Amber
  '#7858ff', // Accent Violet
  '#00839b', // Accent Teal
  '#cc1919', // Negative Red
  '#556b82', // Muted Slate
];

function createCellId(cells: NotebookCell[]): string {
  const existing = new Set(cells.map((c) => c.id));
  let idx = cells.length + 1;
  while (existing.has(`cell-${idx}`)) {
    idx += 1;
  }
  return `cell-${idx}`;
}

function formatTableCell(val: unknown): string {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'number') {
    return Number.isInteger(val) ? String(val) : Number(val.toFixed(4)).toString();
  }
  if (typeof val === 'object') {
    try {
      return JSON.stringify(val);
    } catch {
      return String(val);
    }
  }
  return String(val);
}

function formatCompactNumber(num: number): string {
  if (!Number.isFinite(num)) return '0';
  const abs = Math.abs(num);
  if (abs >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
  if (Number.isInteger(num)) return String(num);
  return Number(num.toFixed(2)).toString();
}

function renderInlineMarkdown(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern =
    /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`')) {
      nodes.push(
        <code
          key={`ic-${key++}`}
          style={{
            fontFamily: 'var(--ide-mono)',
            fontSize: '0.9em',
            padding: '1px 5px',
            borderRadius: 4,
            background: 'var(--ide-surface-subtle)',
            border: '1px solid var(--ide-border)',
          }}
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('**')) {
      nodes.push(<strong key={`b-${key++}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*')) {
      nodes.push(<em key={`i-${key++}`}>{token.slice(1, -1)}</em>);
    } else if (match[2] && match[3]) {
      nodes.push(
        <a
          key={`a-${key++}`}
          href={match[3]}
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: 'var(--ide-brand)', textDecoration: 'underline' }}
        >
          {match[2]}
        </a>
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function MarkdownPreview({ source }: { source: string }) {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (/^\s*```/.test(line)) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push(
        <pre key={`code-${key++}`} className="ide-pre" style={{ margin: '6px 0' }}>
          {codeLines.join('\n')}
        </pre>
      );
      continue;
    }

    // Blank line
    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push(
        <hr
          key={`hr-${key++}`}
          style={{ border: 'none', borderTop: '1px solid var(--ide-border)', margin: '8px 0' }}
        />
      );
      i += 1;
      continue;
    }

    // Headings
    const headingMatch = /^(#{1,4})\s+(.*)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = renderInlineMarkdown(headingMatch[2]);
      const sizes = [18, 15.5, 14, 13];
      blocks.push(
        <div
          key={`h-${key++}`}
          role="heading"
          aria-level={level}
          style={{
            fontSize: sizes[level - 1] ?? 13,
            fontWeight: 700,
            margin: '6px 0 4px',
            color: 'var(--ide-text)',
          }}
        >
          {content}
        </div>
      );
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={`q-${key++}`}
          style={{
            margin: '6px 0',
            padding: '4px 10px',
            borderLeft: '3px solid var(--ide-brand)',
            color: 'var(--ide-muted)',
            background: 'var(--ide-surface-subtle)',
            borderRadius: '0 4px 4px 0',
          }}
        >
          {renderInlineMarkdown(quoteLines.join(' '))}
        </blockquote>
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${key++}`} style={{ margin: '4px 0 6px', paddingLeft: 20 }}>
          {items.map((item, idx) => (
            <li key={idx} style={{ marginBottom: 2 }}>
              {renderInlineMarkdown(item)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${key++}`} style={{ margin: '4px 0 6px', paddingLeft: 20 }}>
          {items.map((item, idx) => (
            <li key={idx} style={{ marginBottom: 2 }}>
              {renderInlineMarkdown(item)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(#{1,4}\s|\s*[-*+]\s|\s*\d+\.\s|\s*>\s?|\s*```)/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push(
      <p key={`p-${key++}`} style={{ margin: '4px 0', lineHeight: 1.55 }}>
        {renderInlineMarkdown(paraLines.join(' '))}
      </p>
    );
  }

  if (blocks.length === 0) {
    return (
      <span style={{ color: 'var(--ide-muted)', fontStyle: 'italic', fontSize: 12 }}>
        Empty markdown cell — click to edit
      </span>
    );
  }
  return <div style={{ fontSize: 13 }}>{blocks}</div>;
}

function DataFrameTable({ table }: { table: NotebookTableOutput }) {
  const rowBadge =
    table.totalRows !== undefined && table.totalRows > table.rows.length
      ? `${table.rows.length} of ${table.totalRows} rows`
      : `${table.rows.length} ${table.rows.length === 1 ? 'row' : 'rows'}`;

  return (
    <div style={{ marginTop: 8 }} data-testid="notebook-table-output">
      <div className="ide-section-title" style={{ marginBottom: 4 }}>
        <span>{table.title || 'DataFrame'}</span>
        <Tag design="Information" hideStateIcon>
          {rowBadge} · {table.columns.length} cols
        </Tag>
      </div>
      <div className="ide-table-wrap" style={{ marginTop: 0, maxHeight: 280 }}>
        <table className="ide-table">
          <thead>
            <tr>
              <th style={{ width: 36, textAlign: 'right' }}>#</th>
              {table.columns.map((col) => (
                <th key={col}>{col}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, rowIdx) => (
              <tr
                key={rowIdx}
                style={{
                  background:
                    rowIdx % 2 === 1 ? 'var(--ide-surface-subtle)' : 'var(--ide-editor-bg)',
                }}
              >
                <td style={{ textAlign: 'right', color: 'var(--ide-muted)' }}>{rowIdx}</td>
                {table.columns.map((col, colIdx) => {
                  const val = row[colIdx];
                  const isNull = val === null || val === undefined;
                  const isNum = typeof val === 'number';
                  return (
                    <td
                      key={col}
                      style={{
                        textAlign: isNum ? 'right' : 'left',
                        color: isNull ? 'var(--ide-muted)' : 'var(--ide-text)',
                        fontStyle: isNull ? 'italic' : 'normal',
                      }}
                    >
                      {formatTableCell(val)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SvgChartOutput({ chart }: { chart: NotebookChartOutput }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const width = 560;
  const height = 240;
  const padLeft = 56;
  const padRight = 20;
  const padTop = 22;
  const padBottom = chart.xLabel ? 54 : 38;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const series = chart.series ?? [];
  const values = series.map((s) => (Number.isFinite(s.value) ? s.value : 0));
  const rawMin = values.length > 0 ? Math.min(0, ...values) : 0;
  const rawMax = values.length > 0 ? Math.max(...values) : 1;
  const span = rawMax - rawMin || 1;
  const yMin = rawMin;
  const yMax = rawMax + span * 0.1;
  const ySpan = yMax - yMin || 1;

  const yToPx = (v: number) => padTop + plotH - ((v - yMin) / ySpan) * plotH;
  const baselineY = yToPx(0);

  const gridTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
    const val = yMin + ratio * ySpan;
    return { val, y: yToPx(val) };
  });

  const points = series.map((pt, idx) => {
    const safeVal = Number.isFinite(pt.value) ? pt.value : 0;
    const x =
      series.length <= 1
        ? padLeft + plotW / 2
        : chart.kind === 'bar'
        ? padLeft + ((idx + 0.5) * plotW) / series.length
        : padLeft + (idx * plotW) / (series.length - 1);
    return {
      idx,
      label: pt.label,
      value: safeVal,
      x,
      y: yToPx(safeVal),
      color: HORIZON_PALETTE[idx % HORIZON_PALETTE.length],
    };
  });

  const barWidth =
    series.length > 0 ? Math.max(12, Math.min(48, (plotW / series.length) * 0.62)) : 24;
  const hoveredPoint = hoveredIdx !== null ? points[hoveredIdx] : null;

  return (
    <div
      style={{
        marginTop: 10,
        border: '1px solid var(--ide-border)',
        borderRadius: 6,
        padding: '8px 10px',
        background: 'var(--ide-editor-bg)',
      }}
      data-testid="notebook-chart-output"
    >
      <div className="ide-section-title" style={{ marginBottom: 6 }}>
        <span>{chart.title}</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {hoveredPoint && (
            <Tag design="Positive" hideStateIcon>
              {hoveredPoint.label}: {formatCompactNumber(hoveredPoint.value)}
            </Tag>
          )}
          <Tag design="Information" hideStateIcon>
            {chart.kind.toUpperCase()} · {series.length} pts
          </Tag>
        </div>
      </div>

      {series.length === 0 ? (
        <div style={{ color: 'var(--ide-muted)', fontSize: 12, padding: '12px 0' }}>
          No data points to plot.
        </div>
      ) : (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={chart.title}
          style={{ width: '100%', maxWidth: 640, height: 'auto', display: 'block' }}
        >
          {/* Horizontal gridlines & Y ticks */}
          {gridTicks.map((tick, idx) => (
            <g key={idx}>
              <line
                x1={padLeft}
                y1={tick.y}
                x2={width - padRight}
                y2={tick.y}
                stroke="var(--ide-border)"
                strokeDasharray={idx === 0 ? undefined : '3 3'}
                strokeWidth={1}
              />
              <text
                x={padLeft - 8}
                y={tick.y + 3.5}
                textAnchor="end"
                fontSize={10}
                fill="var(--ide-muted)"
                fontFamily="var(--ide-mono)"
              >
                {formatCompactNumber(tick.val)}
              </text>
            </g>
          ))}

          {/* Y axis line */}
          <line
            x1={padLeft}
            y1={padTop}
            x2={padLeft}
            y2={padTop + plotH}
            stroke="var(--ide-border)"
            strokeWidth={1}
          />

          {/* Bar Chart */}
          {chart.kind === 'bar' &&
            points.map((pt) => {
              const barTop = Math.min(pt.y, baselineY);
              const barH = Math.max(2, Math.abs(baselineY - pt.y));
              const isHovered = hoveredIdx === pt.idx;
              return (
                <g
                  key={pt.idx}
                  onMouseEnter={() => setHoveredIdx(pt.idx)}
                  onMouseLeave={() => setHoveredIdx(null)}
                  style={{ cursor: 'pointer' }}
                >
                  <rect
                    x={pt.x - barWidth / 2}
                    y={barTop}
                    width={barWidth}
                    height={barH}
                    rx={3}
                    fill={pt.color}
                    fillOpacity={isHovered ? 1 : 0.86}
                  >
                    <title>{`${pt.label}: ${pt.value}`}</title>
                  </rect>
                  <text
                    x={pt.x}
                    y={barTop - 4}
                    textAnchor="middle"
                    fontSize={9.5}
                    fill="var(--ide-muted)"
                    fontFamily="var(--ide-mono)"
                  >
                    {formatCompactNumber(pt.value)}
                  </text>
                </g>
              );
            })}

          {/* Line Chart */}
          {chart.kind === 'line' && points.length > 0 && (
            <>
              {points.length > 1 && (
                <>
                  <polygon
                    points={[
                      `${points[0].x},${baselineY}`,
                      ...points.map((p) => `${p.x},${p.y}`),
                      `${points[points.length - 1].x},${baselineY}`,
                    ].join(' ')}
                    fill={HORIZON_PALETTE[0]}
                    fillOpacity={0.12}
                  />
                  <polyline
                    fill="none"
                    stroke={HORIZON_PALETTE[0]}
                    strokeWidth={2.2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    points={points.map((p) => `${p.x},${p.y}`).join(' ')}
                  />
                </>
              )}
              {points.map((pt) => {
                const isHovered = hoveredIdx === pt.idx;
                return (
                  <circle
                    key={pt.idx}
                    cx={pt.x}
                    cy={pt.y}
                    r={isHovered ? 5.5 : 4}
                    fill={HORIZON_PALETTE[0]}
                    stroke="var(--ide-editor-bg)"
                    strokeWidth={1.5}
                    onMouseEnter={() => setHoveredIdx(pt.idx)}
                    onMouseLeave={() => setHoveredIdx(null)}
                    style={{ cursor: 'pointer' }}
                  >
                    <title>{`${pt.label}: ${pt.value}`}</title>
                  </circle>
                );
              })}
            </>
          )}

          {/* Scatter Chart */}
          {chart.kind === 'scatter' &&
            points.map((pt) => {
              const isHovered = hoveredIdx === pt.idx;
              return (
                <g
                  key={pt.idx}
                  onMouseEnter={() => setHoveredIdx(pt.idx)}
                  onMouseLeave={() => setHoveredIdx(null)}
                  style={{ cursor: 'pointer' }}
                >
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={isHovered ? 9 : 7}
                    fill={pt.color}
                    fillOpacity={0.2}
                  />
                  <circle cx={pt.x} cy={pt.y} r={isHovered ? 5 : 4} fill={pt.color}>
                    <title>{`${pt.label}: ${pt.value}`}</title>
                  </circle>
                </g>
              );
            })}

          {/* X-axis tick labels */}
          {points.map((pt) => {
            const maxChars = series.length > 7 ? 8 : 14;
            const shortLabel =
              pt.label.length > maxChars ? `${pt.label.slice(0, maxChars - 1)}…` : pt.label;
            return (
              <text
                key={`xl-${pt.idx}`}
                x={pt.x}
                y={padTop + plotH + 16}
                textAnchor="middle"
                fontSize={10}
                fill="var(--ide-muted)"
                fontFamily="var(--ide-mono)"
              >
                <title>{pt.label}</title>
                {shortLabel}
              </text>
            );
          })}

          {/* Optional Axis Labels */}
          {chart.xLabel && (
            <text
              x={padLeft + plotW / 2}
              y={height - 8}
              textAnchor="middle"
              fontSize={11}
              fontWeight={600}
              fill="var(--ide-text)"
            >
              {chart.xLabel}
            </text>
          )}
          {chart.yLabel && (
            <text
              x={14}
              y={padTop + plotH / 2}
              textAnchor="middle"
              fontSize={11}
              fontWeight={600}
              fill="var(--ide-text)"
              transform={`rotate(-90 14 ${padTop + plotH / 2})`}
            >
              {chart.yLabel}
            </text>
          )}
        </svg>
      )}
    </div>
  );
}

export function NotebookEmulator({
  title = 'Python AI Notebook',
  cells,
  results,
  runningCellId = null,
  busy = false,
  onChangeCells,
  onRunCell,
  onRunAll,
  onRestartKernel,
  onClearOutputs,
  onExportIpynb,
  onImportIpynb,
}: NotebookEmulatorProps) {
  const [editingMarkdownIds, setEditingMarkdownIds] = useState<Record<string, boolean>>({});
  const [activeCellId, setActiveCellId] = useState<string | null>(cells[0]?.id ?? null);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});

  // Auto-size every code & markdown textarea to its full line content so there are
  // no cramped per-cell inner scrollbars — users scroll the entire notebook smoothly.
  useLayoutEffect(() => {
    for (const cell of cells) {
      const el = textareaRefs.current[cell.id];
      if (!el) continue;
      const lines = Math.max(3, cell.source.split('\n').length);
      const minPx = Math.round(lines * 21 + 24);
      el.style.height = 'auto';
      el.style.height = `${Math.max(minPx, el.scrollHeight)}px`;
    }
  }, [cells, editingMarkdownIds]);

  const focusCell = (cellIndex: number, targetCells: NotebookCell[] = cells) => {
    const target = targetCells[cellIndex];
    if (!target) return;
    if (target.kind === 'markdown') {
      setEditingMarkdownIds((prev) => ({ ...prev, [target.id]: true }));
    }
    window.setTimeout(() => {
      textareaRefs.current[target.id]?.focus();
    }, 0);
  };

  const handleUpdateSource = (index: number, source: string) => {
    const next = cells.map((cell, idx) => (idx === index ? { ...cell, source } : cell));
    onChangeCells(next);
  };

  const handleAddCell = (kind: 'code' | 'markdown') => {
    const newCell: NotebookCell = {
      id: createCellId(cells),
      kind,
      source: kind === 'markdown' ? '## Notes\n' : '',
    };
    const next = [...cells, newCell];
    onChangeCells(next);
    if (kind === 'markdown') {
      setEditingMarkdownIds((prev) => ({ ...prev, [newCell.id]: true }));
    }
    focusCell(next.length - 1, next);
  };

  const handleMoveCell = (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= cells.length) return;
    const next = [...cells];
    const [moved] = next.splice(index, 1);
    next.splice(targetIndex, 0, moved);
    onChangeCells(next);
  };

  const handleDeleteCell = (index: number) => {
    const next = cells.filter((_, idx) => idx !== index);
    onChangeCells(next);
  };

  const handleExport = () => {
    if (onExportIpynb) {
      onExportIpynb();
      return;
    }
    const content = serializeIpynb(cells, results);
    const blob = new Blob([content], { type: 'application/x-ipynb+json' });
    const url = URL.createObjectURL(blob);
    const slug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'notebook';
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}.ipynb`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const rawJson = await file.text();
      setImportError(null);
      if (onImportIpynb) {
        onImportIpynb(rawJson);
      } else {
        const parsed = parseIpynb(rawJson);
        onChangeCells(parsed);
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to import .ipynb file.');
    }
  };

  const handleCellKeyDown = async (
    e: KeyboardEvent<HTMLTextAreaElement>,
    cell: NotebookCell,
    index: number
  ) => {
    if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault();
      if (cell.kind === 'markdown') {
        setEditingMarkdownIds((prev) => ({ ...prev, [cell.id]: false }));
      } else if (!busy) {
        await onRunCell(index);
      }
      if (index + 1 < cells.length) {
        focusCell(index + 1);
      }
      return;
    }

    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (cell.kind === 'markdown') {
        setEditingMarkdownIds((prev) => ({ ...prev, [cell.id]: false }));
      } else if (!busy) {
        await onRunCell(index);
      }
      return;
    }

    if (e.key === 'Tab' && cell.kind === 'code') {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const nextValue = `${cell.source.slice(0, start)}    ${cell.source.slice(end)}`;
      handleUpdateSource(index, nextValue);
      window.setTimeout(() => {
        target.selectionStart = start + 4;
        target.selectionEnd = start + 4;
      }, 0);
    }
  };

  const isKernelRunning = busy || runningCellId !== null;

  const wrapperStyle: CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    width: '100%',
    height: '100%',
    minHeight: 0,
    background: 'var(--ide-surface-subtle)',
    color: 'var(--ide-text)',
    borderRadius: 8,
    border: '1px solid var(--ide-border)',
    overflow: 'hidden',
  };

  const toolbarStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    padding: '6px 12px',
    background: 'var(--ide-surface)',
    borderBottom: '1px solid var(--ide-border)',
    flexShrink: 0,
    flexWrap: 'wrap',
  };

  return (
    <section
      style={wrapperStyle}
      aria-label="SAP Business AI Platform Python Notebook"
      data-testid="notebook-emulator"
    >
      {/* Hidden .ipynb File Picker */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".ipynb,.json"
        style={{ display: 'none' }}
        onChange={(e) => void handleImportFile(e)}
        data-testid="notebook-import-input"
      />

      {/* Jupyter-style Toolbar */}
      <div style={toolbarStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 13, marginRight: 4 }}>{title}</strong>
          <Button
            design="Emphasized"
            disabled={isKernelRunning || cells.length === 0}
            onClick={() => void onRunAll()}
            data-testid="notebook-run-all-btn"
          >
            ▶ Run All
          </Button>
          <Button
            design="Default"
            onClick={() => handleAddCell('code')}
            data-testid="notebook-add-code-btn"
          >
            + Code
          </Button>
          <Button
            design="Default"
            onClick={() => handleAddCell('markdown')}
            data-testid="notebook-add-md-btn"
          >
            + Markdown
          </Button>
          <Button
            design="Transparent"
            disabled={isKernelRunning}
            onClick={onRestartKernel}
            data-testid="notebook-restart-btn"
          >
            ↻ Restart Kernel
          </Button>
          <Button
            design="Transparent"
            onClick={onClearOutputs}
            data-testid="notebook-clear-outputs-btn"
          >
            Clear Outputs
          </Button>
          <Button
            design="Transparent"
            onClick={() => fileInputRef.current?.click()}
            data-testid="notebook-import-btn"
          >
            Import .ipynb
          </Button>
          <Button
            design="Transparent"
            onClick={handleExport}
            data-testid="notebook-export-btn"
          >
            Export .ipynb
          </Button>
        </div>

        <Tag
          design={isKernelRunning ? 'Critical' : 'Positive'}
          hideStateIcon
          data-testid="notebook-kernel-status"
        >
          Pure-Rust Python 3 WASM · {isKernelRunning ? 'Running' : 'Ready'}
        </Tag>
      </div>

      {importError && (
        <div
          role="alert"
          style={{
            padding: '7px 12px',
            background: 'rgba(204, 25, 25, 0.1)',
            borderBottom: '1px solid var(--ide-negative)',
            color: 'var(--ide-negative)',
            fontSize: 12,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span>{importError}</span>
          <button
            type="button"
            onClick={() => setImportError(null)}
            style={{
              border: 'none',
              background: 'transparent',
              color: 'inherit',
              cursor: 'pointer',
              fontWeight: 700,
            }}
          >
            ×
          </button>
        </div>
      )}

      {/* Single Unified Scrollable Notebook Canvas */}
      <div
        data-testid="notebook-scroll-canvas"
        style={{
          flex: '1 1 0',
          overflowY: 'auto',
          overflowX: 'hidden',
          padding: '16px 18px 28px',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          minHeight: 0,
        }}
      >
        {cells.length === 0 ? (
          <div
            style={{
              textAlign: 'center',
              padding: '32px 16px',
              color: 'var(--ide-muted)',
              fontSize: 13,
            }}
          >
            No cells yet. Click <strong>+ Code</strong> or <strong>+ Markdown</strong>, or import an{' '}
            <code>.ipynb</code> notebook to get started on SAP Business AI Platform.
          </div>
        ) : (
          cells.map((cell, index) => {
            const result = results[cell.id];
            const isRunning = runningCellId === cell.id;
            const isActive = activeCellId === cell.id;
            const isEditingMd = cell.kind === 'markdown' && Boolean(editingMarkdownIds[cell.id]);
            const gutterCounter = isRunning
              ? '[*]'
              : result?.executionCount !== undefined && result?.executionCount !== null
              ? `[${result.executionCount}]`
              : '[ ]';
            const sourceLines = cell.source.split('\n');
            const lineCount = Math.max(3, sourceLines.length);

            return (
              <article
                key={cell.id}
                data-testid={`notebook-cell-${cell.id}`}
                data-cell-kind={cell.kind}
                onMouseDown={() => setActiveCellId(cell.id)}
                style={{
                  flex: '0 0 auto',
                  flexShrink: 0,
                  border: `1px solid ${isRunning || isActive ? 'var(--ide-brand)' : 'var(--ide-border)'}`,
                  borderLeft: `3px solid ${
                    isRunning
                      ? 'var(--ide-brand)'
                      : !result || result.ok
                      ? isActive
                        ? 'var(--ide-brand)'
                        : 'transparent'
                      : 'var(--ide-negative)'
                  }`,
                  borderRadius: 8,
                  background: 'var(--ide-surface)',
                  boxShadow: isActive ? '0 2px 10px rgba(0, 112, 242, 0.12)' : 'none',
                  transition: 'border-color 120ms ease, box-shadow 120ms ease',
                }}
              >
                {/* Cell Header Toolbar */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '5px 10px',
                    background: 'var(--ide-surface-subtle)',
                    borderBottom: '1px solid var(--ide-border)',
                    borderTopLeftRadius: 5,
                    borderTopRightRadius: 7,
                    fontSize: 11.5,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span
                      data-testid={`cell-gutter-${cell.id}`}
                      style={{
                        fontFamily: 'var(--ide-mono)',
                        fontWeight: 700,
                        color: isRunning ? 'var(--ide-brand)' : 'var(--ide-muted)',
                        minWidth: 34,
                      }}
                    >
                      {cell.kind === 'code' ? gutterCounter : 'MD'}
                    </span>
                    <Tag design={cell.kind === 'code' ? 'Information' : 'Neutral'} hideStateIcon>
                      {cell.kind === 'code' ? 'Python' : 'Markdown'}
                    </Tag>
                    {result && cell.kind === 'code' && (
                      <Tag design={result.ok ? 'Positive' : 'Negative'} hideStateIcon>
                        {result.fuelUsed.toLocaleString()} fuel
                      </Tag>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    {cell.kind === 'code' ? (
                      <button
                        type="button"
                        className="ide-chip"
                        disabled={isKernelRunning}
                        onClick={() => void onRunCell(index)}
                        title="Run cell (Shift+Enter)"
                        data-testid={`cell-run-${cell.id}`}
                      >
                        ▶ Run (Shift+Enter)
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="ide-chip"
                        onClick={() =>
                          setEditingMarkdownIds((prev) => ({
                            ...prev,
                            [cell.id]: !prev[cell.id],
                          }))
                        }
                        data-testid={`cell-toggle-md-${cell.id}`}
                      >
                        {isEditingMd ? 'Preview' : 'Edit'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="ide-chip"
                      disabled={index === 0}
                      onClick={() => handleMoveCell(index, -1)}
                      aria-label="Move cell up"
                      title="Move cell up"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="ide-chip"
                      disabled={index === cells.length - 1}
                      onClick={() => handleMoveCell(index, 1)}
                      aria-label="Move cell down"
                      title="Move cell down"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="ide-chip"
                      onClick={() => handleDeleteCell(index)}
                      aria-label="Delete cell"
                      title="Delete cell"
                    >
                      ×
                    </button>
                  </div>
                </div>

                {/* Cell Body: Multi-Line Auto-Growing Code Editor OR Markdown Preview */}
                <div style={{ display: 'flex', alignItems: 'stretch' }}>
                  <div
                    aria-hidden="true"
                    style={{
                      width: 56,
                      flexShrink: 0,
                      padding: '12px 8px',
                      textAlign: 'right',
                      fontFamily: 'var(--ide-mono)',
                      fontSize: 11,
                      color: isActive ? 'var(--ide-brand)' : 'var(--ide-gutter-fg)',
                      background: 'var(--ide-gutter-bg)',
                      borderRight: '1px solid var(--ide-border)',
                      userSelect: 'none',
                    }}
                  >
                    {cell.kind === 'code' ? `In ${gutterCounter}` : 'Md'}
                  </div>

                  <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'stretch' }}>
                    {cell.kind === 'code' || isEditingMd ? (
                      <>
                        {cell.kind === 'code' && (
                          <div
                            aria-hidden="true"
                            style={{
                              padding: '12px 8px 12px 10px',
                              textAlign: 'right',
                              fontFamily: 'var(--ide-mono)',
                              fontSize: 12.5,
                              lineHeight: '21px',
                              color: 'var(--ide-gutter-fg)',
                              background: 'var(--ide-editor-bg)',
                              borderRight: '1px solid rgba(128,128,128,0.14)',
                              userSelect: 'none',
                              flexShrink: 0,
                              minWidth: 34,
                            }}
                          >
                            {Array.from({ length: lineCount }, (_, i) => (
                              <div key={i}>{i + 1}</div>
                            ))}
                          </div>
                        )}
                        <textarea
                          ref={(el) => {
                            textareaRefs.current[cell.id] = el;
                          }}
                          aria-label={
                            cell.kind === 'code'
                              ? `Python code cell ${index + 1}`
                              : `Markdown cell ${index + 1}`
                          }
                          data-testid={`cell-editor-${cell.id}`}
                          value={cell.source}
                          rows={lineCount}
                          spellCheck={cell.kind === 'markdown'}
                          onFocus={() => setActiveCellId(cell.id)}
                          onChange={(e) => {
                            const el = e.currentTarget;
                            el.style.height = 'auto';
                            el.style.height = `${Math.max(lineCount * 21 + 24, el.scrollHeight)}px`;
                            handleUpdateSource(index, el.value);
                          }}
                          onKeyDown={(e) => void handleCellKeyDown(e, cell, index)}
                          placeholder={
                            cell.kind === 'code'
                              ? '# Write Python code (Shift+Enter to run)...'
                              : '## Write Markdown notes (Shift+Enter to preview)...'
                          }
                          style={{
                            display: 'block',
                            width: '100%',
                            minHeight: `${lineCount * 21 + 24}px`,
                            border: 'none',
                            outline: 'none',
                            resize: 'none',
                            overflowY: 'hidden',
                            overflowX: 'auto',
                            whiteSpace: cell.kind === 'code' ? 'pre' : 'pre-wrap',
                            padding: '12px 14px',
                            background: 'var(--ide-editor-bg)',
                            color: 'var(--ide-text)',
                            fontFamily: 'var(--ide-mono)',
                            fontSize: 13,
                            lineHeight: '21px',
                            boxSizing: 'border-box',
                          }}
                        />
                      </>
                    ) : (
                      <div
                        role="button"
                        tabIndex={0}
                        data-testid={`cell-md-preview-${cell.id}`}
                        onClick={() => {
                          setActiveCellId(cell.id);
                          setEditingMarkdownIds((prev) => ({ ...prev, [cell.id]: true }));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setActiveCellId(cell.id);
                            setEditingMarkdownIds((prev) => ({ ...prev, [cell.id]: true }));
                          }
                        }}
                        title="Click to edit Markdown"
                        style={{
                          flex: 1,
                          padding: '14px 18px',
                          cursor: 'text',
                          background: 'var(--ide-surface)',
                          lineHeight: 1.6,
                        }}
                      >
                        <MarkdownPreview source={cell.source} />
                      </div>
                    )}
                  </div>
                </div>

                {/* Rich Cell Output Section */}
                {cell.kind === 'code' && result && (
                  <div
                    data-testid={`cell-output-${cell.id}`}
                    style={{
                      display: 'flex',
                      alignItems: 'stretch',
                      borderTop: '1px solid var(--ide-border)',
                      background: 'var(--ide-surface-subtle)',
                      borderBottomLeftRadius: 5,
                      borderBottomRightRadius: 7,
                    }}
                  >
                    <div
                      aria-hidden="true"
                      style={{
                        width: 56,
                        flexShrink: 0,
                        padding: '12px 8px',
                        textAlign: 'right',
                        fontFamily: 'var(--ide-mono)',
                        fontSize: 11,
                        color: result.ok ? 'var(--ide-brand)' : 'var(--ide-negative)',
                        background: 'var(--ide-gutter-bg)',
                        borderRight: '1px solid var(--ide-border)',
                        userSelect: 'none',
                      }}
                    >
                      {result.executionCount !== undefined && result.executionCount !== null
                        ? `Out[${result.executionCount}]`
                        : 'Out'}
                    </div>

                    <div style={{ flex: 1, minWidth: 0, padding: '10px 14px' }}>
                      {/* stdout */}
                      {result.stdout.length > 0 && (
                        <pre
                          className="ide-pre"
                          data-testid={`cell-stdout-${cell.id}`}
                          style={{ marginBottom: 8, maxHeight: 460 }}
                        >
                          {result.stdout.join('\n')}
                        </pre>
                      )}

                      {/* resultText */}
                      {result.resultText !== undefined &&
                        result.resultText !== null &&
                        result.resultText !== '' && (
                          <pre
                            data-testid={`cell-result-${cell.id}`}
                            style={{
                              margin: '0 0 6px',
                              padding: '7px 10px',
                              borderRadius: 6,
                              border: '1px solid var(--ide-brand)',
                              background: 'var(--ide-editor-bg)',
                              color: 'var(--ide-text)',
                              fontFamily: 'var(--ide-mono)',
                              fontSize: 12,
                              whiteSpace: 'pre-wrap',
                              wordBreak: 'break-word',
                            }}
                          >
                            {result.resultText}
                          </pre>
                        )}

                      {/* Rich HTML DataFrame Tables */}
                      {result.tables?.map((tbl, tIdx) => (
                        <DataFrameTable key={`${tbl.title ?? 'table'}-${tIdx}`} table={tbl} />
                      ))}

                      {/* Inline Pure-SVG Charts */}
                      {result.charts?.map((chart, cIdx) => (
                        <SvgChartOutput key={`${chart.title}-${cIdx}`} chart={chart} />
                      ))}

                      {/* Python Traceback Error Box */}
                      {!result.ok && result.error && (
                        <div
                          role="alert"
                          data-testid={`cell-error-${cell.id}`}
                          style={{
                            marginTop: 6,
                            border: '1px solid var(--ide-negative)',
                            borderLeft: '4px solid var(--ide-negative)',
                            borderRadius: 6,
                            background: 'rgba(204, 25, 25, 0.08)',
                            padding: '8px 10px',
                          }}
                        >
                          <div
                            style={{
                              fontSize: 11.5,
                              fontWeight: 700,
                              color: 'var(--ide-negative)',
                              marginBottom: 4,
                            }}
                          >
                            Python Traceback
                          </div>
                          <pre
                            style={{
                              margin: 0,
                              fontFamily: 'var(--ide-mono)',
                              fontSize: 12,
                              color: 'var(--ide-negative)',
                              whiteSpace: 'pre-wrap',
                              wordBreak: 'break-word',
                            }}
                          >
                            {result.error}
                          </pre>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </article>
            );
          })
        )}

        {/* Quick-Add Cell Footer inside the unified notebook scroll */}
        <div
          style={{
            flex: '0 0 auto',
            display: 'flex',
            justifyContent: 'center',
            gap: 8,
            padding: '8px 0 4px',
            opacity: 0.9,
          }}
        >
          <button
            type="button"
            className="ide-chip"
            onClick={() => handleAddCell('code')}
          >
            + Add Code Cell
          </button>
          <button
            type="button"
            className="ide-chip"
            onClick={() => handleAddCell('markdown')}
          >
            + Add Markdown Cell
          </button>
        </div>
      </div>
    </section>
  );
}
