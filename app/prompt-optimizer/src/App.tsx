import { useEffect } from 'react';
import { BusyIndicator, MessageStrip } from '@ui5/webcomponents-react';
import { usePromptOptimizerStore } from './store/usePromptOptimizerStore';
import { WorkbenchHeader } from './components/WorkbenchHeader';
import { PromptInputPanel } from './components/PromptInputPanel';
import { ContextFacetPicker } from './components/ContextFacetPicker';
import { StarterGalleryDialog } from './components/StarterGalleryDialog';
import { JouleStudioWizard } from './components/joule-wizard/JouleStudioWizard';
import { JouleOutputBundleView } from './components/joule-wizard/JouleOutputBundleView';
import { QualityScoreCard } from './components/output/QualityScoreCard';
import { VariableFillerBar } from './components/output/VariableFillerBar';
import { ActionToolbar } from './components/output/ActionToolbar';
import { StructuredPromptViewer } from './components/output/StructuredPromptViewer';
import { PromptDiffViewer } from './components/output/PromptDiffViewer';
import { GroundedFromPanel } from './components/output/GroundedFromPanel';
import { RevisionHistoryDrawer } from './components/output/RevisionHistoryDrawer';

export default function App() {
  const bootstrap = usePromptOptimizerStore((s) => s.bootstrap);
  const bootstrapping = usePromptOptimizerStore((s) => s.bootstrapping);
  const bootstrapError = usePromptOptimizerStore((s) => s.bootstrapError);
  const session = usePromptOptimizerStore((s) => s.session);
  const targetRuntime = usePromptOptimizerStore((s) => s.targetRuntime);
  const result = usePromptOptimizerStore((s) => s.result);
  const loadingMode = usePromptOptimizerStore((s) => s.loadingMode);
  const errorMessage = usePromptOptimizerStore((s) => s.errorMessage);
  const toastMessage = usePromptOptimizerStore((s) => s.toastMessage);
  const setToastMessage = usePromptOptimizerStore((s) => s.setToastMessage);
  const activeRightTab = usePromptOptimizerStore((s) => s.activeRightTab);
  const setActiveRightTab = usePromptOptimizerStore((s) => s.setActiveRightTab);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    if (!toastMessage) return;
    const t = setTimeout(() => setToastMessage(null), 4000);
    return () => clearTimeout(t);
  }, [toastMessage, setToastMessage]);

  const featureDisabled = session !== null && !session.featureEnabled;

  return (
    <div className="po-shell">
      <WorkbenchHeader />

      {toastMessage && (
        <div style={{ padding: '0.5rem 1.25rem 0' }}>
          <MessageStrip design="Positive" onClose={() => setToastMessage(null)} data-testid="po-toast">
            {toastMessage}
          </MessageStrip>
        </div>
      )}

      {bootstrapError && (
        <div style={{ padding: '0.5rem 1.25rem 0' }}>
          <MessageStrip design="Critical" hideCloseButton>
            {bootstrapError}
          </MessageStrip>
        </div>
      )}

      {featureDisabled && (
        <div style={{ padding: '1rem 1.25rem' }}>
          <MessageStrip design="Information" hideCloseButton data-testid="feature-disabled-banner">
            The SAP Prompt Optimizer is currently disabled in this environment (feature flag{' '}
            <code>PROMPT_OPTIMIZER_ENABLED</code>). Administrators can enable it via the Feature Flag Viewer in{' '}
            <a href="/admin-ui/">/admin-ui/</a>.
          </MessageStrip>
        </div>
      )}

      {bootstrapping && !session ? (
        <div style={{ padding: '3rem', textAlign: 'center' }}>
          <BusyIndicator active size="L" text="Loading SAP Prompt Optimizer…" />
        </div>
      ) : (
        <main className="po-workspace">
          {/* LEFT PANE: Draft + Context Facets + Optional 4-Step Joule Studio Wizard */}
          <div className="po-pane" data-testid="left-pane">
            <PromptInputPanel />
            <ContextFacetPicker />
            {targetRuntime === 'joule-studio' && <JouleStudioWizard />}
          </div>

          {/* RIGHT PANE: Quality Score + {{VARIABLE}} Filler + Structured/Joule/Diff/Citations */}
          <div className="po-pane" data-testid="right-pane">
            {errorMessage && (
              <MessageStrip design="Negative" hideCloseButton data-testid="po-error-strip">
                {errorMessage}
              </MessageStrip>
            )}

            {loadingMode !== 'idle' && (
              <section className="po-card" style={{ textAlign: 'center', padding: '2rem' }}>
                <BusyIndicator
                  active
                  size="M"
                  text={
                    loadingMode === 'optimizing'
                      ? 'Synthesizing with SAP AI Core & running Naming + KG Post-Verifier…'
                      : 'Grounding against SAP Naming Center & Knowledge Graph…'
                  }
                />
              </section>
            )}

            {!result && loadingMode === 'idle' && (
              <section className="po-card" data-testid="empty-output-state">
                <h2 className="po-card__title" style={{ marginBottom: '0.45rem' }}>
                  SAP-Grounded Prompt Output
                </h2>
                <p className="po-muted" style={{ margin: '0 0 0.6rem', lineHeight: 1.55 }}>
                  Enter a rough SAP developer prompt on the left (or open the <strong>Starter Gallery</strong>) and
                  click <strong>Analyze &amp; Ground (Free)</strong> for instant 0-LLM SAP Naming Center fixes,
                  Knowledge Graph prerequisites, verified <code>developers.sap.com</code> citations, and a structured
                  Markdown/XML blueprint — or sign in for full <strong>SAP AI Synthesis</strong>.
                </p>
                <p className="po-muted" style={{ margin: 0, lineHeight: 1.55 }}>
                  Switch the header runtime to <strong>Joule Studio</strong> to launch the 4-step intent-based guided
                  flow generating both a <em>Joule Work / &lt;&gt; Develop</em> Build Prompt and a Copy-Ready Runtime
                  Agent &amp; Skill Configuration Pack.
                </p>
              </section>
            )}

            {result && (
              <>
                {result.warning && (
                  <MessageStrip design="Critical" hideCloseButton>
                    {result.warning}
                  </MessageStrip>
                )}

                {result.redactions.length > 0 && (
                  <MessageStrip design="Information" hideCloseButton data-testid="redaction-strip">
                    Redacted sensitive values before grounding:{' '}
                    {result.redactions.map((r) => `${r.label} (${r.count})`).join(', ')}.
                  </MessageStrip>
                )}

                <QualityScoreCard result={result} />
                <VariableFillerBar variables={result.variables} />

                <section className="po-card">
                  <div className="po-card__header" style={{ flexWrap: 'wrap' }}>
                    <div className="po-tabs" style={{ marginBottom: 0, borderBottom: 'none' }}>
                      <button
                        type="button"
                        className={`po-tab-btn${activeRightTab === 'prompt' ? ' po-tab-btn--active' : ''}`}
                        onClick={() => setActiveRightTab('prompt')}
                        data-testid="right-tab-prompt"
                      >
                        Structured Prompt
                      </button>

                      {result.jouleBundle && (
                        <button
                          type="button"
                          className={`po-tab-btn${activeRightTab === 'joule-bundle' ? ' po-tab-btn--active' : ''}`}
                          onClick={() => setActiveRightTab('joule-bundle')}
                          data-testid="right-tab-joule-bundle"
                        >
                          Joule Studio Dual Bundle
                        </button>
                      )}

                      <button
                        type="button"
                        className={`po-tab-btn${activeRightTab === 'diff' ? ' po-tab-btn--active' : ''}`}
                        onClick={() => setActiveRightTab('diff')}
                        data-testid="right-tab-diff"
                      >
                        Diff &amp; Why Added ({result.rationales.length})
                      </button>

                      <button
                        type="button"
                        className={`po-tab-btn${activeRightTab === 'citations' ? ' po-tab-btn--active' : ''}`}
                        onClick={() => setActiveRightTab('citations')}
                        data-testid="right-tab-citations"
                      >
                        Grounded From ({result.groundedFrom.length})
                      </button>
                    </div>

                    <ActionToolbar result={result} />
                  </div>

                  <div style={{ borderTop: '1px solid var(--po-border)', paddingTop: '0.8rem' }}>
                    {activeRightTab === 'prompt' && <StructuredPromptViewer result={result} />}
                    {activeRightTab === 'joule-bundle' && result.jouleBundle && (
                      <JouleOutputBundleView bundle={result.jouleBundle} />
                    )}
                    {activeRightTab === 'diff' && <PromptDiffViewer result={result} />}
                    {activeRightTab === 'citations' && <GroundedFromPanel result={result} />}
                  </div>
                </section>
              </>
            )}
          </div>
        </main>
      )}

      <StarterGalleryDialog />
      <RevisionHistoryDrawer />
    </div>
  );
}
