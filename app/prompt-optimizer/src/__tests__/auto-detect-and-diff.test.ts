import { describe, it, expect, vi, beforeEach } from 'vitest';
import { autoDetectFromPrompt, recommendJouleSolutionType } from '../lib/auto-detect';
import { computeLineDiff, interpolateVariables } from '../lib/prompt-diff';
import { openPromptInJoule } from '../lib/joule-handoff';
import {
  _clearHistoryMemoryForTests,
  listHistorySnapshots,
  saveHistorySnapshot,
} from '../lib/history-db';
import type { PromptOptimizationResult } from '../api/prompt-optimizer-api';

describe('Prompt Optimizer Client Utilities', () => {
  beforeEach(() => {
    _clearHistoryMemoryForTests();
    delete window.joule;
  });

  it('autoDetectFromPrompt infers SAP domains, tech pillars, guardrails, and deprecated term hints', () => {
    const res = autoDetectFromPrompt(
      'Build a CAP Node.js service on SAP Cloud Platform that reads S/4HANA Business Partners and exposes a Fiori Elements app',
    );
    expect(res.domains).toContain('cx');
    expect(res.pillars).toContain('cap-node');
    expect(res.pillars).toContain('ui5-fe');
    expect(res.guardrails).toContain('clean-core-tier1');
    expect(res.guardrails).toContain('btp-destination-pp');
    expect(res.guardrails).toContain('cap-security');
    expect(res.deprecatedHints.some((h) => h.term === 'SAP Cloud Platform')).toBe(true);
  });

  it('recommendJouleSolutionType classifies all 4 Joule Studio patterns', () => {
    expect(
      recommendJouleSolutionType({
        extendsStandardSapAgent: true,
        triggeredByWebhookOrEvent: false,
        requiresAutonomousPlanning: true,
      }).recommendedType,
    ).toBe('agent-extension');
    expect(
      recommendJouleSolutionType({
        extendsStandardSapAgent: false,
        triggeredByWebhookOrEvent: true,
        requiresAutonomousPlanning: false,
      }).recommendedType,
    ).toBe('n8n-workflow');
    expect(
      recommendJouleSolutionType({
        extendsStandardSapAgent: false,
        triggeredByWebhookOrEvent: false,
        requiresAutonomousPlanning: true,
      }).recommendedType,
    ).toBe('ai-agent');
    expect(
      recommendJouleSolutionType({
        extendsStandardSapAgent: false,
        triggeredByWebhookOrEvent: false,
        requiresAutonomousPlanning: false,
      }).recommendedType,
    ).toBe('joule-skill');
  });

  it('computeLineDiff computes exact LCS additions, deletions, and unchanged lines', () => {
    const diff = computeLineDiff('Line A\nOld Line\nLine C', 'Line A\nNew Line\nLine C\nLine D');
    expect(diff.some((d) => d.type === 'same' && d.text === 'Line A')).toBe(true);
    expect(diff.some((d) => d.type === 'del' && d.text === 'Old Line')).toBe(true);
    expect(diff.some((d) => d.type === 'add' && d.text === 'New Line')).toBe(true);
    expect(diff.some((d) => d.type === 'add' && d.text === 'Line D')).toBe(true);
  });

  it('interpolateVariables substitutes filled placeholders and leaves unfilled ones intact', () => {
    const tpl = 'Connect {{ODATA_SERVICE_NAME}} via {{BTP_DESTINATION_NAME}} in {{BTP_SUBACCOUNT_REGION}}';
    const rendered = interpolateVariables(tpl, {
      ODATA_SERVICE_NAME: 'API_SALES_ORDER_SRV',
      BTP_DESTINATION_NAME: '',
    });
    expect(rendered).toBe(
      'Connect API_SALES_ORDER_SRV via {{BTP_DESTINATION_NAME}} in {{BTP_SUBACCOUNT_REGION}}',
    );
  });

  it('openPromptInJoule prefers window.joule.openWithPrefill and falls back cleanly when absent', async () => {
    const openSpy = vi.fn();
    window.joule = { openWithPrefill: openSpy };
    const inPage = await openPromptInJoule('Optimized SAP CAP prompt');
    expect(inPage.method).toBe('in-page');
    expect(openSpy).toHaveBeenCalledWith({ text: 'Optimized SAP CAP prompt', focus: 'input' });

    delete window.joule;
    const winOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    try {
      const urlRes = await openPromptInJoule('Short SAP prompt');
      expect(urlRes.method).toBe('url-fallback');
      expect(winOpenSpy).toHaveBeenCalledWith(
        expect.stringContaining('/?joule=open&joule_prompt='),
        '_blank',
        'noopener,noreferrer',
      );
    } finally {
      winOpenSpy.mockRestore();
    }
  });

  it('history-db stores and lists local revisions without server calls', async () => {
    const fakeResult = { optimizedPromptMarkdown: '# v1' } as PromptOptimizationResult;
    await saveHistorySnapshot({
      id: 'snap-1',
      version: 1,
      createdAt: '2026-12-16T00:00:00Z',
      targetRuntime: 'coding-agent',
      rawPrompt: 'Build CAP',
      optimizedPromptMarkdown: '# v1',
      synthesisMode: 'blueprint',
      qualityScoreTotal: 88,
      result: fakeResult,
    });
    const list = await listHistorySnapshots();
    expect(list.length).toBeGreaterThanOrEqual(1);
    expect(list[0].id).toBe('snap-1');
  });
});
