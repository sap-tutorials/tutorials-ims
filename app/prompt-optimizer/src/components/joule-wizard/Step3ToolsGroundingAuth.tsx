import { ToggleButton } from '@ui5/webcomponents-react';
import { usePromptOptimizerStore } from '../../store/usePromptOptimizerStore';

const AVAILABLE_TOOLS = [
  'SAP Build Action Project',
  'CAP OData V4 Service',
  'MCP Server (@cap-js/mcp)',
  'SAP Integration Suite iFlow',
  'SAP Task Center',
];

export function Step3ToolsGroundingAuth() {
  const wizard = usePromptOptimizerStore((s) => s.jouleWizard);
  const update = usePromptOptimizerStore((s) => s.updateJouleWizard);

  const toggleTool = (tool: string) => {
    const exists = wizard.tools.includes(tool);
    const next = exists ? wizard.tools.filter((t) => t !== tool) : [...wizard.tools, tool];
    update({ tools: next.length > 0 ? next : [tool] });
  };

  return (
    <div data-testid="joule-step-3">
      <div className="po-field">
        <label>Connected Tools, Actions &amp; MCP Servers</label>
        <div className="po-chip-group">
          {AVAILABLE_TOOLS.map((tool) => (
            <ToggleButton
              key={tool}
              pressed={wizard.tools.includes(tool)}
              onClick={() => toggleTool(tool)}
              data-testid={`jw-tool-${tool.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
            >
              {tool}
            </ToggleButton>
          ))}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem' }}>
        <div className="po-field">
          <label htmlFor="jw-grounding">Knowledge Grounding Source</label>
          <select
            id="jw-grounding"
            value={wizard.groundingSource}
            onChange={(e) =>
              update({
                groundingSource: e.target.value as 'sap-btp-document-grounding' | 'hana-kg-vector' | 'none',
              })
            }
          >
            <option value="sap-btp-document-grounding">SAP BTP Document Grounding</option>
            <option value="hana-kg-vector">SAP HANA Cloud Knowledge Graph &amp; Vector Engine</option>
            <option value="none">None (transactional tool responses only)</option>
          </select>
        </div>

        <div className="po-field">
          <label htmlFor="jw-auth">Backend Authentication Mode</label>
          <select
            id="jw-auth"
            value={wizard.authMode}
            onChange={(e) =>
              update({ authMode: e.target.value as 'principal-propagation' | 'technical-user' })
            }
          >
            <option value="principal-propagation">Principal Propagation (OAuth2 / SAML User Context)</option>
            <option value="technical-user">Technical User (OAuth2 Client Credentials)</option>
          </select>
        </div>
      </div>

      <div className="po-field">
        <label htmlFor="jw-dest">SAP BTP Destination Placeholder Variable</label>
        <input
          id="jw-dest"
          type="text"
          value={wizard.destinationVar}
          onChange={(e) => update({ destinationVar: e.target.value })}
        />
      </div>
    </div>
  );
}
