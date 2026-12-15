import { useEffect, useRef, useState } from 'react';
import type * as Monaco from 'monaco-editor';
import { Button } from '@ui5/webcomponents-react/Button';
import { Tag } from '@ui5/webcomponents-react/Tag';
import { Text } from '@ui5/webcomponents-react/Text';
import duplicateIcon from '@ui5/webcomponents-icons/dist/duplicate.js';
import { useOntologyStore } from '../store/useOntologyStore';
import { useHorizonTheme } from '../lib/theme';
import { computeMinimalLineEdit } from '../lib/line-diff';
import { ontologyValidationClient } from '../lib/validation-client';
import {
  TURTLE_LANGUAGE_ID,
  HORIZON_LIGHT_THEME,
  HORIZON_DARK_THEME,
  registerTurtleLanguage,
} from '../editor/turtle-language';
import { registerTurtleCompletionProvider } from '../editor/turtle-completions';
import type { OntologyDiagnostic, ValidationResult } from '@tutorials/ontology/validator.js';

const CODE_DEBOUNCE_MS = 250;
const MARKER_OWNER = 'ontology-validator';

function toMonacoMarkers(
  monaco: typeof Monaco,
  model: Monaco.editor.ITextModel,
  diagnostics: ValidationResult
): Monaco.editor.IMarkerData[] {
  const maxLine = Math.max(1, model.getLineCount());
  const mapDiag = (
    diag: OntologyDiagnostic,
    severity: Monaco.MarkerSeverity
  ): Monaco.editor.IMarkerData => {
    const line = Math.min(Math.max(1, diag.line || 1), maxLine);
    const lineLen = Math.max(1, model.getLineLength(line));
    const startCol = Math.min(Math.max(1, diag.column || 1), lineLen);
    return {
      severity,
      code: diag.code,
      source: 'OWL/SHACL Validator',
      message: diag.quickFix ? `${diag.message} — ${diag.quickFix}` : diag.message,
      startLineNumber: line,
      startColumn: startCol,
      endLineNumber: line,
      endColumn: Math.max(startCol + 1, lineLen + 1),
    };
  };

  return [
    ...diagnostics.errors.map((d) => mapDiag(d, monaco.MarkerSeverity.Error)),
    ...diagnostics.warnings.map((d) => mapDiag(d, monaco.MarkerSeverity.Warning)),
    ...diagnostics.infos.map((d) => mapDiag(d, monaco.MarkerSeverity.Info)),
  ];
}

