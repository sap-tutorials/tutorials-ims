#!/usr/bin/env node
/**
 * scripts/check-rust-publisher-parity.mjs
 *
 * Cross-repo parity guardrail between `sap-tutorials/tutorials-ims`
 * (TypeScript directives + Hugo shortcodes/blockquote alerts) and
 * `sap-tutorials/tutorials-rs` (`tutorials-parser` + `tutorials-renderer`,
 * invoked via the released `tutorials-batch-cli` static binary).
 *
 * Usage:
 *   node scripts/check-rust-publisher-parity.mjs --batch-cli /path/to/tutorials-batch-cli
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const out = { batchCli: process.env.TUTORIALS_BATCH_CLI_BIN || '' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--batch-cli') {
      out.batchCli = argv[++i] || '';
    } else if (argv[i].startsWith('--batch-cli=')) {
      out.batchCli = argv[i].slice('--batch-cli='.length);
    }
  }
  return out;
}

/**
 * Extract the canonical EXPECTED_DIRECTIVE_NAMES array from
 * scripts/parsers/guard-unexpanded-directives.ts so adding a new directive in
 * tutorials-ims forces updating both this parity fixture and tutorials-rs.
 */
function readExpectedDirectiveNames() {
  const guardPath = path.join(REPO_ROOT, 'scripts', 'parsers', 'guard-unexpanded-directives.ts');
  const src = fs.readFileSync(guardPath, 'utf8');
  const m = src.match(/EXPECTED_DIRECTIVE_NAMES[^=]*=\s*\[([\s\S]*?)\]/);
  if (!m) {
    throw new Error(`Could not locate EXPECTED_DIRECTIVE_NAMES in ${guardPath}`);
  }
  return [...m[1].matchAll(/'([a-z][a-z0-9-]*)'/g)].map((x) => x[1]);
}

// Directives exercised in the golden fixture below.
// `include` requires a _snippets/ directory in fetch-tutorials; `qa-only` is stripped on prod.
const EXEMPT_FROM_SINGLE_FILE_FIXTURE = new Set(['include']);

const GOLDEN_FIXTURE_MARKDOWN = `---
parser: v2
auto_validation: false
primary_tag: tutorial>tutorial
tags:
  - tutorial>beginner
  - tutorial>tutorial
time: 15
author_name: Parity Guard
author_profile: https://github.com/sap-tutorials
---

# Rust Publisher Directive & Alert Parity Fixture
<!-- description --> Golden fixture exercising every v2 directive, playground runtime/mode, and GFM alert.

## You will learn
- That tutorials-ims and tutorials-rs stay in sync

## Prerequisites
- ::requires[authoring-starter-template]{optional}

---

### Inline, leaf, and container directives {time=5m}

Click :ui[Save]{type=button}, open :menu[File > Save], press :kbd[Mod+S] or :kbd[Up], click :icon[add]{label="Add"}, check :spoiler[hidden], and :ask[What is CAP?].
See :tutorial[authoring-starter-template], :mission[tutorial-authoring], :group[modern-authoring-features], :note[2471802], :help[cap/docs/about-cap], :api[cds.ql.SELECT]{lib=cap-node}, :since[CAP 10], and :image[icon]{src=icon.png width=16}.

::diagram[arch.svg]{alt="Architecture diagram" caption="System overview"}

::cast[demo.cast]{rows=24 cols=80 speed=1.2}

::compare{before=old.png after=new.png labels="Before|After"}

:::figure[Sample Figure]{width=80% align=center}
![Screen](01-screen.png)
:::

:::walkthrough
\`\`\`cds
namespace my.bookshop;
entity Books { key ID : Integer; }
\`\`\`
1. {1} Declare namespace
2. {2} Define Books
:::

:::details[Expanded Details]{open}
Detail body.
:::

:::troubleshoot[Fix port conflict]
Use another port.
:::

:::hint[First nudge]
Check package.json.
:::

:::solution[Full answer]
Add the dependency.
:::

:::result
Command succeeded.
:::

:::qa-only[Reviewer check]
Stripped on prod.
:::

### All GFM blockquote alerts {time=5m}

> [!NOTE]
> Note text.

> [!TIP]
> Tip text.

> [!IMPORTANT]
> Important text.

> [!WARNING]
> Warning text.

> [!CAUTION]
> Caution text.

> [!RESULT]
> Expected output text.

> [!DETAILS] Collapsible detail
> Detail body.

> [!TROUBLESHOOT] Common error
> Error fix.

> [!HINT]
> Progressive hint.

> [!SOLUTION+]
> Open solution.

### All ABAP and SAP Business AI Platform playground runtimes and modes {time=5m}

\`\`\`\`markdown
:::playground{title="Literal Example Inside 4-Backtick Fence"}
\`\`\`abap
out->write( \`literal\` ).
\`\`\`
:::
\`\`\`\`

:::playground{title="ABAP Cloud Live" entity="/DMO/FLIGHT" unit=true}
\`\`\`abap [zcl_demo.abap]
out->write( \`Hello ABAP\` ).
\`\`\`
:::

:::playground{runtime="cap" title="CAP OData V4" request="GET /odata/v4/catalog/Books" persona="viewer"}
\`\`\`cds [db/schema.cds]
entity Books { key ID : Integer; title : String; }
\`\`\`
:::

:::playground{runtime="cap" mode="repl" title="CAP REPL"}
\`\`\`cds [db/schema.cds]
entity Books { key ID : Integer; }
\`\`\`
:::

:::playground{title="Python Jupyter Notebook"}
\`\`\`python [analysis.py]
# %% [markdown]
# ## Heading
# %%
print(1 + 1)
# %%
print(2 + 2)
\`\`\`
:::

:::playground{runtime="platform" mode="terminal" title="BAIP CLI Terminal" command="cf apps" persona="admin"}
\`\`\`sh [commands.sh]
cf apps
\`\`\`
:::

:::playground{runtime="mesh" title="Virtual Mesh" request="GET /api/catalog/Books" persona="admin"}
\`\`\`json [xs-app.json]
{"routes":[]}
\`\`\`
\`\`\`cds [srv/service.cds]
service CatalogService { entity Books { key ID : Integer; } }
\`\`\`
:::
`;

