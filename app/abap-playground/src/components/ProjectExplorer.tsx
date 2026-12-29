import { Button } from '@ui5/webcomponents-react/Button';
import '@ui5/webcomponents-icons/dist/add-document.js';
import '@ui5/webcomponents-icons/dist/delete.js';
import { DMO_REFERENCE_TABLES } from '../data/starters';
import { usePlaygroundStore } from '../store/usePlaygroundStore';

function badgeForFile(name: string): string {
  const low = name.toLowerCase();
  if (low.includes('.tabl.') || low.endsWith('.astabl') || low.endsWith('.tabl')) return 'TABL';
  if (low.includes('.srvd') || low.endsWith('.srvdsrv')) return 'SRVD';
  if (low.includes('.dcl')) return 'DCL';
  if (low.includes('.ddlx') || low.endsWith('.asddlxs')) return 'DDLX';
  if (low.includes('.ddls') || low.endsWith('.cds')) return 'DDLS';
  if (low.includes('.bdef')) return 'BDEF';
  if (low.includes('.intf.')) return 'INTF';
  if (low.includes('.clas.')) return 'CLAS';
  return 'ABAP';
}

export function ProjectExplorer() {
  const files = usePlaygroundStore((s) => s.files);
  const activeFile = usePlaygroundStore((s) => s.activeFile);
  const selectFile = usePlaygroundStore((s) => s.selectFile);
  const deleteFile = usePlaygroundStore((s) => s.deleteFile);
  const runDataPreview = usePlaygroundStore((s) => s.runDataPreview);
  const setNewArtifactDialogOpen = usePlaygroundStore((s) => s.setNewArtifactDialogOpen);

  const cdsFiles = files.filter((f) => {
    const l = f.name.toLowerCase();
    return (
      l.includes('.tabl.') ||
      l.endsWith('.astabl') ||
      l.endsWith('.tabl') ||
      l.includes('.ddls') ||
      l.includes('.ddlx') ||
      l.endsWith('.asddlxs') ||
      l.includes('.bdef') ||
      l.includes('.dcl') ||
      l.includes('.srvd') ||
      l.endsWith('.srvdsrv')
    );
  });
  const abapFiles = files.filter((f) => !cdsFiles.includes(f));

  return (
    <aside className="ide-explorer" aria-label="ADT Project Explorer" data-testid="project-explorer">
      <div className="ide-explorer-header">
        <span>Package $TMP</span>
        <Button
          design="Transparent"
          icon="add-document"
          tooltip="New ABAP Cloud / CDS / RAP Artifact"
          onClick={() => setNewArtifactDialogOpen(true)}
          data-testid="btn-new-artifact"
        >
          New
        </Button>
      </div>

      <div className="ide-tree-body">
        {cdsFiles.length > 0 && (
          <>
            <div className="ide-tree-section">Core Data Services ({cdsFiles.length})</div>
            {cdsFiles.map((f) => (
              <div
                key={f.name}
                className={`ide-tree-item ${f.name === activeFile ? 'active' : ''}`}
                onClick={() => selectFile(f.name)}
                data-testid={`tree-file-${f.name}`}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {f.name}
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span className="ide-tree-badge">{badgeForFile(f.name)}</span>
                  {files.length > 1 && (
                    <button
                      type="button"
                      className="ide-file-tab-close"
                      title={`Delete ${f.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteFile(f.name);
                      }}
                    >
                      ×
                    </button>
                  )}
                </span>
              </div>
            ))}
          </>
        )}

        <div className="ide-tree-section" style={{ marginTop: 8 }}>
          Source Code Library ({abapFiles.length})
        </div>
        {abapFiles.map((f) => (
          <div
            key={f.name}
            className={`ide-tree-item ${f.name === activeFile ? 'active' : ''}`}
            onClick={() => selectFile(f.name)}
            data-testid={`tree-file-${f.name}`}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {f.name}
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span className="ide-tree-badge">{badgeForFile(f.name)}</span>
              {files.length > 1 && (
                <button
                  type="button"
                  className="ide-file-tab-close"
                  title={`Delete ${f.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    deleteFile(f.name);
                  }}
                >
                  ×
                </button>
              )}
            </span>
          </div>
        ))}

        <div className="ide-tree-section" style={{ marginTop: 12 }}>
          Dictionary (/DMO/ Reference)
        </div>
        {DMO_REFERENCE_TABLES.map((t) => (
          <div
            key={t.name}
            className="ide-tree-item"
            title={`${t.description} — Click for F8 Data Preview`}
            onClick={() => void runDataPreview(t.name)}
            data-testid={`tree-dmo-${t.name}`}
          >
            <span style={{ fontSize: 12 }}>{t.name.toLowerCase()}</span>
            <span className="ide-tree-badge">TABL · F8</span>
          </div>
        ))}
      </div>
    </aside>
  );
}
