import { useMemo } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { Option } from '@ui5/webcomponents-react/Option';
import { SegmentedButton } from '@ui5/webcomponents-react/SegmentedButton';
import { SegmentedButtonItem } from '@ui5/webcomponents-react/SegmentedButtonItem';
import { Select } from '@ui5/webcomponents-react/Select';
import { ShellBar } from '@ui5/webcomponents-react/ShellBar';
import { ShellBarItem } from '@ui5/webcomponents-react/ShellBarItem';
import { Tag } from '@ui5/webcomponents-react/Tag';
import '@ui5/webcomponents-icons/dist/media-play.js';
import '@ui5/webcomponents-icons/dist/share-2.js';
import '@ui5/webcomponents-icons/dist/download.js';
import '@ui5/webcomponents-icons/dist/reset.js';
import '@ui5/webcomponents-icons/dist/light-mode.js';
import '@ui5/webcomponents-icons/dist/dark-mode.js';
import '@ui5/webcomponents-icons/dist/palette.js';
import '@ui5/webcomponents-icons/dist/menu2.js';
import '@ui5/webcomponents-icons/dist/border.js';
import '@ui5/webcomponents-icons/dist/syntax.js';
import '@ui5/webcomponents-icons/dist/lab.js';
import { PERSONAS, RUNTIME_META, STARTER_TEMPLATES } from '../data/starters';
import { useHorizonTheme } from '../lib/theme';
import { usePlatformStore } from '../store/usePlatformStore';
import type { EditorViewMode, PersonaId, RuntimeMode } from '../types/platform';

const RUNTIMES: RuntimeMode[] = ['cap', 'python', 'platform', 'mesh'];
const PERSONA_ORDER: PersonaId[] = ['admin', 'developer', 'viewer', 'anonymous'];

