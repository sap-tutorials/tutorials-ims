import { useRef, useState } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { Menu } from '@ui5/webcomponents-react/Menu';
import { MenuItem } from '@ui5/webcomponents-react/MenuItem';
import { MenuSeparator } from '@ui5/webcomponents-react/MenuSeparator';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { ShellBar } from '@ui5/webcomponents-react/ShellBar';
import { ShellBarItem } from '@ui5/webcomponents-react/ShellBarItem';
import { Tag } from '@ui5/webcomponents-react/Tag';
import type { MenuPropTypes } from '@ui5/webcomponents-react/Menu';
import type { SelectPropTypes } from '@ui5/webcomponents-react/Select';
import downloadIcon from '@ui5/webcomponents-icons/dist/download.js';
import uploadIcon from '@ui5/webcomponents-icons/dist/upload.js';
import saveIcon from '@ui5/webcomponents-icons/dist/save.js';
import duplicateIcon from '@ui5/webcomponents-icons/dist/duplicate.js';
import resetIcon from '@ui5/webcomponents-icons/dist/reset.js';
import syntaxIcon from '@ui5/webcomponents-icons/dist/syntax.js';
import paletteIcon from '@ui5/webcomponents-icons/dist/palette.js';
import lightModeIcon from '@ui5/webcomponents-icons/dist/light-mode.js';
import darkModeIcon from '@ui5/webcomponents-icons/dist/dark-mode.js';
import homeIcon from '@ui5/webcomponents-icons/dist/home.js';
import logIcon from '@ui5/webcomponents-icons/dist/log.js';
import pictureIcon from '@ui5/webcomponents-icons/dist/picture.js';
import inspectIcon from '@ui5/webcomponents-icons/dist/inspect.js';
import databaseIcon from '@ui5/webcomponents-icons/dist/database.js';
import commandLineIcon from '@ui5/webcomponents-icons/dist/command-line-interfaces.js';
import historyIcon from '@ui5/webcomponents-icons/dist/history.js';
import { normalizeFormat, type RdfFormat } from '@tutorials/ontology/format-converters.js';
import { useOntologyStore } from '../store/useOntologyStore';
import { useHorizonTheme } from '../lib/theme';
import type { CanvasExportFormat } from '../lib/canvas-export';

const MAX_IMPORT_BYTES = 5 * 1024 * 1024; // 5 MB safety cap before main-thread parse

export interface StudioShellBarProps {
  onOpenPrefixManager: () => void;
  onOpenSaveDialog: () => void;
  onExportCanvasImage?: (format: CanvasExportFormat) => void;
  onToggleInspector?: () => void;
  onOpenHanaMappings?: () => void;
  sparqlOpen?: boolean;
  onToggleSparql?: () => void;
  onOpenHistory?: () => void;
}

const FORMAT_META: Record<RdfFormat, { ext: string; mime: string; label: string }> = {
  ttl: { ext: 'ttl', mime: 'text/turtle;charset=utf-8', label: 'Turtle (.ttl)' },
  owl: { ext: 'owl', mime: 'application/rdf+xml;charset=utf-8', label: 'OWL / RDF-XML (.owl)' },
  jsonld: { ext: 'jsonld', mime: 'application/ld+json;charset=utf-8', label: 'JSON-LD (.jsonld)' },
  nt: { ext: 'nt', mime: 'application/n-triples;charset=utf-8', label: 'N-Triples (.nt)' },
};

