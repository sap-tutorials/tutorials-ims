import { useEffect, useMemo, useRef, useState } from 'react';
import { EditorState, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { bracketMatching, foldGutter, foldKeymap } from '@codemirror/language';
import { linter, lintGutter, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import { searchKeymap } from '@codemirror/search';
import { fallbackHighlight } from '../lib/highlighter';
import { platformClient } from '../lib/platform-client';
import { usePlatformStore } from '../store/usePlatformStore';
import type { HighlightSpan, PlatformDiagnostic } from '../types/platform';
import { CalcViewGraphicalEditor } from './CalcViewGraphicalEditor';

function languageLabelForFile(name?: string): string {
  const low = (name ?? '').toLowerCase();
  if (low.endsWith('.hdbcalculationview')) return 'Graphical Calculation View Editor';
  if (low.endsWith('.cds')) return 'CDS';
  if (low.endsWith('.js') || low.endsWith('.mjs')) return 'JavaScript';
  if (low.endsWith('.ts') || low.endsWith('.tsx')) return 'TypeScript';
  if (low.endsWith('.py')) return 'Python';
  if (low.endsWith('.csv')) return 'CSV';
  if (low.endsWith('.json')) return 'JSON';
  if (low.endsWith('.yaml') || low.endsWith('.yml')) return 'YAML';
  if (
    low.endsWith('.hdbview') ||
    low.endsWith('.hdbprocedure') ||
    low.endsWith('.hdbtable') ||
    low.endsWith('.sql')
  ) {
    return 'SAP HANA SQL';
  }
  if (low.endsWith('.xml') || low.endsWith('.edmx')) return 'XML';
  if (low.endsWith('.sh')) return 'Shell';
  return 'Text';
}

const setHighlightEffect = StateEffect.define<DecorationSet>();

const markCache = new Map<string, Decoration>();
function markForKind(kind: string): Decoration {
  let deco = markCache.get(kind);
  if (!deco) {
    deco = Decoration.mark({ class: `tok-${kind}` });
    markCache.set(kind, deco);
  }
  return deco;
}

const semanticHighlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setHighlightEffect)) deco = e.value;
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

function spansToDecorations(spans: HighlightSpan[], docLen: number): DecorationSet {
  const ranges = spans
    .filter((s) => s.startUtf16 >= 0 && s.endUtf16 > s.startUtf16 && s.endUtf16 <= docLen)
    .sort((a, b) => a.startUtf16 - b.startUtf16 || a.endUtf16 - b.endUtf16)
    .map((s) => markForKind(s.kind).range(s.startUtf16, s.endUtf16));
  return Decoration.set(ranges, true);
}

