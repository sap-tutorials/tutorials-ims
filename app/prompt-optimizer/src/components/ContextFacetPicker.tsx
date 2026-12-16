import { ToggleButton } from '@ui5/webcomponents-react';
import { usePromptOptimizerStore } from '../store/usePromptOptimizerStore';
import { DEFAULT_DOMAINS, DEFAULT_GUARDRAILS, DEFAULT_PILLARS } from '../lib/auto-detect';

export function ContextFacetPicker() {
  const catalog = usePromptOptimizerStore((s) => s.catalog);
  const domains = usePromptOptimizerStore((s) => s.domains);
  const pillars = usePromptOptimizerStore((s) => s.pillars);
  const guardrails = usePromptOptimizerStore((s) => s.guardrails);
  const autoDetectedDomains = usePromptOptimizerStore((s) => s.autoDetectedDomains);
  const autoDetectedPillars = usePromptOptimizerStore((s) => s.autoDetectedPillars);
  const autoDetectedGuardrails = usePromptOptimizerStore((s) => s.autoDetectedGuardrails);
  const toggleDomain = usePromptOptimizerStore((s) => s.toggleDomain);
  const togglePillar = usePromptOptimizerStore((s) => s.togglePillar);
  const toggleGuardrail = usePromptOptimizerStore((s) => s.toggleGuardrail);

  const domainList = catalog?.domains?.length ? catalog.domains : DEFAULT_DOMAINS;
  const pillarList = catalog?.pillars?.length ? catalog.pillars : DEFAULT_PILLARS;
  const guardrailList = catalog?.guardrails?.length ? catalog.guardrails : DEFAULT_GUARDRAILS;

  return (
    <section className="po-card" aria-labelledby="po-facets-heading" data-testid="context-facet-picker">
      <div className="po-card__header">
        <h2 id="po-facets-heading" className="po-card__title">
          2. SAP Domain, Stack &amp; Governance Context
        </h2>
        <span className="po-muted">Auto-inferred chips are badged &ldquo;Auto&rdquo;</span>
      </div>

      <div className="po-facet-section">
        <div className="po-facet-label">SAP Domains</div>
        <div className="po-chip-group">
          {domainList.map((d) => {
            const selected = domains.includes(d.id);
            const isAuto = selected && autoDetectedDomains.includes(d.id);
            return (
              <ToggleButton
                key={d.id}
                pressed={selected}
                onClick={() => toggleDomain(d.id)}
                data-testid={`domain-chip-${d.id}`}
              >
                {d.shortLabel || d.label}
                {isAuto ? ' · Auto' : ''}
              </ToggleButton>
            );
          })}
        </div>
      </div>

      <div className="po-facet-section">
        <div className="po-facet-label">Technology Pillars</div>
        <div className="po-chip-group">
          {pillarList.map((p) => {
            const selected = pillars.includes(p.id);
            const isAuto = selected && autoDetectedPillars.includes(p.id);
            return (
              <ToggleButton
                key={p.id}
                pressed={selected}
                tooltip={p.description || p.label}
                onClick={() => togglePillar(p.id)}
                data-testid={`pillar-chip-${p.id}`}
              >
                {p.shortLabel || p.label}
                {isAuto ? ' · Auto' : ''}
              </ToggleButton>
            );
          })}
        </div>
      </div>

      <div className="po-facet-section">
        <div className="po-facet-label">Clean Core &amp; Governance Guardrails</div>
        <div className="po-chip-group">
          {guardrailList.map((g) => {
            const selected = guardrails.includes(g.id);
            const isAuto = selected && autoDetectedGuardrails.includes(g.id);
            return (
              <ToggleButton
                key={g.id}
                pressed={selected}
                tooltip={g.description || g.label}
                onClick={() => toggleGuardrail(g.id)}
                data-testid={`guardrail-chip-${g.id}`}
              >
                {g.shortLabel || g.label}
                {isAuto ? ' · Auto' : ''}
              </ToggleButton>
            );
          })}
        </div>
      </div>
    </section>
  );
}
