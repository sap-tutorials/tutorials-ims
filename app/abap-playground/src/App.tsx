import { Suspense, lazy, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { Toast } from '@ui5/webcomponents-react/Toast';
import { WorkbenchHeader } from './components/WorkbenchHeader';
import { ProjectExplorer } from './components/ProjectExplorer';
import { CodeMirrorPane } from './components/CodeMirrorPane';
import { OutputDock } from './components/OutputDock';
import { usePlaygroundStore } from './store/usePlaygroundStore';

const IdeDialogs = lazy(() => import('./components/Dialogs'));

const bannerStackStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  padding: '6px 14px',
  background: 'var(--ide-surface-subtle)',
  borderBottom: '1px solid var(--ide-border)',
};

const bannerRowStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  flexWrap: 'wrap',
};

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
  const setWorkspaceSearchOpen = usePlaygroundStore((s) => s.setWorkspaceSearchOpen);
  const cloudSyncStatus = usePlaygroundStore((s) => s.cloudSyncStatus);
  const cloudConflict = usePlaygroundStore((s) => s.cloudConflict);
  const cloudError = usePlaygroundStore((s) => s.cloudError);
  const pendingLocalImport = usePlaygroundStore((s) => s.pendingLocalImport);
  const reloadFromCloud = usePlaygroundStore((s) => s.reloadFromCloud);
  const overwriteCloudWithLocal = usePlaygroundStore((s) => s.overwriteCloudWithLocal);
  const importLocalDraftToCloud = usePlaygroundStore((s) => s.importLocalDraftToCloud);
  const dismissLocalImport = usePlaygroundStore((s) => s.dismissLocalImport);
  const saveShareToCloudSandbox = usePlaygroundStore((s) => s.saveShareToCloudSandbox);
  const dismissCloudError = usePlaygroundStore((s) => s.dismissCloudError);
  const anyDialogOpen = usePlaygroundStore(
    (s) =>
      s.starterDialogOpen ||
      s.newArtifactDialogOpen ||
      s.commandPaletteOpen ||
      s.shortcutsDialogOpen ||
      s.workspaceSearchOpen
  );

  const [outputRatio, setOutputRatio] = useState(0.46);
  const [dragging, setDragging] = useState(false);
  const splitRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // Global `Ctrl+K` / `Cmd+K` Command Palette & `Ctrl+Shift+F` Workspace Find & Replace
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setWorkspaceSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setCommandPaletteOpen, setWorkspaceSearchOpen]);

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

  const onSplitterKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = 0.04;
    if (
      (dockPosition === 'bottom' && e.key === 'ArrowUp') ||
      (dockPosition === 'right' && e.key === 'ArrowLeft')
    ) {
      e.preventDefault();
      setOutputRatio((r) => Math.min(0.72, +(r + step).toFixed(2)));
    } else if (
      (dockPosition === 'bottom' && e.key === 'ArrowDown') ||
      (dockPosition === 'right' && e.key === 'ArrowRight')
    ) {
      e.preventDefault();
      setOutputRatio((r) => Math.max(0.22, +(r - step).toFixed(2)));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setOutputRatio(0.46);
    } else if (e.key === 'End') {
      e.preventDefault();
      setOutputRatio(0.66);
    }
  };

  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  const showConflictBanner = cloudSyncStatus === 'conflict' && cloudConflict !== null;
  const showShareBanner = cloudSyncStatus === 'share-preview';
  const showLocalImportBanner = pendingLocalImport !== null;
  const showErrorBanner = Boolean(cloudError);
  const hasCloudBanners =
    showConflictBanner || showShareBanner || showLocalImportBanner || showErrorBanner;

  return (
    <div className="ide-shell">
      <WorkbenchHeader />

      {hasCloudBanners && (
        <div style={bannerStackStyle} role="region" aria-label="Cloud Sandbox Notifications">
          {showConflictBanner && cloudConflict && (
            <MessageStrip
              design="Critical"
              hideCloseButton
              data-testid="cloud-conflict-banner"
            >
              <span style={bannerRowStyle}>
                <span>
                  Your sandbox was updated in {cloudConflict.lastClient} (rev{' '}
                  {cloudConflict.currentRevision}).
                </span>
                <Button
                  design="Emphasized"
                  onClick={() => void reloadFromCloud()}
                  data-testid="btn-cloud-reload"
                >
                  Reload Latest
                </Button>
                <Button
                  design="Transparent"
                  onClick={() => void overwriteCloudWithLocal()}
                  data-testid="btn-cloud-overwrite"
                >
                  Overwrite with Local
                </Button>
              </span>
            </MessageStrip>
          )}

          {showShareBanner && (
            <MessageStrip
              design="Information"
              hideCloseButton
              data-testid="cloud-share-preview-banner"
            >
              <span style={bannerRowStyle}>
                <span>Viewing shared snippet — your cloud sandbox is untouched.</span>
                <Button
                  design="Emphasized"
                  onClick={() => void saveShareToCloudSandbox()}
                  data-testid="btn-cloud-save-share"
                >
                  Save to My Sandbox
                </Button>
              </span>
            </MessageStrip>
          )}

          {showLocalImportBanner && (
            <MessageStrip
              design="Information"
              onClose={dismissLocalImport}
              data-testid="cloud-local-import-banner"
            >
              <span style={bannerRowStyle}>
                <span>Found a local browser draft.</span>
                <Button
                  design="Emphasized"
                  onClick={() => void importLocalDraftToCloud()}
                  data-testid="btn-cloud-import-local"
                >
                  Import to Cloud Sandbox
                </Button>
                <Button
                  design="Transparent"
                  onClick={dismissLocalImport}
                  data-testid="btn-cloud-dismiss-local"
                >
                  Dismiss
                </Button>
              </span>
            </MessageStrip>
          )}

          {showErrorBanner && (
            <MessageStrip
              design="Critical"
              onClose={dismissCloudError}
              data-testid="cloud-error-banner"
            >
              {cloudError}
            </MessageStrip>
          )}
        </div>
      )}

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
            tabIndex={0}
            aria-label="Resize Editor and Output Panes"
            aria-orientation={dockPosition === 'bottom' ? 'horizontal' : 'vertical'}
            aria-valuemin={22}
            aria-valuemax={72}
            aria-valuenow={Math.round(outputRatio * 100)}
            onMouseDown={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onKeyDown={onSplitterKeyDown}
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
