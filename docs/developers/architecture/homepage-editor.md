# Visual Homepage & Content Shelves Editor (WYSIWYG Studio)

> **Issue:** #3474  
> **App route:** `/homepage-editor/` (static assets at `/homepage-editor-ui/*`, XSUAA `$XSAPPNAME.Admin`)  
> **Shareable preview route:** `GET /preview/pages/:token` (anonymous, SHA-256 token lookup, `noindex`, `no-store`)  
> **Build feed:** `GET /build/homepage-layouts` → `hugo/data/homepage_layouts.json`

## Overview

The Visual Homepage & Content Shelves Editor lets SAP Developers portal curators compose, preview, validate, schedule, and publish all **8 top-level gateway pages** without editing Hugo templates or waiting for full CI rebuilds:

- `home` → `/` (`page-index`)
- `verb-learn` → `/learn/` (`page-learn`)
- `verb-build` → `/build/` (`page-build`)
- `verb-integrate` → `/integrate/` (`page-integrate`)
- `verb-model` → `/model/` (`page-model`)
- `verb-operate` → `/operate/` (`page-operate`)
- `verb-ai` → `/ai/` (`page-ai`)
- `verb-connect` → `/connect/` (`page-connect`)

Anonymous public visitors **never load React**. Publishing a workspace renders zero-React SSR HTML via `packages/homepage-layout/ssr-renderer.js`, embeds it into the portal page shell, compresses it with gzip, upserts the BLOB into `ContentCurrent` / `ContentFiles` (`page-index` or `page-<verb>`), busts `cds-caching` tag `page-<name>`, and dispatches a debounced `catalog-only` rebuild so Hugo's baked `hugo/data/homepage_layouts.json` stays aligned.

## Architecture

### 1. Isomorphic Schema & SSR Package (`packages/homepage-layout/`)
- **`palettes.js`**: Allowlisted SAP Blue and Joule Purple/Pink gradients (`sap-horizon-default`, `sap-blue-deep`, `sap-sapphire-blue-pink`, `joule-purple-gradient`, `joule-magenta-aurora`, `sap-slate-subtle`). Rejects freeform hex values and legacy gold/yellow/amber tokens.
- **`schema.js`**: Zod v4 document schema (`HomepageLayoutDocumentSchema`) covering all 14 registered block types (`BLOCK_REGISTRY`), non-destructive `CardOverrideSchema` overlays, and `DynamicShelfRuleSchema` Knowledge Graph rules.
- **`defaults.js`**: Deterministic cold-start default documents for all 8 workspaces, hydrating canonical verb shelves from `HomepageShelves` and migrating `/ai/`'s Joule Studio guidance into a structured `editorial-callout` (zero raw HTML).
- **`validator.js`**: Shared client + server guardrails separating blocking publish `error`s (`HERO_THEME_DISALLOWED`, `MISSING_ALT_TEXT`, `UNSAFE_URL_SCHEME`, `BROKEN_INTERNAL_LINK`, `EMPTY_MANUAL_SHELF`, `EMPTY_DYNAMIC_SHELF`, `VERB_CANONICAL_EMPTY`, `CHAR_OVERFLOW_HARD`, `INVALID_SCHEDULE_WINDOW`) from advisory `warning`s (`CHAR_TRUNCATION_SOFT`, `UNDERFILLED_GRID`, `SLOW_EXTERNAL_LINK`).
- **`ssr-renderer.js`**: Zero-React, XSS-safe HTML renderer preserving every portal CSS class and progressive Vue island mount (`data-app`, `data-island`, `data-personalize`, `data-hp-theme`).
- Bundled for CF deploy via `scripts/bundle-shared.cjs` into `srv/lib/_shared/homepage-layout.bundle.mjs` and loaded in `srv/` through the workspace-first dynamic shim `srv/lib/homepage-layout/_pkg.js`.

### 2. Persistence & HANA HDI Invariants (`db/homepage-layout.cds`)
- Three entities (`HomepageLayoutWorkspaces`, `HomepageLayoutRevisions`, `HomepagePreviewLinks`) are marked `@cds.autoexpose: false` with **no** `@odata.draft.enabled` to preserve the `46/46` native `DraftAdministrativeData` cascade constraint invariant (`test/draft-cascade-build.test.js`).
- All three are annotated with `@cds.persistence.journal` in `db/persistence.cds` so HDI deploys them as `.hdbmigrationtable` artifacts under `db/src/.hdiconfig`.
- List queries (`listHomepageWorkspaces`, `listHomepageRevisions`) never select `LargeString` JSON columns (`draftLayoutJson`, `layoutJson`).
- Cold-start seeding (`srv/lib/homepage-layout/seed-homepage-layout.js`) runs on `cds.on('served')` and inserts missing `pageSlug` rows only — never overwriting saved drafts or published revisions.

