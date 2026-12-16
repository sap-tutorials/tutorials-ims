import { useState } from 'react';
import { Button, MessageStrip, Tag } from '@ui5/webcomponents-react';
import '@ui5/webcomponents-icons/dist/copy.js';
import type { JouleOutputBundle } from '../../api/prompt-optimizer-api';
import { interpolateVariables } from '../../lib/prompt-diff';
import { usePromptOptimizerStore } from '../../store/usePromptOptimizerStore';

interface Props {
  bundle: JouleOutputBundle;
}

export function JouleOutputBundleView({ bundle }: Props) {
  const [tab, setTab] = useState<'intent' | 'runtime'>('intent');
  const variableValues = usePromptOptimizerStore((s) => s.variableValues);
  const setToastMessage = usePromptOptimizerStore((s) => s.setToastMessage);

  const copyField = async (label: string, text: string) => {
    const rendered = interpolateVariables(text, variableValues);
    try {
      await navigator.clipboard.writeText(rendered);
      setToastMessage(`Copied ${label} to clipboard.`);
    } catch {
      setToastMessage(`Unable to access clipboard for ${label}.`);
    }
  };

  const pack = bundle.runtimeConfigPack;
  const intentRendered = interpolateVariables(bundle.intentBuildPrompt, variableValues);

  const runtimeFields: Array<{ key: string; label: string; value: string }> = [
    { key: 'name', label: 'Name & Identifier', value: `${pack.name} (${pack.identifier})` },
    { key: 'description', label: 'Routing Description', value: pack.description },
    { key: 'expertise', label: 'Expertise', value: pack.expertise },
    { key: 'instructions', label: 'Instructions', value: pack.instructions },
    { key: 'additionalContext', label: 'Additional Context', value: pack.additionalContext },
    { key: 'skillHookMcpSpec', label: 'Skill / Hook / MCP Binding Checklist', value: pack.skillHookMcpSpec },
  ];

  return (
    <div data-testid="joule-output-bundle">
      <div className="po-tabs">
        <button
          type="button"
          className={`po-tab-btn${tab === 'intent' ? ' po-tab-btn--active' : ''}`}
          onClick={() => setTab('intent')}
          data-testid="joule-tab-intent"
        >
          1. Intent-Based Build Prompt (Joule Work / &lt;&gt; Develop)
        </button>
        <button
          type="button"
          className={`po-tab-btn${tab === 'runtime' ? ' po-tab-btn--active' : ''}`}
          onClick={() => setTab('runtime')}
          data-testid="joule-tab-runtime"
        >
          2. Runtime Agent &amp; Skill Config Pack
        </button>
      </div>

      {tab === 'intent' ? (
        <div>
          <div className="po-card__header">
            <Tag design="Information">{bundle.solutionTypeLabel}</Tag>
            <Button
              design="Default"
              icon="copy"
              onClick={() => void copyField('Intent-Based Build Prompt', bundle.intentBuildPrompt)}
              data-testid="copy-joule-intent-btn"
            >
              Copy Intent Prompt
            </Button>
          </div>
          <pre className="po-code-block" data-testid="joule-intent-pre">
            {intentRendered}
          </pre>
        </div>
      ) : (
        <div data-testid="joule-runtime-pack">
          {pack.routingLintWarnings.length > 0 ? (
            <MessageStrip design="Critical" hideCloseButton style={{ marginBottom: '0.65rem' }}>
              <strong>Routing Linter:</strong> {pack.routingLintWarnings.join(' ')}
            </MessageStrip>
          ) : (
            <MessageStrip design="Positive" hideCloseButton style={{ marginBottom: '0.65rem' }}>
              Routing description passed SAP Joule Studio semantic-router checks (verb-first, 40–300 chars, disambiguated).
            </MessageStrip>
          )}

          {runtimeFields.map((field) => {
            const rendered = interpolateVariables(field.value, variableValues);
            return (
              <div key={field.key} className="po-pack-card" data-testid={`pack-field-${field.key}`}>
                <div className="po-pack-card__header">
                  <strong style={{ fontSize: '0.84rem' }}>{field.label}</strong>
                  <Button
                    design="Transparent"
                    icon="copy"
                    onClick={() => void copyField(field.label, field.value)}
                  >
                    Copy
                  </Button>
                </div>
                <pre className="po-code-block" style={{ maxHeight: '220px' }}>
                  {rendered}
                </pre>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
