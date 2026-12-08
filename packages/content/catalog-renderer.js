// packages/content/catalog-renderer.js
//
// Pure body-markup renderer for /tutorials/group-* and /tutorials/mission-*.
// No DB access, no HTTP — takes a context (from catalog-data.js) and returns
// a body HTML string that the chrome-shell composer splices into the full page.
//
// Output structure mirrors hugo/layouts/groups/single.html and
// missions/single.html so the existing /css/* sheets style the result without
// any new CSS. Inline behaviors (group-card-header onclick, first-card
// auto-expand) are reproduced verbatim — they are tiny, scoped, and removing
// them would require parallel CSS work outside this change's scope.

import { renderMarkdown } from '@tutorials/core/markdown.js';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const _dir = dirname(fileURLToPath(import.meta.url));
// Lazy-loaded island manifest: maps entry name → content-hashed public path.
// Seeded beside this module (and the shipped content.bundle.mjs) by
// scripts/lib/copy-island-manifest.cjs, from srv/lib/island-manifest.json
// (which scripts/build-island-manifest.cjs writes during build:all). These
// pages are SSR'd live in the deployed srv process, so the manifest MUST sit
// next to the bundle — see issue #2733. Fail-open: returns the bare /js/<name>.js
// path if the file is absent (e.g. local `cds watch` without running build:apps
// first), which 404s against the hashed-only approuter — so a real deploy must
// ensure the seed landed (guarded by scripts/deploy-mta.cjs Step 2.5).
let _islandManifest;
function islandSrc(name) {
  if (!_islandManifest) {
    try {
      _islandManifest = JSON.parse(readFileSync(join(_dir, 'island-manifest.json'), 'utf8'));
    } catch {
      _islandManifest = {};
    }
  }
  return _islandManifest[name] ?? `/js/${name}.js`;
}

const escapeHtml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

// #1808: standalone groups/missions have no source description, so their
// composed catalog pages shipped an empty <meta description>. Synthesize one
// from the tutorial count, mirroring the concept-page phrasing in
// srv/lib/publish-concepts.js. Pure — unit-tested via renderCatalogPage.
export function synthCatalogDescription(kind, title, count) {
  const n = Number(count) || 0;
  const tut = `${n} hands-on tutorial${n === 1 ? '' : 's'}`;
  if (kind === 'mission') {
    return `Complete the ${title} mission on SAP Developer Center: ${tut} across guided learning paths.`;
  }
  return `Follow the ${title} tutorial group on SAP Developer Center: ${tut}.`;
}

// Group/Mission descriptions are admin-authored Markdown (issue #121).
// Authors edit them via the admin MarkdownEditor (app/admin/{missions,groups}/
// webapp/ext/MarkdownEditor.js), so we render with the same flavor here —
// see renderMarkdown in ./markdown.js for the (shared) safety policy.

const NEW_WINDOW_DAYS = 31;

function isNewTutorial(createdAt, now = new Date()) {
  if (!createdAt) return false;
  const t = new Date(createdAt);
  if (Number.isNaN(t.getTime())) return false;
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - NEW_WINDOW_DAYS);
  return t > cutoff;
}

function titleCase(s) {
  return String(s ?? '').replace(/\b\w/g, c => c.toUpperCase());
}

// Build the goal-completion island mount + entry script for a detail page.
// The goal's (de-duplicated, order-preserving) tutorial slugs are stamped onto
// the mount node as an HTML-escaped JSON array; the island reads them, fetches
// per-user progress client-side, and renders a bar / "X of Y complete" /
// Completed badge. Server render stays per-slug cacheable — no per-user data.
function goalCompletionIsland(tutorialSlugs) {
  const seen = new Set();
  const slugs = [];
  for (const s of tutorialSlugs) {
    const slug = String(s ?? '');
    if (slug && !seen.has(slug)) { seen.add(slug); slugs.push(slug); }
  }
  const attr = escapeHtml(JSON.stringify(slugs));
  return `<div data-vue-island="goal-completion" data-tutorial-slugs="${attr}"></div>
<script type="module" src="${islandSrc('goal-completion')}"></script>`;
}

