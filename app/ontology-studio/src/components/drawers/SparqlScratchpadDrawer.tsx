import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type * as Monaco from 'monaco-editor';
import { BusyIndicator } from '@ui5/webcomponents-react/BusyIndicator';
import { Button } from '@ui5/webcomponents-react/Button';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Tag } from '@ui5/webcomponents-react/Tag';
import { Text } from '@ui5/webcomponents-react/Text';
import type { SelectPropTypes } from '@ui5/webcomponents-react/Select';
import playIcon from '@ui5/webcomponents-icons/dist/play.js';
import declineIcon from '@ui5/webcomponents-icons/dist/decline.js';
import copyIcon from '@ui5/webcomponents-icons/dist/copy.js';
import downloadIcon from '@ui5/webcomponents-icons/dist/download.js';
import refreshIcon from '@ui5/webcomponents-icons/dist/refresh.js';
import commandLineIcon from '@ui5/webcomponents-icons/dist/command-line-interfaces.js';
import { compactIri, IRI_RE } from '@tutorials/ontology/constants.js';
import {
  runPublicOntologySparqlApi,
  runAdminOntologySparqlApi,
  type OntologySparqlResponse,
} from '../../api/ontology-api';
import { useOntologyStore } from '../../store/useOntologyStore';
import { useHorizonTheme } from '../../lib/theme';
import {
  HORIZON_DARK_THEME,
  HORIZON_LIGHT_THEME,
} from '../../editor/turtle-language';
import {
  SPARQL_LANGUAGE_ID,
  registerSparqlLanguage,
  registerSparqlCompletionProvider,
} from '../../editor/sparql-language';
import {
  SPARQL_PRESETS,
  classifySparqlQuery,
  parseSparqlRows,
  formatResultsAsCsv,
  formatResultsAsJson,
} from '../../lib/sparql-presets';
import ConstructMiniGraph from './ConstructMiniGraph';

export interface SparqlScratchpadDrawerProps {
  open: boolean;
  height: number;
  onResizeHeight: (nextHeight: number) => void;
  onClose: () => void;
}

type ExecutionMode = 'public' | 'admin';
type ConstructViewTab = 'turtle' | 'minigraph';

const ADMIN_ACCEPT_MIMES = [
  { value: 'application/sparql-results+json', label: 'SPARQL JSON (SELECT / ASK)', kind: 'tabular' as const },
  { value: 'text/turtle', label: 'Turtle (CONSTRUCT / DESCRIBE)', kind: 'graph' as const },
  { value: 'application/n-triples', label: 'N-Triples (CONSTRUCT / DESCRIBE)', kind: 'graph' as const },
  { value: 'application/ld+json', label: 'JSON-LD (CONSTRUCT / DESCRIBE)', kind: 'graph' as const },
  { value: 'application/rdf+xml', label: 'RDF/XML (CONSTRUCT / DESCRIBE)', kind: 'graph' as const },
] as const;

function getGraphFormatLabel(acceptMime: string | null | undefined): string {
  const mime = (acceptMime || '').toLowerCase();
  if (mime.includes('n-triples')) return 'N-Triples';
  if (mime.includes('ld+json')) return 'JSON-LD';
  if (mime.includes('rdf+xml')) return 'RDF/XML';
  return 'Turtle';
}

function triggerTextDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export default function SparqlScratchpadDrawer({
  open,
  height,
  onResizeHeight,
  onClose,
}: SparqlScratchpadDrawerProps) {
  const { isDark } = useHorizonTheme();

  const activeSlug = useOntologyStore((s) => s.activeSlug);
  const mode = useOntologyStore((s) => s.mode);
  const session = useOntologyStore((s) => s.session);
  const prefixes = useOntologyStore((s) => s.prefixes);
  const classes = useOntologyStore((s) => s.classes);
  const objectProperties = useOntologyStore((s) => s.objectProperties);
  const sparqlQueryRequest = useOntologyStore((s) => s.sparqlQueryRequest);
  const clearSparqlQueryRequest = useOntologyStore((s) => s.clearSparqlQueryRequest);
  const requestFocusIri = useOntologyStore((s) => s.requestFocusIri);
  const selectWorkspace = useOntologyStore((s) => s.selectWorkspace);

  const canUseAdminSparql = mode === 'admin' && session.canEditOntology;

  const [selectedPresetId, setSelectedPresetId] = useState<string>(SPARQL_PRESETS[0].id);
  const [query, setQuery] = useState<string>(SPARQL_PRESETS[0].query);
  const [execMode, setExecMode] = useState<ExecutionMode>('public');
  const [adminAcceptMime, setAdminAcceptMime] = useState<string>('application/sparql-results+json');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<OntologySparqlResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showRewritten, setShowRewritten] = useState(false);
  const [constructTab, setConstructTab] = useState<ConstructViewTab>('turtle');
  const [pendingUpdateConfirm, setPendingUpdateConfirm] = useState(false);
  const [adminUpdateCompleted, setAdminUpdateCompleted] = useState(false);
  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);
  const [editorReady, setEditorReady] = useState(false);

  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<typeof Monaco | null>(null);
  const isSettingValueRef = useRef(false);
  const queryRef = useRef(query);
  const runHandlerRef = useRef<() => void>(() => {});
  const abortCtrlRef = useRef<AbortController | null>(null);
  const resizeDragRef = useRef<{ startY: number; startHeight: number } | null>(null);

  queryRef.current = query;

  const queryKind = useMemo(() => classifySparqlQuery(query), [query]);

  // Keep Admin Accept MIME compatible whenever query kind switches
  useEffect(() => {
    if (queryKind === 'SELECT' || queryKind === 'ASK') {
      if (adminAcceptMime !== 'application/sparql-results+json') {
        setAdminAcceptMime('application/sparql-results+json');
      }
    } else if (queryKind === 'CONSTRUCT' || queryKind === 'DESCRIBE') {
      if (adminAcceptMime === 'application/sparql-results+json') {
        setAdminAcceptMime('text/turtle');
      }
    }
  }, [queryKind, adminAcceptMime]);

  // Reset to public guard if user loses admin privileges
  useEffect(() => {
    if (!canUseAdminSparql && execMode === 'admin') {
      setExecMode('public');
      setPendingUpdateConfirm(false);
    }
  }, [canUseAdminSparql, execMode]);

  // Abort in-flight query and reset results when switching workspace
  useEffect(() => {
    abortCtrlRef.current?.abort();
    abortCtrlRef.current = null;
    setRunning(false);
    setResult(null);
    setErrorMsg(null);
    setPendingUpdateConfirm(false);
    setAdminUpdateCompleted(false);
  }, [activeSlug]);

  // Apply 1-click query requests from Class Card / Inspector
  useEffect(() => {
    if (!sparqlQueryRequest) return;
    setQuery(sparqlQueryRequest.query);
    setSelectedPresetId('__custom__');
    setErrorMsg(null);
    setPendingUpdateConfirm(false);
    clearSparqlQueryRequest();
  }, [sparqlQueryRequest, clearSparqlQueryRequest]);

  // Sync query state into Monaco when changed externally (preset or 1-click request)
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const model = editor.getModel();
    if (!model) return;
    if (model.getValue() !== query) {
      isSettingValueRef.current = true;
      try {
        model.setValue(query);
      } finally {
        isSettingValueRef.current = false;
      }
    }
  }, [query, editorReady]);

  // Sync Horizon light/dark theme to Monaco
  useEffect(() => {
    if (!monacoRef.current) return;
    monacoRef.current.editor.setTheme(isDark ? HORIZON_DARK_THEME : HORIZON_LIGHT_THEME);
  }, [isDark, editorReady]);

  // Drag-to-resize bottom drawer height
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const drag = resizeDragRef.current;
      if (!drag) return;
      const deltaY = drag.startY - e.clientY;
      const maxH = Math.max(300, Math.round(window.innerHeight * 0.65));
      const nextH = Math.min(maxH, Math.max(200, drag.startHeight + deltaY));
      onResizeHeight(nextH);
    };
    const onPointerUp = () => {
      resizeDragRef.current = null;
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [onResizeHeight]);

  // Lazy-mount Monaco SPARQL 1.1 editor when drawer opens
  useEffect(() => {
    if (!open) return;
    let disposed = false;
    let contentDisposable: Monaco.IDisposable | null = null;
    let completionDisposable: Monaco.IDisposable | null = null;
    let resizeObserver: ResizeObserver | null = null;

    async function mountSparqlMonaco() {
      const [monaco, { default: EditorWorker }] = await Promise.all([
        import('monaco-editor/esm/vs/editor/edcore.main.js'),
        import('monaco-editor/esm/vs/editor/editor.worker?worker'),
      ]);
      if (disposed || !editorHostRef.current) return;

      const win = window as unknown as {
        MonacoEnvironment?: { getWorker: () => Worker };
      };
      if (!win.MonacoEnvironment) {
        win.MonacoEnvironment = {
          getWorker: () => new EditorWorker(),
        };
      }

      monacoRef.current = monaco;
      registerSparqlLanguage(monaco);

      completionDisposable = registerSparqlCompletionProvider(monaco, () => {
        const s = useOntologyStore.getState();
        return {
          prefixes: s.prefixes,
          classes: s.classes,
          objectProperties: s.objectProperties,
          datatypeProperties: s.datatypeProperties,
        };
      });

      const editor = monaco.editor.create(editorHostRef.current, {
        value: queryRef.current,
        language: SPARQL_LANGUAGE_ID,
        theme: isDark ? HORIZON_DARK_THEME : HORIZON_LIGHT_THEME,
        fontSize: 12.5,
        lineNumbers: 'on',
        minimap: { enabled: false },
        wordWrap: 'off',
        scrollBeyondLastLine: false,
        automaticLayout: false,
        tabSize: 2,
        insertSpaces: true,
        quickSuggestions: { other: true, comments: false, strings: false },
      });

      editorRef.current = editor;
      setEditorReady(true);

      // Ctrl+Enter / Cmd+Enter runs the active SPARQL query
      if (typeof editor.addCommand === 'function' && monaco.KeyMod && monaco.KeyCode) {
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
          runHandlerRef.current();
        });
      }

      contentDisposable = editor.onDidChangeModelContent(() => {
        if (isSettingValueRef.current) return;
        const m = editor.getModel();
        if (!m) return;
        setQuery(m.getValue());
        setPendingUpdateConfirm(false);
      });

      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(() => {
          editor.layout();
        });
        resizeObserver.observe(editorHostRef.current);
      }
    }

    void mountSparqlMonaco();

    return () => {
      disposed = true;
      resizeObserver?.disconnect();
      contentDisposable?.dispose();
      completionDisposable?.dispose();
      editorRef.current?.dispose();
      editorRef.current = null;
      setEditorReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const executeQuery = useCallback(
    async (opts?: { confirmedUpdate?: boolean }) => {
      const currentQuery = queryRef.current.trim();
      if (!currentQuery) {
        setErrorMsg('Enter a SPARQL 1.1 query before running.');
        return;
      }

      const isAdminExec = execMode === 'admin' && canUseAdminSparql;
      const detectedKind = classifySparqlQuery(currentQuery);
      const isUpdate = detectedKind === 'UPDATE';

      if (isAdminExec && isUpdate && !opts?.confirmedUpdate) {
        setPendingUpdateConfirm(true);
        setErrorMsg(null);
        return;
      }

      setPendingUpdateConfirm(false);
      setAdminUpdateCompleted(false);
      abortCtrlRef.current?.abort();
      const ctrl = new AbortController();
      abortCtrlRef.current = ctrl;

      setRunning(true);
      setErrorMsg(null);
      try {
        let resp: OntologySparqlResponse;
        if (isAdminExec) {
          // Enforce compatible Accept MIME per classified query kind:
          // SELECT/ASK always use SPARQL JSON; CONSTRUCT/DESCRIBE default to text/turtle.
          const isGraphQuery = detectedKind === 'CONSTRUCT' || detectedKind === 'DESCRIBE';
          const isTabularQuery = detectedKind === 'SELECT' || detectedKind === 'ASK';
          const effectiveMime = isTabularQuery
            ? 'application/sparql-results+json'
            : isGraphQuery && adminAcceptMime === 'application/sparql-results+json'
              ? 'text/turtle'
              : adminAcceptMime;
          resp = await runAdminOntologySparqlApi(
            {
              slug: activeSlug,
              query: currentQuery,
              acceptMime: effectiveMime,
            },
            ctrl.signal
          );
          if (resp.queryType === 'UPDATE' || isUpdate) {
            setAdminUpdateCompleted(true);
          }
        } else {
          resp = await runPublicOntologySparqlApi(
            {
              slug: activeSlug,
              query: currentQuery,
            },
            ctrl.signal
          );
        }

        if (ctrl.signal.aborted) return;
        setResult(resp);
        setShowRewritten(false);
      } catch (err) {
        if (ctrl.signal.aborted) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setResult(null);
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        if (!ctrl.signal.aborted) {
          setRunning(false);
        }
      }
    },
    [activeSlug, adminAcceptMime, canUseAdminSparql, execMode]
  );

  runHandlerRef.current = () => {
    void executeQuery();
  };

  useEffect(() => {
    return () => {
      abortCtrlRef.current?.abort();
    };
  }, []);

  const focusableIris = useMemo(() => {
    const set = new Set<string>();
    for (const c of classes) set.add(c.iri);
    for (const p of objectProperties) set.add(p.iri);
    return set;
  }, [classes, objectProperties]);

  const parsedRows = useMemo(() => parseSparqlRows(result?.rows), [result?.rows]);

  const isAskResult = result?.queryType === 'ASK';
  const askBoolean = useMemo(() => {
    if (!isAskResult) return null;
    const first = parsedRows[0]?.[0]?.toLowerCase();
    if (first === 'true') return true;
    if (first === 'false') return false;
    return null;
  }, [isAskResult, parsedRows]);

  const isConstructOrDescribe =
    result?.queryType === 'CONSTRUCT' || result?.queryType === 'DESCRIBE';

  const handlePresetChange: SelectPropTypes['onChange'] = (e) => {
    const presetId = e.detail.selectedOption?.dataset.preset;
    if (!presetId) return;
    setSelectedPresetId(presetId);
    const preset = SPARQL_PRESETS.find((p) => p.id === presetId);
    if (preset) {
      setQuery(preset.query);
      setPendingUpdateConfirm(false);
      setErrorMsg(null);
    }
  };

  const handleCopyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedNotice(label);
      window.setTimeout(() => setCopiedNotice(null), 1600);
    } catch {
      // Clipboard API unavailable
    }
  };

  if (!open) return null;

  return (
    <section
      className="sparql-drawer"
      style={{ height: `${height}px` }}
      aria-label="SPARQL 1.1 Scratchpad"
      data-testid="sparql-scratchpad-drawer"
    >
      {/* Horizontal Drag Resize Handle */}
      <div
        className="sparql-resize-handle"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize SPARQL Scratchpad height"
        tabIndex={0}
        onPointerDown={(e) => {
          resizeDragRef.current = { startY: e.clientY, startHeight: height };
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') onResizeHeight(Math.min(540, height + 24));
          if (e.key === 'ArrowDown') onResizeHeight(Math.max(200, height - 24));
        }}
      />

      {/* Scratchpad Toolbar */}
      <div className="sparql-toolbar">
        <div className="sparql-toolbar-left">
          <span className="sparql-title">
            <span className="pane-title-text">SPARQL 1.1 Scratchpad</span>
          </span>

          <Select
            aria-label="SPARQL Query Presets"
            className="sparql-preset-select"
            data-testid="sparql-preset-select"
            onChange={handlePresetChange}
          >
            {selectedPresetId === '__custom__' && (
              <Option data-preset="__custom__" selected>
                Custom / Generated Query
              </Option>
            )}
            {SPARQL_PRESETS.map((p) => (
              <Option
                key={p.id}
                data-preset={p.id}
                selected={p.id === selectedPresetId}
              >
                [{p.tag}] {p.label}
              </Option>
            ))}
          </Select>

          {canUseAdminSparql ? (
            <div className="canvas-tool-group" role="group" aria-label="SPARQL Execution Mode">
              <button
                type="button"
                className={`canvas-seg-btn ${execMode === 'public' ? 'canvas-seg-btn-active' : ''}`}
                aria-pressed={execMode === 'public'}
                title="Read-only SELECT / ASK / CONSTRUCT (LIMIT ≤ 100)"
                data-testid="sparql-mode-public"
                onClick={() => {
                  setExecMode('public');
                  setPendingUpdateConfirm(false);
                }}
              >
                Read-Only (Public Guard)
              </button>
              <button
                type="button"
                className={`canvas-seg-btn ${execMode === 'admin' ? 'canvas-seg-btn-active' : ''}`}
                aria-pressed={execMode === 'admin'}
                title="Full Admin SPARQL 1.1 (SELECT / CONSTRUCT / DESCRIBE / ASK / UPDATE)"
                data-testid="sparql-mode-admin"
                onClick={() => setExecMode('admin')}
              >
                Admin SPARQL 1.1
              </button>
            </div>
          ) : (
            <Tag
              design="Information"
              colorScheme="6"
              title="Public mode supports read-only SELECT, ASK, and CONSTRUCT queries (LIMIT ≤ 100). DESCRIBE and UPDATE require Admin mode."
              data-testid="sparql-guard-badge"
            >
              Read-only SELECT / ASK / CONSTRUCT (LIMIT ≤ 100)
            </Tag>
          )}

          {canUseAdminSparql && execMode === 'admin' && (
            <Select
              key={queryKind}
              aria-label="Admin Accept MIME Type"
              className="sparql-mime-select"
              data-testid="sparql-mime-select"
              onChange={(e) => {
                const mime = e.detail.selectedOption?.dataset.mime;
                if (mime) setAdminAcceptMime(mime);
              }}
            >
              {ADMIN_ACCEPT_MIMES.filter((m) => {
                if (queryKind === 'SELECT' || queryKind === 'ASK') return m.kind === 'tabular';
                if (queryKind === 'CONSTRUCT' || queryKind === 'DESCRIBE') return m.kind === 'graph';
                return true;
              }).map((m) => (
                <Option
                  key={m.value}
                  data-mime={m.value}
                  selected={m.value === adminAcceptMime}
                >
                  {m.label}
                </Option>
              ))}
            </Select>
          )}
        </div>

        <div className="sparql-toolbar-right">
          <Button
            design="Emphasized"
            icon={playIcon}
            disabled={running}
            tooltip="Execute SPARQL query (Ctrl+Enter / ⌘Enter)"
            data-testid="sparql-run-btn"
            onClick={() => void executeQuery()}
          >
            {running ? 'Running…' : 'Run Query'}
          </Button>
          <Button
            design="Transparent"
            icon={declineIcon}
            tooltip="Close SPARQL Scratchpad (Alt+Shift+Q)"
            aria-label="Close SPARQL Scratchpad"
            data-testid="sparql-close-btn"
            onClick={onClose}
          />
        </div>
      </div>

      {/* Admin UPDATE Confirmation Gate */}
      {pendingUpdateConfirm && canUseAdminSparql && execMode === 'admin' && (
        <div className="sparql-update-confirm" data-testid="sparql-update-confirm">
          <MessageStrip design="Critical" hideCloseButton>
            <strong>SPARQL 1.1 UPDATE detected.</strong> Executing this statement will write
            directly to SAP HANA Cloud Knowledge Graph Engine named graphs (and sync a new CDS
            revision if targeting this workspace&apos;s TBox graph).
          </MessageStrip>
          <div className="sparql-update-confirm-actions">
            <Button
              design="Negative"
              icon={playIcon}
              data-testid="sparql-confirm-update-btn"
              onClick={() => void executeQuery({ confirmedUpdate: true })}
            >
              Confirm &amp; Execute UPDATE
            </Button>
            <Button
              design="Transparent"
              data-testid="sparql-cancel-update-btn"
              onClick={() => setPendingUpdateConfirm(false)}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {/* Split Editor + Results */}
      <div className="sparql-body">
        <div className="sparql-editor-pane">
          <div className="sparql-monaco-host" ref={editorHostRef}>
            {!editorReady && (
              <textarea
                className="sparql-fallback-textarea"
                aria-label="SPARQL Query Input"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPendingUpdateConfirm(false);
                }}
              />
            )}
          </div>
        </div>

        <div className="sparql-results-pane" data-testid="sparql-results-pane">
          {running ? (
            <div className="sparql-results-center">
              <BusyIndicator active size="M" text="Executing SPARQL 1.1 query…" />
            </div>
          ) : errorMsg ? (
            <div className="sparql-results-pad" data-testid="sparql-error-box">
              <MessageStrip design="Negative" hideCloseButton>
                {errorMsg}
              </MessageStrip>
            </div>
          ) : !result ? (
            <div className="sparql-results-center sparql-empty-hint">
              <Text>
                Select a preset (including <strong>#3480 SAP Naming Center</strong> queries) or
                click <strong>Run Query</strong> (<code>Ctrl+Enter</code>) to query the workspace
                TBox &amp; ABox named graphs.
              </Text>
            </div>
          ) : (
            <>
              {/* Result Meta Bar */}
              <div className="sparql-result-meta">
                <div className="sparql-result-meta-left">
                  <Tag design="Information" colorScheme="6" data-testid="sparql-query-type-tag">
                    {result.queryType}
                  </Tag>
                  {!isConstructOrDescribe && !isAskResult && result.queryType !== 'UPDATE' && (
                    <span className="sparql-meta-pill" data-testid="sparql-row-count">
                      {parsedRows.length} {parsedRows.length === 1 ? 'row' : 'rows'} ·{' '}
                      {result.columns.length} cols
                    </span>
                  )}
                  <span className="sparql-meta-pill" data-testid="sparql-latency-pill">
                    {result.latencyMs} ms
                  </span>
                  {result.limitApplied !== null && result.limitApplied !== undefined && (
                    <span className="sparql-meta-pill" data-testid="sparql-limit-pill">
                      LIMIT {result.limitApplied}
                    </span>
                  )}
                  {result.rewrittenQuery && (
                    <button
                      type="button"
                      className={`inspector-mini-toggle ${
                        showRewritten ? 'inspector-mini-toggle-active' : ''
                      }`}
                      data-testid="sparql-toggle-rewritten-btn"
                      onClick={() => setShowRewritten((v) => !v)}
                    >
                      {showRewritten ? 'Hide' : 'Show'} Rewritten Query
                    </button>
                  )}
                </div>

                <div className="sparql-result-meta-right">
                  {copiedNotice && <span className="sparql-copied-pill">{copiedNotice}</span>}
                  {!isConstructOrDescribe && !isAskResult && result.columns.length > 0 && (
                    <>
                      <Button
                        design="Transparent"
                        icon={copyIcon}
                        tooltip="Copy results as JSON"
                        data-testid="sparql-copy-json-btn"
                        onClick={() =>
                          void handleCopyText(
                            'Copied JSON',
                            formatResultsAsJson(result.columns, parsedRows)
                          )
                        }
                      >
                        JSON
                      </Button>
                      <Button
                        design="Transparent"
                        icon={downloadIcon}
                        tooltip="Download results as CSV"
                        data-testid="sparql-download-csv-btn"
                        onClick={() =>
                          triggerTextDownload(
                            `${activeSlug}-sparql-results.csv`,
                            formatResultsAsCsv(result.columns, parsedRows),
                            'text/csv;charset=utf-8'
                          )
                        }
                      >
                        CSV
                      </Button>
                    </>
                  )}
                  {isConstructOrDescribe && result.rawResponse && (
                    <Button
                      design="Transparent"
                      icon={copyIcon}
                      tooltip={`Copy ${getGraphFormatLabel(result.acceptMime)} output`}
                      data-testid="sparql-copy-turtle-btn"
                      onClick={() =>
                        void handleCopyText(
                          `Copied ${getGraphFormatLabel(result.acceptMime)}`,
                          result.rawResponse || ''
                        )
                      }
                    >
                      Copy {getGraphFormatLabel(result.acceptMime)}
                    </Button>
                  )}
                </div>
              </div>

              {/* Post-Admin-UPDATE Refresh CTA */}
              {adminUpdateCompleted && (
                <div className="sparql-update-done" data-testid="sparql-update-done-banner">
                  <MessageStrip design="Positive" hideCloseButton>
                    Admin SPARQL UPDATE completed. Refresh the workspace to sync any TBox graph
                    changes into the Visual Canvas and Turtle Editor.
                  </MessageStrip>
                  <Button
                    design="Emphasized"
                    icon={refreshIcon}
                    data-testid="sparql-refresh-workspace-btn"
                    onClick={() => {
                      setAdminUpdateCompleted(false);
                      void selectWorkspace(activeSlug);
                    }}
                  >
                    Refresh Workspace
                  </Button>
                </div>
              )}

              {/* Expandable AST-Guarded Rewritten Query */}
              {showRewritten && result.rewrittenQuery && (
                <pre className="sparql-rewritten-pre" data-testid="sparql-rewritten-query">
                  {result.rewrittenQuery}
                </pre>
              )}

              {/* ASK Boolean Result */}
              {isAskResult ? (
                <div className="sparql-ask-result" data-testid="sparql-ask-result">
                  <Tag
                    design={askBoolean ? 'Positive' : 'Negative'}
                    data-testid="sparql-ask-badge"
                  >
                    {askBoolean === null ? 'UNKNOWN' : askBoolean ? 'TRUE' : 'FALSE'}
                  </Tag>
                  <Text>
                    ASK query evaluated to <strong>{String(askBoolean)}</strong>.
                  </Text>
                </div>
              ) : isConstructOrDescribe ? (
                /* CONSTRUCT / DESCRIBE Dual View: Raw RDF Format + Mini-Graph */
                <div className="sparql-construct-view" data-testid="sparql-construct-view">
                  <div className="sparql-construct-tabs" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={constructTab === 'turtle'}
                      className={`canvas-seg-btn ${
                        constructTab === 'turtle' ? 'canvas-seg-btn-active' : ''
                      }`}
                      data-testid="construct-tab-turtle"
                      onClick={() => setConstructTab('turtle')}
                    >
                      {getGraphFormatLabel(result.acceptMime)} Output
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={constructTab === 'minigraph'}
                      className={`canvas-seg-btn ${
                        constructTab === 'minigraph' ? 'canvas-seg-btn-active' : ''
                      }`}
                      data-testid="construct-tab-minigraph"
                      onClick={() => setConstructTab('minigraph')}
                    >
                      Mini-Graph Preview
                    </button>
                  </div>

                  {constructTab === 'turtle' ? (
                    <pre className="sparql-turtle-output" data-testid="sparql-turtle-output">
                      {result.rawResponse || '# (Empty graph returned)'}
                    </pre>
                  ) : (
                    <ConstructMiniGraph
                      turtle={result.rawResponse || ''}
                      acceptMime={result.acceptMime || 'text/turtle'}
                      prefixes={prefixes}
                      focusableIris={focusableIris}
                      onSelectIri={(iri) => requestFocusIri(iri)}
                    />
                  )}
                </div>
              ) : result.queryType === 'UPDATE' ? (
                <pre className="sparql-turtle-output" data-testid="sparql-update-output">
                  {result.rawResponse || 'UPDATE statement executed successfully.'}
                </pre>
              ) : (
                /* SELECT Tabular Results */
                <div className="sparql-table-scroll" data-testid="sparql-results-table-wrap">
                  {parsedRows.length === 0 ? (
                    <div className="sparql-results-center">
                      <Text>Query returned 0 rows.</Text>
                    </div>
                  ) : (
                    <table className="sparql-table" data-testid="sparql-results-table">
                      <thead>
                        <tr>
                          {result.columns.map((col) => (
                            <th key={col}>?{col}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {parsedRows.map((row, rowIdx) => (
                          <tr key={rowIdx}>
                            {result.columns.map((col, colIdx) => {
                              const cellVal = row[colIdx] ?? '';
                              const isIri = IRI_RE.test(cellVal);
                              const canFocus = isIri && focusableIris.has(cellVal);
                              const displayVal = isIri ? compactIri(cellVal, prefixes) : cellVal;
                              return (
                                <td key={col} title={cellVal}>
                                  {canFocus ? (
                                    <button
                                      type="button"
                                      className="sparql-iri-link"
                                      data-testid={`sparql-focus-iri-${displayVal}`}
                                      onClick={() => requestFocusIri(cellVal)}
                                    >
                                      {displayVal}
                                    </button>
                                  ) : isIri ? (
                                    <code className="sparql-iri-code">{displayVal}</code>
                                  ) : (
                                    <span>{cellVal}</span>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

export { commandLineIcon };
