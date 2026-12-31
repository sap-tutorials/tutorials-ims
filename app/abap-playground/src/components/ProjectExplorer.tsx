import { Button } from '@ui5/webcomponents-react/Button';
import '@ui5/webcomponents-icons/dist/add-document.js';
import '@ui5/webcomponents-icons/dist/delete.js';
import { DMO_REFERENCE_TABLES } from '../data/starters';
import { classifyAffFile, type AffExplorerGroup } from '../lib/ide-helpers';
import { usePlaygroundStore } from '../store/usePlaygroundStore';
import type { DocumentSymbol, SourceFile } from '../types/playground';

const SYMBOL_KIND_BADGE: Record<DocumentSymbol['kind'], string> = {
  class: 'CLS',
  interface: 'INT',
  method: 'MTH',
  type: 'TYP',
  view: 'CDS',
  table: 'TBL',
  behavior: 'BHF',
  action: 'ACT',
  function: 'FNC',
  determination: 'DET',
  validation: 'VAL',
  event: 'EVT',
  service: 'SRV',
  role: 'DCL',
  field: 'FLD',
  constant: 'CON',
  message: 'MSG',
};

const GROUP_SECTIONS: Array<{ key: AffExplorerGroup; label: string }> = [
  { key: 'cds', label: 'Core Data Services' },
  { key: 'ddic', label: 'Data Dictionary & AFF' },
  { key: 'service', label: 'Business Services' },
  { key: 'abap', label: 'Source Code Library' },
];

export function ProjectExplorer() {
  const files = usePlaygroundStore((s) => s.files);
  const activeFile = usePlaygroundStore((s) => s.activeFile);
  const activeFileSymbols = usePlaygroundStore((s) => s.activeFileSymbols);
  const selectFile = usePlaygroundStore((s) => s.selectFile);
  const deleteFile = usePlaygroundStore((s) => s.deleteFile);
  const runDataPreview = usePlaygroundStore((s) => s.runDataPreview);
  const jumpToLocation = usePlaygroundStore((s) => s.jumpToLocation);
  const setNewArtifactDialogOpen = usePlaygroundStore((s) => s.setNewArtifactDialogOpen);

  const grouped: Record<AffExplorerGroup, SourceFile[]> = {
    cds: [],
    ddic: [],
    service: [],
    abap: [],
  };

  for (const f of files) {
    const info = classifyAffFile(f.name);
    grouped[info.group].push(f);
  }

  return (
    <aside className="ide-explorer" aria-label="ADT Project Explorer" data-testid="project-explorer">
      <div className="ide-explorer-header">
        <span>Package $TMP</span>
        <Button
          design="Transparent"
          icon="add-document"
          tooltip="New ABAP Cloud / CDS / RAP / AFF Artifact"
          onClick={() => setNewArtifactDialogOpen(true)}
          data-testid="btn-new-artifact"
        >
          New
        </Button>
      </div>

      <div className="ide-tree-body">
        {GROUP_SECTIONS.map((sec, sIdx) => {
          const list = grouped[sec.key];
          if (list.length === 0) return null;
          return (
            <div key={sec.key}>
              <div className="ide-tree-section" style={sIdx > 0 ? { marginTop: 8 } : undefined}>
                {sec.label} ({list.length})
              </div>
              {list.map((f) => {
                const info = classifyAffFile(f.name);
                return (
                  <div
                    key={f.name}
                    className={`ide-tree-row ${f.name === activeFile ? 'active' : ''}`}
                    data-testid={`tree-file-${f.name}`}
                  >
                    <button
                      type="button"
                      className="ide-tree-item-btn"
                      aria-current={f.name === activeFile ? 'page' : undefined}
                      onClick={() => selectFile(f.name)}
                    >
                      <span className="ide-tree-icon" aria-hidden="true">
                        {info.icon}
                      </span>
                      <span className="ide-tree-label">{f.name}</span>
                      <span className="ide-tree-badge">{info.badge}</span>
                    </button>
                    {files.length > 1 && (
                      <button
                        type="button"
                        className="ide-file-tab-close"
                        title={`Delete ${f.name}`}
                        aria-label={`Delete ${f.name}`}
                        onClick={() => deleteFile(f.name)}
                      >
                        ×
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}

        {/* Document Symbols Outline */}
        <div className="ide-tree-section" style={{ marginTop: 12 }}>
          Outline ({activeFileSymbols.length})
        </div>
        {activeFileSymbols.length === 0 ? (
          <div style={{ padding: '4px 16px', fontSize: 11.5, color: 'var(--ide-muted)' }}>
            No symbols in {activeFile}
          </div>
        ) : (
          <div className="ide-outline-list" data-testid="explorer-outline">
            {activeFileSymbols.map((sym, idx) => (
              <button
                key={`${sym.name}:${sym.line}:${idx}`}
                type="button"
                className="ide-tree-item-btn ide-outline-item"
                style={sym.containerName ? { paddingLeft: 28 } : undefined}
                title={`${sym.name}${sym.detail ? ` — ${sym.detail}` : ''} (Line ${sym.line})`}
                onClick={() => jumpToLocation(activeFile, sym.line, sym.column)}
                data-testid={`outline-sym-${idx}`}
              >
                <span className="ide-tree-badge ide-sym-badge">
                  {SYMBOL_KIND_BADGE[sym.kind] || 'SYM'}
                </span>
                <span className="ide-tree-label">{sym.name}</span>
                <span style={{ fontSize: 10.5, color: 'var(--ide-muted)', flexShrink: 0 }}>
                  :{sym.line}
                </span>
              </button>
            ))}
          </div>
        )}

        <div className="ide-tree-section" style={{ marginTop: 12 }}>
          Dictionary (/DMO/ Reference)
        </div>
        {DMO_REFERENCE_TABLES.map((t) => (
          <div key={t.name} className="ide-tree-row" data-testid={`tree-dmo-${t.name}`}>
            <button
              type="button"
              className="ide-tree-item-btn"
              title={`${t.description} — Click for F8 Data Preview`}
              onClick={() => void runDataPreview(t.name)}
            >
              <span className="ide-tree-icon" aria-hidden="true">
                ⊞
              </span>
              <span className="ide-tree-label" style={{ fontSize: 12 }}>
                {t.name.toLowerCase()}
              </span>
              <span className="ide-tree-badge">TABL · F8</span>
            </button>
          </div>
        ))}
      </div>
    </aside>
  );
}