export default function TurtleEditor() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<typeof Monaco | null>(null);
  const isApplyingExternalEditRef = useRef(false);
  const debounceTimerRef = useRef<number | null>(null);
  const validationSeqRef = useRef(0);
  const [editorReady, setEditorReady] = useState(false);
  const [showProblems, setShowProblems] = useState(false);

  const { isDark } = useHorizonTheme();
  const turtleSource = useOntologyStore((s) => s.turtleSource);
  const rev = useOntologyStore((s) => s.rev);
  const lastOrigin = useOntologyStore((s) => s.lastOrigin);
  const mode = useOntologyStore((s) => s.mode);
  const isSaving = useOntologyStore((s) => s.isSaving);
  const activeSlug = useOntologyStore((s) => s.activeSlug);
  const diagnostics = useOntologyStore((s) => s.diagnostics);
  const parseError = useOntologyStore((s) => s.parseError);
  const revealLineRequest = useOntologyStore((s) => s.revealLineRequest);
  const forkToSandbox = useOntologyStore((s) => s.forkToSandbox);
  const requestRevealLine = useOntologyStore((s) => s.requestRevealLine);

  const isReadOnly = mode === 'public' || isSaving;

  // Mount lazy-loaded Monaco editor
  useEffect(() => {
    let disposed = false;
    let completionDisposable: Monaco.IDisposable | null = null;
    let contentDisposable: Monaco.IDisposable | null = null;
    let resizeObserver: ResizeObserver | null = null;

    async function mountMonaco() {
      const [monaco, { default: EditorWorker }] = await Promise.all([
        import('monaco-editor/esm/vs/editor/edcore.main.js'),
        import('monaco-editor/esm/vs/editor/editor.worker?worker'),
      ]);
      if (disposed || !hostRef.current) return;

      const win = window as unknown as {
        MonacoEnvironment?: { getWorker: () => Worker };
      };
      if (!win.MonacoEnvironment) {
        win.MonacoEnvironment = {
          getWorker: () => new EditorWorker(),
        };
      }

      monacoRef.current = monaco;
      registerTurtleLanguage(monaco);

      completionDisposable = registerTurtleCompletionProvider(monaco, () => {
        const s = useOntologyStore.getState();
        return {
          prefixes: s.prefixes,
          classes: s.classes,
          objectProperties: s.objectProperties,
          datatypeProperties: s.datatypeProperties,
        };
      });

      const initialState = useOntologyStore.getState();
      const editor = monaco.editor.create(hostRef.current, {
        value: initialState.turtleSource,
        language: TURTLE_LANGUAGE_ID,
        theme: isDark ? HORIZON_DARK_THEME : HORIZON_LIGHT_THEME,
        readOnly: initialState.mode === 'public',
        fontSize: 13,
        lineNumbers: 'on',
        minimap: { enabled: false },
        wordWrap: 'off',
        scrollBeyondLastLine: false,
        automaticLayout: false,
        tabSize: 2,
        insertSpaces: true,
        renderWhitespace: 'selection',
        quickSuggestions: { other: true, comments: false, strings: false },
      });

      editorRef.current = editor;
      setEditorReady(true);

      const initialModel = editor.getModel();
      if (initialModel) {
        monaco.editor.setModelMarkers(
          initialModel,
          MARKER_OWNER,
          toMonacoMarkers(monaco, initialModel, initialState.diagnostics)
        );
      }

      contentDisposable = editor.onDidChangeModelContent(() => {
        if (isApplyingExternalEditRef.current) return;
        const currentModel = editor.getModel();
        if (!currentModel) return;
        const nextValue = currentModel.getValue();
        const baseRev = useOntologyStore.getState().rev;

        if (debounceTimerRef.current !== null) {
          window.clearTimeout(debounceTimerRef.current);
        }

        debounceTimerRef.current = window.setTimeout(async () => {
          debounceTimerRef.current = null;
          const seq = ++validationSeqRef.current;
          const storeState = useOntologyStore.getState();
          // Abort if a workspace switch, import, or UI edit advanced rev while debouncing
          if (storeState.rev !== baseRev) return;

          const defaultNs = storeState.workspace?.defaultNamespace;
          const result = await ontologyValidationClient.validate(
            nextValue,
            defaultNs,
            storeState.prefixes
          );
          if (disposed || seq !== validationSeqRef.current) return;
          if (useOntologyStore.getState().rev !== baseRev) return;

          const activeModel = editor.getModel();
          if (activeModel) {
            monaco.editor.setModelMarkers(
              activeModel,
              MARKER_OWNER,
              toMonacoMarkers(monaco, activeModel, result.diagnostics)
            );
          }
          useOntologyStore.getState().applyCodeEdit(nextValue, result, baseRev);
        }, CODE_DEBOUNCE_MS);
      });

      resizeObserver = new ResizeObserver(() => {
        editor.layout();
      });
      resizeObserver.observe(hostRef.current);
    }

    void mountMonaco();

    return () => {
      disposed = true;
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      resizeObserver?.disconnect();
      contentDisposable?.dispose();
      completionDisposable?.dispose();
      editorRef.current?.dispose();
      editorRef.current = null;
    };
    // Theme and readOnly have dedicated sync effects below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync Horizon light/dark theme to Monaco
  useEffect(() => {
    if (!monacoRef.current) return;
    monacoRef.current.editor.setTheme(isDark ? HORIZON_DARK_THEME : HORIZON_LIGHT_THEME);
  }, [isDark, editorReady]);

  // Sync read-only state on mode switch
  useEffect(() => {
    editorRef.current?.updateOptions({ readOnly: isReadOnly });
  }, [isReadOnly, editorReady]);

  // Loop-free UI/Load → Monaco sync (spec §7.2)
  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    if (!editor || !monaco) return;
    if (lastOrigin === 'code') return;

    // Cancel any pending debounced code edit / in-flight worker validation from
    // before this workspace swap, import, or UI mutation so stale editor text
    // can never overwrite the new store state.
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    validationSeqRef.current++;

    const model = editor.getModel();
    if (!model) return;

    const currentValue = model.getValue();
    if (currentValue !== turtleSource) {
      isApplyingExternalEditRef.current = true;
      try {
        if (lastOrigin === 'ui') {
          // Minimal line-range diff preserves cursor position and Monaco undo stack
          const edit = computeMinimalLineEdit(currentValue, turtleSource);
          if (edit) {
            editor.executeEdits('ontology-ui', [
              {
                range: {
                  startLineNumber: edit.startLineNumber,
                  startColumn: edit.startColumn,
                  endLineNumber: edit.endLineNumber,
                  endColumn: edit.endColumn,
                },
                text: edit.text,
                forceMoveMarkers: true,
              },
            ]);
          }
        } else {
          // Full workspace load / sandbox restore / RDF import resets editor content cleanly
          model.setValue(turtleSource);
        }
      } finally {
        isApplyingExternalEditRef.current = false;
      }
    }

    monaco.editor.setModelMarkers(
      model,
      MARKER_OWNER,
      toMonacoMarkers(monaco, model, diagnostics)
    );
  }, [rev, lastOrigin, activeSlug, turtleSource, diagnostics, editorReady]);

  // Reveal line requests from Canvas Placeholder or Diagnostics drawer
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !revealLineRequest) return;
    editor.revealLineInCenter(revealLineRequest.line);
    editor.setPosition({
      lineNumber: revealLineRequest.line,
      column: revealLineRequest.column,
    });
    editor.focus();
  }, [revealLineRequest, editorReady]);

  const allProblems = [
    ...diagnostics.errors,
    ...diagnostics.warnings,
    ...diagnostics.infos,
  ];

  return (
    <section className="editor-pane" aria-label="Turtle 1.1 Source Editor">
      <div className="pane-header">
        <div className="pane-header-title">
          <span className="pane-title-text">Turtle 1.1 Source</span>
          <Tag design={isReadOnly ? 'Neutral' : mode === 'admin' ? 'Positive' : 'Critical'}>
            {isReadOnly ? 'Read-Only' : mode === 'admin' ? 'Live Editable' : 'Sandbox Editable'}
          </Tag>
        </div>
        <div className="pane-header-actions">
          {isReadOnly && (
            <Button
              design="Emphasized"
              icon={duplicateIcon}
              onClick={() => void forkToSandbox()}
            >
              Fork to Sandbox to Edit
            </Button>
          )}
        </div>
      </div>

      {parseError && (
        <div className="editor-parse-banner" role="alert">
          <strong>Syntax Error (line {parseError.line}):</strong> {parseError.message} — visual
          model frozen at last valid state.
        </div>
      )}

      <div className="monaco-host" ref={hostRef}>
        {!editorReady && (
          <div className="monaco-loading">
            <Text>Loading Monaco Turtle 1.1 editor…</Text>
          </div>
        )}
      </div>

      <div className="diagnostics-bar">
        <button
          type="button"
          className="diagnostics-toggle"
          onClick={() => setShowProblems((v) => !v)}
          aria-expanded={showProblems}
        >
          <span className={diagnostics.errors.length > 0 ? 'diag-count-error' : 'diag-count-ok'}>
            {diagnostics.errors.length} Errors
          </span>
          <span className={diagnostics.warnings.length > 0 ? 'diag-count-warn' : 'diag-count-muted'}>
            {diagnostics.warnings.length} Warnings
          </span>
          <span className="diag-count-muted">{diagnostics.infos.length} Info</span>
          <span className="diag-chevron">{showProblems ? '▾' : '▴'}</span>
        </button>
        <span className="diag-hint">OWL 2 + SHACL Web Worker Validation • Ctrl+Space for IRI autocomplete</span>
      </div>

      {showProblems && (
        <div className="diagnostics-list" role="region" aria-label="OWL and SHACL Diagnostics">
          {allProblems.length === 0 ? (
            <div className="diagnostics-empty">No OWL/SHACL issues detected.</div>
          ) : (
            allProblems.map((diag, idx) => (
              <button
                key={`${diag.code}-${diag.line}-${idx}`}
                type="button"
                className={`diagnostic-row diagnostic-${diag.severity}`}
                onClick={() => requestRevealLine(diag.line, diag.column)}
              >
                <span className="diagnostic-code">{diag.code}</span>
                <span className="diagnostic-msg">{diag.message}</span>
                <span className="diagnostic-loc">Ln {diag.line}</span>
              </button>
            ))
          )}
        </div>
      )}
    </section>
  );
}
