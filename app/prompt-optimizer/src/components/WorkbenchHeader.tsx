import {
  Button,
  SegmentedButton,
  SegmentedButtonItem,
  Tag,
} from '@ui5/webcomponents-react';
import '@ui5/webcomponents-icons/dist/ai.js';
import '@ui5/webcomponents-icons/dist/palette.js';
import '@ui5/webcomponents-icons/dist/history.js';
import '@ui5/webcomponents-icons/dist/learning-assistant.js';
import '@ui5/webcomponents-icons/dist/log.js';
import { useHorizonTheme } from '../lib/theme';
import { usePromptOptimizerStore } from '../store/usePromptOptimizerStore';
import type { TargetRuntime } from '../api/prompt-optimizer-api';

const RUNTIME_ITEMS: Array<{ id: TargetRuntime; label: string }> = [
  { id: 'coding-agent', label: 'AI Coding Agent' },
  { id: 'joule-studio', label: 'Joule Studio' },
  { id: 'architecture-qa', label: 'SAP Architecture Q&A' },
];

export function WorkbenchHeader() {
  const { themeMode, cycleThemeMode } = useHorizonTheme();
  const targetRuntime = usePromptOptimizerStore((s) => s.targetRuntime);
  const setTargetRuntime = usePromptOptimizerStore((s) => s.setTargetRuntime);
  const session = usePromptOptimizerStore((s) => s.session);
  const historyCount = usePromptOptimizerStore((s) => s.history.length);
  const setStarterDialogOpen = usePromptOptimizerStore((s) => s.setStarterDialogOpen);
  const setHistoryDrawerOpen = usePromptOptimizerStore((s) => s.setHistoryDrawerOpen);
  const persistDraftNow = usePromptOptimizerStore((s) => s.persistDraftNow);

  const handleSignIn = () => {
    persistDraftNow();
    window.location.href = `/signin?returnTo=${encodeURIComponent('/prompt-optimizer/')}`;
  };

  return (
    <header className="po-header" data-testid="workbench-header">
      <div className="po-header__brand">
        <a className="po-header__home" href="/">
          ← developers.sap.com
        </a>
        <h1 className="po-header__title">SAP Prompt Optimizer</h1>
        <Tag design="Information" hideStateIcon>
          KG + Naming Grounded
        </Tag>
      </div>

      <SegmentedButton
        accessibleName="Target Runtime"
        data-testid="runtime-switcher"
        onSelectionChange={(e) => {
          const selected = e.detail.selectedItems?.[0];
          const id = selected?.getAttribute('data-runtime') as TargetRuntime | null;
          if (id) setTargetRuntime(id);
        }}
      >
        {RUNTIME_ITEMS.map((item) => (
          <SegmentedButtonItem
            key={item.id}
            data-runtime={item.id}
            selected={targetRuntime === item.id}
          >
            {item.label}
          </SegmentedButtonItem>
        ))}
      </SegmentedButton>

      <div className="po-header__controls">
        <Button
          design="Transparent"
          icon="learning-assistant"
          onClick={() => setStarterDialogOpen(true)}
          data-testid="open-starters-btn"
        >
          Starter Gallery
        </Button>

        <Button
          design="Transparent"
          icon="history"
          onClick={() => setHistoryDrawerOpen(true)}
          data-testid="open-history-btn"
        >
          History ({historyCount})
        </Button>

        <Button
          design="Transparent"
          icon="palette"
          tooltip={`Theme: ${themeMode} (click to cycle Auto / Light / Dark)`}
          onClick={cycleThemeMode}
          data-testid="theme-toggle-btn"
        >
          {themeMode === 'auto' ? 'Auto' : themeMode === 'dark' ? 'Dark' : 'Light'}
        </Button>

        {session?.authenticated ? (
          <Tag design="Positive" data-testid="auth-status-tag">
            AI Synthesis Unlocked
          </Tag>
        ) : (
          <Button
            design="Default"
            icon="log"
            onClick={handleSignIn}
            data-testid="header-signin-btn"
          >
            Sign In for AI
          </Button>
        )}
      </div>
    </header>
  );
}
