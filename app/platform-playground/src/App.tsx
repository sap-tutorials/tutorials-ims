import { useEffect, useRef, useState } from 'react';
import { Toast } from '@ui5/webcomponents-react/Toast';
import { EditorPane } from './components/EditorPane';
import { FileExplorer } from './components/FileExplorer';
import { NotebookEmulator } from './components/NotebookEmulator';
import { OutputDock } from './components/OutputDock';
import { WorkbenchHeader } from './components/WorkbenchHeader';
import { RUNTIME_META } from './data/starters';
import { usePlatformStore } from './store/usePlatformStore';

export default function App() {
  const bootstrap = usePlatformStore((s) => s.bootstrap);
  const explorerOpen = usePlatformStore((s) => s.explorerOpen);
  const dockPosition = usePlatformStore((s) => s.dockPosition);
  const runtime = usePlatformStore((s) => s.runtime);
  const workspaceTitle = usePlatformStore((s) => s.workspaceTitle);
  const activeFile = usePlatformStore((s) => s.activeFile);
  const editorViewMode = usePlatformStore((s) => s.editorViewMode);
  const notebookCells = usePlatformStore((s) => s.notebookCells);
  const notebookResults = usePlatformStore((s) => s.notebookResults);
  const runningCellId = usePlatformStore((s) => s.runningCellId);
  const busyAction = usePlatformStore((s) => s.busyAction);
  const diagnostics = usePlatformStore((s) => s.diagnostics);
  const toastMessage = usePlatformStore((s) => s.toastMessage);

  const setToastMessage = usePlatformStore((s) => s.setToastMessage);
  const setNotebookCells = usePlatformStore((s) => s.setNotebookCells);
  const runNotebookCell = usePlatformStore((s) => s.runNotebookCell);
  const runAllNotebookCells = usePlatformStore((s) => s.runAllNotebookCells);
  const restartNotebookKernel = usePlatformStore((s) => s.restartNotebookKernel);
  const clearNotebookOutputs = usePlatformStore((s) => s.clearNotebookOutputs);
  const importIpynbFile = usePlatformStore((s) => s.importIpynbFile);
  const exportIpynbFile = usePlatformStore((s) => s.exportIpynbFile);

  const [outputRatio, setOutputRatio] = useState(0.48);
  const [dragging, setDragging] = useState(false);
  const splitRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    if (!dragging) return;
    const onMove = (ev: MouseEvent) => {
      const el = splitRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (dockPosition === 'right') {
        const rel = 1 - (ev.clientX - rect.left) / Math.max(1, rect.width);
        setOutputRatio(Math.min(0.7, Math.max(0.24, rel)));
      } else {
        const rel = 1 - (ev.clientY - rect.top) / Math.max(1, rect.height);
        setOutputRatio(Math.min(0.72, Math.max(0.22, rel)));
      }
    };
    const onUp = () => setDragging(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [dragging, dockPosition]);

  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  // Notebook cells already display rich outputs inline (stdout, tables, SVG charts),
  // so give the Notebook canvas wider default breathing room while keeping the Output Dock accessible.
  const effectiveOutputRatio =
    editorViewMode === 'notebook' && dockPosition === 'right' ? Math.min(outputRatio, 0.28) : outputRatio;
  const editorBasis = `${Math.round((1 - effectiveOutputRatio) * 100)}%`;

  return (
    <div className="ide-shell">
      <WorkbenchHeader />

      <main className="ide-workbench">
        {explorerOpen && <FileExplorer />}

        <div
          ref={splitRef}
          className={`ide-center-split${dockPosition === 'bottom' ? ' dock-bottom' : ''}`}
        >
          <div
            style={{
              flex: `0 0 ${editorBasis}`,
              display: 'flex',
              flexDirection: 'column',
              minWidth: 280,
              minHeight: 0,
              height: dockPosition === 'right' ? '100%' : undefined,
              overflow: 'hidden',
            }}
          >
            {editorViewMode === 'notebook' ? (
              <div
                style={{
                  flex: 1,
                  minWidth: 0,
                  minHeight: 0,
                  height: '100%',
                  padding: 8,
                  display: 'flex',
                  flexDirection: 'column',
                  boxSizing: 'border-box',
                }}
              >
                <NotebookEmulator
                  title={activeFile || workspaceTitle}
                  cells={notebookCells}
                  results={notebookResults}
                  runningCellId={runningCellId}
                  busy={busyAction !== null}
                  onChangeCells={setNotebookCells}
                  onRunCell={runNotebookCell}
                  onRunAll={runAllNotebookCells}
                  onRestartKernel={restartNotebookKernel}
                  onClearOutputs={clearNotebookOutputs}
                  onImportIpynb={importIpynbFile}
                  onExportIpynb={exportIpynbFile}
                />
              </div>
            ) : (
              <EditorPane />
            )}
          </div>

          <div
            role="separator"
            aria-orientation={dockPosition === 'right' ? 'vertical' : 'horizontal'}
            aria-label="Resize Editor and Output Inspector"
            className={`ide-splitter${dragging ? ' dragging' : ''}`}
            onMouseDown={() => setDragging(true)}
          />

          <OutputDock />
        </div>
      </main>

      <footer className="ide-footer">
        <div>
          <strong>{workspaceTitle}</strong> · {RUNTIME_META[runtime].title} · {activeFile} ·{' '}
          {editorViewMode === 'notebook' ? 'Notebook View · ' : ''}
          <span style={{ color: errorCount > 0 ? 'var(--ide-negative)' : undefined }}>
            {errorCount} {errorCount === 1 ? 'error' : 'errors'}
          </span>
        </div>
        <div>
          SAP Business AI Platform Educational Sandbox (Client-Side WASM · Mocked SAP Services)
        </div>
      </footer>

      <Toast
        open={Boolean(toastMessage)}
        duration={3200}
        onClose={() => setToastMessage(null)}
      >
        {toastMessage}
      </Toast>
    </div>
  );
}