export function renderGroupBody(ctx, opts = {}) {
  const { group, tutorials, tutorialCount, totalTime, level } = ctx;
  const now = opts.now ?? new Date();

  const cards = tutorials.map((t, i) => {
    const isNew = isNewTutorial(t.createdAt, now);
    const newClass = isNew ? ' timeline-card--new' : '';
    const newBadge = isNew
      ? `<span class="timeline-card__new-badge" aria-label="New tutorial">NEW</span>`
      : '';
    const desc = t.description
      ? `<p class="timeline-card-desc">${escapeHtml(t.description)}</p>`
      : '';
    const tagChip = t.primaryTag
      ? `<span class="timeline-card-tag">${escapeHtml(t.primaryTag)}</span>`
      : '';
    const isLast = i === tutorials.length - 1;
    const connectorLine = isLast ? '' : '<div class="timeline-line"></div>';

    return `
      <div class="timeline-item">
        <div class="timeline-connector">
          <span class="timeline-circle" data-slug="${escapeHtml(t.slug)}">${i + 1}</span>
          ${connectorLine}
        </div>
        <div class="timeline-card${newClass}">
          ${newBadge}
          <div class="timeline-card-header">
            <h3><a href="/tutorials/${escapeHtml(t.slug)}?from=${escapeHtml(group.slug)}">${escapeHtml(t.title)}</a></h3>
            <div class="timeline-card-meta">
              <span>${escapeHtml(titleCase(t.level))}</span>
              <span class="meta-sep">&middot;</span>
              <span>${t.time | 0} min.</span>
              <span class="meta-sep">&middot;</span>
              <span>${t.stepCount | 0} steps</span>
            </div>
          </div>
          ${desc}
          <div class="timeline-card-footer">
            ${tagChip}
            <a href="/tutorials/${escapeHtml(t.slug)}?from=${escapeHtml(group.slug)}" class="start-btn">Start Tutorial &rarr;</a>
          </div>
        </div>
      </div>`;
  }).join('\n');

  return `<div class="group-wrapper">
  <section class="group-hero">
    <div class="hero-inner">
      <span class="type-badge type-badge--group">GROUP</span>
      <h1>${escapeHtml(group.title)}</h1>
      ${group.description ? `<div class="group-description">${renderMarkdown(group.description)}</div>` : ''}
      <div class="group-meta">
        <span class="meta-item">${escapeHtml(titleCase(level))}</span>
        <span class="meta-sep">&middot;</span>
        <span class="meta-item">${totalTime | 0} min.</span>
        <span class="meta-sep">&middot;</span>
        <span class="meta-item">${tutorialCount | 0} Tutorials</span>
      </div>
      <div class="group-completion" data-group-slugs="${escapeHtml(JSON.stringify(tutorials.map(t => t.slug)))}"></div>
    </div>
  </section>
  <div class="group-body">
    <h2>Tutorials</h2>
    <div class="tutorial-timeline">
${cards}
    </div>
  </div>
</div>
<script type="module" src="${islandSrc('nav-dropdown')}"></script>
${goalCompletionIsland(tutorials.map(t => t.slug))}
<div data-vue-island="learning-path" data-goal-type="group"></div>
<script type="module" src="${islandSrc('learning-path')}"></script>`;
}

