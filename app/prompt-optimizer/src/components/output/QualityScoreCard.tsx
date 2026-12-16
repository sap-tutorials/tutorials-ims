import { ProgressIndicator, Tag } from '@ui5/webcomponents-react';
import type { PromptOptimizationResult } from '../../api/prompt-optimizer-api';

interface Props {
  result: PromptOptimizationResult;
}

export function QualityScoreCard({ result }: Props) {
  const score = result.qualityScore;
  const subScores = [
    { label: 'Terminology Hygiene', val: score.terminologyHygiene, max: 25 },
    { label: 'Knowledge Grounding', val: score.knowledgeGrounding, max: 25 },
    { label: 'Architectural Constraints', val: score.architecturalConstraints, max: 25 },
    { label: 'Actionability & Variables', val: score.actionabilityAndVariables, max: 25 },
  ];

  return (
    <section className="po-card" aria-labelledby="po-score-heading" data-testid="quality-score-card">
      <div className="po-card__header">
        <h2 id="po-score-heading" className="po-card__title">
          Prompt Quality &amp; Grounding Score
        </h2>
        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
          <Tag design={result.synthesisMode === 'ai' ? 'Positive' : 'Information'}>
            {result.synthesisMode === 'ai'
              ? `SAP AI Synthesis${result.modelName ? ` (${result.modelName})` : ''}`
              : 'Deterministic KG Blueprint (0 LLM)'}
          </Tag>
          {result.verification.postLlmNamingAutoFixes > 0 && (
            <Tag design="Critical">
              {result.verification.postLlmNamingAutoFixes} Post-Verified Naming Fix
              {result.verification.postLlmNamingAutoFixes > 1 ? 'es' : ''}
            </Tag>
          )}
          {result.developerMemoriesApplied > 0 && (
            <Tag design="Positive">
              +{result.developerMemoriesApplied} Joule Memor{result.developerMemoriesApplied > 1 ? 'ies' : 'y'}
            </Tag>
          )}
        </div>
      </div>

      <div className="po-score-grid">
        <div className={`po-score-badge po-score-badge--${score.grade}`} data-testid="quality-score-total">
          <span style={{ fontSize: '1.35rem', lineHeight: 1 }}>{score.total}</span>
          <span style={{ fontSize: '0.7rem' }}>Grade {score.grade}</span>
        </div>

        <div>
          <p className="po-muted" style={{ margin: '0 0 0.55rem' }}>
            {score.summary}
          </p>
          <div className="po-score-bars">
            {subScores.map((s) => {
              const pct = Math.round((s.val / s.max) * 100);
              return (
                <div key={s.label}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.76rem', marginBottom: '0.15rem' }}>
                    <span>{s.label}</span>
                    <strong>
                      {s.val}/{s.max}
                    </strong>
                  </div>
                  <ProgressIndicator
                    value={pct}
                    hideValue
                    valueState={pct >= 80 ? 'Positive' : pct >= 55 ? 'Information' : 'Critical'}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
