import { useState } from 'react';
import { Button, CheckBox, MessageStrip, Tag } from '@ui5/webcomponents-react';
import type { JouleSolutionType } from '../../api/prompt-optimizer-api';
import { recommendJouleSolutionType } from '../../lib/auto-detect';
import { usePromptOptimizerStore } from '../../store/usePromptOptimizerStore';

const SOLUTION_OPTIONS: Array<{
  id: JouleSolutionType;
  title: string;
  surface: string;
  desc: string;
}> = [
  {
    id: 'joule-skill',
    title: 'Joule Skill (Deterministic Task)',
    surface: 'SAP Build Lobby / Joule Studio',
    desc: 'Known Input Parameters → SAP Build Action / OData / REST call → formatted Output Parameters & response.',
  },
  {
    id: 'ai-agent',
    title: 'AI Agent (Autonomous Reasoning)',
    surface: 'Joule Work → <> Develop → Agent',
    desc: 'Open-ended multi-step planning, multi-skill orchestration, shortage/exception analysis, and pre-/post-steps.',
  },
  {
    id: 'agent-extension',
    title: 'Agent Extension (Extend SAP Agent)',
    surface: 'Joule Work → Agent Extension',
    desc: 'Extend standard SAP agents (AP Invoice, FI Collection, Sales, Supply Chain) with custom Instructions, MCP & Hooks.',
  },
  {
    id: 'n8n-workflow',
    title: 'n8n / SAP Build Workflow',
    surface: 'Joule Work → Develop+ → N8N Workflow',
    desc: 'Webhook/JSON multi-source triage with deterministic routing nodes, SAP Task Center HITL, and SAP Agent Node.',
  },
];

export function Step1SolutionClassifier() {
  const solutionType = usePromptOptimizerStore((s) => s.jouleWizard.solutionType);
  const updateJouleWizard = usePromptOptimizerStore((s) => s.updateJouleWizard);

  const [qExtends, setQExtends] = useState(false);
  const [qWebhook, setQWebhook] = useState(false);
  const [qAutonomous, setQAutonomous] = useState(true);

  const rec = recommendJouleSolutionType({
    extendsStandardSapAgent: qExtends,
    triggeredByWebhookOrEvent: qWebhook,
    requiresAutonomousPlanning: qAutonomous,
  });

  return (
    <div data-testid="joule-step-1">
      <div
        style={{
          padding: '0.7rem 0.85rem',
          borderRadius: '0.5rem',
          border: '1px solid var(--po-border)',
          background: 'var(--po-surface-subtle)',
          marginBottom: '0.8rem',
        }}
      >
        <div style={{ fontWeight: 700, fontSize: '0.84rem', marginBottom: '0.4rem' }}>
          Interactive 3-Question Classifier
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
          <CheckBox
            checked={qExtends}
            text="1. Are you extending an SAP-delivered standard agent (e.g., AP Invoice, FI Collection, Sales, Supply Chain)?"
            onChange={(e) => setQExtends(Boolean(e.target.checked))}
            data-testid="classifier-q1"
          />
          <CheckBox
            checked={qWebhook}
            text="2. Is the flow triggered by an external webhook, schedule, or multi-system JSON triage event?"
            onChange={(e) => setQWebhook(Boolean(e.target.checked))}
            data-testid="classifier-q2"
          />
          <CheckBox
            checked={qAutonomous}
            text="3. Does it require autonomous multi-step planning and exception reasoning (vs. a single deterministic API task)?"
            onChange={(e) => setQAutonomous(Boolean(e.target.checked))}
            data-testid="classifier-q3"
          />
        </div>
        <MessageStrip design="Information" hideCloseButton style={{ marginTop: '0.55rem' }}>
          <strong>Recommended:</strong> {rec.recommendedType} — {rec.reason}
        </MessageStrip>
        {rec.recommendedType !== solutionType && (
          <Button
            design="Default"
            style={{ marginTop: '0.45rem' }}
            onClick={() => updateJouleWizard({ solutionType: rec.recommendedType })}
            data-testid="apply-classifier-btn"
          >
            Apply Recommended Type ({rec.recommendedType})
          </Button>
        )}
      </div>

      <div className="po-solution-grid">
        {SOLUTION_OPTIONS.map((opt) => {
          const selected = solutionType === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              className={`po-solution-card${selected ? ' po-solution-card--selected' : ''}`}
              onClick={() => updateJouleWizard({ solutionType: opt.id })}
              data-testid={`solution-type-${opt.id}`}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.3rem' }}>
                <strong style={{ fontSize: '0.88rem' }}>{opt.title}</strong>
                {rec.recommendedType === opt.id && <Tag design="Positive">Match</Tag>}
              </div>
              <span className="po-muted" style={{ fontSize: '0.75rem', fontWeight: 600 }}>
                {opt.surface}
              </span>
              <span className="po-muted" style={{ fontSize: '0.8rem', lineHeight: 1.4 }}>
                {opt.desc}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
