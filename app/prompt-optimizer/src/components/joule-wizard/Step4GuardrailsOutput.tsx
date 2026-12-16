import { CheckBox } from '@ui5/webcomponents-react';
import { usePromptOptimizerStore } from '../../store/usePromptOptimizerStore';

export function Step4GuardrailsOutput() {
  const wizard = usePromptOptimizerStore((s) => s.jouleWizard);
  const update = usePromptOptimizerStore((s) => s.updateJouleWizard);

  return (
    <div data-testid="joule-step-4">
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginBottom: '0.7rem' }}>
        <CheckBox
          checked={wizard.requireInputValidation}
          text="Mandatory input-key validation gate before any tool / action invocation"
          onChange={(e) => update({ requireInputValidation: Boolean(e.target.checked) })}
        />
        <CheckBox
          checked={wizard.hitlEnabled}
          text="Human-in-the-Loop (HITL) approval escalation via SAP Task Center"
          onChange={(e) => update({ hitlEnabled: Boolean(e.target.checked) })}
        />
      </div>

      {wizard.hitlEnabled && (
        <div className="po-field">
          <label htmlFor="jw-threshold">HITL Approval Threshold Variable</label>
          <input
            id="jw-threshold"
            type="text"
            placeholder="{{APPROVAL_THRESHOLD_EUR}}"
            value={wizard.hitlThreshold}
            onChange={(e) => update({ hitlThreshold: e.target.value })}
          />
        </div>
      )}

      <div className="po-field">
        <label htmlFor="jw-hooks">Pre-/Post-Processing Execution Steps or Hooks</label>
        <textarea
          id="jw-hooks"
          rows={2}
          placeholder="e.g., Pre-step validates businessObjectId format; post-step checks approval threshold and redacts sensitive fields."
          value={wizard.prePostHooks}
          onChange={(e) => update({ prePostHooks: e.target.value })}
        />
      </div>

      <div className="po-field">
        <label htmlFor="jw-output">Structured Response / Output Format</label>
        <textarea
          id="jw-output"
          rows={2}
          value={wizard.outputFormat}
          onChange={(e) => update({ outputFormat: e.target.value })}
        />
      </div>
    </div>
  );
}
