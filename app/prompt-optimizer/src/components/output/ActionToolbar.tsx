import { Button } from '@ui5/webcomponents-react';
import '@ui5/webcomponents-icons/dist/copy.js';
import '@ui5/webcomponents-icons/dist/download.js';
import '@ui5/webcomponents-icons/dist/ai.js';
import type { PromptOptimizationResult } from '../../api/prompt-optimizer-api';
import { interpolateVariables } from '../../lib/prompt-diff';
import { openPromptInJoule } from '../../lib/joule-handoff';
import { usePromptOptimizerStore } from '../../store/usePromptOptimizerStore';

interface Props {
  result: PromptOptimizationResult;
}

export function ActionToolbar({ result }: Props) {
  const variableValues = usePromptOptimizerStore((s) => s.variableValues);
  const setToastMessage = usePromptOptimizerStore((s) => s.setToastMessage);

  const interpolatedMarkdown = interpolateVariables(result.optimizedPromptMarkdown, variableValues);
  const interpolatedXml = interpolateVariables(result.optimizedPromptXml, variableValues);

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setToastMessage(`Copied ${label} to clipboard.`);
    } catch {
      setToastMessage(`Could not copy ${label} — check browser clipboard permissions.`);
    }
  };

  const exportMarkdown = () => {
    const blob = new Blob([interpolatedMarkdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sap-optimized-prompt-${result.targetRuntime}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setToastMessage('Exported sap-optimized-prompt.md');
  };

  const handleOpenInJoule = async () => {
    const payload =
      result.targetRuntime === 'joule-studio' && result.jouleBundle?.intentBuildPrompt
        ? interpolateVariables(result.jouleBundle.intentBuildPrompt, variableValues)
        : interpolatedMarkdown;
    const outcome = await openPromptInJoule(payload);
    setToastMessage(outcome.message);
  };

  return (
    <div className="po-btn-group" data-testid="action-toolbar">
      <Button
        design="Default"
        icon="copy"
        onClick={() => void copyText('Markdown prompt', interpolatedMarkdown)}
        data-testid="copy-md-btn"
      >
        Copy Markdown
      </Button>

      <Button
        design="Default"
        icon="copy"
        onClick={() => void copyText('XML prompt', interpolatedXml)}
        data-testid="copy-xml-btn"
      >
        Copy XML
      </Button>

      <Button
        design="Default"
        icon="download"
        onClick={exportMarkdown}
        data-testid="export-md-btn"
      >
        Export .md
      </Button>

      <Button
        design="Emphasized"
        icon="ai"
        onClick={() => void handleOpenInJoule()}
        data-testid="open-in-joule-btn"
      >
        Open in Joule
      </Button>
    </div>
  );
}
