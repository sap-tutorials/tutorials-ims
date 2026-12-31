import { useMemo, useState } from 'react';
import { Bar } from '@ui5/webcomponents-react/Bar';
import { Button } from '@ui5/webcomponents-react/Button';
import { Dialog } from '@ui5/webcomponents-react/Dialog';
import { Input } from '@ui5/webcomponents-react/Input';
import { List } from '@ui5/webcomponents-react/List';
import { ListItemStandard } from '@ui5/webcomponents-react/ListItemStandard';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Tag } from '@ui5/webcomponents-react/Tag';
import { STARTER_TEMPLATES, type ArtifactKind } from '../data/starters';
import { replaceInWorkspaceFile, searchWorkspaceFiles } from '../lib/ide-helpers';
import { useHorizonTheme } from '../lib/theme';
import { usePlaygroundStore } from '../store/usePlaygroundStore';

export function StarterGalleryDialog() {
  const open = usePlaygroundStore((s) => s.starterDialogOpen);
  const setOpen = usePlaygroundStore((s) => s.setStarterDialogOpen);
  const loadStarter = usePlaygroundStore((s) => s.loadStarter);
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return STARTER_TEMPLATES;
    return STARTER_TEMPLATES.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.summary.toLowerCase().includes(q) ||
        t.tags.some((tg) => tg.toLowerCase().includes(q))
    );
  }, [query]);

  return (
    <Dialog
      open={open}
      headerText="ABAP Cloud & CDS Example Gallery"
      onClose={() => setOpen(false)}
      style={{ width: 'min(900px, 92vw)' }}
      footer={
        <Bar
          endContent={
            <Button design="Transparent" onClick={() => setOpen(false)}>
              Close
            </Button>
          }
        />
      }
    >
      <div style={{ padding: '12px 16px 18px' }}>
        <Input
          placeholder="Filter examples by keyword (RAP, CDS, XCO, Table Entity, SQL, REDUCE, ABAP Unit)…"
          value={query}
          onInput={(e) => setQuery(e.target.value)}
          style={{ width: '100%' }}
        />
        <div className="starter-grid">
          {filtered.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              className="starter-card"
              onClick={() => void loadStarter(tpl.id)}
              data-testid={`starter-card-${tpl.id}`}
            >
              <div>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--ide-brand)' }}>
                  {tpl.category} · {tpl.files.length} {tpl.files.length === 1 ? 'file' : 'files'}
                </div>
                <div style={{ fontWeight: 700, fontSize: 14, margin: '4px 0 6px' }}>
                  {tpl.title}
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--ide-muted)', lineHeight: 1.45 }}>
                  {tpl.summary}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                {tpl.tags.map((tg) => (
                  <Tag key={tg} design="Neutral" hideStateIcon>
                    {tg}
                  </Tag>
                ))}
              </div>
            </button>
          ))}
        </div>
      </div>
    </Dialog>
  );
}

