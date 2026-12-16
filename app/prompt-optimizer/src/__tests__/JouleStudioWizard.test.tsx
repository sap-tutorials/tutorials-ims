import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { JouleStudioWizard } from '../components/joule-wizard/JouleStudioWizard';
import { JouleOutputBundleView } from '../components/joule-wizard/JouleOutputBundleView';
import { DEFAULT_JOULE_WIZARD, usePromptOptimizerStore } from '../store/usePromptOptimizerStore';
import type { JouleOutputBundle } from '../api/prompt-optimizer-api';

describe('JouleStudioWizard & JouleOutputBundleView (Step 3)', () => {
  beforeEach(() => {
    usePromptOptimizerStore.setState({
      targetRuntime: 'joule-studio',
      jouleWizard: { ...DEFAULT_JOULE_WIZARD },
      jouleWizardStep: 1,
      variableValues: { BTP_DESTINATION_NAME: 'S4_AP_DEST' },
    });
  });

  it('renders all 4 wizard steps, lets user select solution types, and steps through the flow', () => {
    render(<JouleStudioWizard />);
    expect(screen.getByTestId('joule-studio-wizard')).toBeTruthy();
    expect(screen.getByTestId('joule-step-1')).toBeTruthy();

    fireEvent.click(screen.getByTestId('solution-type-agent-extension'));
    expect(usePromptOptimizerStore.getState().jouleWizard.solutionType).toBe('agent-extension');

    fireEvent.click(screen.getByTestId('wizard-next-1'));
    expect(usePromptOptimizerStore.getState().jouleWizardStep).toBe(2);

    fireEvent.click(screen.getByTestId('wizard-next-2'));
    expect(usePromptOptimizerStore.getState().jouleWizardStep).toBe(3);

    fireEvent.click(screen.getByTestId('wizard-next-3'));
    expect(usePromptOptimizerStore.getState().jouleWizardStep).toBe(4);
  });

  it('renders dual output bundle (Intent-Based Build Prompt + Copy-Ready Runtime Pack) with live variable interpolation', () => {
    const bundle: JouleOutputBundle = {
      solutionType: 'ai-agent',
      solutionTypeLabel: 'AI Agent (Autonomous Multi-Step Reasoning)',
      intentBuildPrompt: '# Intent Statement\nConnect via {{BTP_DESTINATION_NAME}}.',
      runtimeConfigPack: {
        name: 'Order Exception Agent',
        identifier: 'order_exception_agent',
        description: 'Analyze delayed SAP S/4HANA sales orders using CAP OData V4. Do not use for HR inquiries.',
        expertise: 'Order fulfillment domain specialist.',
        instructions: '1. Validate keys\n2. Call {{BTP_DESTINATION_NAME}}',
        additionalContext: 'Destination: {{BTP_DESTINATION_NAME}}',
        skillHookMcpSpec: '- CAP OData V4 Service',
        routingLintWarnings: [],
      },
    };

    render(<JouleOutputBundleView bundle={bundle} />);
    expect(screen.getByTestId('joule-intent-pre').textContent).toContain('Connect via S4_AP_DEST.');

    fireEvent.click(screen.getByTestId('joule-tab-runtime'));
    expect(screen.getByTestId('joule-runtime-pack')).toBeTruthy();
    expect(screen.getByTestId('pack-field-name').textContent).toContain('order_exception_agent');
    expect(screen.getByTestId('pack-field-instructions').textContent).toContain('Call S4_AP_DEST');
  });
});
