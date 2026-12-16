import { Button } from '@ui5/webcomponents-react';
import type { PromptVariable } from '../../api/prompt-optimizer-api';
import { usePromptOptimizerStore } from '../../store/usePromptOptimizerStore';

interface Props {
  variables: PromptVariable[];
}

export function VariableFillerBar({ variables }: Props) {
  const variableValues = usePromptOptimizerStore((s) => s.variableValues);
  const setVariableValue = usePromptOptimizerStore((s) => s.setVariableValue);
  const resetVariableValues = usePromptOptimizerStore((s) => s.resetVariableValues);

  if (!variables || variables.length === 0) return null;

  return (
    <section className="po-card" aria-labelledby="po-vars-heading" data-testid="variable-filler-bar">
      <div className="po-card__header">
        <div>
          <h3 id="po-vars-heading" className="po-card__title">
            Live &#123;&#123;VARIABLE&#125;&#125; Parameterization
          </h3>
          <span className="po-muted">
            Values interpolate live into Preview, Copy, Export &amp; Open in Joule without mutating the base template.
          </span>
        </div>
        <Button design="Transparent" onClick={resetVariableValues} data-testid="reset-vars-btn">
          Reset Defaults
        </Button>
      </div>

      <div className="po-var-grid">
        {variables.map((v) => (
          <div key={v.name} className="po-var-field">
            <label htmlFor={`po-var-${v.name}`}>{`{{${v.name}}}`}</label>
            <input
              id={`po-var-${v.name}`}
              type="text"
              placeholder={v.defaultValue || v.label}
              title={v.description}
              value={variableValues[v.name] ?? ''}
              onChange={(e) => setVariableValue(v.name, e.target.value)}
              data-testid={`var-input-${v.name}`}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
