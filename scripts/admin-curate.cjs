#!/usr/bin/env node
'use strict';

/**
 * scripts/admin-curate.cjs — Unified Local CLI for AdminService Batch Curation (#3393).
 *
 * Boots AdminService against the target environment (--env dev | --env prod | --env local)
 * and invokes the AdminService batch curation actions from a JSON or YAML spec file:
 *   - curate_homepage_shelves
 *   - curate_for_you_candidates
 *   - curate_missions_and_groups
 *   - curate_concepts
 *
 * Defaults to dryRun: true so the operator or AI agent always previews the exact
 * field-level diff (before -> after) and humanEditedWarning flags before committing
 * with --commit.
 *
 * Usage:
 *   # 1. Dry-run diff against PROD (default)
 *   npm run admin:curate -- --env prod --file changes.json
 *
 *   # 2. Apply after reviewing diff
 *   npm run admin:curate -- --env prod --file changes.json --commit
 */

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const yaml = require('js-yaml');

const VALID_ENVS = new Set(['dev', 'prod', 'local']);
const ACTION_ALIASES = Object.freeze({
  homepageShelves: 'curate_homepage_shelves',
  curate_homepage_shelves: 'curate_homepage_shelves',
  forYouCandidates: 'curate_for_you_candidates',
  curate_for_you_candidates: 'curate_for_you_candidates',
  missionsAndGroups: 'curate_missions_and_groups',
  curate_missions_and_groups: 'curate_missions_and_groups',
  concepts: 'curate_concepts',
  curate_concepts: 'curate_concepts',
});

function parseArgs(argv = process.argv.slice(2)) {
  const out = {
    env: 'dev',
    file: null,
    commit: false,
    dryRun: true,
    allowOverwriteReviewed: false,
    noRebuild: false,
    user: process.env.USER || process.env.USERNAME || 'admin',
    bound: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      out.help = true;
    } else if (a === '--env') {
      out.env = String(argv[++i] || '').toLowerCase();
    } else if (a.startsWith('--env=')) {
      out.env = a.slice('--env='.length).toLowerCase();
    } else if (a === '--file' || a === '-f') {
      out.file = argv[++i] || null;
    } else if (a.startsWith('--file=')) {
      out.file = a.slice('--file='.length);
    } else if (a === '--commit') {
      out.commit = true;
      out.dryRun = false;
    } else if (a === '--dry-run') {
      out.commit = false;
      out.dryRun = true;
    } else if (a === '--allow-overwrite-reviewed') {
      out.allowOverwriteReviewed = true;
    } else if (a === '--no-rebuild') {
      out.noRebuild = true;
    } else if (a === '--user') {
      out.user = argv[++i] || out.user;
    } else if (a.startsWith('--user=')) {
      out.user = a.slice('--user='.length) || out.user;
    } else if (a === '--_bound') {
      out.bound = true;
    } else {
      throw new Error(`Unknown CLI argument: ${a}`);
    }
  }

  if (!out.help) {
    if (!VALID_ENVS.has(out.env)) {
      throw new Error(`--env must be one of: dev, prod, local (got '${out.env}')`);
    }
    if (!out.file) {
      throw new Error('--file <spec.json|spec.yaml> is required');
    }
  }

  return out;
}

function loadSpecFile(filePath) {
  const abs = path.resolve(process.cwd(), filePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Spec file not found: ${abs}`);
  }
  const rawText = fs.readFileSync(abs, 'utf8');
  const ext = path.extname(abs).toLowerCase();
  const parsed =
    ext === '.yaml' || ext === '.yml' ? yaml.load(rawText) : JSON.parse(rawText);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Spec file must contain a JSON/YAML object: ${abs}`);
  }
  return parsed;
}

