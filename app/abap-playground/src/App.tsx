import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { Toast } from '@ui5/webcomponents-react/Toast';
import { WorkbenchHeader } from './components/WorkbenchHeader';
import { ProjectExplorer } from './components/ProjectExplorer';
import { CodeMirrorPane } from './components/CodeMirrorPane';
import { OutputDock } from './components/OutputDock';
import { usePlaygroundStore } from './store/usePlaygroundStore';

const IdeDialogs = lazy(() => import('./components/Dialogs'));

export default function App() {
  const bootstrap = usePlaygroundStore((s) => s.bootstrap);
  const explorerOpen = usePlaygroundStore((s) => s.explorerOpen);
  const dockPosition = usePlaygroundStore((s) => s.dockPosition);
  const workspaceTitle = usePlaygroundStore((s) => s.workspaceTitle);
  const activeFile = usePlaygroundStore((s) => s.activeFile);
  const diagnostics = usePlaygroundStore((s) => s.diagnostics);
  const toastMessage = usePlaygroundStore((s) => s.toastMessage);
  const setToastMessage = usePlaygroundStore((s) => s.setToastMessage);
  const setCommandPaletteOpen = usePlaygroundStore((s) => s.setCommandPaletteOpen);
  const anyDialogOpen = usePlaygroundStore(
    (s) =>
      s.starterDialogOpen ||
      s.newArtifactDialogOpen ||
      s.commandPaletteOpen ||
      s.shortcutsDialogOpen
  );

  const [outputRatio, setOutputRatio] = useState(0.46);
  const [dragging, setDragging] = useState(false);
  const splitRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // Global `Ctrl+K` / `Cmd+K` Command Palette shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setCommandPaletteOpen]);

  // Drag-resizable splitter between Editor & Output Dock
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

  return (
    <div className="ide-shell">
      <WorkbenchHeader />

      <div className="ide-workbench">
        {explorerOpen && <ProjectExplorer />}

        <div
          ref={splitRef}
          className={`ide-center-split ${dockPosition === 'bottom' ? 'dock-bottom' : ''}`}
        >
          <CodeMirrorPane />

          <div
            className={`ide-splitter ${dragging ? 'dragging' : ''}`}
            role="separator"
            aria-label="Resize Editor and Output Panes"
            onMouseDown={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
          />

          <OutputDock style={{ flex: outputRatio / (1 - outputRatio) }} />
        </div>
      </div>

      <footer className="ide-statusbar">
        <div>
          <b>{workspaceTitle}</b> · {activeFile} ·{' '}
          <span style={{ color: errorCount > 0 ? '#dc2626' : undefined }}>
            {errorCount} {errorCount === 1 ? 'error' : 'errors'}
          </span>
        </div>
        <div>
          ABAP Cloud Educational Sandbox (/DMO/ sample data only · Not a production ABAP runtime) ·
          SAP Developer License 3.2 · Shift+F1 Pretty Printer
        </div>
      </footer>

      <Toast
        open={Boolean(toastMessage)}
        duration={3200}
        onClose={() => setToastMessage(null)}
      >
        {toastMessage}
      </Toast>

      {anyDialogOpen && (
        <Suspense fallback={null}>
          <IdeDialogs />
        </Suspense>
      )}
    </div>
  );
}
