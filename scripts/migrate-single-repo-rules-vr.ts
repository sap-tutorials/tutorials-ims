#!/usr/bin/env node
// scripts/migrate-single-repo-rules-vr.ts
//
// Migrates a tutorial repository pair (`sap-tutorials/<repo>-Contribution` -> `sap-tutorials/<repo>`)
// to the single-repo `rules.vr` workflow (#1729):
//
//   1. Discovers all tutorials in `sap-tutorials/<repo>` (or a specific `--slug=<slug>`).
//   2. Fetches `tutorials/<slug>/rules.vr` from `sap-tutorials/<repo>-Contribution`.
//   3. Parses + sanitizes `rules.vr` via `sanitizeRulesVr()`:
//      - `[x]` -> `[ ]` + `@stored-in-ims`
//      - `###Match` text answer -> `@stored-in-ims`
//      - `[CODECHECK_N] ###ReferenceSolution` -> `@stored-in-ims` (#3421)
//   4. When `--push-hana` is set (requires `CAP_BASE_URL` + `CONTENT_API_KEY`),
//      publishes the extracted `validationRules`, `validateAnswerSpecs`, and
//      `codeCheckSpecs` to HANA BEFORE any sanitized file is committed to Git.
//   5. When `--write-dir=<local-clone-path>` is set, writes the sanitized
//      `tutorials/<slug>/rules.vr` files into the local checkout of `<repo>`.
//
// Usage:
//   npx tsx scripts/migrate-single-repo-rules-vr.ts --repo=developer-advocates [--dry-run] [--push-hana] [--write-dir=/path/to/developer-advocates]

import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { sanitizeRulesVr } from '../srv/lib/rules-vr-serializer.js';

const ORG = 'sap-tutorials';

interface CliArgs {
  repo: string;
  branch: string;
  slug?: string;
  dryRun: boolean;
  pushHana: boolean;
  writeDir?: string;
}

function parseArgs(argv: string[]): CliArgs {
  let repo = '';
  let branch = 'main';
  let slug: string | undefined;
  let dryRun = false;
  let pushHana = false;
  let writeDir: string | undefined;

  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--repo=')) repo = arg.slice('--repo='.length).trim();
    else if (arg.startsWith('--branch=')) branch = arg.slice('--branch='.length).trim();
    else if (arg.startsWith('--slug=')) slug = arg.slice('--slug='.length).trim();
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '--push-hana') pushHana = true;
    else if (arg.startsWith('--write-dir=')) writeDir = arg.slice('--write-dir='.length).trim();
  }

  if (!repo) {
    throw new Error('Usage: npx tsx scripts/migrate-single-repo-rules-vr.ts --repo=<repo-name> [--branch=main] [--slug=<slug>] [--dry-run] [--push-hana] [--write-dir=<dir>]');
  }

  return {
    repo: repo.replace(/-Contribution$/, ''),
    branch,
    slug,
    dryRun,
    pushHana,
    writeDir,
  };
}

async function listRepoSlugs(repo: string, branch: string, token: string): Promise<string[]> {
  const url = `https://api.github.com/repos/${ORG}/${repo}/contents/tutorials?ref=${encodeURIComponent(branch)}`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'tutorials-ims-migrate-1729',
    },
  });
  if (!res.ok) {
    throw new Error(`Failed to list tutorials in ${ORG}/${repo}@${branch}: ${res.status}`);
  }
  const items = (await res.json()) as Array<{ name: string; type: string }>;
  return items.filter((i) => i.type === 'dir').map((i) => i.name).sort();
}

async function fetchContribRulesVr(contribRepo: string, branch: string, slug: string, token: string): Promise<string | null> {
  const url = `https://raw.githubusercontent.com/${ORG}/${contribRepo}/${branch}/tutorials/${slug}/rules.vr`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      'User-Agent': 'tutorials-ims-migrate-1729',
    },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`Failed to fetch rules.vr for ${slug} from ${contribRepo}: ${res.status}`);
  }
  return await res.text();
}

