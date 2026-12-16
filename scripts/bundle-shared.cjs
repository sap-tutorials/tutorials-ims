#!/usr/bin/env node
// Bundles workspace packages into self-contained ESM artifacts for CF deploy.
// Mirrors prebuild:parsers-bundle. @sap/* and other CF-provided packages are
// marked external and must be available in the CF runtime environment.
// Output is ESM (.mjs) with a createRequire banner for any CJS interop.
// NOTE: the banner uses the alias `__cjsBundleRequire` instead of the bare
// `createRequire` name to avoid a SyntaxError collision with esbuild's own
// automatic `import { createRequire } from "node:module"` injection (which
// esbuild emits when a bundled CJS dep needs it and uses the bare name
// `createRequire`/`createRequire2` internally). Using a distinct alias keeps
// the two top-level import bindings separate.
//
// .cjs handling (packages/content and packages/channels):
// CJS files are loaded at runtime via createRequire(import.meta.url) + require('./x.cjs').
// esbuild's ESM bundler cannot inline these as they are CJS singletons.
// They are marked external and copied alongside the bundle to 'srv/lib/_shared/'.

const esbuild = require('esbuild');
const path = require('node:path');
const fs = require('node:fs');
const { copyIslandManifestBeside } = require('./lib/copy-island-manifest.cjs');

const outDir = 'srv/lib/_shared';
fs.mkdirSync(outDir, { recursive: true });

// srv-mcp gets its own _shared/ with core + mcp bundles only
// (no content/kg/channels needed for the 7 MCP read/write tools).
const outDirMcp = 'srv-mcp/lib/_shared';
fs.mkdirSync(outDirMcp, { recursive: true });

// Resolve workspace packages directly from this checkout's packages/* directory
// (not require.resolve('@tutorials/*'), which follows parent-repo node_modules
// symlinks when executed inside a git worktree — see #2990).
const packagesDir = path.resolve(__dirname, '..', 'packages');
const resolveWorkspacePkg = (pkgName, subpath = 'index.js') =>
  path.join(packagesDir, pkgName, subpath);
const workspaceAliases = {
  '@tutorials/core': path.join(packagesDir, 'core'),
  '@tutorials/content': path.join(packagesDir, 'content'),
  '@tutorials/mcp': path.join(packagesDir, 'mcp'),
  '@tutorials/kg': path.join(packagesDir, 'kg'),
  '@tutorials/ontology': path.join(packagesDir, 'ontology'),
  '@tutorials/channels': path.join(packagesDir, 'channels'),
  '@tutorials/homepage-layout': path.join(packagesDir, 'homepage-layout'),
};

// Shared minting engine: backend facade and standalone approuter both require
// a local CJS file. The ESM core/content bundles also inline the same engine.
// Its global Symbol keeps rotation/refresh state shared across those copies.
const githubTokenEngine = resolveWorkspacePkg('core', 'github-app-token.cjs');
for (const dir of [outDir, 'srv-qa/lib/_shared', 'approuter/lib']) {
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(githubTokenEngine, path.join(dir, 'github-app-token.cjs'));
}

// 7 .cjs files from packages/content that must be copied beside the bundle.
const CONTENT_CJS = [
  'media-policy.cjs',
  'attachment-ingest.cjs',
  'attachment-mime.cjs',
  'attachment-store.cjs',
  'image-ingest.cjs',
  'image-store.cjs',
  'img-cdn-fetch.cjs',
  'img-cdn-retry.cjs',
];

// 4 .cjs files from packages/channels that must be copied beside the bundle.
const CHANNELS_CJS = [
  'normalize.cjs',
  'promote-to-shelves.cjs',
  'seed-channel-topic-map.cjs',
  'seed-collections.cjs',
];

