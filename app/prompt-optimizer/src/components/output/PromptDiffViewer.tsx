import { Tag } from '@ui5/webcomponents-react';
import type { PromptOptimizationResult } from '../../api/prompt-optimizer-api';
import { computeLineDiff, interpolateVariables } from '../../lib/prompt-diff';
import { usePromptOptimizerStore } from '../../store/usePromptOptimizerStore';

interface Props {
  result: PromptOptimizationResult;
}

const CATEGORY_DESIGN: Record<string, 'Critical' | 'Information' | 'Positive' | 'Neutral'> = {
  NAMING_FIX: 'Critical',
  KG_PREREQUISITE: 'Information',
  CLEAN_CORE_GUARDRAIL: 'Positive',
  RUNTIME_CONVENTION: 'Neutral',
  JOULE_ROUTING: 'Information',
};

export function PromptDiffViewer({ result }: Props) {
  const history = usePromptOptimizerStore((s) => s.history);
  const diffBaselineSnapshotId = usePromptOptimizerStore((s) => s.diffBaselineSnapshotId);
  const setDiffBaselineSnapshotId = usePromptOptimizerStore((s) => s.setDiffBaselineSnapshotId);
  const variableValues = usePromptOptimizerStore((s) => s.variableValues);

  const baselineSnap = diffBaselineSnapshotId
    ? history.find((h) => h.id === diffBaselineSnapshotId)
    : null;

  const beforeText = baselineSnap ? baselineSnap.optimizedPromptMarkdown : result.sanitizedPrompt;
  const afterText = interpolateVariables(result.optimizedPromptMarkdown, variableValues);
  const diffLines = computeLineDiff(beforeText, afterText);

  const addedCount = diffLines.filter((l) => l.type === 'add').length;
  const removedCount = diffLines.filter((l) => l.type === 'del').length;

  return (
    <div data-testid="prompt-diff-viewer">
      <div className="po-card__header" style={{ flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <strong style={{ fontSize: '0.86rem' }}>Compare Against:</strong>
          <select
            aria-label="Diff baseline"
            value={diffBaselineSnapshotId ?? ''}
            onChange={(e) => setDiffBaselineSnapshotId(e.target.value || null)}
            style={{
              padding: '0.3rem 0.5rem',
              borderRadius: '0.35rem',
              border: '1px solid var(--po-border)',
              background: 'var(--po-surface)',
              color: 'var(--po-text)',
              fontSize: '0.82rem',
            }}
          >
            <option value="">Raw Input Prompt (Raw ↔ Current)</option>
            {history.map((h) => (
              <option key={h.id} value={h.id}>
                v{h.version} ({h.synthesisMode}, score {h.qualityScoreTotal})
              </option>
            ))}
          </select>
        </div>

        <div style={{ display: 'flex', gap: '0.35rem' }}>
          <Tag design="Positive">+{addedCount} lines</Tag>
          <Tag design="Negative">-{removedCount} lines</Tag>
        </div>
      </div>

      <div className="po-diff-container" data-testid="lcs-diff-lines">
        {diffLines.map((line, i) => (
          <div
            key={i}
            className={`po-diff-line${
              line.type === 'add'
                ? ' po-diff-line--add'
                : line.type === 'del'
                  ? ' po-diff-line--del'
                  : ''
            }`}
          >
            {line.type === 'add' ? '+ ' : line.type === 'del' ? '- ' : '  '}
            {line.text}
          </div>
        ))}
      </div>

      <div style={{ marginTop: '0.9rem' }}>
        <h3 className="po-card__title" style={{ marginBottom: '0.5rem' }}>
          Why This Was Added ({result.rationales.length})
        </h3>
        <div className="po-rationale-list" data-testid="rationale-cards">
          {result.rationales.map((r, idx) => (
            <div key={idx} className={`po-rationale-card po-rationale-card--${r.category}`}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginBottom: '0.2rem', flexWrap: 'wrap' }}>
                <Tag design={CATEGORY_DESIGN[r.category] ?? 'Neutral'}>{r.category}</Tag>
                <strong style={{ fontSize: '0.85rem' }}>{r.title}</strong>
              </div>
              <p className="po-muted" style={{ margin: 0, lineHeight: 1.45 }}>
                {r.detail}
              </p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