export function EditorPane() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const suppressSyncRef = useRef(false);
  const highlightSeqRef = useRef(0);

  const [cursorPos, setCursorPos] = useState({ line: 1, col: 1 });

  const files = usePlatformStore((s) => s.files);
  const openTabs = usePlatformStore((s) => s.openTabs);
  const activeFile = usePlatformStore((s) => s.activeFile);
  const diagnostics = usePlatformStore((s) => s.diagnostics);
  const pendingCursorTarget = usePlatformStore((s) => s.pendingCursorTarget);

  const selectFile = usePlatformStore((s) => s.selectFile);
  const closeTab = usePlatformStore((s) => s.closeTab);
  const updateFileContent = usePlatformStore((s) => s.updateFileContent);
  const runActiveRuntime = usePlatformStore((s) => s.runActiveRuntime);
  const clearPendingCursorTarget = usePlatformStore((s) => s.clearPendingCursorTarget);

  const currentFile = useMemo(
    () => files.find((f) => f.name === activeFile) ?? files[0],
    [files, activeFile]
  );

  const isCalcView = Boolean(currentFile?.name.toLowerCase().endsWith('.hdbcalculationview'));
  const languageLabel = languageLabelForFile(currentFile?.name);

  const activeDiagnostics = useMemo(
    () => diagnostics.filter((d) => !d.file || d.file === currentFile?.name),
    [diagnostics, currentFile?.name]
  );

  const activeDiagRef = useRef<PlatformDiagnostic[]>(activeDiagnostics);
  activeDiagRef.current = activeDiagnostics;

  const activeFileRef = useRef<string>(activeFile);
  activeFileRef.current = activeFile;

  const applyHighlight = (view: EditorView, fileName: string, content: string) => {
    const seq = ++highlightSeqRef.current;
    // Instant client-side syntax highlight first
    const localSpans = fallbackHighlight(fileName, content);
    view.dispatch({
      effects: setHighlightEffect.of(spansToDecorations(localSpans, view.state.doc.length)),
    });
    // Upgrade with WASM highlightSourceJson when non-empty
    void platformClient
      .highlight(fileName, content)
      .then(({ data }) => {
        if (seq !== highlightSeqRef.current || !viewRef.current) return;
        if (Array.isArray(data?.spans) && data.spans.length > 0) {
          viewRef.current.dispatch({
            effects: setHighlightEffect.of(
              spansToDecorations(data.spans, viewRef.current.state.doc.length)
            ),
          });
        }
      })
      .catch(() => {
        // Keep local fallback highlight
      });
  };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const cmLinter = linter((view) => {
      const out: CmDiagnostic[] = [];
      for (const d of activeDiagRef.current) {
        const lineNum = Math.max(1, Math.min(view.state.doc.lines, d.line ?? 1));
        const ln = view.state.doc.line(lineNum);
        const colOffset = Math.max(0, (d.column ?? 1) - 1);
        const from = Math.min(ln.to, ln.from + colOffset);
        const to = Math.min(ln.to, Math.max(from + 1, ln.to));
        const sev =
          d.severity === 'error' ? 'error' : d.severity === 'warning' ? 'warning' : 'info';
        out.push({
          from,
          to,
          severity: sev,
          message: `${d.code ? `[${d.code}] ` : ''}${d.message}`,
        });
      }
      return out;
    });

    const state = EditorState.create({
      doc: currentFile?.content ?? '',
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        drawSelection(),
        history(),
        foldGutter(),
        bracketMatching(),
        closeBrackets(),
        lintGutter(),
        cmLinter,
        semanticHighlightField,
        keymap.of([
          {
            key: 'F9',
            run: () => {
              void runActiveRuntime();
              return true;
            },
          },
          {
            key: 'Mod-Enter',
            run: () => {
              void runActiveRuntime();
              return true;
            },
          },
          indentWithTab,
          ...closeBracketsKeymap,
          ...searchKeymap,
          ...foldKeymap,
          ...historyKeymap,
          ...defaultKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.selectionSet) {
            const head = update.state.selection.main.head;
            const ln = update.state.doc.lineAt(head);
            setCursorPos({ line: ln.number, col: head - ln.from + 1 });
          }
          if (update.docChanged && !suppressSyncRef.current) {
            const nextText = update.state.doc.toString();
            const fName = activeFileRef.current;
            updateFileContent(fName, nextText);
            applyHighlight(update.view, fName, nextText);
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    if (currentFile && !currentFile.name.toLowerCase().endsWith('.hdbcalculationview')) {
      applyHighlight(view, currentFile.name, currentFile.content);
    }

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync editor content when active file or external reset changes
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !currentFile || isCalcView) return;
    const currentDoc = view.state.doc.toString();
    if (currentDoc !== currentFile.content) {
      suppressSyncRef.current = true;
      view.dispatch({
        changes: { from: 0, to: currentDoc.length, insert: currentFile.content },
      });
      suppressSyncRef.current = false;
    }
    applyHighlight(view, currentFile.name, currentFile.content);
    view.requestMeasure();
  }, [currentFile?.name, currentFile?.content, isCalcView]);

  // Jump to diagnostic line/col when requested
  useEffect(() => {
    const view = viewRef.current;
    if (!view || isCalcView || !pendingCursorTarget || pendingCursorTarget.file !== activeFile) return;
    const lineNum = Math.max(1, Math.min(view.state.doc.lines, pendingCursorTarget.line));
    const ln = view.state.doc.line(lineNum);
    const pos = Math.min(ln.to, ln.from + Math.max(0, pendingCursorTarget.column - 1));
    view.dispatch({
      selection: { anchor: pos },
      scrollIntoView: true,
    });
    view.focus();
    clearPendingCursorTarget();
  }, [pendingCursorTarget, activeFile, isCalcView, clearPendingCursorTarget]);

  const errCount = activeDiagnostics.filter((d) => d.severity === 'error').length;
  const warnCount = activeDiagnostics.filter((d) => d.severity === 'warning').length;

  return (
    <section
      className="ide-editor-pane"
      style={{ flex: 1, minHeight: 0 }}
      aria-label={isCalcView ? 'Graphical Calculation View Editor' : 'Code Editor'}
      data-testid="editor-pane"
    >
      <div className="ide-file-tabs" role="tablist" aria-label="Open Files">
        {openTabs.map((tabName) => {
          const isActive = tabName === activeFile;
          return (
            <div
              key={tabName}
              role="tab"
              aria-selected={isActive}
              className={`ide-file-tab${isActive ? ' active' : ''}`}
              onClick={() => selectFile(tabName)}
            >
              <span>{tabName}</span>
              {openTabs.length > 1 && (
                <button
                  type="button"
                  className="ide-file-tab-close"
                  aria-label={`Close ${tabName}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tabName);
                  }}
                >
                  ×
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div className="ide-editor-meta">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <span>{currentFile?.name ?? ''}</span>
          <span className="ide-tree-badge" data-testid="editor-language-pill">
            {languageLabel}
          </span>
        </span>
        <span>
          {!isCalcView && (
            <>
              Ln {cursorPos.line}, Col {cursorPos.col} ·{' '}
            </>
          )}
          <span style={{ color: errCount > 0 ? 'var(--ide-negative)' : undefined }}>
            {errCount} err
          </span>{' '}
          ·{' '}
          <span style={{ color: warnCount > 0 ? 'var(--ide-warning)' : undefined }}>
            {warnCount} warn
          </span>{' '}
          · F9 / Ctrl+Enter to Run
        </span>
      </div>

      {isCalcView && currentFile && (
        <CalcViewGraphicalEditor
          fileName={currentFile.name}
          xmlContent={currentFile.content}
          workspaceFiles={files}
          onChangeXml={(xml) => updateFileContent(currentFile.name, xml)}
          onRunPreview={() => void runActiveRuntime()}
        />
      )}

      <div
        ref={hostRef}
        className="ide-cm-host"
        style={{ display: isCalcView ? 'none' : undefined }}
        data-testid="codemirror-host"
      />
    </section>
  );
}