const targets = [
  {
    entry: path.resolve(__dirname, 'parsers', 'directives.ts'),
    out: path.join(outDir, 'parsers.bundle.mjs'),
  },
  {
    entry: resolveWorkspacePkg('core'),
    out: path.join(outDir, 'core.bundle.mjs'),
  },
  {
    entry: resolveWorkspacePkg('content'),
    out: path.join(outDir, 'content.bundle.mjs'),
    // Mark the 7 .cjs files as external so esbuild doesn't try to inline them.
    // They will be copied beside the bundle below.
    extraExternal: CONTENT_CJS.map(f => `./${f}`),
  },
  {
    entry: resolveWorkspacePkg('mcp'),
    out: path.join(outDir, 'mcp.bundle.mjs'),
  },
  {
    entry: resolveWorkspacePkg('kg'),
    out: path.join(outDir, 'kg.bundle.mjs'),
  },
  {
    entry: resolveWorkspacePkg('ontology'),
    out: path.join(outDir, 'ontology.bundle.mjs'),
  },
  {
    entry: resolveWorkspacePkg('channels'),
    out: path.join(outDir, 'channels.bundle.mjs'),
    // Mark the 4 channels .cjs files as external (CJS singletons, ship alongside).
    extraExternal: CHANNELS_CJS.map(f => `./${f}`),
  },
  {
    entry: resolveWorkspacePkg('homepage-layout'),
    out: path.join(outDir, 'homepage-layout.bundle.mjs'),
  },
];

for (const t of targets) {
  esbuild.buildSync({
    entryPoints: [t.entry],
    outfile: t.out,
    bundle: true,
    platform: 'node',
    format: 'esm',
    alias: workspaceAliases,
    external: [
      '@sap/*',
      '@cap-js/*',
      '@sap-ai-sdk/*',
      'node:*',
      'hdb',
      '@sap/hana-client',
      'cheerio',
      ...(t.extraExternal || []),
    ],
    banner: {
      js: "import { createRequire as __cjsBundleRequire } from 'module'; const require = __cjsBundleRequire(import.meta.url);",
    },
  });
  console.log('bundled', t.out);
}

// Copy the external .cjs files from packages/content beside the content bundle
// so the createRequire('./x.cjs') calls in image-source-handler /
// attachment-source-handler resolve at CF runtime.
const contentPkgDir = path.join(packagesDir, 'content');
for (const cjsFile of CONTENT_CJS) {
  const src = path.join(contentPkgDir, cjsFile);
  const dst = path.join(outDir, cjsFile);
  fs.copyFileSync(src, dst);
  console.log('copied', dst);
}

// Copy the 4 .cjs files from packages/channels beside the channels bundle.
const channelsPkgDir = path.join(packagesDir, 'channels');
for (const cjsFile of CHANNELS_CJS) {
  const src = path.join(channelsPkgDir, cjsFile);
  const dst = path.join(outDir, cjsFile);
  fs.copyFileSync(src, dst);
  console.log('copied', dst);
}

// #3075 — freshness-detector.js loads the CLI-deprecation ruleset at module
// eval time. The source lives under scripts/lint-rules/data/ (shared with the
// deprecated-cli lint rule), which `cds build --production` does NOT package
// into gen/srv (only srv/ is copied). Shipping it beside the srv bundle keeps
// the deployed require('./_shared/cli-deprecations.json') resolvable at CF
// runtime. Only srv/ needs it (srv-qa/srv-mcp closures don't touch freshness).
const CLI_DEPRECATIONS_SRC = path.resolve(
  __dirname, 'lint-rules', 'data', 'cli-deprecations.json');
fs.copyFileSync(CLI_DEPRECATIONS_SRC, path.join(outDir, 'cli-deprecations.json'));
console.log('copied', path.join(outDir, 'cli-deprecations.json'));

// srv-qa/lib/_shared/ — core + content only (srv-qa closure = content-store + secret-resolver).
const outDirQa = 'srv-qa/lib/_shared';
fs.mkdirSync(outDirQa, { recursive: true });

const qaTargets = [
  {
    entry: resolveWorkspacePkg('core'),
    out: path.join(outDirQa, 'core.bundle.mjs'),
  },
  {
    entry: resolveWorkspacePkg('content'),
    out: path.join(outDirQa, 'content.bundle.mjs'),
    extraExternal: CONTENT_CJS.map(f => `./${f}`),
  },
];

for (const t of qaTargets) {
  esbuild.buildSync({
    entryPoints: [t.entry],
    outfile: t.out,
    bundle: true,
    platform: 'node',
    format: 'esm',
    alias: workspaceAliases,
    external: [
      '@sap/*',
      '@cap-js/*',
      '@sap-ai-sdk/*',
      'node:*',
      'hdb',
      '@sap/hana-client',
      'cheerio',
      ...(t.extraExternal || []),
    ],
    banner: {
      js: "import { createRequire as __cjsBundleRequire } from 'module'; const require = __cjsBundleRequire(import.meta.url);",
    },
  });
  console.log('bundled', t.out);
}

