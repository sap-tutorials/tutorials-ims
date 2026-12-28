import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { constructCompletionPostRequest } from '@sap-ai-sdk/orchestration/internal.js';
import {
  buildOrchestrationConfig,
  buildChatCompletionRequest,
  evaluateRunOutcome,
} from '../mcp-ux/runner.js';

describe('test/mcp-ux/runner.js — Orchestration SDK v2 compatibility & verdict logic', () => {
  const sampleTools = [
    {
      type: 'function',
      function: {
        name: 'search_tutorials',
        description: 'Search SAP developer tutorials',
        parameters: { type: 'object', properties: { query: { type: 'string' } } },
      },
    },
  ];

  it('builds an orchestration request accepted by @sap-ai-sdk/orchestration without throwing', () => {
    const config = buildOrchestrationConfig({ model: 'gpt-6.1-terra', tools: sampleTools });
    const request = buildChatCompletionRequest('Find me a tutorial about CAP draft handling');

    // Previously threw "Either a prompt template or messages must be defined."
    const postBody = constructCompletionPostRequest(config, request);
    expect(postBody.config.modules.prompt_templating.prompt.template).toHaveLength(1);
    expect(postBody.config.modules.prompt_templating.prompt.template[0].role).toBe('system');
    expect(postBody.config.modules.prompt_templating.prompt.tools).toEqual(sampleTools);
    expect(postBody.messages_history).toEqual([
      { role: 'user', content: 'Find me a tutorial about CAP draft handling' },
    ]);
    // Reasoning/GPT-5+ models omit temperature
    expect(postBody.config.modules.prompt_templating.model.params.temperature).toBeUndefined();
  });

  it('includes temperature=0 for non-reasoning models (e.g. Claude)', () => {
    const config = buildOrchestrationConfig({ model: 'anthropic--claude-4.6-sonnet', tools: sampleTools });
    expect(config.promptTemplating.model.params.temperature).toBe(0);
  });

  it('refuses to silently re-seed or pass when all LLM calls fail', () => {
    const out = evaluateRunOutcome({
      accuracy: 0,
      llmErrors: 15,
      totalPrompts: 15,
      model: 'gpt-6.1-terra',
      baseline: { model: 'anthropic--claude-4.6-sonnet', accuracy: 0 },
    });
    expect(out.action).toBe('error');
    expect(out.exitCode).toBe(2);
  });

  it('re-seeds when model changes or baseline accuracy is 0 and LLM calls succeeded', () => {
    const seedModel = evaluateRunOutcome({
      accuracy: 0.8,
      llmErrors: 0,
      totalPrompts: 15,
      model: 'gpt-6.1-terra',
      baseline: { model: 'anthropic--claude-4.6-sonnet', accuracy: 0.85 },
    });
    expect(seedModel).toMatchObject({ action: 'seed', exitCode: 0 });

    const seedZero = evaluateRunOutcome({
      accuracy: 0.8,
      llmErrors: 0,
      totalPrompts: 15,
      model: 'gpt-6.1-terra',
      baseline: { model: 'gpt-6.1-terra', accuracy: 0 },
    });
    expect(seedZero).toMatchObject({ action: 'seed', exitCode: 0 });
  });

  it('enforces the 5pp regression gate on comparable non-zero baselines', () => {
    const pass = evaluateRunOutcome({
      accuracy: 0.82,
      llmErrors: 0,
      totalPrompts: 15,
      model: 'gpt-6.1-terra',
      baseline: { model: 'gpt-6.1-terra', accuracy: 0.85 },
    });
    expect(pass).toMatchObject({ action: 'pass', exitCode: 0 });

    const regress = evaluateRunOutcome({
      accuracy: 0.7,
      llmErrors: 0,
      totalPrompts: 15,
      model: 'gpt-6.1-terra',
      baseline: { model: 'gpt-6.1-terra', accuracy: 0.85 },
    });
    expect(regress).toMatchObject({ action: 'regress', exitCode: 1 });
  });
});

describe('.github/workflows/mcp-ux-weekly.yml — CAP startup guard', () => {
  const raw = readFileSync('.github/workflows/mcp-ux-weekly.yml', 'utf8');
  const workflow = parse(raw);
  const startStep = workflow.jobs['llm-ux'].steps.find((s) => /Start CAP/i.test(s.name || ''));

  it('starts CAP with `cds serve` instead of `cds watch` (avoids vite-watch sub-app crashes)', () => {
    expect(startStep).toBeDefined();
    const nonCommentLines = startStep.run
      .split(/\r?\n/)
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    expect(nonCommentLines).toContain('npx cds serve all --with-mocks --in-memory');
    expect(nonCommentLines).not.toMatch(/\bcds\s+watch\b/);
  });

  it('exits non-zero if the CAP readiness check times out', () => {
    expect(startStep.run).toContain('READY=1');
    expect(startStep.run).toContain('exit 1');
  });
});
