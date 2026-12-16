import { Button, Tag, Wizard, WizardStep } from '@ui5/webcomponents-react';
import { usePromptOptimizerStore } from '../../store/usePromptOptimizerStore';
import { Step1SolutionClassifier } from './Step1SolutionClassifier';
import { Step2OutcomePersona } from './Step2OutcomePersona';
import { Step3ToolsGroundingAuth } from './Step3ToolsGroundingAuth';
import { Step4GuardrailsOutput } from './Step4GuardrailsOutput';

export function JouleStudioWizard() {
  const step = usePromptOptimizerStore((s) => s.jouleWizardStep);
  const setStep = usePromptOptimizerStore((s) => s.setJouleWizardStep);
  const solutionType = usePromptOptimizerStore((s) => s.jouleWizard.solutionType);

  return (
    <section className="po-card" aria-labelledby="po-joule-wizard-heading" data-testid="joule-studio-wizard">
      <div className="po-card__header">
        <h2 id="po-joule-wizard-heading" className="po-card__title">
          SAP Joule Studio — 4-Step Intent-Based Guided Flow
        </h2>
        <Tag design="Information">{solutionType}</Tag>
      </div>

      <Wizard
        contentLayout="SingleStep"
        onStepChange={(e) => {
          const stepAttr = e.detail.step?.getAttribute('data-step');
          if (stepAttr) setStep(Number(stepAttr));
        }}
      >
        <WizardStep
          data-step="1"
          titleText="1. Solution Classifier"
          subtitleText="Skill, Agent, Extension, or n8n"
          selected={step === 1}
        >
          <Step1SolutionClassifier />
          <div style={{ marginTop: '0.8rem', display: 'flex', justifyContent: 'flex-end' }}>
            <Button design="Emphasized" onClick={() => setStep(2)} data-testid="wizard-next-1">
              Next: Outcome &amp; Triggers →
            </Button>
          </div>
        </WizardStep>

        <WizardStep
          data-step="2"
          titleText="2. Outcome & Triggers"
          subtitleText="Persona, Positive & Negative Intents"
          selected={step === 2}
        >
          <Step2OutcomePersona />
          <div style={{ marginTop: '0.8rem', display: 'flex', justifyContent: 'space-between' }}>
            <Button design="Transparent" onClick={() => setStep(1)}>
              ← Back
            </Button>
            <Button design="Emphasized" onClick={() => setStep(3)} data-testid="wizard-next-2">
              Next: Tools &amp; Grounding →
            </Button>
          </div>
        </WizardStep>

        <WizardStep
          data-step="3"
          titleText="3. Tools & Auth"
          subtitleText="Actions, MCP, Grounding & Destination"
          selected={step === 3}
        >
          <Step3ToolsGroundingAuth />
          <div style={{ marginTop: '0.8rem', display: 'flex', justifyContent: 'space-between' }}>
            <Button design="Transparent" onClick={() => setStep(2)}>
              ← Back
            </Button>
            <Button design="Emphasized" onClick={() => setStep(4)} data-testid="wizard-next-3">
              Next: Guardrails &amp; HITL →
            </Button>
          </div>
        </WizardStep>

        <WizardStep
          data-step="4"
          titleText="4. Guardrails & Output"
          subtitleText="Validation, SAP Task Center & Format"
          selected={step === 4}
        >
          <Step4GuardrailsOutput />
          <div style={{ marginTop: '0.8rem', display: 'flex', justifyContent: 'space-between' }}>
            <Button design="Transparent" onClick={() => setStep(3)}>
              ← Back
            </Button>
            <span className="po-muted">
              Click <strong>Analyze &amp; Ground</strong> or <strong>Optimize with SAP AI</strong> above to compile your dual Joule Studio bundle.
            </span>
          </div>
        </WizardStep>
      </Wizard>
    </section>
  );
}