// Copy the 7 .cjs files from packages/content beside the srv-qa content bundle.
for (const cjsFile of CONTENT_CJS) {
  const src = path.join(contentPkgDir, cjsFile);
  const dst = path.join(outDirQa, cjsFile);
  fs.copyFileSync(src, dst);
  console.log('copied', dst);
}

// #2733 — the content bundle's catalog/concept/puzzle/topic SSR renderers call
// islandSrc(), which reads `island-manifest.json` relative to the bundle's own
// dir. Seed it beside EACH content bundle (srv/lib/_shared, srv-qa/lib/_shared)
// AND into packages/content/ so local `cds watch` + unit tests resolve the same
// hashed paths. Source = srv/lib/island-manifest.json, written by
// scripts/build-island-manifest.cjs (build:all). Fail-open when absent (the CI
// deploy.yml path builds islands out of band — nothing to copy there); fail
// LOUD when present-but-empty. srv-mcp has no content bundle, so it is excluded.
const ISLAND_MANIFEST_SRC = path.resolve(__dirname, '..', 'srv', 'lib', 'island-manifest.json');
copyIslandManifestBeside([outDir, outDirQa, contentPkgDir], ISLAND_MANIFEST_SRC);

// srv-mcp/lib/_shared/ — core + mcp only (7 MCP tools don't need content/kg/channels).
const mcpTargets = [
  {
    entry: resolveWorkspacePkg('core'),
    out: path.join(outDirMcp, 'core.bundle.mjs'),
  },
  {
    entry: resolveWorkspacePkg('mcp'),
    out: path.join(outDirMcp, 'mcp.bundle.mjs'),
  },
];

for (const t of mcpTargets) {
  esbuild.buildSync({
    entryPoints: [t.entry],
    outfile: t.out,
    bundle: true,
    platform: 'node',
    format: 'esm',
    alias: workspaceAliases,
    external: [
      '@sap/*',
      '@cap-js/*',
      '@sap-ai-sdk/*',
      'node:*',
      'hdb',
      '@sap/hana-client',
      'cheerio',
    ],
    banner: {
      js: "import { createRequire as __cjsBundleRequire } from 'module'; const require = __cjsBundleRequire(import.meta.url);",
    },
  });
  console.log('bundled', t.out);
}

// srv-sage/lib/_shared/ — core only (5 author ops: MyOwnedTutorials, Tags,
// isSlugAvailable, reviewTutorial, snoozeTutorial; no AI/MCP/channels needed).
// NOTE: parsers.bundle.mjs (for /preview/render) is built by the separate
// `prebuild:parsers-bundle` npm script (from scripts/parsers/index.ts →
// srv-sage/lib/parsers.bundle.mjs) — NOT here. It uses `index.ts` as the entry
// point, not `directives.ts`, so it exports composeTutorial/renderHugoFrontmatter/
// normalizeVideo. Added Task 5 (preview renderer port).
const outDirSage = 'srv-sage/lib/_shared';
fs.mkdirSync(outDirSage, { recursive: true });

const sageTargets = [
  {
    entry: resolveWorkspacePkg('core'),
    out: path.join(outDirSage, 'core.bundle.mjs'),
  },
];

for (const t of sageTargets) {
  esbuild.buildSync({
    entryPoints: [t.entry],
    outfile: t.out,
    bundle: true,
    platform: 'node',
    format: 'esm',
    alias: workspaceAliases,
    external: [
      '@sap/*',
      '@cap-js/*',
      '@sap-ai-sdk/*',
      'node:*',
      'hdb',
      '@sap/hana-client',
      'cheerio',
    ],
    banner: {
      js: "import { createRequire as __cjsBundleRequire } from 'module'; const require = __cjsBundleRequire(import.meta.url);",
    },
  });
  console.log('bundled', t.out);
}

// #3448 — copy attachment-store.cjs beside srv-sage's bundle so
// GET /api/sage/releases/:version/download can stream .vsix assets from Object Store.
fs.copyFileSync(
  path.join(contentPkgDir, 'attachment-store.cjs'),
  path.join(outDirSage, 'attachment-store.cjs'),
);
console.log('copied', path.join(outDirSage, 'attachment-store.cjs'));
