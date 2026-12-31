import { useRef } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { ShellBar } from '@ui5/webcomponents-react/ShellBar';
import { ShellBarItem } from '@ui5/webcomponents-react/ShellBarItem';
import { Tag } from '@ui5/webcomponents-react/Tag';
import '@ui5/webcomponents-icons/dist/media-play.js';
import '@ui5/webcomponents-icons/dist/inspect.js';
import '@ui5/webcomponents-icons/dist/table-view.js';
import '@ui5/webcomponents-icons/dist/lab.js';
import '@ui5/webcomponents-icons/dist/text-formatting.js';
import '@ui5/webcomponents-icons/dist/course-book.js';
import '@ui5/webcomponents-icons/dist/share-2.js';
import '@ui5/webcomponents-icons/dist/download.js';
import '@ui5/webcomponents-icons/dist/upload.js';
import '@ui5/webcomponents-icons/dist/reset.js';
import '@ui5/webcomponents-icons/dist/light-mode.js';
import '@ui5/webcomponents-icons/dist/dark-mode.js';
import '@ui5/webcomponents-icons/dist/palette.js';
import '@ui5/webcomponents-icons/dist/menu2.js';
import '@ui5/webcomponents-icons/dist/command-line-interfaces.js';
import '@ui5/webcomponents-icons/dist/question-mark.js';
import '@ui5/webcomponents-icons/dist/border.js';
import '@ui5/webcomponents-icons/dist/connected.js';
import '@ui5/webcomponents-icons/dist/search.js';
import { AFF_FILE_ACCEPT } from '../lib/abapgit-zip';
import { useHorizonTheme } from '../lib/theme';
import type { CloudQuotaInfo } from '../lib/cloud-workspace';
import { usePlaygroundStore, type CloudSyncStatus } from '../store/usePlaygroundStore';

function formatCloudBadge(
  status: CloudSyncStatus,
  quota: CloudQuotaInfo | null
): {
  label: string;
  design: 'Positive' | 'Information' | 'Critical' | 'Negative' | 'Neutral';
} {
  const statusText =
    status === 'synced'
      ? 'Cloud Synced'
      : status === 'syncing'
      ? 'Syncing…'
      : status === 'conflict'
      ? 'Sync Conflict'
      : status === 'error'
      ? 'Sync Paused'
      : status === 'share-preview'
      ? 'Share Preview'
      : 'Cloud Ready';

  const design =
    status === 'synced'
      ? 'Positive'
      : status === 'syncing' || status === 'share-preview'
      ? 'Information'
      : status === 'conflict'
      ? 'Critical'
      : status === 'error'
      ? 'Negative'
      : 'Neutral';

  if (!quota) {
    return { label: statusText, design };
  }

  const usedKb = Math.round(quota.rawBytes / 1024);
  const maxKb = Math.max(1, Math.round(quota.maxRawBytes / 1024));
  return {
    label: `${statusText} · ${quota.fileCount}/${quota.maxFiles} files · ${usedKb}/${maxKb} KB`,
    design,
  };
}