async function pushAnswersToHana(
  baseUrl: string,
  apiKey: string,
  slug: string,
  validationRules: unknown[],
  validateAnswerSpecs: unknown[],
  codeCheckSpecs: Array<Record<string, unknown>>,
): Promise<void> {
  const cleanUrl = baseUrl.replace(/\/$/, '');
  const lcSlug = slug.toLowerCase();
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'User-Agent': 'tutorials-ims-migrate-1729',
  };

  if (validationRules.length > 0) {
    const rRes = await fetch(`${cleanUrl}/content/publish-validation-rules`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ slug: lcSlug, rules: validationRules }),
    });
    if (!rRes.ok) {
      const body = await rRes.text().catch(() => '');
      throw new Error(`publish-validation-rules failed for ${slug}: ${rRes.status} ${body.slice(0, 200)}`);
    }
  }

  if (validateAnswerSpecs.length > 0) {
    const sRes = await fetch(`${cleanUrl}/content/validate-answer-specs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ slug: lcSlug, specs: validateAnswerSpecs }),
    });
    if (!sRes.ok) {
      const body = await sRes.text().catch(() => '');
      throw new Error(`validate-answer-specs failed for ${slug}: ${sRes.status} ${body.slice(0, 200)}`);
    }
  }

  if (codeCheckSpecs.length > 0) {
    const cRes = await fetch(`${cleanUrl}/content/code-check-specs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        specs: codeCheckSpecs.map((c) => ({ ...c, slug: lcSlug })),
      }),
    });
    if (!cRes.ok) {
      const body = await cRes.text().catch(() => '');
      throw new Error(`code-check-specs failed for ${slug}: ${cRes.status} ${body.slice(0, 200)}`);
    }
    const cJson = (await cRes.json().catch(() => ({}))) as { skipped?: string[] };
    if (Array.isArray(cJson.skipped) && cJson.skipped.includes(lcSlug)) {
      throw new Error(`code-check-specs skipped unknown tutorial slug '${lcSlug}' — publish the tutorial before stripping reference solutions`);
    }
  }
}

async function main() {
  const args = parseArgs(process.argv);
  const token = process.env.GITHUB_TOKEN ?? process.env.TUTORIALS_GITHUB_TOKEN ?? '';
  if (!token) {
    throw new Error('GITHUB_TOKEN or TUTORIALS_GITHUB_TOKEN is required.');
  }

  const baseUrl = process.env.CAP_BASE_URL ?? '';
  const apiKey = process.env.CONTENT_API_KEY ?? '';
  if (args.pushHana && (!baseUrl || !apiKey)) {
    throw new Error('--push-hana requires CAP_BASE_URL and CONTENT_API_KEY environment variables.');
  }

  const contribRepo = `${args.repo}-Contribution`;
  const slugs = args.slug ? [args.slug] : await listRepoSlugs(args.repo, args.branch, token);

  console.log(`[migrate-1729] Scanning ${slugs.length} tutorial(s) in ${ORG}/${args.repo} (source: ${contribRepo}@${args.branch})...`);

  let foundCount = 0;
  let sanitizedCount = 0;
  let pushedCount = 0;
  let writtenCount = 0;

  for (const slug of slugs) {
    const rawRules = await fetchContribRulesVr(contribRepo, args.branch, slug, token);
    if (!rawRules) continue;
    foundCount++;

    const {
      sanitizedContent,
      validationRules,
      validateAnswerSpecs,
      codeCheckSpecs,
      hadCleartextAnswers,
    } = sanitizeRulesVr(rawRules);

    if (hadCleartextAnswers) sanitizedCount++;

    console.log(
      `  ✓ ${slug}: ${validationRules.length} rule(s), ${validateAnswerSpecs.length} AI spec(s), ${codeCheckSpecs.length} CodeCheck spec(s)` +
      (hadCleartextAnswers ? ' [answers stripped -> @stored-in-ims]' : ' [no cleartext answers]'),
    );

    if (!args.dryRun && args.pushHana) {
      await pushAnswersToHana(
        baseUrl,
        apiKey,
        slug,
        validationRules,
        validateAnswerSpecs,
        codeCheckSpecs as Array<Record<string, unknown>>,
      );
      pushedCount++;
    }

    if (!args.dryRun && args.writeDir) {
      const targetDir = join(args.writeDir, 'tutorials', slug);
      if (existsSync(targetDir)) {
        const outPath = join(targetDir, 'rules.vr');
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, sanitizedContent, 'utf-8');
        writtenCount++;
      }
    }
  }

  if (!args.dryRun && args.writeDir) {
    // [#1729] Legacy public repos contain `rules.vr` in `.gitignore` from the
    // dual-repo era. Remove that ignore line so sanitized `rules.vr` files are
    // tracked in Git under single-repo authoring.
    const gitignorePath = join(args.writeDir, '.gitignore');
    if (existsSync(gitignorePath)) {
      const rawIgnore = readFileSync(gitignorePath, 'utf-8');
      const cleanedIgnore = rawIgnore
        .split(/\r?\n/)
        .filter((line) => {
          const trimmed = line.trim();
          return trimmed !== 'rules.vr' && trimmed !== '**/rules.vr' && trimmed !== '/tutorials/**/rules.vr';
        })
        .join('\n');
      if (cleanedIgnore !== rawIgnore) {
        writeFileSync(gitignorePath, cleanedIgnore, 'utf-8');
        console.log('[migrate-1729] Removed legacy `rules.vr` entry from .gitignore');
      }
    }
  }

  console.log(
    `\n[migrate-1729] Done: ${foundCount}/${slugs.length} tutorials had rules.vr, ` +
    `${sanitizedCount} had cleartext answers sanitized, ` +
    `${pushedCount} pushed to HANA, ${writtenCount} written to disk.`,
  );
}

const isMain = process.argv[1]?.includes('migrate-single-repo-rules-vr');
if (isMain) {
  main().catch((err) => {
    console.error('[migrate-1729] Error:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