export function renderMissionBody(ctx) {
  const { mission, groups, groupCount, tutorialCount, totalTime, level } = ctx;

  // Pre-compute how many synthetic (path-as-group) cards are in this mission.
  // Navigator sets groupSlug: undefined for flat single-path missions (isFlat = true),
  // so emitting ?from=<pathSlug> there would produce a param the island can never match.
  // Non-flat missions (syntheticCount > 1) and real Groups always have a groupSlug on
  // the navigator side, so ?from= is correct for those.
  const syntheticCount = groups.filter(g => g.isSynthetic).length;

  const cards = groups.map(g => {
    // Flat single-path mission: navigator has no groupSlug for this entry, so omit
    // ?from= and let the baked canonical links stand as the fallback.
    const fromParam = g.isSynthetic && syntheticCount === 1
      ? ''
      : `?from=${escapeHtml(g.slug)}`;
    const tuts = g.tutorials.map((t, i) => {
      // #2864: when a path item is temporarily unavailable, delink the title,
      // add a badge, and surface the reason as title/aria-label (if truthy).
      const unavail = !!t.temporarilyUnavailable;
      const reasonAttr = (unavail && t.unavailableReason)
        ? ` title="${escapeHtml(t.unavailableReason)}" aria-label="${escapeHtml(t.unavailableReason)}"`
        : '';
      const titleEl = unavail
        ? `<span class="tutorial-link tutorial-link--unavailable"${reasonAttr}>${escapeHtml(t.title)}</span>`
          + `<span class="nav-card__unavailable-badge">Temporarily Unavailable</span>`
        : `<a href="/tutorials/${escapeHtml(t.slug)}${fromParam}" class="tutorial-link">${escapeHtml(t.title)}</a>`;
      const unavailClass = unavail ? ' tutorial-card--unavailable' : '';
      return `
            <li class="tutorial-item${unavailClass}">
              <span class="tutorial-number" data-slug="${escapeHtml(t.slug)}">${i + 1}</span>
              <div class="tutorial-info">
                ${titleEl}
                <div class="tutorial-meta-row">
                  <span>${escapeHtml(titleCase(t.level || 'beginner'))}</span>
                  <span class="meta-sep">&middot;</span>
                  <span>${t.time | 0} min.</span>
                  <span class="meta-sep">&middot;</span>
                  <span>${t.stepCount | 0} steps</span>
                </div>
              </div>
            </li>`;
    }).join('\n');

    // [#382 phase F1] Synthetic groups (paths with direct TUTORIAL items, no
    // wrapping Group entity) render with a plain h3 title and no
    // "View Group →" link — there's no /tutorials/group-<slug> page to
    // navigate to. The inner tutorial list still renders normally.
    const titleHtml = g.isSynthetic
      ? `<h3>${escapeHtml(g.title)}</h3>`
      : `<h3><a href="/tutorials/group-${escapeHtml(g.slug)}" onclick="event.stopPropagation()">${escapeHtml(g.title)}</a></h3>`;
    const viewGroupLink = g.isSynthetic
      ? ''
      : `<a href="/tutorials/group-${escapeHtml(g.slug)}" class="group-start-link">View Group &rarr;</a>`;

    return `      <div class="group-card">
        <div class="group-card-header" onclick="this.parentElement.classList.toggle('expanded')">
          <div class="group-header-left">
            <span class="type-badge type-badge--group">GROUP</span>
            ${titleHtml}
            <span class="group-meta">${g.tutorials.length} Tutorials</span>
            <span class="group-completion" data-group-slugs="${escapeHtml(JSON.stringify(g.tutorials.map(t => t.slug)))}"></span>
          </div>
          <span class="group-chevron">&#9662;</span>
        </div>
        <div class="group-card-body">
          <ol class="group-tutorials">
${tuts}
          </ol>
          ${viewGroupLink}
        </div>
      </div>`;
  }).join('\n');

  const missionSearchQuery = encodeURIComponent(mission.title || mission.slug || 'SAP Mission');
  const missionSearchUrl = `https://community.sap.com/t5/forums/searchpage/tab/message?q=${missionSearchQuery}`;
  const missionAskUrl = 'https://community.sap.com/t5/technology-q-a/qa-p/technology-questions';

  return `<div class="mission-wrapper">
  <section class="mission-hero">
    <div class="hero-inner">
      <div class="hero-top"><div class="hero-text">
        <span class="type-badge type-badge--mission">MISSION</span>
        <h1 class="mission-hero-title">${escapeHtml(mission.title)}</h1>
        ${mission.description ? `<div class="mission-description">${renderMarkdown(mission.description)}</div>` : ''}
        <div class="mission-meta">
          <span class="meta-item">${escapeHtml(titleCase(level))}</span>
          <span class="meta-sep">&middot;</span>
          <span class="meta-item">${totalTime | 0} min.</span>
          <span class="meta-sep">&middot;</span>
          <span class="meta-item">${tutorialCount | 0} Tutorials</span>
          <span class="meta-sep">&middot;</span>
          <span class="meta-item">${groupCount | 0} Groups</span>
        </div>
      </div></div>
    </div>
  </section>
  <div class="mission-body">
    <div class="groups-section">
      <h2>Groups in this Mission</h2>
${cards}
    </div>
    <section class="mission-community-section" data-testid="mission-community-section">
      <h2>Mission Discussions &amp; Community Q&amp;A</h2>
      <p class="mission-community-hint">Discuss this mission or explore SAP Community threads across all tutorials in this learning path.</p>
      <div class="mission-community-actions">
        <ui5-button design="Default" icon="post" onclick="window.open(window.__tutorialCanonicalCommunityUrl || '${escapeHtml(missionSearchUrl)}', '_blank', 'noopener,noreferrer')">Discuss Mission in Community</ui5-button>
        <ui5-button design="Transparent" icon="question-mark" onclick="window.open('${escapeHtml(missionAskUrl)}', '_blank', 'noopener,noreferrer')">Ask a question</ui5-button>
      </div>
      <div id="tutorial-community-threads-mount" data-kind="mission" data-slug="${escapeHtml(mission.slug || '')}" data-title="${escapeHtml(mission.title || '')}"></div>
    </section>
  </div>
</div>
<script>
// Auto-expand the first group card (parity with hugo/layouts/missions/single.html)
document.addEventListener('DOMContentLoaded', function() {
  var firstCard = document.querySelector('.group-card');
  if (firstCard) firstCard.classList.add('expanded');
});
</script>
<script type="module" src="${islandSrc('nav-dropdown')}"></script>
${goalCompletionIsland(groups.flatMap(g => g.tutorials.map(t => t.slug)))}
<div data-vue-island="learning-path" data-goal-type="mission"></div>
<script type="module" src="${islandSrc('learning-path')}"></script>
<script type="module" src="${islandSrc('tutorial-rating')}"></script>`;
}