export function NewArtifactDialog() {
  const open = usePlaygroundStore((s) => s.newArtifactDialogOpen);
  const setOpen = usePlaygroundStore((s) => s.setNewArtifactDialogOpen);
  const createArtifact = usePlaygroundStore((s) => s.createArtifact);

  const [kind, setKind] = useState<ArtifactKind>('class');
  const [name, setName] = useState('zcl_custom_demo');

  const defaultNameFor = (k: ArtifactKind): string => {
    switch (k) {
      case 'class':
        return 'zcl_custom_demo';
      case 'http':
        return 'zcl_custom_http_api';
      case 'unit':
        return 'ltcl_custom_test';
      case 'tabl':
        return 'zcustom_atrav';
      case 'table_entity':
        return 'ZTE_Custom_Order';
      case 'cds':
        return 'ZI_Custom_Travel';
      case 'cds_type':
        return 'ZTY_Custom_Status';
      case 'ddlx':
        return 'ZC_Custom_Travel';
      case 'bdef':
        return 'ZI_Custom_Travel';
      case 'srvd':
        return 'ZUI_Custom_Travel_O4';
      case 'srvb':
        return 'ZUI_Custom_Travel_O4';
      case 'dcl':
        return 'ZI_Custom_Travel';
      case 'dtel':
        return 'ZDE_Custom_Id';
      case 'doma':
        return 'ZDO_Custom_Status';
      case 'stru':
        return 'zstr_custom_item';
      case 'msag':
        return 'zcm_custom_msgs';
      case 'scratchpad':
        return 'scratch_notes';
    }
  };

  return (
    <Dialog
      open={open}
      headerText="New ABAP Cloud Repository Object"
      onClose={() => setOpen(false)}
      footer={
        <Bar
          endContent={
            <>
              <Button design="Transparent" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button
                design="Emphasized"
                onClick={() => createArtifact(kind, name)}
                data-testid="confirm-create-artifact"
              >
                Create
              </Button>
            </>
          }
        />
      }
    >
      <div
        style={{
          padding: '14px 18px',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          minWidth: 360,
        }}
      >
        <div>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Object Type</div>
          <Select
            style={{ width: '100%' }}
            onChange={(e) => {
              const chosen = (e.detail.selectedOption?.getAttribute('data-kind') ||
                'class') as ArtifactKind;
              setKind(chosen);
              setName(defaultNameFor(chosen));
            }}
          >
            <Option data-kind="class" selected={kind === 'class'}>
              Global ABAP Class (if_oo_adt_classrun)
            </Option>
            <Option data-kind="http" selected={kind === 'http'}>
              HTTP Service Handler (if_http_service_extension)
            </Option>
            <Option data-kind="unit" selected={kind === 'unit'}>
              ABAP Unit Test Class (FOR TESTING)
            </Option>
            <Option data-kind="cds" selected={kind === 'cds'}>
              CDS View Entity (.ddls.asddls)
            </Option>
            <Option data-kind="table_entity" selected={kind === 'table_entity'}>
              CDS Table Entity — DEFINE ROOT TABLE ENTITY (.ddls.asddls)
            </Option>
            <Option data-kind="cds_type" selected={kind === 'cds_type'}>
              CDS Type — DEFINE TYPE Enum/Struct (.ddls.asddls)
            </Option>
            <Option data-kind="ddlx" selected={kind === 'ddlx'}>
              CDS Metadata Extension (.ddlx.asddlxs)
            </Option>
            <Option data-kind="bdef" selected={kind === 'bdef'}>
              RAP Behavior Definition (.bdef.asbdef)
            </Option>
            <Option data-kind="dcl" selected={kind === 'dcl'}>
              CDS Access Control (.dcls.asdcls)
            </Option>
            <Option data-kind="srvd" selected={kind === 'srvd'}>
              CDS Service Definition (.srvd.srvdsrv)
            </Option>
            <Option data-kind="srvb" selected={kind === 'srvb'}>
              RAP Service Binding (.srvb.json)
            </Option>
            <Option data-kind="tabl" selected={kind === 'tabl'}>
              DDIC Database Table (.tabl.abap)
            </Option>
            <Option data-kind="stru" selected={kind === 'stru'}>
              DDIC Structure — define structure (.stru.abap)
            </Option>
            <Option data-kind="dtel" selected={kind === 'dtel'}>
              DDIC Data Element (.dtel.json)
            </Option>
            <Option data-kind="doma" selected={kind === 'doma'}>
              DDIC Domain (.doma.json)
            </Option>
            <Option data-kind="msag" selected={kind === 'msag'}>
              Message Class (.msag.json)
            </Option>
            <Option data-kind="scratchpad" selected={kind === 'scratchpad'}>
              ABAP Scratchpad Snippet (.abap)
            </Option>
          </Select>
        </div>

        <div>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Object Name</div>
          <Input
            value={name}
            onInput={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') createArtifact(kind, name);
            }}
            style={{ width: '100%' }}
          />
        </div>
      </div>
    </Dialog>
  );
}

