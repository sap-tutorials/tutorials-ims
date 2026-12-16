import { Button, CheckBox, MessageStrip, Tag } from '@ui5/webcomponents-react';
import '@ui5/webcomponents-icons/dist/ai.js';
import '@ui5/webcomponents-icons/dist/inspect.js';
import { usePromptOptimizerStore } from '../store/usePromptOptimizerStore';

const MAX_CHARS = 8000;

export function PromptInputPanel() {
  const rawPrompt = usePromptOptimizerStore((s) => s.rawPrompt);
  const setRawPrompt = usePromptOptimizerStore((s) => s.setRawPrompt);
  const deprecatedHints = usePromptOptimizerStore((s) => s.deprecatedHints);
  const loadingMode = usePromptOptimizerStore((s) => s.loadingMode);
  const session = usePromptOptimizerStore((s) => s.session);
  const includeDeveloperMemory = usePromptOptimizerStore((s) => s.includeDeveloperMemory);
  const setIncludeDeveloperMemory = usePromptOptimizerStore((s) => s.setIncludeDeveloperMemory);
  const runAnalyze = usePromptOptimizerStore((s) => s.runAnalyze);
  const runOptimize = usePromptOptimizerStore((s) => s.runOptimize);

  const isBusy = loadingMode !== 'idle';
  const charCount = rawPrompt.length;
  const overLimit = charCount > MAX_CHARS;

  return (
    <section className="po-card" aria-labelledby="po-draft-heading">
      <div className="po-card__header">
        <h2 id="po-draft-heading" className="po-card__title">
          1. Rough Developer Prompt
        </h2>
        <span className="po-muted" data-testid="char-counter">
          {charCount.toLocaleString()} / {MAX_CHARS.toLocaleString()} chars
        </span>
      </div>

      <textarea
        className="po-textarea"
        data-testid="raw-prompt-input"
        aria-label="Rough SAP developer prompt"
        placeholder="Example: Build a CAP Node.js service on SAP Cloud Platform that reads S/4HANA Business Partners via OData and exposes a Fiori Elements app..."
        value={rawPrompt}
        onChange={(e) => setRawPrompt(e.target.value)}
        maxLength={MAX_CHARS + 50}
      />

      {overLimit && (
        <MessageStrip design="Negative" hideCloseButton style={{ marginTop: '0.5rem' }}>
          Prompt exceeds the {MAX_CHARS.toLocaleString()}-character limit. Trim before optimizing.
        </MessageStrip>
      )}

      {deprecatedHints.length > 0 && (
        <div
          style={{ marginTop: '0.55rem', display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center' }}
          data-testid="deprecated-hints-strip"
        >
          <span className="po-muted" style={{ fontWeight: 600 }}>
            SAP Naming Center hints:
          </span>
          {deprecatedHints.map((h) => (
            <Tag key={h.term} design="Critical">
              {h.term} → {h.canonical}
            </Tag>
          ))}
        </div>
      )}

      {session?.authenticated && session.memoryAvailable && (
        <div style={{ marginTop: '0.55rem' }}>
          <CheckBox
            checked={includeDeveloperMemory}
            text="Apply my saved SAP stack preferences (Joule Memory)"
            onChange={(e) => setIncludeDeveloperMemory(Boolean(e.target.checked))}
            data-testid="developer-memory-checkbox"
          />
        </div>
      )}

      <div className="po-actions-row">
        <span className="po-muted">
          Secrets &amp; tokens are automatically redacted before grounding.
        </span>

        <div className="po-btn-group">
          <Button
            design="Default"
            icon="inspect"
            disabled={isBusy || overLimit}
            onClick={() => void runAnalyze()}
            data-testid="analyze-btn"
          >
            {loadingMode === 'analyzing' ? 'Grounding…' : 'Analyze & Ground (Free)'}
          </Button>

          <Button
            design="Emphasized"
            icon="ai"
            disabled={isBusy || overLimit}
            onClick={() => void runOptimize()}
            data-testid="optimize-btn"
          >
            {loadingMode === 'optimizing'
              ? 'Synthesizing…'
              : session?.authenticated
                ? 'Optimize with SAP AI'
                : 'Sign In & Optimize with SAP AI'}
          </Button>
        </div>
      </div>
    </section>
  );
}
