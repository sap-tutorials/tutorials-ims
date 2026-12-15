#!/usr/bin/env node
// scripts/report-publish-monitor.cjs
//
// Fail-open CI reporter for the real-time Content Publishing Monitor (#3447).
// Invoked by .github/workflows/rebuild-content.yml and rebuild-content-qa.yml
// at each workflow phase and in the final `if: always()` step so authors see
// live percentage progress, preview links, and structured errors without
// opening GitHub Actions.
//
// Usage:
//   node scripts/report-publish-monitor.cjs \
//     --phase fetch --status RUNNING --progress 25 \
//     --label "Fetching tutorial sources" \
//     [--summary "..."] [--error "..."] [--log "..."] [--level INFO|WARN|ERROR] \
//     [--errors-file .tutorial-cache-qa/errors.json]
//
// Environment variables:
//   PUBLISH_MONITOR_URL  — Base CAP URL (falls back to CAP_BASE_URL)
//   PUBLISH_MONITOR_KEY  — Bearer API key (falls back to CONTENT_API_KEY)
//   GITHUB_RUN_ID        — Required (no-op exit 0 if unset so local runs stay quiet)
//   GITHUB_RUN_NUMBER, GITHUB_SERVER_URL, GITHUB_REPOSITORY
//   PM_CHANNEL           — qa | dev | prod
//   PM_MODE              — full | slug-targeted | catalog-only | deletion-only
//   PM_WORKFLOW          — workflow name
//   PM_TRIGGER_EVENT     — repository_dispatch | workflow_dispatch
//   PM_TRIGGER_SOURCE    — human-readable trigger source
//   PM_SLUGS             — comma-separated or JSON array of slugs
//   PM_SOURCE_REPO       — owner/repo of tutorial source
//   PM_SOURCE_REF        — branch or commit SHA
//   PM_PR_NUMBER         — PR number (optional)
//   PM_PR_URL            — PR URL (optional)
//   PM_ACTOR             — GitHub actor / PR author / CAP initiator

'use strict';

const fs = require('node:fs');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eqIdx = a.indexOf('=');
    if (eqIdx > 2) {
      args[a.slice(2, eqIdx)] = a.slice(eqIdx + 1);
    } else {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        args[key] = next;
        i++;
      } else {
        args[key] = 'true';
      }
    }
  }
  return args;
}

/**
 * Builds the canonical monitor run key. Attempt 1 uses bare GITHUB_RUN_ID for
 * clean IDs; re-runs (GITHUB_RUN_ATTEMPT > 1) get a distinct suffix so retrying
 * a failed workflow run starts fresh instead of staying stuck on FAILED.
 */
function resolveMonitorRunId(rawRunId, rawAttempt) {
  const base = String(rawRunId || '').trim();
  if (!base) return '';
  const attempt = Number(rawAttempt);
  if (Number.isFinite(attempt) && attempt > 1) {
    return `${base}-attempt-${Math.round(attempt)}`;
  }
  return base;
}

/**
 * Parses a QA/fetch errors JSON file (e.g. .tutorial-cache-qa/errors.json)
 * into structured ContentPublishRunLogs entries. When `scopeSlugs` is non-empty,
 * ignores entries belonging to unrelated slugs outside this targeted run.
 */
function loadStructuredErrors(filePath, defaultPhase, scopeSlugs = []) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  const allowed = new Set(
    (Array.isArray(scopeSlugs) ? scopeSlugs : String(scopeSlugs || '').split(/[\s,]+/))
      .map((s) => String(s || '').trim().toLowerCase())
      .filter(Boolean)
  );
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.errors) ? raw.errors : []);
    const logs = [];
    for (const item of list) {
      if (!item) continue;
      if (typeof item === 'string') {
        logs.push({ phase: defaultPhase, level: 'ERROR', message: item });
        continue;
      }
      const slug = item.slug || item.tutorialSlug || null;
      if (allowed.size > 0 && slug && !allowed.has(String(slug).trim().toLowerCase())) {
        continue;
      }
      const msg = item.message || item.error || item.reason || JSON.stringify(item);
      const details = item.details || item.file || item.stack || (item.repo ? `Repo: ${item.repo}` : null);
      logs.push({
        phase: item.phase || defaultPhase,
        level: String(item.level || item.severity || 'ERROR').toUpperCase() === 'WARN' ? 'WARN' : 'ERROR',
        slug,
        message: String(msg),
        details: details ? String(details) : undefined,
      });
    }
    return logs;
  } catch (err) {
    console.warn(`[publish-monitor] Could not parse errors file ${filePath}: ${err.message}`);
    return [];
  }
}