function triggerDownload(filename: string, content: string, mime: string) {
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

export function detectFormatFromFilename(filename: string): RdfFormat {
  const ext = filename.split('.').pop()?.toLowerCase() || 'ttl';
  try {
    return normalizeFormat(ext);
  } catch {
    return 'ttl';
  }
}

export default function StudioShellBar({
  onOpenPrefixManager,
  onOpenSaveDialog,
  onExportCanvasImage,
  onToggleInspector,
  onOpenHanaMappings,
  sparqlOpen,
  onToggleSparql,
  onOpenHistory,
}: StudioShellBarProps) {
  const { themeMode, isDark, cycleThemeMode } = useHorizonTheme();

  const mode = useOntologyStore((s) => s.mode);
  const session = useOntologyStore((s) => s.session);
  const workspaces = useOntologyStore((s) => s.workspaces);
  const activeSlug = useOntologyStore((s) => s.activeSlug);
  const revisionNumber = useOntologyStore((s) => s.revisionNumber);
  const diagrams = useOntologyStore((s) => s.diagrams);
  const activeLensKey = useOntologyStore((s) => s.activeLensKey);
  const prefixes = useOntologyStore((s) => s.prefixes);
  const tableMappings = useOntologyStore((s) => s.tableMappings);
  const inspectorOpen = useOntologyStore((s) => s.inspectorOpen);
  const isDirty = useOntologyStore((s) => s.isDirty);
  const isSaving = useOntologyStore((s) => s.isSaving);
  const parseError = useOntologyStore((s) => s.parseError);
  const selectWorkspace = useOntologyStore((s) => s.selectWorkspace);
  const selectLens = useOntologyStore((s) => s.selectLens);
  const forkToSandbox = useOntologyStore((s) => s.forkToSandbox);
  const exitSandbox = useOntologyStore((s) => s.exitSandbox);
  const importRdf = useOntologyStore((s) => s.importRdf);
  const exportRdf = useOntologyStore((s) => s.exportRdf);

  const [ioMenuOpen, setIoMenuOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingImportFormatRef = useRef<RdfFormat | null>(null);

  const handleWorkspaceChange: SelectPropTypes['onChange'] = (e) => {
    const slug = e.detail.selectedOption?.dataset.slug;
    if (!slug || slug === activeSlug) return;
    if (
      mode === 'admin' &&
      isDirty &&
      !window.confirm('You have unsaved Admin edits. Discard them and switch workspace?')
    ) {
      e.preventDefault();
      return;
    }
    void selectWorkspace(slug);
  };

  const handleLensChange: SelectPropTypes['onChange'] = (e) => {
    const lensKey = e.detail.selectedOption?.dataset.lens;
    if (lensKey) {
      selectLens(lensKey);
    }
  };

  const handleExport = (fmt: RdfFormat) => {
    const meta = FORMAT_META[fmt];
    const content = exportRdf(fmt);
    triggerDownload(`${activeSlug}-rev${revisionNumber}.${meta.ext}`, content, meta.mime);
  };

  const handleTriggerImport = (fmt: RdfFormat | null) => {
    pendingImportFormatRef.current = fmt;
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const fmt = pendingImportFormatRef.current || detectFormatFromFilename(file.name);
    try {
      if (file.size > MAX_IMPORT_BYTES) {
        throw new Error(
          `File exceeds maximum size of ${Math.round(MAX_IMPORT_BYTES / (1024 * 1024))} MB`
        );
      }
      const text = await file.text();
      await importRdf(text, fmt);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      useOntologyStore.setState({
        notice: {
          design: 'Negative',
          text: `Failed to import ${file.name} (${fmt.toUpperCase()}): ${msg}`,
        },
      });
    }
  };

  const handleIoMenuItemClick: MenuPropTypes['onItemClick'] = (e) => {
    const action = e.detail.item.dataset.action;
    setIoMenuOpen(false);
    if (!action) return;
    if (action.startsWith('export-img:')) {
      onExportCanvasImage?.(action.slice('export-img:'.length) as CanvasExportFormat);
    } else if (action.startsWith('export:')) {
      handleExport(action.slice('export:'.length) as RdfFormat);
    } else if (action === 'import:auto') {
      handleTriggerImport(null);
    } else if (action.startsWith('import:')) {
      handleTriggerImport(action.slice('import:'.length) as RdfFormat);
    }
  };

  const modeMeta =
    mode === 'admin'
      ? { label: 'Admin Live Editor', design: 'Positive' as const, colorScheme: '8' }
      : mode === 'sandbox'
        ? { label: 'Local Sandbox (IndexedDB)', design: 'Critical' as const, colorScheme: '1' }
        : { label: 'Public Viewer', design: 'Information' as const, colorScheme: '6' };

  const themeIcon =
    themeMode === 'auto' ? paletteIcon : isDark ? darkModeIcon : lightModeIcon;
  const themeTooltip = `Theme: ${
    themeMode === 'auto'
      ? `Auto (${isDark ? 'Horizon Dark' : 'Horizon Light'})`
      : themeMode === 'dark'
        ? 'SAP Horizon Dark'
        : 'SAP Horizon Light'
  } — click to cycle`;

  return (
    <header className="studio-header">
      <ShellBar
        primaryTitle="Ontology Studio"
        secondaryTitle="developers.sap.com Knowledge Graph"
        onLogoClick={() => {
          window.location.href = '/';
        }}
      >
        <ShellBarItem
          icon={homeIcon}
          text="SAP Developers"
          onClick={() => {
            window.location.href = '/';
          }}
        />
        {!session.authenticated && (
          <ShellBarItem
            icon={logIcon}
            text="Admin Sign In"
            onClick={() => {
              const target = encodeURIComponent(
                `${window.location.pathname}${window.location.search}`
              );
              window.location.href = `/login?returnTo=${target}`;
            }}
          />
        )}
        <ShellBarItem
          icon={themeIcon}
          text={themeTooltip}
          onClick={cycleThemeMode}
        />
      </ShellBar>

      <div className="studio-toolbar" role="toolbar" aria-label="Ontology Studio Controls">
        <div className="toolbar-group">
          <label className="toolbar-field">
            <span className="toolbar-label">Workspace</span>
            <Select
              key={`${activeSlug}-${workspaces.length}`}
              aria-label="Ontology Workspace"
              className="toolbar-select"
              onChange={handleWorkspaceChange}
            >
              {workspaces.length === 0 ? (
                <Option data-slug={activeSlug} selected>
                  {activeSlug}
                </Option>
              ) : (
                workspaces.map((ws) => (
                  <Option
                    key={ws.slug}
                    data-slug={ws.slug}
                    selected={ws.slug === activeSlug}
                  >
                    {ws.title} (v{ws.currentRevision})
                  </Option>
                ))
              )}
            </Select>
          </label>

          <label className="toolbar-field">
            <span className="toolbar-label">Lens</span>
            <Select
              aria-label="Diagram Lens"
              className="toolbar-select toolbar-select-lens"
              onChange={handleLensChange}
            >
              {diagrams.length === 0 ? (
                <Option data-lens={activeLensKey} selected>
                  {activeLensKey}
                </Option>
              ) : (
                diagrams.map((d) => (
                  <Option
                    key={d.lensKey}
                    data-lens={d.lensKey}
                    selected={d.lensKey === activeLensKey}
                  >
                    {d.name}
                  </Option>
                ))
              )}
            </Select>
          </label>
        </div>

        <div className="toolbar-group toolbar-group-right">
          <Tag
            design={modeMeta.design}
            colorScheme={modeMeta.colorScheme}
            data-testid="mode-indicator"
          >
            {modeMeta.label}
            {isDirty ? ' • Unsaved' : ''}
          </Tag>

          <Button
            design="Default"
            icon={syntaxIcon}
            onClick={onOpenPrefixManager}
          >
            Prefixes ({Object.keys(prefixes).length})
          </Button>

          {onOpenHanaMappings && (
            <Button
              design="Default"
              icon={databaseIcon}
              onClick={onOpenHanaMappings}
              data-testid="toolbar-hana-mappings-btn"
            >
              HANA Mappings ({tableMappings.length})
            </Button>
          )}

          {onToggleInspector && (
            <Button
              design={inspectorOpen ? 'Emphasized' : 'Default'}
              icon={inspectIcon}
              onClick={onToggleInspector}
              data-testid="toolbar-inspector-toggle-btn"
            >
              Inspector
            </Button>
          )}

          {onToggleSparql && (
            <Button
              design={sparqlOpen ? 'Emphasized' : 'Default'}
              icon={commandLineIcon}
              tooltip="Toggle SPARQL 1.1 Scratchpad (Ctrl+Shift+Q / ⌘⇧Q)"
              onClick={onToggleSparql}
              data-testid="toolbar-sparql-toggle-btn"
            >
              SPARQL
            </Button>
          )}

          {mode === 'admin' && session.canEditOntology && onOpenHistory && (
            <Button
              design="Default"
              icon={historyIcon}
              tooltip="View Revision History & 1-Click Rollback"
              onClick={onOpenHistory}
              data-testid="toolbar-history-btn"
            >
              History
            </Button>
          )}

          <Button
            id="ontology-io-menu-btn"
            design="Default"
            icon={downloadIcon}
            onClick={() => setIoMenuOpen((v) => !v)}
          >
            Import / Export
          </Button>

          <Menu
            opener="ontology-io-menu-btn"
            open={ioMenuOpen}
            onClose={() => setIoMenuOpen(false)}
            onItemClick={handleIoMenuItemClick}
          >
            <MenuItem
              text="Export Turtle (.ttl)"
              icon={downloadIcon}
              data-action="export:ttl"
            />
            <MenuItem
              text="Export OWL / RDF-XML (.owl)"
              icon={downloadIcon}
              data-action="export:owl"
            />
            <MenuItem
              text="Export JSON-LD (.jsonld)"
              icon={downloadIcon}
              data-action="export:jsonld"
            />
            <MenuItem
              text="Export N-Triples (.nt)"
              icon={downloadIcon}
              data-action="export:nt"
            />
            {onExportCanvasImage && (
              <>
                <MenuSeparator />
                <MenuItem
                  text="Export Diagram SVG (.svg)"
                  icon={pictureIcon}
                  data-action="export-img:svg"
                />
                <MenuItem
                  text="Export Diagram PNG @2x (.png)"
                  icon={pictureIcon}
                  data-action="export-img:png"
                />
              </>
            )}
            <MenuSeparator />
            <MenuItem
              text="Import RDF File (.ttl, .owl, .jsonld, .nt)…"
              icon={uploadIcon}
              data-action="import:auto"
            />
          </Menu>

          {mode === 'public' && (
            <Button
              design="Emphasized"
              icon={duplicateIcon}
              onClick={() => void forkToSandbox()}
            >
              Fork to Sandbox
            </Button>
          )}

          {mode === 'sandbox' && (
            <Button
              design="Attention"
              icon={resetIcon}
              onClick={() => void exitSandbox()}
            >
              Exit Sandbox
            </Button>
          )}

          {mode === 'admin' && (
            <Button
              design="Emphasized"
              icon={saveIcon}
              disabled={isSaving || Boolean(parseError)}
              onClick={onOpenSaveDialog}
            >
              {isSaving ? 'Saving…' : 'Save Revision'}
            </Button>
          )}
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".ttl,.turtle,.owl,.rdf,.xml,.jsonld,.json,.nt"
        className="sr-only"
        aria-label="Import RDF Ontology File"
        onChange={(e) => void handleFileSelected(e)}
      />
    </header>
  );
}