export function WorkbenchHeader() {
  const { themeMode, isDark, cycleThemeMode } = useHorizonTheme();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const explorerOpen = usePlaygroundStore((s) => s.explorerOpen);
  const setExplorerOpen = usePlaygroundStore((s) => s.setExplorerOpen);
  const modeBadge = usePlaygroundStore((s) => s.modeBadge);
  const perfBadge = usePlaygroundStore((s) => s.perfBadge);
  const busyAction = usePlaygroundStore((s) => s.busyAction);
  const dockPosition = usePlaygroundStore((s) => s.dockPosition);
  const setDockPosition = usePlaygroundStore((s) => s.setDockPosition);
  const cloudAuth = usePlaygroundStore((s) => s.cloudAuth);
  const cloudSyncStatus = usePlaygroundStore((s) => s.cloudSyncStatus);
  const cloudQuota = usePlaygroundStore((s) => s.cloudQuota);

  const runConsole = usePlaygroundStore((s) => s.runConsole);
  const publishServices = usePlaygroundStore((s) => s.publishServices);
  const startDebug = usePlaygroundStore((s) => s.startDebug);
  const runDataPreview = usePlaygroundStore((s) => s.runDataPreview);
  const runUnitTests = usePlaygroundStore((s) => s.runUnitTests);
  const formatActiveFile = usePlaygroundStore((s) => s.formatActiveFile);
  const expandScratchpad = usePlaygroundStore((s) => s.expandScratchpad);
  const copyShareUrl = usePlaygroundStore((s) => s.copyShareUrl);
  const exportAbapGitZip = usePlaygroundStore((s) => s.exportAbapGitZip);
  const importFiles = usePlaygroundStore((s) => s.importFiles);
  const importZipArchive = usePlaygroundStore((s) => s.importZipArchive);
  const resetCurrentStarter = usePlaygroundStore((s) => s.resetCurrentStarter);

  const setStarterDialogOpen = usePlaygroundStore((s) => s.setStarterDialogOpen);
  const setCommandPaletteOpen = usePlaygroundStore((s) => s.setCommandPaletteOpen);
  const setShortcutsDialogOpen = usePlaygroundStore((s) => s.setShortcutsDialogOpen);
  const setWorkspaceSearchOpen = usePlaygroundStore((s) => s.setWorkspaceSearchOpen);

  const themeLabel =
    themeMode === 'auto'
      ? `Theme: Auto (${isDark ? 'Dark' : 'Light'})`
      : themeMode === 'dark'
      ? 'Theme: Horizon Dark'
      : 'Theme: Horizon Light';

  const onImportSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    if (!list || list.length === 0) return;
    const loaded = [];
    for (const file of Array.from(list)) {
      if (file.name.toLowerCase().endsWith('.zip')) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        await importZipArchive(bytes, file.name);
      } else {
        const content = await file.text();
        loaded.push({ name: file.name, content });
      }
    }
    if (loaded.length > 0) {
      importFiles(loaded);
    }
    e.target.value = '';
  };

  return (
    <>
      <ShellBar
        primaryTitle="SAP ABAP Cloud & CDS Playground"
        secondaryTitle="developers.sap.com · Educational ABAP Cloud Sandbox (WASM)"
        data-testid="fiori-shellbar"
        startButton={
          <Button
            icon="menu2"
            design="Transparent"
            tooltip="Toggle ADT Project Explorer"
            onClick={() => setExplorerOpen(!explorerOpen)}
            data-testid="toggle-explorer-btn"
          />
        }
      >
        <ShellBarItem
          icon="search"
          text="Find & Replace in Workspace (Ctrl+Shift+F)"
          onClick={() => setWorkspaceSearchOpen(true)}
          data-testid="shell-workspace-search"
        />
        <ShellBarItem
          icon="command-line-interfaces"
          text="Command Palette (Ctrl+K)"
          onClick={() => setCommandPaletteOpen(true)}
          data-testid="shell-cmd-palette"
        />
        <ShellBarItem
          icon={themeMode === 'auto' ? 'palette' : isDark ? 'dark-mode' : 'light-mode'}
          text={themeLabel}
          onClick={cycleThemeMode}
          data-testid="shell-theme-toggle"
        />
        <ShellBarItem
          icon="question-mark"
          text="Keyboard Shortcuts"
          onClick={() => setShortcutsDialogOpen(true)}
        />
      </ShellBar>

      <div className="ide-action-bar" role="toolbar" aria-label="ABAP Cloud Workbench Actions">
        <div className="ide-action-group">
          <Button
            design="Emphasized"
            icon="media-play"
            disabled={busyAction !== null}
            onClick={() => void runConsole()}
            tooltip="Compile & Run ABAP Cloud Console (F9)"
            data-testid="btn-run-f9"
          >
            Run (F9)
          </Button>
          <Button
            design="Default"
            icon="connected"
            disabled={busyAction !== null}
            onClick={() => void publishServices()}
            tooltip="Publish & Test OData V4 (SRVD) and ICM HTTP (IF_HTTP_SERVICE_EXTENSION) Services"
            data-testid="btn-toolbar-publish"
          >
            Publish Service
          </Button>
          <Button
            design="Default"
            icon="inspect"
            disabled={busyAction !== null}
            onClick={() => void startDebug()}
            tooltip="Launch Interactive Time-Travel ABAP Debugger (/h)"
            data-testid="btn-debug"
          >
            Debug (/h)
          </Button>
          <Button
            design="Default"
            icon="table-view"
            disabled={busyAction !== null}
            onClick={() => void runDataPreview(null)}
            tooltip="ADT Data Preview on CDS View Entity or /DMO/ Table (F8)"
            data-testid="btn-preview-f8"
          >
            Data Preview (F8)
          </Button>
          <Button
            design="Default"
            icon="lab"
            disabled={busyAction !== null}
            onClick={() => void runUnitTests()}
            tooltip="Execute FOR TESTING ABAP Unit Methods"
            data-testid="btn-run-unit"
          >
            ABAP Unit
          </Button>
          <Button
            design="Transparent"
            icon="text-formatting"
            onClick={() => void formatActiveFile()}
            tooltip="Pretty Printer: Uppercase Keywords & Indent (Shift+F1)"
            data-testid="btn-pretty-printer"
          >
            Pretty Printer
          </Button>
          {modeBadge === 'Scratchpad Mode' && (
            <Button
              design="Transparent"
              onClick={() => void expandScratchpad()}
              tooltip="Wrap Scratchpad snippet into a full global if_oo_adt_classrun class"
            >
              Expand to ADT Class
            </Button>
          )}
        </div>

        <div className="ide-action-group">
          {cloudAuth === 'authenticated' && cloudSyncStatus !== 'disabled' && (() => {
            const badge = formatCloudBadge(cloudSyncStatus, cloudQuota);
            return (
              <a
                href="/me/#abap-sandbox"
                title="Manage your persistent ABAP Cloud Sandbox in My Profile"
                data-testid="cloud-sync-badge"
                style={{
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                }}
              >
                <Tag design={badge.design} hideStateIcon>
                  {badge.label}
                </Tag>
              </a>
            );
          })()}
          <Tag design="Information" hideStateIcon data-testid="mode-tag">
            {modeBadge}
          </Tag>
          <Tag design="Neutral" hideStateIcon data-testid="perf-tag">
            {perfBadge}
          </Tag>

          <Button
            design="Transparent"
            icon="course-book"
            onClick={() => setStarterDialogOpen(true)}
            data-testid="btn-starter-gallery"
          >
            Examples
          </Button>
          <Button
            design="Transparent"
            icon="share-2"
            onClick={() => void copyShareUrl()}
            tooltip="Copy compressed multi-file workspace permalink"
            data-testid="btn-share"
          >
            Share
          </Button>
          <Button
            design="Transparent"
            icon="download"
            onClick={exportAbapGitZip}
            tooltip="Download workspace as an abapGit-compatible .zip archive"
            data-testid="btn-export-zip"
          >
            abapGit .zip
          </Button>
          <Button
            design="Transparent"
            icon="upload"
            onClick={() => fileInputRef.current?.click()}
            tooltip="Import abapGit .zip or AFF source files (.abap, .ddls, .bdef, .dtel.json, .doma.json, .stru.abap, .msag.json, .srvb.json)"
            data-testid="btn-import-files"
          >
            Import (.zip/AFF)
          </Button>
          <Button
            design="Transparent"
            icon="border"
            onClick={() => setDockPosition(dockPosition === 'right' ? 'bottom' : 'right')}
            tooltip={`Dock output ${dockPosition === 'right' ? 'at bottom' : 'on right'}`}
          >
            {dockPosition === 'right' ? 'Bottom Dock' : 'Side Split'}
          </Button>
          <Button
            design="Transparent"
            icon="reset"
            onClick={() => void resetCurrentStarter()}
            tooltip="Reset current example to original starter files"
          />
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={AFF_FILE_ACCEPT}
            style={{ display: 'none' }}
            onChange={(e) => void onImportSelected(e)}
            data-testid="input-import-files"
          />
        </div>
      </div>
    </>
  );
}