### 3. Two-Tier Publish RBAC & Privilege-Escalation Guard
- **`Admin` (`$XSAPPNAME.Admin`)**: Full access to `/homepage-editor/`, editing drafts, running KG dynamic shelf previews, running guardrails, saving working drafts (`saveHomepageDraft` with optimistic concurrency `expectedDraftRevision` → `409 Conflict`), inspecting revision history, and minting/revoking shareable stakeholder preview links.
- **`SuperAdmin` (`$XSAPPNAME.SuperAdmin`)**: Required by default (`HomepageConfig.editorAllowAdminPublish = false`) for live production mutations (`publishHomepageLayout`, `scheduleHomepageLayout`, `cancelHomepageSchedule`, `rollbackHomepageLayout`).
- **Zero-Redeploy Promotion Toggle**: A `SuperAdmin` can toggle `editorAllowAdminPublish` via `setEditorPublishPolicy(allowAdminPublish)` or `/admin-ui/#homepageConfig` to immediately unlock direct publishing for all `Admin` users.
- **Privilege-Escalation Guard**: `srv/admin-service.js` enforces `guardHomepageConfigAdminPublish` on `before(['UPDATE', 'PATCH'], 'HomepageConfig')` (and `.drafts` if present) as well as inside `setEditorPublishPolicy`, rejecting non-SuperAdmin attempts to flip `editorAllowAdminPublish` with `403 Forbidden`.

### 4. Draft Isolation & Canonical `HomepageShelves` Sync
On `verb-*` workspaces, edits to the 4 canonical shelves (`START_HERE`, `REFERENCE`, `TOOLS`, `KEEP_CURRENT`) remain isolated inside `HomepageLayoutWorkspaces.draftLayoutJson` while drafting or previewing. On **Publish**, **Scheduled Publish**, or **Rollback**, `syncCanonicalVerbShelves` writes canonical shelf changes transactionally through `handleCurateHomepageShelves` (`srv/lib/admin-curation-tools.js`) so Homepage Row 2 (`verb-spine`), Row 7 (`directory-footer`), `homepage-personalizer`, and `scripts/check-verb-shelves.cjs` stay consistent.

### 5. Scheduled Launch / Auto-Unpublish Cron & Stakeholder Previews
- **`srv/jobs/homepage-layout-schedule-job.js`** runs every minute (`17 * * * * *`) in `srv/jobs/scheduler.js` via CAP 10 `CronService`. It promotes due `status = 'SCHEDULED'` workspaces (`scheduledPublishAt <= now`) and automatically reverts expired campaign windows (`scheduledUnpublishAt <= now`) back to `revertToRevisionNumber` via a forward `AUTO_UNPUBLISH` revision.
- **`GET /preview/pages/:token`** (`srv/routes/homepage-preview.js`) hashes the URL token with SHA-256 against `HomepagePreviewLinks.tokenHash`, enforces a 30 req/min/IP rate limit, returns `404` for unknown tokens and `410` for expired/revoked links, sets `Cache-Control: private, no-store` and `X-Robots-Tag: noindex, nofollow`, and renders a top SAP Horizon Preview Banner with viewport and Light/Dark toggles.

### 6. Frontend Three-Pane Workbench (`app/homepage-editor/`)
- Built with React 19, TypeScript, Vite 6 (`base: '/homepage-editor-ui/'`), `@ui5/webcomponents-react`, `@dnd-kit`, and Zustand (100-step Undo/Redo with 500ms keystroke coalescing).
- Renders the Center Canvas inside a same-origin `<iframe src="/homepage-editor-ui/canvas-frame.html">` via `ReactDOM.createPortal` so resizing between `1440px`, `768px`, and `375px` natively activates every CSS `@media` query in `homepage.css` without chrome cross-contamination.
- All mutating CAP requests flow through `csrfFetch` re-exported from `hugo/assets/js/csrf-fetch.ts`.