function normalizeSpec(rawSpec, options = {}) {
  const defaultAllowOverwrite = Boolean(
    options.allowOverwriteReviewed || rawSpec.allowOverwriteReviewed
  );
  const invocations = [];

  // Form 1: { action: 'curate_...', ops: [...] }
  if (rawSpec.action && Array.isArray(rawSpec.ops)) {
    const canonicalAction = ACTION_ALIASES[rawSpec.action];
    if (!canonicalAction) {
      throw new Error(`Unsupported curation action in spec: '${rawSpec.action}'`);
    }
    invocations.push({
      action: canonicalAction,
      ops: rawSpec.ops,
      allowOverwriteReviewed: Boolean(
        rawSpec.allowOverwriteReviewed ?? defaultAllowOverwrite
      ),
    });
    return invocations;
  }

  // Form 2: Multi-section { homepageShelves: [...], forYouCandidates: [...], ... }
  for (const [key, canonicalAction] of Object.entries(ACTION_ALIASES)) {
    if (!(key in rawSpec)) continue;
    const section = rawSpec[key];
    if (!section) continue;
    const ops = Array.isArray(section) ? section : section.ops;
    if (!Array.isArray(ops) || ops.length === 0) continue;
    const allowOverwrite =
      typeof section === 'object' && !Array.isArray(section) && 'allowOverwriteReviewed' in section
        ? Boolean(section.allowOverwriteReviewed)
        : defaultAllowOverwrite;
    invocations.push({
      action: canonicalAction,
      ops,
      allowOverwriteReviewed: allowOverwrite,
    });
  }

  if (invocations.length === 0) {
    throw new Error(
      'Spec file contains no curation operations. Expected { action, ops } or sections: homepageShelves, forYouCandidates, missionsAndGroups, concepts.'
    );
  }
  return invocations;
}

function resolveBindingProfile(envName, repoRoot = path.resolve(__dirname, '..')) {
  const privPath = path.join(repoRoot, '.cdsrc-private.json');
  let priv = {};
  if (fs.existsSync(privPath)) {
    try {
      priv = JSON.parse(fs.readFileSync(privPath, 'utf8'));
    } catch {
      priv = {};
    }
  }
  if (envName === 'dev') {
    if (priv['[scope_dev]']) return 'scope_dev';
    return 'hybrid';
  }
  if (envName === 'prod') {
    if (priv['[hybrid-prod]']) return 'hybrid-prod';
    if (priv['[scope_prod]']) return 'scope_prod';
    return 'hybrid';
  }
  return null;
}

async function executeSpecWithService(adminService, rawSpec, opts = {}) {
  const dryRun = opts.dryRun !== false;
  const userId = opts.user || process.env.USER || process.env.USERNAME || 'admin';
  const initiator = `cli:${userId}`;
  const invocations = normalizeSpec(rawSpec, {
    allowOverwriteReviewed: opts.allowOverwriteReviewed,
  });

  const cds = require('@sap/cds');
  const results = {};

  for (const inv of invocations) {
    const payload = {
      ops: inv.ops,
      dryRun,
      ...(inv.action === 'curate_homepage_shelves' || inv.action === 'curate_concepts'
        ? { allowOverwriteReviewed: inv.allowOverwriteReviewed }
        : {}),
    };

    const user = new cds.User({
      id: userId,
      roles: [
        'Admin',
        'SuperAdmin',
        'Tutorial.Author',
        'KnowledgeGraph.Admin',
        'authenticated-user',
      ],
    });

    const headers = {
      'x-curation-surface': 'cli',
      'x-curation-initiator': initiator,
    };

    const res = await adminService.send({
      event: inv.action,
      data: payload,
      user,
      headers,
    });
    results[inv.action] = res;
  }

  return {
    dryRun,
    initiator,
    results,
  };
}

function formatDiffReport(runOut, envName) {
  const lines = [];
  const modeLabel = runOut.dryRun ? 'DRY-RUN (no DB writes)' : 'COMMITTED';
  lines.push(`[admin:curate] env=${envName} mode=${modeLabel} initiator=${runOut.initiator}`);
  for (const [actionName, res] of Object.entries(runOut.results || {})) {
    const s = res.summary || {};
    lines.push(
      `  ${actionName}: total=${s.total ?? 0} inserted=${s.inserted ?? 0} updated=${s.updated ?? 0} deactivated=${s.deactivated ?? 0} unchanged=${s.unchanged ?? 0} warnings=${s.warnings ?? 0}`
    );
    for (const d of res.diffs || []) {
      const warn = d.humanEditedWarning ? ` [WARNING: ${d.warningReason || 'human-edited'}]` : '';
      const fields = Array.isArray(d.changedFields) && d.changedFields.length
        ? ` fields=[${d.changedFields.join(', ')}]`
        : ' (no field changes)';
      lines.push(`    - [${d.op}] ${d.key || d.id}${fields}${warn}`);
    }
  }
  return lines.join('\n');
}