function buildPayload(args, env) {
  const rawRunId = (args['run-id'] || env.GITHUB_RUN_ID || '').trim();
  const runId = resolveMonitorRunId(rawRunId, args['run-attempt'] || env.GITHUB_RUN_ATTEMPT);
  if (!runId) return null;

  const serverUrl = (env.GITHUB_SERVER_URL || 'https://github.com').replace(/\/+$/, '');
  const repo = (env.GITHUB_REPOSITORY || 'sap-tutorials/tutorials-ims').trim();
  const phase = args.phase || 'setup';
  const status = args.status || 'RUNNING';
  const slugsVal = args.slugs || env.PM_SLUGS || undefined;

  const logs = [];
  if (args.log) {
    logs.push({
      phase,
      level: (args.level || (status === 'FAILED' ? 'ERROR' : 'INFO')).toUpperCase(),
      slug: args.slug || undefined,
      message: args.log,
      details: args.details || undefined,
    });
  }
  if (args['errors-file']) {
    logs.push(...loadStructuredErrors(args['errors-file'], phase, slugsVal || []));
  }
  if (args.error && !logs.some((l) => l.level === 'ERROR' && l.message === args.error)) {
    logs.push({
      phase,
      level: 'ERROR',
      slug: args.slug || undefined,
      message: args.error,
      details: args.details || undefined,
    });
  }

  const prNum = Number(args['pr-number'] || env.PM_PR_NUMBER);
  const progress = args.progress !== undefined && args.progress !== '' ? Number(args.progress) : undefined;
  const runNum = Number(env.GITHUB_RUN_NUMBER);
  const workflowName = args.workflow || env.PM_WORKFLOW || env.GITHUB_WORKFLOW || undefined;
  const explicitChannel = (args.channel || env.PM_CHANNEL || env.CHANNEL || '').trim().toLowerCase();
  const inferredChannel = !explicitChannel && workflowName && /(?:^|[-_/\s(])qa(?:$|[-_/\s.)])/i.test(workflowName)
    ? 'qa'
    : '';
  const channel = explicitChannel || inferredChannel || undefined;

  const payload = {
    githubRunId: runId,
    githubRunNumber: Number.isFinite(runNum) && runNum > 0 ? runNum : undefined,
    githubRunUrl: `${serverUrl}/${repo}/actions/runs/${rawRunId}`,
    workflowName,
    channel,
    mode: args.mode || env.PM_MODE || undefined,
    triggerEvent: args['trigger-event'] || env.PM_TRIGGER_EVENT || env.GITHUB_EVENT_NAME || undefined,
    triggerSource: args['trigger-source'] || env.PM_TRIGGER_SOURCE || undefined,
    status,
    phase,
    phaseLabel: args.label || undefined,
    progressPct: Number.isFinite(progress) ? progress : undefined,
    slugs: slugsVal,
    sourceRepo: args['source-repo'] || env.PM_SOURCE_REPO || undefined,
    sourceRef: args['source-ref'] || env.PM_SOURCE_REF || undefined,
    prNumber: Number.isFinite(prNum) && prNum > 0 ? prNum : undefined,
    prUrl: args['pr-url'] || env.PM_PR_URL || undefined,
    actor: args.actor || env.PM_ACTOR || env.GITHUB_ACTOR || undefined,
    initiator: `ci/${runId}`,
    summary: args.summary || undefined,
    errorSummary: args.error || (logs.find((l) => l.level === 'ERROR')?.message) || undefined,
    logs: logs.length ? logs : undefined,
  };

  return payload;
}

async function sendEvent(payload, env, fetchImpl = globalThis.fetch) {
  const baseUrl = (env.PUBLISH_MONITOR_URL || env.CAP_BASE_URL || '').trim().replace(/\/+$/, '');
  const apiKey = (env.PUBLISH_MONITOR_KEY || env.CONTENT_API_KEY || '').trim();
  if (!baseUrl || !apiKey) {
    console.log('[publish-monitor] skipped (PUBLISH_MONITOR_URL/CAP_BASE_URL or CONTENT_API_KEY unset)');
    return { skipped: true };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetchImpl(`${baseUrl}/content/publish-monitor/event`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      console.warn(`[publish-monitor] non-fatal HTTP ${res.status}: ${txt.slice(0, 200)}`);
      return { ok: false, status: res.status };
    }
    return await res.json().catch(() => ({ ok: true }));
  } catch (err) {
    console.warn(`[publish-monitor] non-fatal report error: ${err?.message ?? err}`);
    return { ok: false, error: err?.message ?? String(err) };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const payload = buildPayload(args, process.env);
  if (!payload) {
    process.exit(0);
  }
  await sendEvent(payload, process.env);
}

if (require.main === module) {
  main().catch((err) => {
    console.warn(`[publish-monitor] non-fatal error: ${err?.message ?? err}`);
    process.exit(0);
  });
}

module.exports = { parseArgs, resolveMonitorRunId, loadStructuredErrors, buildPayload, sendEvent };
