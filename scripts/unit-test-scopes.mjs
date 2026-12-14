// Single source of truth for Vitest unit-test scope partitioning.
//
// Both `vitest.config.ts` and `scripts/classify-ci-scopes.cjs` (and the
// partition-invariant test in `scripts/__tests__/unit-test-scopes.test.mjs`)
// import from here so:
//   1. `⋃ unit-* === unit` (zero dropped test files)
//   2. `unit-a ∩ unit-b === ∅` for all a ≠ b (zero duplicate runs)
//   3. CI path classification and Vitest project definitions never drift.

export const BASE_UNIT_EXCLUDE = [
  'node_modules',
  'gen',
  'hugo/content/**',
  'hugo/public/**',
  'hugo/static/**',
  'hugo/layouts/**',
  'hugo/data/**',
  'hugo/themes/**',
  'test/hybrid/**',
  'test/hybrid-qa/**',
  'test/smoke/**',
  'test/e2e/**',
  'test/build/**',
];

// `test/**` files that import from `hugo-apps/src/**` or read
// `hugo-apps/node_modules/**`, so they belong to `unit-hugo-apps` and
// `unit-cap` does not need `hugo-apps/node_modules` installed.
export const HUGO_APPS_TEST_INCLUDES = [
  'hugo-apps/src/**/*.{test,spec}.{js,ts}',
  'test/unit/hugo-apps/**/*.test.{js,mjs,ts}',
  'test/unit/app-space-gating.test.js',
  'test/unit/app-space-unavailable-gating.test.js',
  'test/unit/dependency-security-compat.test.mjs',
  'test/unit/homepage-events-region-drift.test.js',
  'test/unit/kg-reason-popover.test.ts',
  'test/unit/related-graph-island.test.ts',
  'test/unit/related-graph-main.test.ts',
  'test/unit/tutorial-codecheck-gate.test.js',
  'test/unit/validation-grading.test.js',
];

// Tests that require either the Hugo binary or compiled CSS
// (`build:icon-subset` + `build:css`) or test Hugo JS/layouts directly.
// Keeping them together means ONLY `unit-hugo` pays the Hugo install + CSS
// compilation cost in CI.
export const HUGO_TEST_INCLUDES = [
  'hugo/assets/js/__tests__/**/*.test.{js,mjs,ts}',
  'test/unit/hugo/**/*.test.{js,mjs,ts}',
  // Hugo-binary-spawning tests:
  'test/unit/hugo-homepage-partials.test.ts',
  'test/unit/option-figure-list-nesting.test.ts',
  'test/unit/option-tabs-aria.test.ts',
  'test/unit/option-tabs-image-render.test.ts',
  'test/unit/option-tabs-render.test.ts',
  'test/unit/option-tail-leak.test.ts',
  'test/unit/render-link-attachment-encode.test.ts',
  // Compiled CSS (`sap-fundamental.css` / `fundamental-styles-icon.css`) tests:
  'test/codeblock-err-styling.test.js',
  'test/codeblock-hl-styling.test.js',
  'test/concept-page-container.test.js',
  'test/hugo-css-fingerprint.test.js',
  'test/hugo-step-badges.test.js',
  'test/icon-subset-guard.test.js',
  'test/parsers/blockquote-alert-css.test.ts',
  'test/parsers/option-codeblock-indent-css.test.ts',
  // Hugo JS / static / data / consent tests (no CAP boot):
  'test/joule-render.test.js',
  'test/unit/consent-blackbar-overlay.test.js',
  'test/unit/consent-trustarc-shim.test.js',
  'test/unit/copy-clean.test.ts',
  'test/unit/glossary.test.ts',
  'test/unit/ktt-lessons-data.test.ts',
  'test/unit/lightbox.test.ts',
  'test/unit/os-toggle.test.ts',
  'test/unit/sync-groups.test.ts',
  'test/unit/view-transitions.test.ts',
];

export const HUGO_PARSER_CSS_TESTS = [
  'test/parsers/blockquote-alert-css.test.ts',
  'test/parsers/option-codeblock-indent-css.test.ts',
];

