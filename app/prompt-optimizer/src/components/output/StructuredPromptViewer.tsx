import { SegmentedButton, SegmentedButtonItem, Tag } from '@ui5/webcomponents-react';
import type { PromptOptimizationResult } from '../../api/prompt-optimizer-api';
import { interpolateVariables } from '../../lib/prompt-diff';
import { usePromptOptimizerStore } from '../../store/usePromptOptimizerStore';

interface Props {
  result: PromptOptimizationResult;
}

export function StructuredPromptViewer({ result }: Props) {
  const outputFormat = usePromptOptimizerStore((s) => s.outputFormat);
  const setOutputFormat = usePromptOptimizerStore((s) => s.setOutputFormat);
  const variableValues = usePromptOptimizerStore((s) => s.variableValues);

  const displayed = interpolateVariables(
    outputFormat === 'xml' ? result.optimizedPromptXml : result.optimizedPromptMarkdown,
    variableValues,
  );

  return (
    <div data-testid="structured-prompt-viewer">
      <div className="po-card__header">
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <strong style={{ fontSize: '0.86rem' }}>Output Format</strong>
          <SegmentedButton
            accessibleName="Prompt Format"
            onSelectionChange={(e) => {
              const sel = e.detail.selectedItems?.[0]?.getAttribute('data-fmt');
              if (sel === 'markdown' || sel === 'xml') setOutputFormat(sel);
            }}
          >
            <SegmentedButtonItem data-fmt="markdown" selected={outputFormat === 'markdown'}>
              Markdown
            </SegmentedButtonItem>
            <SegmentedButtonItem data-fmt="xml" selected={outputFormat === 'xml'}>
              XML Tags
            </SegmentedButtonItem>
          </SegmentedButton>
        </div>

        {result.namingFixes.length > 0 && (
          <Tag design="Positive" data-testid="naming-fixes-count-tag">
            {result.namingFixes.length} SAP Naming Fix{result.namingFixes.length > 1 ? 'es' : ''} Applied
          </Tag>
        )}
      </div>

      {result.namingFixes.length > 0 && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '0.35rem',
            marginBottom: '0.65rem',
          }}
        >
          {result.namingFixes.map((fix, idx) => (
            <Tag key={`${fix.matchedText}-${idx}`} design="Critical">
              {fix.matchedText} → {fix.replacementText}
            </Tag>
          ))}
        </div>
      )}

      <pre className="po-code-block" data-testid="optimized-prompt-pre">
        {displayed}
      </pre>
    </div>
  );
}