const COVERED_DIRECTIVES = new Set([
  'api', 'ask', 'cast', 'compare', 'details', 'diagram', 'figure', 'group',
  'help', 'hint', 'icon', 'image', 'kbd', 'menu', 'mission', 'note',
  'playground', 'qa-only', 'requires', 'result', 'since', 'solution',
  'spoiler', 'troubleshoot', 'tutorial', 'ui', 'walkthrough',
]);

function scrubCodeAndScripts(html) {
  return html.replace(/<\s*(script|style|pre|code)\b[^>]*>[\s\S]*?<\s*\/\s*(?:script|style|pre|code)\s*>/gi, ' ');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const expectedNames = readExpectedDirectiveNames();

  const missingFromFixture = expectedNames.filter(
    (name) => !EXEMPT_FROM_SINGLE_FILE_FIXTURE.has(name) && !COVERED_DIRECTIVES.has(name),
  );
  if (missingFromFixture.length > 0) {
    console.error(
      `[rust-parity] FAIL: New directive(s) in EXPECTED_DIRECTIVE_NAMES are not covered by scripts/check-rust-publisher-parity.mjs: ${missingFromFixture.join(', ')}`,
    );
    console.error(
      '  -> Port the directive to sap-tutorials/tutorials-rs (tutorials-parser + tutorials-renderer), release tutorials-rs, and add it to the golden parity fixture.',
    );
    process.exit(1);
  }

  if (!args.batchCli || !fs.existsSync(args.batchCli)) {
    console.error(
      `[rust-parity] FAIL: --batch-cli binary not found (got "${args.batchCli}"). Download tutorials-batch-cli-linux-x64-musl from sap-tutorials/tutorials-rs Releases.`,
    );
    process.exit(1);
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rust-publisher-parity-'));
  try {
    const inDir = path.join(tmpRoot, 'in', 'parity-fixture');
    const outDir = path.join(tmpRoot, 'out');
    fs.mkdirSync(inDir, { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(inDir, 'parity-fixture.md'), GOLDEN_FIXTURE_MARKDOWN, 'utf8');

    execFileSync(
      args.batchCli,
      [
        'parse',
        '--input-dir',
        path.join(tmpRoot, 'in'),
        '--out-dir',
        outDir,
        '--channel',
        'prod',
        '--repo',
        'sap-tutorials/meta-tutorials',
        '--render-html',
        '--strict',
      ],
      { stdio: 'inherit' },
    );

    const parsedPath = path.join(outDir, 'parity-fixture.parsed.json');
    if (!fs.existsSync(parsedPath)) {
      throw new Error(`tutorials-batch-cli did not emit ${parsedPath}`);
    }
    const parsed = JSON.parse(fs.readFileSync(parsedPath, 'utf8'));
    const html = parsed.renderedHtml || parsed.bodyHtml || parsed.html || '';
    if (!html) {
      throw new Error(
        `No rendered HTML field found in ${parsedPath} (keys: ${Object.keys(parsed).join(', ')})`,
      );
    }

    const errors = [];
    const scrubbed = scrubCodeAndScripts(html);

    // 1. No unexpanded block directives, shortcodes, or raw GFM alerts outside code/script
    const rawDirMatches = [...scrubbed.matchAll(/<p>\s*(:::[a-z][a-z0-9-]*\b|::[a-z][a-z0-9-]*[\[\{])/gi)];
    if (rawDirMatches.length > 0) {
      errors.push(`Unexpanded directives in Rust HTML: ${rawDirMatches.map((m) => m[1]).join(', ')}`);
    }
    const rawShortcodeMatches = [...scrubbed.matchAll(/\{\{[%<]\s*\/?[a-z][a-z0-9-]*\b/g)];
    if (rawShortcodeMatches.length > 0) {
      errors.push(`Unexpanded shortcodes in Rust HTML: ${rawShortcodeMatches.map((m) => m[0]).join(', ')}`);
    }
    const rawAlertMatches = [
      ...scrubbed.matchAll(
        /<blockquote>\s*<p>\s*(\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION|RESULT|DETAILS\+?|TROUBLESHOOT\+?|HINT\+?|SOLUTION\+?)\])/gi,
      ),
    ];
    if (rawAlertMatches.length > 0) {
      errors.push(`Unrendered GFM alerts in Rust HTML: ${rawAlertMatches.map((m) => m[1]).join(', ')}`);
    }

    // 2. Required DOM contracts for ABAP + BAIP playgrounds, alerts, and key directives
    const requiredSnippets = [
      'data-abap-playground',
      'data-entity="/DMO/FLIGHT"',
      'data-unit="true"',
      'data-platform-playground',
      'data-runtime="cap"',
      'data-mode="repl"',
      'data-runtime="python"',
      'data-mode="notebook"',
      'data-runtime="platform"',
      'data-mode="terminal"',
      'data-command="cf apps"',
      'data-runtime="mesh"',
      'data-request="GET /api/catalog/Books"',
      'alert-result',
      'alert-troubleshoot',
      'alert-hint',
      'alert-solution',
      'tut-walkthrough',
      'tut-figure',
      'tut-ui',
      'tut-menu',
      'tut-kbd',
    ];
    for (const needle of requiredSnippets) {
      if (!html.includes(needle)) {
        errors.push(`Missing expected rendered contract in Rust HTML: ${needle}`);
      }
    }

    const platformCount = (html.match(/data-platform-playground/g) || []).length;
    if (platformCount !== 5) {
      errors.push(`Expected 5 data-platform-playground mounts, got ${platformCount}`);
    }

    if (errors.length > 0) {
      console.error('[rust-parity] FAIL: tutorials-ims <-> tutorials-rs parity drift detected:');
      for (const e of errors) console.error(`  - ${e}`);
      console.error(
        '  -> Update sap-tutorials/tutorials-rs (tutorials-parser + tutorials-renderer), cut a new tutorials-rs release, and redeploy tutorials-publisher-rs.',
      );
      process.exit(1);
    }

    console.log(
      `[rust-parity] OK — verified ${expectedNames.length} directives, 6 playgrounds (abap + 5 BAIP runtimes/modes), and all GFM alerts against tutorials-batch-cli.`,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main();
