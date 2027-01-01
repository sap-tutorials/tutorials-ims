import { useMemo, useState } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import '@ui5/webcomponents-icons/dist/add.js';
import { PERSONAS, RUNTIME_META } from '../data/starters';
import { usePlatformStore } from '../store/usePlatformStore';

function badgeForFile(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.cds')) return 'CDS';
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 'JS';
  if (lower.endsWith('.ts')) return 'TS';
  if (lower.endsWith('.py')) return 'PY';
  if (lower.endsWith('.ipynb')) return 'IPYNB';
  if (lower.endsWith('.xml') || lower.endsWith('.edmx')) return 'XML';
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'YAML';
  if (lower.endsWith('.json')) return 'JSON';
  if (lower.endsWith('.csv')) return 'CSV';
  if (lower.endsWith('.sh')) return 'SH';
  return 'FILE';
}

function groupForFile(name: string): string {
  if (name.includes('/')) {
    return `${name.split('/')[0]}/`;
  }
  return 'root';
}

export function FileExplorer() {
  const files = usePlatformStore((s) => s.files);
  const activeFile = usePlatformStore((s) => s.activeFile);
  const runtime = usePlatformStore((s) => s.runtime);
  const persona = usePlatformStore((s) => s.persona);
  const selectFile = usePlatformStore((s) => s.selectFile);
  const addFile = usePlatformStore((s) => s.addFile);
  const deleteFile = usePlatformStore((s) => s.deleteFile);

  const [creating, setCreating] = useState(false);
  const [newFileName, setNewFileName] = useState('');

  const grouped = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const f of files) {
      const grp = groupForFile(f.name);
      const list = map.get(grp) ?? [];
      list.push(f.name);
      map.set(grp, list);
    }
    return Array.from(map.entries()).sort(([a], [b]) => {
      if (a === 'root') return -1;
      if (b === 'root') return 1;
      return a.localeCompare(b);
    });
  }, [files]);

  const handleCreate = () => {
    const trimmed = newFileName.trim();
    if (!trimmed) return;
    addFile(trimmed, `// ${trimmed}\n`);
    setNewFileName('');
    setCreating(false);
  };

  const pInfo = PERSONAS[persona];

  return (
    <aside className="ide-explorer" aria-label="Workspace Files" data-testid="file-explorer">
      <div className="ide-explorer-header">
        <span>Workspace ({files.length})</span>
        <Button
          icon="add"
          design="Transparent"
          tooltip="New File"
          onClick={() => setCreating((v) => !v)}
          data-testid="btn-new-file"
        >
          New
        </Button>
      </div>

      {creating && (
        <div className="ide-new-file-bar">
          <input
            className="ide-new-file-input"
            type="text"
            placeholder="srv/helper.js"
            value={newFileName}
            autoFocus
            onChange={(e) => setNewFileName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleCreate();
              if (e.key === 'Escape') {
                setCreating(false);
                setNewFileName('');
              }
            }}
            data-testid="input-new-file"
          />
          <Button design="Emphasized" onClick={handleCreate} data-testid="btn-confirm-new-file">
            Add
          </Button>
        </div>
      )}

      <div className="ide-tree-body">
        {grouped.map(([group, names]) => (
          <div key={group}>
            <div className="ide-tree-section">{group}</div>
            {names.map((name) => {
              const display = group === 'root' ? name : name.slice(group.length);
              const isActive = name === activeFile;
              return (
                <div
                  key={name}
                  className={`ide-tree-item${isActive ? ' active' : ''}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => selectFile(name)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      selectFile(name);
                    }
                  }}
                  title={name}
                  data-testid={`tree-file-${name}`}
                >
                  <span className="ide-tree-name">{display}</span>
                  <span className="ide-tree-actions">
                    <span className="ide-tree-badge">{badgeForFile(name)}</span>
                    {files.length > 1 && (
                      <button
                        type="button"
                        className="ide-tree-del"
                        aria-label={`Delete ${name}`}
                        title={`Delete ${name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteFile(name);
                        }}
                      >
                        ×
                      </button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <div className="ide-explorer-footer">
        <div>
          <strong>{RUNTIME_META[runtime].title}</strong>
        </div>
        <div style={{ marginTop: 2 }}>{RUNTIME_META[runtime].subtitle}</div>
        <div style={{ marginTop: 6 }}>
          <strong>Caller:</strong> {pInfo.label} ({pInfo.roles.length ? pInfo.roles.join(', ') : 'no scopes'})
        </div>
      </div>
    </aside>
  );
}
