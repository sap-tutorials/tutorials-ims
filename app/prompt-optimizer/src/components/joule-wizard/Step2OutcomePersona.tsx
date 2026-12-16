import { usePromptOptimizerStore } from '../../store/usePromptOptimizerStore';

function toSnakeCase(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

export function Step2OutcomePersona() {
  const wizard = usePromptOptimizerStore((s) => s.jouleWizard);
  const update = usePromptOptimizerStore((s) => s.updateJouleWizard);

  return (
    <div data-testid="joule-step-2">
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem' }}>
        <div className="po-field">
          <label htmlFor="jw-name">Solution Name</label>
          <input
            id="jw-name"
            type="text"
            placeholder="e.g., Order Exception Resolution Agent"
            value={wizard.solutionName}
            onChange={(e) => {
              const name = e.target.value;
              update({
                solutionName: name,
                identifier: wizard.identifier || toSnakeCase(name),
              });
            }}
          />
        </div>

        <div className="po-field">
          <label htmlFor="jw-id">Technical Identifier (snake_case)</label>
          <input
            id="jw-id"
            type="text"
            placeholder="e.g., order_exception_agent"
            value={wizard.identifier}
            onChange={(e) => update({ identifier: toSnakeCase(e.target.value) })}
          />
        </div>
      </div>

      {wizard.solutionType === 'agent-extension' && (
        <div className="po-field">
          <label htmlFor="jw-std-agent">Base SAP-Delivered Standard Agent</label>
          <input
            id="jw-std-agent"
            type="text"
            placeholder="e.g., SAP AP Invoice Agent / FI Collection Agent"
            value={wizard.standardAgentName}
            onChange={(e) => update({ standardAgentName: e.target.value })}
          />
        </div>
      )}

      <div className="po-field">
        <label htmlFor="jw-outcome">Business Outcome (Intent Statement Core)</label>
        <textarea
          id="jw-outcome"
          rows={3}
          placeholder="Describe the concrete business outcome this Joule solution delivers..."
          value={wizard.businessOutcome}
          onChange={(e) => update({ businessOutcome: e.target.value })}
        />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem' }}>
        <div className="po-field">
          <label htmlFor="jw-ref-domain">SAP Reference Business Architecture / Domain</label>
          <input
            id="jw-ref-domain"
            type="text"
            value={wizard.referenceDomain}
            onChange={(e) => update({ referenceDomain: e.target.value })}
          />
        </div>

        <div className="po-field">
          <label htmlFor="jw-persona">Target SAP Business Role / Persona</label>
          <input
            id="jw-persona"
            type="text"
            value={wizard.targetPersona}
            onChange={(e) => update({ targetPersona: e.target.value })}
          />
        </div>
      </div>

      <div className="po-field">
        <label htmlFor="jw-pos">Positive Trigger Utterances (one per line, 3+ recommended)</label>
        <textarea
          id="jw-pos"
          rows={3}
          value={wizard.positiveTriggers.join('\n')}
          onChange={(e) =>
            update({
              positiveTriggers: e.target.value
                .split('\n')
                .map((x) => x.trim())
                .filter(Boolean),
            })
          }
        />
      </div>

      <div className="po-field">
        <label htmlFor="jw-neg">Out-of-Scope / Negative Intents (prevent semantic router collisions)</label>
        <textarea
          id="jw-neg"
          rows={2}
          value={wizard.negativeIntents.join('\n')}
          onChange={(e) =>
            update({
              negativeIntents: e.target.value
                .split('\n')
                .map((x) => x.trim())
                .filter(Boolean),
            })
          }
        />
      </div>
    </div>
  );
}