// Composes a full page given a slug + chrome shell + already-loaded body data.
// Returns null when the entity isn't found / not published / inactive — caller
// (content-store.serveHandler) maps this to 404 via the existing serveNotFound.
export async function renderCatalogPage(slug, deps) {
  const { loadGroupContext, loadMissionContext, shellLoader } = deps;

  if (slug.startsWith('group-')) {
    const ctx = await loadGroupContext(slug.slice('group-'.length));
    if (!ctx) return null;
    const body = renderGroupBody(ctx);
    return {
      contentType: 'text/html; charset=utf-8',
      body,
      pageMeta: {
        kind: 'group',
        slug,
        title: ctx.group.title,
        description: (ctx.group.description ?? '').trim()
          || synthCatalogDescription('group', ctx.group.title, ctx.tutorialCount),
        smTechIds: ctx.smTechIds ?? [],
      },
    };
  }

  if (slug.startsWith('mission-')) {
    const ctx = await loadMissionContext(slug.slice('mission-'.length));
    if (!ctx) return null;
    const body = renderMissionBody(ctx);
    return {
      contentType: 'text/html; charset=utf-8',
      body,
      pageMeta: {
        kind: 'mission',
        slug,
        title: ctx.mission.title,
        description: (ctx.mission.description ?? '').trim()
          || synthCatalogDescription('mission', ctx.mission.title, ctx.tutorialCount),
        smTechIds: ctx.smTechIds ?? [],
      },
    };
  }

  return null;
}
