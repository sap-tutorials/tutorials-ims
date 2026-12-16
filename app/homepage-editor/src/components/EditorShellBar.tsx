import { useState } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { Option } from '@ui5/webcomponents-react/Option';
import { Popover } from '@ui5/webcomponents-react/Popover';
import { Select } from '@ui5/webcomponents-react/Select';
import { ShellBar } from '@ui5/webcomponents-react/ShellBar';
import { ShellBarItem } from '@ui5/webcomponents-react/ShellBarItem';
import { Switch } from '@ui5/webcomponents-react/Switch';
import { Tag } from '@ui5/webcomponents-react/Tag';
import { Text } from '@ui5/webcomponents-react/Text';
import type { SelectPropTypes } from '@ui5/webcomponents-react/Select';
import undoIcon from '@ui5/webcomponents-icons/dist/undo.js';
import redoIcon from '@ui5/webcomponents-icons/dist/redo.js';
import desktopIcon from '@ui5/webcomponents-icons/dist/desktop-mobile.js';
import tabletIcon from '@ui5/webcomponents-icons/dist/ipad.js';
import mobileIcon from '@ui5/webcomponents-icons/dist/iphone.js';
import lightModeIcon from '@ui5/webcomponents-icons/dist/light-mode.js';
import darkModeIcon from '@ui5/webcomponents-icons/dist/dark-mode.js';
import paletteIcon from '@ui5/webcomponents-icons/dist/palette.js';
import saveIcon from '@ui5/webcomponents-icons/dist/save.js';
import shareIcon from '@ui5/webcomponents-icons/dist/share-2.js';
import historyIcon from '@ui5/webcomponents-icons/dist/history.js';
import uploadToCloudIcon from '@ui5/webcomponents-icons/dist/upload-to-cloud.js';
import lockedIcon from '@ui5/webcomponents-icons/dist/locked.js';
import homeIcon from '@ui5/webcomponents-icons/dist/home.js';
import alertIcon from '@ui5/webcomponents-icons/dist/alert.js';
import acceptIcon from '@ui5/webcomponents-icons/dist/accept.js';
import { PAGE_WORKSPACES, type PageSlug } from '@tutorials/homepage-layout';
import {
  useEditorStore,
  VIEWPORT_WIDTHS,
  type ViewportPreset,
} from '../store/useEditorStore';
import { useHorizonTheme } from '../lib/theme';
import ValidationPopover from './ValidationPopover';
import RevisionHistoryDrawer from './RevisionHistoryDrawer';
import SchedulePublishDialog from './SchedulePublishDialog';
import SharePreviewDialog from './SharePreviewDialog';

const VIEWPORT_OPTIONS: ReadonlyArray<{
  key: ViewportPreset;
  label: string;
  icon: string;
}> = [
  { key: 'desktop', label: `Desktop (${VIEWPORT_WIDTHS.desktop}px)`, icon: desktopIcon },
  { key: 'tablet', label: `Tablet (${VIEWPORT_WIDTHS.tablet}px)`, icon: tabletIcon },
  { key: 'mobile', label: `Mobile (${VIEWPORT_WIDTHS.mobile}px)`, icon: mobileIcon },
];

