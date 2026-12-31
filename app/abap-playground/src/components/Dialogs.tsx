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
          placeholder="Filter examples by keyword (RAP, CDS, SQL, REDUCE, ABAP Unit, Clean Core)…"
          value={query}
          onInput={(e) => setQuery(e.target.value)}
          style={{ width: '100%' }}
        />
        <div className="starter-grid">
          {filtered.map((tpl) => (
            <div
              key={tpl.id}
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
            </div>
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
      case 'cds':
        return 'ZI_Custom_Travel';
      case 'ddlx':
        return 'ZC_Custom_Travel';
      case 'bdef':
        return 'ZI_Custom_Travel';
      case 'srvd':
        return 'ZUI_Custom_Travel_O4';
      case 'dcl':
        return 'ZI_Custom_Travel';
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
      <div style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 12, minWidth: 340 }}>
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
            <Option data-kind="tabl" selected={kind === 'tabl'}>
              DDIC Database Table (.tabl.abap)
            </Option>
            <Option data-kind="cds" selected={kind === 'cds'}>
              CDS View Entity (.ddls.asddls)
            </Option>
            <Option data-kind="ddlx" selected={kind === 'ddlx'}>
              CDS Metadata Extension (.ddlx.asddlxs)
            </Option>
            <Option data-kind="bdef" selected={kind === 'bdef'}>
              RAP Behavior Definition (.bdef.asbdef)
            </Option>
            <Option data-kind="srvd" selected={kind === 'srvd'}>
              CDS Service Definition (.srvd.srvdsrv)
            </Option>
            <Option data-kind="dcl" selected={kind === 'dcl'}>
              CDS Access Control (.dcls.asdcls)
            </Option>
            <Option data-kind="unit" selected={kind === 'unit'}>
              ABAP Unit Test Class (FOR TESTING)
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
            style={{ width: '100%' }}
          />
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
      { id: 'reset-db', label: 'Reset In-Memory /DMO/ Sandbox DB', run: () => void st.resetSandboxDb() },
      { id: 'debug', label: 'Start Interactive ABAP Debugger (/h)', run: () => void st.startDebug() },
      { id: 'preview', label: 'Open ADT Data Preview (F8)', run: () => void st.runDataPreview(null) },
      { id: 'unit', label: 'Run ABAP Unit Tests (FOR TESTING)', run: () => void st.runUnitTests() },
      { id: 'format', label: 'Pretty Printer: Format Active Source (Shift+F1)', run: () => void st.formatActiveFile() },
      { id: 'new', label: 'New ABAP / CDS / RAP Artifact…', run: () => st.setNewArtifactDialogOpen(true) },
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
      <CommandPaletteDialog />
      <ShortcutsDialog />
    </>
  );
}