export function WorkspaceSearchDialog() {
  const open = usePlaygroundStore((s) => s.workspaceSearchOpen);
  const setOpen = usePlaygroundStore((s) => s.setWorkspaceSearchOpen);
  const files = usePlaygroundStore((s) => s.files);
  const updateFileContent = usePlaygroundStore((s) => s.updateFileContent);
  const jumpToLocation = usePlaygroundStore((s) => s.jumpToLocation);
  const setToastMessage = usePlaygroundStore((s) => s.setToastMessage);

  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [useRegex, setUseRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);

  const searchResult = useMemo(
    () => searchWorkspaceFiles(files, query, { regex: useRegex, caseSensitive }),
    [files, query, useRegex, caseSensitive]
  );

  const handleReplaceSingle = (fileName: string, indexInFile: number) => {
    const f = files.find((x) => x.name === fileName);
    if (!f || !query) return;
    const { content, count } = replaceInWorkspaceFile(f.content, query, replacement, {
      regex: useRegex,
      caseSensitive,
      onlyIndex: indexInFile,
    });
    if (count > 0) {
      updateFileContent(fileName, content);
      setToastMessage(`Replaced 1 occurrence in ${fileName}.`);
    }
  };

  const handleReplaceInFile = (fileName: string) => {
    const f = files.find((x) => x.name === fileName);
    if (!f || !query) return;
    const { content, count } = replaceInWorkspaceFile(f.content, query, replacement, {
      regex: useRegex,
      caseSensitive,
    });
    if (count > 0) {
      updateFileContent(fileName, content);
      setToastMessage(`Replaced ${count} occurrence(s) in ${fileName}.`);
    }
  };

  const handleReplaceAll = () => {
    if (!query || searchResult.totalMatches === 0) return;
    let totalReplaced = 0;
    let filesTouched = 0;
    for (const grp of searchResult.groups) {
      const f = files.find((x) => x.name === grp.file);
      if (!f) continue;
      const { content, count } = replaceInWorkspaceFile(f.content, query, replacement, {
        regex: useRegex,
        caseSensitive,
      });
      if (count > 0) {
        updateFileContent(grp.file, content);
        totalReplaced += count;
        filesTouched++;
      }
    }
    setToastMessage(
      `Replaced ${totalReplaced} occurrence(s) across ${filesTouched} file(s).`
    );
  };

  return (
    <Dialog
      open={open}
      headerText="Find & Replace in Workspace (Ctrl+Shift+F)"
      onClose={() => setOpen(false)}
      style={{ width: 'min(760px, 94vw)' }}
      footer={
        <Bar
          startContent={
            <span style={{ fontSize: 12, color: 'var(--ide-muted)' }}>
              {searchResult.regexError
                ? searchResult.regexError
                : query
                ? `${searchResult.totalMatches} match${searchResult.totalMatches === 1 ? '' : 'es'} in ${searchResult.groups.length} file${searchResult.groups.length === 1 ? '' : 's'}`
                : `Searching across ${files.length} workspace file(s)`}
            </span>
          }
          endContent={
            <>
              <Button
                design="Default"
                disabled={!query || searchResult.totalMatches === 0}
                onClick={handleReplaceAll}
                data-testid="ws-search-replace-all"
              >
                Replace All ({searchResult.totalMatches})
              </Button>
              <Button design="Transparent" onClick={() => setOpen(false)}>
                Close
              </Button>
            </>
          }
        />
      }
    >
      <div style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <Input
            placeholder="Find across all workspace files…"
            value={query}
            onInput={(e) => setQuery(e.target.value)}
            style={{ flex: 1, minWidth: 200, fontFamily: 'var(--ide-mono)' }}
            data-testid="ws-search-query"
          />
          <button
            type="button"
            className={`services-subtab-btn ${caseSensitive ? 'active' : ''}`}
            onClick={() => setCaseSensitive(!caseSensitive)}
            title="Match Case"
            data-testid="ws-search-case"
          >
            Aa
          </button>
          <button
            type="button"
            className={`services-subtab-btn ${useRegex ? 'active' : ''}`}
            onClick={() => setUseRegex(!useRegex)}
            title="Use Regular Expression"
            data-testid="ws-search-regex"
          >
            .*
          </button>
        </div>

        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <Input
            placeholder="Replace with…"
            value={replacement}
            onInput={(e) => setReplacement(e.target.value)}
            style={{ flex: 1, fontFamily: 'var(--ide-mono)' }}
            data-testid="ws-search-replace-input"
          />
        </div>

        <div style={{ maxHeight: 380, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {searchResult.regexError && (
            <div style={{ color: '#dc2626', fontSize: 12 }}>{searchResult.regexError}</div>
          )}
          {!searchResult.regexError && query && searchResult.groups.length === 0 && (
            <div style={{ color: 'var(--ide-muted)', fontSize: 12.5, padding: '8px 2px' }}>
              No matches found for <code>{query}</code>.
            </div>
          )}
          {searchResult.groups.map((grp) => (
            <div key={grp.file} className="ws-search-group">
              <div className="ws-search-file-hdr">
                <span>
                  <b>{grp.file}</b> ({grp.matches.length})
                </span>
                <Button
                  design="Transparent"
                  onClick={() => handleReplaceInFile(grp.file)}
                >
                  Replace in File
                </Button>
              </div>
              {grp.matches.slice(0, 40).map((m) => (
                <div
                  key={`${m.file}:${m.from}:${m.indexInFile}`}
                  className="ws-search-match-row"
                >
                  <button
                    type="button"
                    className="ws-search-match-btn"
                    onClick={() => {
                      jumpToLocation(m.file, m.line, m.column);
                      setOpen(false);
                    }}
                  >
                    <span className="abap-ref-loc">
                      {m.line}:{m.column}
                    </span>
                    <span className="ws-search-line-text">{m.lineText.trim()}</span>
                  </button>
                  <button
                    type="button"
                    className="services-subtab-btn"
                    onClick={() => handleReplaceSingle(m.file, m.indexInFile)}
                  >
                    Replace
                  </button>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </Dialog>
  );
}

export function CommandPaletteDialog() {
  const open = usePlaygroundStore((s) => s.commandPaletteOpen);
  const setOpen = usePlaygroundStore((s) => s.setCommandPaletteOpen);
  const { cycleThemeMode } = useHorizonTheme();
  const [filter, setFilter] = useState('');

  const actions = useMemo(() => {
    const st = usePlaygroundStore.getState();
    return [
      { id: 'run', label: 'Run ABAP Console (F9)', run: () => void st.runConsole() },
      { id: 'publish', label: 'Publish & Test OData V4 / HTTP Services', run: () => void st.publishServices() },
      { id: 'fiori', label: 'Open SAP Fiori Elements Preview (List Report & Object Page)', run: () => void st.openFioriPreview() },
      { id: 'ws-search', label: 'Find & Replace Across Workspace (Ctrl+Shift+F)', run: () => st.setWorkspaceSearchOpen(true) },
      { id: 'reset-db', label: 'Reset In-Memory /DMO/ Sandbox DB', run: () => void st.resetSandboxDb() },
      { id: 'debug', label: 'Start Interactive ABAP Debugger (/h)', run: () => void st.startDebug() },
      { id: 'preview', label: 'Open ADT Data Preview (F8)', run: () => void st.runDataPreview(null) },
      { id: 'unit', label: 'Run ABAP Unit Tests (FOR TESTING)', run: () => void st.runUnitTests() },
      { id: 'format', label: 'Pretty Printer: Format Active Source (Shift+F1)', run: () => void st.formatActiveFile() },
      { id: 'new', label: 'New ABAP / CDS / RAP / AFF Artifact…', run: () => st.setNewArtifactDialogOpen(true) },
      { id: 'gallery', label: 'Browse Example & Cheat-Sheet Gallery…', run: () => st.setStarterDialogOpen(true) },
      { id: 'share', label: 'Copy Shareable Workspace Permalink URL', run: () => void st.copyShareUrl() },
      { id: 'zip', label: 'Export Workspace as abapGit .zip', run: () => st.exportAbapGitZip() },
      { id: 'theme', label: 'Cycle Fiori Horizon Theme (Light / Dark / Auto)', run: () => cycleThemeMode() },
      { id: 'disasm', label: 'Inspect Compiled VM Bytecode Disassembly', run: () => void st.runDisassembly() },
    ];
  }, [cycleThemeMode]);

  const visible = actions.filter((a) =>
    a.label.toLowerCase().includes(filter.trim().toLowerCase())
  );

  return (
    <Dialog
      open={open}
      headerText="Command Palette"
      onClose={() => setOpen(false)}
      style={{ width: 'min(540px, 92vw)' }}
    >
      <div style={{ padding: '12px 14px' }}>
        <Input
          placeholder="Type a command…"
          value={filter}
          onInput={(e) => setFilter(e.target.value)}
          style={{ width: '100%', marginBottom: 8 }}
        />
        <List
          onItemClick={(e) => {
            const cmdId = e.detail.item.getAttribute('data-cmd');
            const found = actions.find((a) => a.id === cmdId);
            setOpen(false);
            found?.run();
          }}
        >
          {visible.map((a) => (
            <ListItemStandard key={a.id} data-cmd={a.id}>
              {a.label}
            </ListItemStandard>
          ))}
        </List>
      </div>
    </Dialog>
  );
}

export function ShortcutsDialog() {
  const open = usePlaygroundStore((s) => s.shortcutsDialogOpen);
  const setOpen = usePlaygroundStore((s) => s.setShortcutsDialogOpen);

  const rows = [
    ['F9', 'Compile & Run ABAP Cloud Console'],
    ['F8', 'ADT Data Preview (or Continue when paused in Debugger)'],
    ['F12 / F3 / Ctrl+Click', 'Go to Definition (Cross-File ABAP & CDS Navigation)'],
    ['Shift + F12', 'Find All References / Where-Used'],
    ['Ctrl / Cmd + Shift + F', 'Find & Replace Across All Workspace Files'],
    ['Ctrl / Cmd + D', 'Multi-Cursor: Select Next Occurrence'],
    ['Ctrl / Cmd + .', 'Apply Quick Fix (💡) at Cursor'],
    ['Ctrl / Cmd + Shift + [ / ]', 'Fold / Unfold ABAP & CDS Code Blocks'],
    ['Ctrl / Cmd + Shift + Space', 'Show Call Signature Help'],
    ['Shift + F1', 'ABAP & CDS Pretty Printer (Uppercase Keywords & Indent)'],
    ['Ctrl / Cmd + Space', 'Trigger Context-Aware Code Completion'],
    ['Ctrl / Cmd + K', 'Open Command Palette'],
    ['F5 / F6 / F7', 'Debugger: Step Into / Step Over / Step Out'],
    ['Click Left Gutter', 'Toggle Breakpoint (●) on Line'],
  ];

  return (
    <Dialog
      open={open}
      headerText="ADT & Web IDE Keyboard Shortcuts"
      onClose={() => setOpen(false)}
      footer={
        <Bar
          endContent={
            <Button design="Emphasized" onClick={() => setOpen(false)}>
              Got it
            </Button>
          }
        />
      }
    >
      <div style={{ padding: '12px 18px' }}>
        <table className="horizon-data-table" style={{ marginBottom: 0 }}>
          <thead>
            <tr>
              <th>Shortcut</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([k, desc]) => (
              <tr key={k}>
                <td>
                  <b>{k}</b>
                </td>
                <td>{desc}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Dialog>
  );
}

export default function IdeDialogs() {
  return (
    <>
      <StarterGalleryDialog />
      <NewArtifactDialog />
      <WorkspaceSearchDialog />
      <CommandPaletteDialog />
      <ShortcutsDialog />
    </>
  );
}