export default function EditorShellBar() {
  const { themeMode, isDark, cycleThemeMode } = useHorizonTheme();

  const activePageSlug = useEditorStore((s) => s.activePageSlug);
  const workspaceMetaBySlug = useEditorStore((s) => s.workspaceMetaBySlug);
  const pastCount = useEditorStore((s) => s.past.length);
  const futureCount = useEditorStore((s) => s.future.length);
  const viewport = useEditorStore((s) => s.viewport);
  const canvasTheme = useEditorStore((s) => s.canvasTheme);
  const canvasMode = useEditorStore((s) => s.canvasMode);
  const validation = useEditorStore((s) => s.validation);
  const capabilities = useEditorStore((s) => s.capabilities);

  const selectWorkspace = useEditorStore((s) => s.selectWorkspace);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const setViewport = useEditorStore((s) => s.setViewport);
  const toggleCanvasTheme = useEditorStore((s) => s.toggleCanvasTheme);
  const setCanvasMode = useEditorStore((s) => s.setCanvasMode);
  const saveDraft = useEditorStore((s) => s.saveDraft);
  const isSaving = useEditorStore((s) => s.isSaving);
  const setEditorAllowAdminPublish = useEditorStore((s) => s.setEditorAllowAdminPublish);

  const [policyPopoverOpen, setPolicyPopoverOpen] = useState(false);
  const [validationOpen, setValidationOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [publishDialogOpen, setPublishDialogOpen] = useState(false);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);

  const activeMeta = workspaceMetaBySlug[activePageSlug];

  const handleWorkspaceChange: SelectPropTypes['onChange'] = (e) => {
    const nextSlug = e.detail.selectedOption?.dataset.slug as PageSlug | undefined;
    if (!nextSlug || nextSlug === activePageSlug) return;
    // Unsaved edits for every workspace remain preserved in session memory
    // (`documentsBySlug`), so switching workspaces never discards work.
    selectWorkspace(nextSlug);
  };

  const statusTagLabel = activeMeta?.isDirty
    ? 'Unsaved Draft'
    : activeMeta?.status === 'SCHEDULED'
      ? 'Scheduled'
      : activeMeta?.status === 'PUBLISHED'
        ? `Published v${activeMeta.publishedRevisionNumber ?? 1}`
        : 'Draft Only';

  const statusColorScheme = activeMeta?.isDirty
    ? '2'
    : activeMeta?.status === 'SCHEDULED'
      ? '5'
      : '8';

  const publishTooltip = capabilities.canPublish
    ? validation.canPublish
      ? 'Publish or schedule this workspace layout'
      : `Resolve ${validation.errorCount} blocking guardrail error(s) before publishing`
    : 'Publishing requires SuperAdmin approval (or SuperAdmin can enable Admin Publishing Policy). Use Share Preview to request review.';

  return (
    <header className="hp-editor-header" data-testid="editor-shell-header">
      <ShellBar
        primaryTitle="Homepage & Shelf Studio"
        secondaryTitle="SAP Developers Portal"
      >
        <ShellBarItem
          icon={homeIcon}
          text="Admin Portal"
          onClick={() => {
            window.location.href = '/admin-ui/';
          }}
        />
        <ShellBarItem
          icon={themeMode === 'auto' ? paletteIcon : isDark ? darkModeIcon : lightModeIcon}
          text={`Studio Theme: ${themeMode}`}
          onClick={cycleThemeMode}
        />
      </ShellBar>

      <div className="hp-editor-toolbar" role="toolbar" aria-label="Workspace and editor controls">
        {/* Left: Workspace Switcher + Status */}
        <div className="hp-toolbar-group">
          <label className="hp-toolbar-field">
            <span className="hp-toolbar-label">Workspace</span>
            <Select
              className="hp-workspace-select"
              data-testid="workspace-switcher"
              accessibleName="Select portal page workspace"
              onChange={handleWorkspaceChange}
            >
              {PAGE_WORKSPACES.map((ws) => {
                const wsMeta = workspaceMetaBySlug[ws.pageSlug];
                const suffix = wsMeta?.isDirty ? ' •' : '';
                return (
                  <Option
                    key={ws.pageSlug}
                    data-slug={ws.pageSlug}
                    selected={ws.pageSlug === activePageSlug}
                  >
                    {`${ws.label} (${ws.route})${suffix}`}
                  </Option>
                );
              })}
            </Select>
          </label>

          <Tag colorScheme={statusColorScheme} data-testid="workspace-status-tag">
            {statusTagLabel}
          </Tag>
        </div>

        <div className="hp-toolbar-divider" aria-hidden="true" />

        {/* Center: Undo/Redo, Viewport Switcher, Canvas Light/Dark, Mode */}
        <div className="hp-toolbar-group">
          <Button
            icon={undoIcon}
            design="Transparent"
            disabled={pastCount === 0}
            tooltip="Undo (Ctrl/Cmd+Z)"
            accessibleName="Undo"
            data-testid="btn-undo"
            onClick={undo}
          />
          <Button
            icon={redoIcon}
            design="Transparent"
            disabled={futureCount === 0}
            tooltip="Redo (Ctrl/Cmd+Shift+Z)"
            accessibleName="Redo"
            data-testid="btn-redo"
            onClick={redo}
          />

          <div className="hp-toolbar-divider" aria-hidden="true" />

          <div
            className="hp-toolbar-group"
            role="group"
            aria-label="Viewport width switcher"
            data-testid="viewport-switcher"
          >
            {VIEWPORT_OPTIONS.map((opt) => (
              <Button
                key={opt.key}
                icon={opt.icon}
                design={viewport === opt.key ? 'Emphasized' : 'Transparent'}
                tooltip={opt.label}
                accessibleName={opt.label}
                data-testid={`viewport-${opt.key}`}
                aria-pressed={viewport === opt.key}
                onClick={() => setViewport(opt.key)}
              >
                {opt.key === 'desktop' ? '1440' : opt.key === 'tablet' ? '768' : '375'}
              </Button>
            ))}
          </div>

          <div className="hp-toolbar-divider" aria-hidden="true" />

          <Button
            icon={canvasTheme === 'light' ? lightModeIcon : darkModeIcon}
            design="Transparent"
            tooltip={`Canvas preview theme: ${canvasTheme === 'light' ? 'Morning Light' : 'Evening Dark'}`}
            data-testid="btn-canvas-theme"
            onClick={toggleCanvasTheme}
          >
            {canvasTheme === 'light' ? 'Light' : 'Dark'}
          </Button>

          <Button
            design="Transparent"
            tooltip="Switch between Interactive WYSIWYG and Full SSR Preview mode"
            data-testid="btn-canvas-mode"
            onClick={() =>
              setCanvasMode(canvasMode === 'wysiwyg' ? 'ssr-preview' : 'wysiwyg')
            }
          >
            {canvasMode === 'wysiwyg' ? 'WYSIWYG' : 'SSR Preview'}
          </Button>
        </div>

        {/* Right: Guardrail Pill, Preview, History, Policy, Save, Publish */}
        <div className="hp-toolbar-group hp-toolbar-group--right">
          <button
            id="hp-guardrail-pill-btn"
            type="button"
            className="hp-guardrail-pill-btn"
            aria-label="Open guardrail validation details"
            onClick={() => setValidationOpen((v) => !v)}
          >
            <Tag
              icon={validation.errorCount > 0 ? <span /> : undefined}
              colorScheme={
                validation.errorCount > 0 ? '2' : validation.warningCount > 0 ? '1' : '8'
              }
              data-testid="guardrail-status-pill"
            >
              {validation.errorCount > 0
                ? `${validation.errorCount} Error${validation.errorCount === 1 ? '' : 's'}`
                : validation.warningCount > 0
                  ? `${validation.warningCount} Warning${validation.warningCount === 1 ? '' : 's'}`
                  : 'Guardrails OK'}
            </Tag>
          </button>

          <ValidationPopover
            opener="hp-guardrail-pill-btn"
            open={validationOpen}
            onClose={() => setValidationOpen(false)}
          />

          <Button
            icon={shareIcon}
            design="Transparent"
            tooltip="Create a read-only shareable stakeholder preview link"
            data-testid="btn-share-preview"
            onClick={() => setShareDialogOpen(true)}
          >
            Share Preview
          </Button>

          <Button
            icon={historyIcon}
            design="Transparent"
            tooltip="Inspect revision history & 1-click rollback"
            data-testid="btn-version-history"
            onClick={() => setHistoryOpen(true)}
          >
            History
          </Button>

          {capabilities.isSuperAdmin && (
            <>
              <Button
                id="hp-publish-policy-btn"
                icon={capabilities.editorAllowAdminPublish ? acceptIcon : lockedIcon}
                design="Transparent"
                tooltip="Configure SuperAdmin vs Admin publishing policy"
                data-testid="btn-publish-policy"
                onClick={() => setPolicyPopoverOpen((v) => !v)}
              >
                Policy
              </Button>
              <Popover
                opener="hp-publish-policy-btn"
                open={policyPopoverOpen}
                onClose={() => setPolicyPopoverOpen(false)}
                headerText="Publishing Policy (SuperAdmin)"
              >
                <div style={{ padding: '0.75rem', maxWidth: '18rem', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                  <Text>
                    Allow standard Admin users to publish, schedule, and roll back Homepage and Verb Hub layouts directly.
                  </Text>
                  <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                    <span style={{ fontSize: '0.82rem', fontWeight: 600 }}>Allow Admins to Publish</span>
                    <Switch
                      checked={capabilities.editorAllowAdminPublish}
                      data-testid="switch-allow-admin-publish"
                      onChange={(e) =>
                        setEditorAllowAdminPublish(Boolean(e.target.checked))
                      }
                    />
                  </label>
                </div>
              </Popover>
            </>
          )}

          <Button
            icon={saveIcon}
            design="Default"
            disabled={!capabilities.canSaveDraft || isSaving}
            tooltip="Save working draft (Ctrl/Cmd+S)"
            data-testid="btn-save-draft"
            onClick={() => {
              void saveDraft();
            }}
          >
            {isSaving ? 'Saving...' : 'Save Draft'}
          </Button>

          <Button
            icon={capabilities.canPublish ? uploadToCloudIcon : alertIcon}
            design="Emphasized"
            disabled={!capabilities.canPublish || !validation.canPublish}
            tooltip={publishTooltip}
            data-testid="btn-publish-layout"
            onClick={() => setPublishDialogOpen(true)}
          >
            {capabilities.canPublish ? 'Publish / Schedule' : 'Publish (SuperAdmin)'}
          </Button>
        </div>
      </div>

      <RevisionHistoryDrawer
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
      />
      <SchedulePublishDialog
        open={publishDialogOpen}
        onClose={() => setPublishDialogOpen(false)}
      />
      <SharePreviewDialog
        open={shareDialogOpen}
        onClose={() => setShareDialogOpen(false)}
      />
    </header>
  );
}