export function WorkbenchHeader() {
  const { themeMode, isDark, cycleThemeMode } = useHorizonTheme();

  const runtime = usePlatformStore((s) => s.runtime);
  const starterId = usePlatformStore((s) => s.starterId);
  const persona = usePlatformStore((s) => s.persona);
  const editorViewMode = usePlatformStore((s) => s.editorViewMode);
  const explorerOpen = usePlatformStore((s) => s.explorerOpen);
  const dockPosition = usePlatformStore((s) => s.dockPosition);
  const busyAction = usePlatformStore((s) => s.busyAction);
  const elapsedMs = usePlatformStore((s) => s.elapsedMs);
  const fuelUsed = usePlatformStore((s) => s.fuelUsed);

  const setRuntime = usePlatformStore((s) => s.setRuntime);
  const loadStarter = usePlatformStore((s) => s.loadStarter);
  const setPersona = usePlatformStore((s) => s.setPersona);
  const setEditorViewMode = usePlatformStore((s) => s.setEditorViewMode);
  const setExplorerOpen = usePlatformStore((s) => s.setExplorerOpen);
  const setDockPosition = usePlatformStore((s) => s.setDockPosition);
  const runActiveRuntime = usePlatformStore((s) => s.runActiveRuntime);
  const compileCds = usePlatformStore((s) => s.compileCds);
  const runCapTests = usePlatformStore((s) => s.runCapTests);
  const copyShareUrl = usePlatformStore((s) => s.copyShareUrl);
  const exportProjectZip = usePlatformStore((s) => s.exportProjectZip);
  const resetCurrentStarter = usePlatformStore((s) => s.resetCurrentStarter);

  const groupedStarters = useMemo(
    () =>
      RUNTIMES.flatMap((rt) =>
        STARTER_TEMPLATES.filter((tpl) => tpl.runtime === rt).map((tpl) => ({
          ...tpl,
          groupLabel: RUNTIME_META[rt].shortLabel,
        }))
      ),
    []
  );

  const themeLabel =
    themeMode === 'auto'
      ? `Theme: Auto (${isDark ? 'Dark' : 'Light'})`
      : themeMode === 'dark'
      ? 'Theme: Horizon Dark'
      : 'Theme: Horizon Light';

  return (
    <>
      <ShellBar
        primaryTitle="SAP Business AI Platform Playground"
        secondaryTitle="developers.sap.com · Multi-Runtime Web IDE (WASM)"
        data-testid="platform-shellbar"
        startButton={
          <Button
            icon="menu2"
            design="Transparent"
            tooltip="Toggle Workspace Explorer"
            onClick={() => setExplorerOpen(!explorerOpen)}
            data-testid="toggle-explorer-btn"
          />
        }
      >
        <ShellBarItem
          icon="border"
          text={dockPosition === 'right' ? 'Dock Output Bottom' : 'Dock Output Right'}
          onClick={() => setDockPosition(dockPosition === 'right' ? 'bottom' : 'right')}
          data-testid="shell-dock-toggle"
        />
        <ShellBarItem
          icon={themeMode === 'auto' ? 'palette' : isDark ? 'dark-mode' : 'light-mode'}
          text={themeLabel}
          onClick={cycleThemeMode}
          data-testid="shell-theme-toggle"
        />
      </ShellBar>

      <div
        className="ide-action-bar"
        role="toolbar"
        aria-label="SAP Business AI Platform Workbench Controls"
      >
        <div className="ide-action-group">
          <SegmentedButton
            accessibleName="Select Platform Runtime"
            data-testid="runtime-switcher"
            onSelectionChange={(e) => {
              const selected = e.detail.selectedItems?.[0]?.getAttribute('data-runtime') as
                | RuntimeMode
                | null;
              if (selected && selected !== runtime) {
                setRuntime(selected);
              }
            }}
          >
            {RUNTIMES.map((rt) => (
              <SegmentedButtonItem
                key={rt}
                data-runtime={rt}
                selected={runtime === rt}
                tooltip={RUNTIME_META[rt].subtitle}
              >
                {RUNTIME_META[rt].shortLabel}
              </SegmentedButtonItem>
            ))}
          </SegmentedButton>

          <Button
            design="Emphasized"
            icon="media-play"
            disabled={busyAction !== null}
            onClick={() => void runActiveRuntime()}
            tooltip="Run active runtime (F9 / Ctrl+Enter)"
            data-testid="btn-run"
          >
            {busyAction ? busyAction : 'Run (F9)'}
          </Button>

          {runtime === 'python' && (
            <SegmentedButton
              accessibleName="Toggle Python Code or Jupyter Notebook View"
              data-testid="editor-view-switcher"
              onSelectionChange={(e) => {
                const selected = e.detail.selectedItems?.[0]?.getAttribute('data-view-mode') as
                  | EditorViewMode
                  | null;
                if (selected && selected !== editorViewMode) {
                  setEditorViewMode(selected);
                }
              }}
            >
              <SegmentedButtonItem
                data-view-mode="code"
                selected={editorViewMode === 'code'}
                tooltip="Edit raw Python / JSON source"
              >
                Code
              </SegmentedButtonItem>
              <SegmentedButtonItem
                data-view-mode="notebook"
                selected={editorViewMode === 'notebook'}
                tooltip="Interactive Jupyter Notebook Emulator (.ipynb / # %%)"
              >
                Notebook
              </SegmentedButtonItem>
            </SegmentedButton>
          )}

          {(runtime === 'cap' || runtime === 'mesh') && (
            <Button
              design="Default"
              icon="syntax"
              disabled={busyAction !== null}
              onClick={() => void compileCds()}
              tooltip="Compile CDS to SAP HANA Cloud DDL, SQLite DDL, EDMX & CSN"
              data-testid="btn-compile-cds"
            >
              Compile CDS
            </Button>
          )}

          {runtime === 'cap' && (
            <Button
              design="Default"
              icon="lab"
              disabled={busyAction !== null}
              onClick={() => void runCapTests()}
              tooltip="Execute CAP automated tests using cds.test()"
              data-testid="btn-run-cap-tests"
            >
              Run Tests (cds.test)
            </Button>
          )}
        </div>

        <div className="ide-action-group">
          <span className="ide-inline-label">Starter</span>
          <Select
            accessibleName="Starter Template Picker"
            style={{ width: 270 }}
            data-testid="starter-select"
            onChange={(e) => {
              const id = e.detail.selectedOption?.getAttribute('data-starter-id');
              if (id && id !== starterId) {
                loadStarter(id);
              }
            }}
          >
            {groupedStarters.map((tpl) => (
              <Option
                key={tpl.id}
                data-starter-id={tpl.id}
                additionalText={tpl.groupLabel}
                selected={tpl.id === starterId}
              >
                {tpl.title}
              </Option>
            ))}
          </Select>

          <span className="ide-inline-label">Persona</span>
          <Select
            accessibleName="Caller Persona"
            style={{ width: 132 }}
            data-testid="persona-select"
            onChange={(e) => {
              const pid = e.detail.selectedOption?.getAttribute('data-persona-id') as
                | PersonaId
                | null;
              if (pid) setPersona(pid);
            }}
          >
            {PERSONA_ORDER.map((pid) => (
              <Option key={pid} data-persona-id={pid} selected={pid === persona}>
                {PERSONAS[pid].label}
              </Option>
            ))}
          </Select>

          {elapsedMs !== null && (
            <Tag design="Neutral" hideStateIcon data-testid="perf-tag">
              {elapsedMs.toFixed(1)} ms{fuelUsed ? ` · ${fuelUsed.toLocaleString()} fuel` : ''}
            </Tag>
          )}

          <Button
            design="Transparent"
            icon="share-2"
            onClick={() => void copyShareUrl()}
            tooltip="Copy deep-link Share URL (#ws=...)"
            data-testid="btn-share"
          >
            Share
          </Button>
          <Button
            design="Transparent"
            icon="download"
            onClick={exportProjectZip}
            tooltip="Export project workspace as .zip for BAS / VS Code"
            data-testid="btn-export-zip"
          >
            Export .zip
          </Button>
          <Button
            design="Transparent"
            icon="reset"
            onClick={resetCurrentStarter}
            tooltip="Reset workspace files to starter template"
            data-testid="btn-reset"
          >
            Reset
          </Button>
        </div>
      </div>
    </>
  );
}