export const SCRIPTS_TEST_INCLUDES = [
  'scripts/__tests__/**/*.test.{js,mjs,ts}',
  'scripts/**/__tests__/**/*.test.{js,mjs,ts}',
  'test/scripts/**/*.test.{js,mjs,ts}',
  'test/parsers/**/*.test.{js,mjs,ts}',
  'test/unit/scripts/**/*.test.{js,mjs,ts}',
  'test/unit/docs-tooling/**/*.test.{js,mjs,ts}',
  'test/unit/agent-config/**/*.test.{js,mjs,ts}',
  'test/unit/check-*.test.{js,mjs,ts}',
];

export const SKILLS_TEST_INCLUDES = [
  '.claude/skills/**/__tests__/**/*.test.{js,mjs,ts}',
  'test/unit/author-skills-parity.test.js',
];

export const EXPLORE_TEST_INCLUDES = [
  'app/explore/src/**/__tests__/**/*.test.ts',
];

export const CHANNEL_ATLAS_TEST_INCLUDES = [
  'app/channel-atlas/src/**/__tests__/**/*.test.ts',
];

export const ANALYTICS_TEST_INCLUDES = [
  'app/analytics-explorer/src/**/__tests__/**/*.test.ts',
];

// Patterns under `test/**` owned by non-CAP scopes, excluded from `unit-cap`
// so `unit-cap` and every other scope are strictly disjoint.
const NON_CAP_TEST_PATTERNS = [
  ...HUGO_APPS_TEST_INCLUDES,
  ...HUGO_TEST_INCLUDES,
  ...SCRIPTS_TEST_INCLUDES,
  ...SKILLS_TEST_INCLUDES,
].filter((pattern) => pattern.startsWith('test/'));

export const UNIT_SCOPE_DEFINITIONS = {
  cap: {
    project: 'unit-cap',
    include: [
      'test/**/*.test.{js,mjs,ts}',
      'srv/**/__tests__/**/*.test.{js,mjs,ts}',
    ],
    exclude: [...BASE_UNIT_EXCLUDE, ...NON_CAP_TEST_PATTERNS],
  },
  'hugo-apps': {
    project: 'unit-hugo-apps',
    include: [...HUGO_APPS_TEST_INCLUDES],
    exclude: [...BASE_UNIT_EXCLUDE],
  },
  hugo: {
    project: 'unit-hugo',
    include: [...HUGO_TEST_INCLUDES],
    exclude: [...BASE_UNIT_EXCLUDE],
  },
  scripts: {
    project: 'unit-scripts',
    include: [...SCRIPTS_TEST_INCLUDES],
    exclude: [...BASE_UNIT_EXCLUDE, ...HUGO_PARSER_CSS_TESTS],
  },
  analytics: {
    project: 'unit-analytics',
    include: [...ANALYTICS_TEST_INCLUDES],
    exclude: [...BASE_UNIT_EXCLUDE],
  },
  explore: {
    project: 'unit-explore',
    include: [...EXPLORE_TEST_INCLUDES],
    exclude: [...BASE_UNIT_EXCLUDE],
  },
  'channel-atlas': {
    project: 'unit-channel-atlas',
    include: [...CHANNEL_ATLAS_TEST_INCLUDES],
    exclude: [...BASE_UNIT_EXCLUDE],
  },
  skills: {
    project: 'unit-skills',
    include: [...SKILLS_TEST_INCLUDES],
    exclude: [...BASE_UNIT_EXCLUDE],
  },
};

export const UNIT_SCOPE_NAMES = Object.keys(UNIT_SCOPE_DEFINITIONS);

// Full union used by the backwards-compatible `unit` project (`npm test` /
// `vitest run --project unit <file>`). Matches the original `unit` project
// include list exactly.
export const ALL_UNIT_INCLUDE = [
  'test/**/*.test.{js,mjs,ts}',
  'scripts/__tests__/**/*.test.{js,mjs,ts}',
  'scripts/**/__tests__/**/*.test.{js,mjs,ts}',
  'srv/**/__tests__/**/*.test.{js,mjs,ts}',
  'app/analytics-explorer/src/**/__tests__/**/*.test.ts',
  'app/explore/src/**/__tests__/**/*.test.ts',
  'app/channel-atlas/src/**/__tests__/**/*.test.ts',
  'hugo-apps/src/**/*.{test,spec}.{js,ts}',
  '.claude/skills/**/__tests__/**/*.test.{js,mjs,ts}',
  'hugo/assets/js/__tests__/**/*.test.{js,mjs,ts}',
];