function applyCliRuntimeDefaults(envName, env = process.env) {
  // `cds bind --exec` copies VCAP_SERVICES (credstore, HANA, ANS) from CF,
  // NOT CF app env properties like USE_GITHUB_APP='true' from deploy/<env>.mtaext.
  // Without this, srv/lib/github-app-token.js skips the GitHub App and falls
  // back to the legacy GITHUB_DISPATCH_TOKEN PAT (which may be expired/revoked).
  if (envName !== 'local' && env.USE_GITHUB_APP === undefined) {
    env.USE_GITHUB_APP = 'true';
  }
}

async function settlePendingRebuild(opts = {}, rebuildTrigger = null) {
  const mod =
    rebuildTrigger ||
    (await import(pathToFileURL(path.resolve(__dirname, '..', 'srv', 'lib', 'rebuild-trigger.js')).href));
  if (opts.dryRun || opts.noRebuild) {
    const res = mod.cancelPendingRebuild();
    return opts.noRebuild && !opts.dryRun
      ? { dispatched: false, skipped: true, reason: 'no-rebuild-flag', cancelled: res.cancelled }
      : { dispatched: false, skipped: true, reason: 'dry-run', cancelled: res.cancelled };
  }
  return mod.flushPendingRebuild();
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(
      'Usage: npm run admin:curate -- --env <dev|prod|local> --file <changes.json|yaml> [--commit] [--allow-overwrite-reviewed] [--no-rebuild]'
    );
    return 0;
  }

  // When targeting dev or prod without an active VCAP_SERVICES binding, re-exec
  // through `npx cds bind --exec --profile <profile>` automatically.
  if (args.env !== 'local' && !process.env.VCAP_SERVICES && !args.bound) {
    const profile = resolveBindingProfile(args.env);
    const childArgs = [
      'cds', 'bind', '--exec', '--profile', profile, '--',
      process.execPath, __filename, ...argv, '--_bound',
    ];
    const res = spawnSync('npx', childArgs, {
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    process.exit(res.status ?? 1);
  }

  applyCliRuntimeDefaults(args.env);

  const spec = loadSpecFile(args.file);
  const cds = require('@sap/cds');
  cds.model = cds.linked(await cds.load('*'));
  void cds.model.entities;
  await cds.connect.to('db');

  let settled = false;
  try {
    const AdminService = await cds
      .serve('AdminService')
      .from(path.resolve(__dirname, '..', 'srv', 'admin-service-mcp.cds'))
      .with(path.resolve(__dirname, '..', 'srv', 'admin-service.js'));

    const out = await executeSpecWithService(AdminService, spec, {
      dryRun: args.dryRun,
      allowOverwriteReviewed: args.allowOverwriteReviewed,
      user: args.user,
    });

    const rebuild = await settlePendingRebuild({
      dryRun: args.dryRun,
      noRebuild: args.noRebuild,
    });
    settled = true;

    console.log(formatDiffReport(out, args.env));
    if (!args.dryRun && rebuild) {
      if (rebuild.dispatched) {
        console.log(
          `[admin:curate] rebuild dispatched: env=${rebuild.environment} mode=${rebuild.mode} status=${rebuild.status}`
        );
      } else if (rebuild.error) {
        console.error(`[admin:curate] rebuild dispatch failed: ${rebuild.error}`);
      } else if (rebuild.reason && rebuild.reason !== 'no-pending') {
        console.log(`[admin:curate] rebuild skipped: ${rebuild.reason}`);
      }
    }
    console.log(JSON.stringify(out, null, 2));
    return 0;
  } finally {
    if (!settled) {
      try {
        await settlePendingRebuild({ dryRun: true });
      } catch {
        // Best-effort cleanup of any pending 60s timer on error.
      }
    }
    try {
      await cds.disconnect?.();
    } catch {
      // Best-effort DB disconnect so the CLI exits cleanly.
    }
  }
}

module.exports = {
  parseArgs,
  loadSpecFile,
  normalizeSpec,
  resolveBindingProfile,
  applyCliRuntimeDefaults,
  settlePendingRebuild,
  executeSpecWithService,
  formatDiffReport,
  main,
};

if (require.main === module) {
  main().catch((err) => {
    console.error('[admin:curate] FAILED:', err.message || err);
    process.exit(1);
  });
}
