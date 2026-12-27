// srv/routes/homepage-preview.js
//
// Read-only shareable stakeholder preview route: `GET /preview/pages/:token` (#3474).
//
// Security & Privacy:
//   - Per-IP sliding-window rate limit: 30 req/min (429 on overflow)
//   - Token hashed via SHA-256 hex against `HomepagePreviewLinks.tokenHash`
//   - Unknown / malformed token → 404
//   - Expired (`expiresAt <= now`) or revoked (`revokedAt != null`) → 410 Gone
//   - Response headers: `Cache-Control: private, no-store`, `X-Robots-Tag: noindex, nofollow`
//   - Renders target workspace HTML with a top SAP Horizon Preview Banner
//     (workspace title, Draft vs Revision #N, expiration timestamp, Light/Dark &
//     viewport width toggles).

import { createHash } from 'node:crypto';
import cds from '@sap/cds';
import { PAGE_WORKSPACE_BY_SLUG, escapeHtml } from '../lib/homepage-layout/_pkg.js';
import { renderFullWorkspacePageHtml } from '../lib/homepage-layout/publish-page-layout.js';
import { clientIpFrom } from '../lib/trusted-client-ip.js';

const NS = 'com.sap.developers.ims';
const LOG = cds.log('homepage-preview');

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_PER_IP = 30;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

/** @type {Map<string, number[]>} */
const ipHits = new Map();
const MAX_IP_ENTRIES = 5000;
let sweep = ipHits.entries();

export function _resetPreviewRateLimitForTests() {
  ipHits.clear();
  sweep = ipHits.entries();
}

export function _previewRateLimitSizeForTests() { return ipHits.size; }

export function _checkPreviewRateLimitForTests(ip, nowMs) { return checkRateLimit(ip, nowMs); }

function checkRateLimit(ip, nowMs = Date.now()) {
  const key = ip || 'unknown';
  const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
  // Amortized constant cleanup; keep live counters and reject new identities
  // at capacity rather than letting address rotation evict active limits.
  for (let i = 0; i < 32; i++) {
    const item = sweep.next();
    if (item.done) { sweep = ipHits.entries(); break; }
    const [k, arr] = item.value;
    if (arr[arr.length - 1] <= cutoff) ipHits.delete(k);
  }
  if (!ipHits.has(key) && ipHits.size >= MAX_IP_ENTRIES) return false;
  const recent = (ipHits.get(key) || []).filter((ts) => ts > cutoff);
  if (recent.length >= RATE_LIMIT_MAX_PER_IP) {
    ipHits.set(key, recent);
    return false;
  }
  recent.push(nowMs);
  ipHits.set(key, recent);
  return true;
}

function buildPreviewBannerHtml({ workspaceTitle, pageSlug, revisionLabel, label, expiresAt, dark }) {
  const safeTitle = escapeHtml(workspaceTitle);
  const safeSlug = escapeHtml(pageSlug);
  const safeRev = escapeHtml(revisionLabel);
  const safeLabel = escapeHtml(label || '');
  const safeExp = escapeHtml(expiresAt || '');
  const toggleThemeTarget = dark ? 'light' : 'dark';
  const toggleThemeLabel = dark ? 'Morning Light' : 'Evening Dark';

  return (
    `<div class="hp-preview-banner" data-testid="homepage-preview-banner" role="region" aria-label="Stakeholder preview banner"` +
    ` style="position:sticky;top:0;z-index:9999;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:0.6rem;padding:0.55rem 1rem;background:#002A86;color:#ffffff;font-family:'72',Arial,sans-serif;font-size:0.84rem;border-bottom:2px solid #1B90FF;">` +
    `<div style="display:flex;align-items:center;gap:0.6rem;flex-wrap:wrap;">` +
    `<span style="background:#5D36FF;color:#fff;padding:0.15rem 0.5rem;border-radius:999px;font-weight:700;font-size:0.72rem;letter-spacing:0.04em;">PREVIEW</span>` +
    `<strong>${safeTitle}</strong>` +
    `<span style="opacity:0.85;">(${safeSlug} · ${safeRev})</span>` +
    (safeLabel ? `<span style="opacity:0.85;">— ${safeLabel}</span>` : '') +
    `<span style="opacity:0.75;font-size:0.76rem;">Expires: ${safeExp}</span>` +
    `</div>` +
    `<div style="display:flex;align-items:center;gap:0.4rem;">` +
    `<button type="button" data-preview-vp="1440" onclick="document.querySelector('main,article').style.maxWidth='1440px';document.querySelector('main,article').style.margin='0 auto';" style="background:rgba(255,255,255,0.16);color:#fff;border:1px solid rgba(255,255,255,0.35);border-radius:4px;padding:0.2rem 0.5rem;cursor:pointer;font-size:0.75rem;">1440px</button>` +
    `<button type="button" data-preview-vp="768" onclick="document.querySelector('main,article').style.maxWidth='768px';document.querySelector('main,article').style.margin='0 auto';" style="background:rgba(255,255,255,0.16);color:#fff;border:1px solid rgba(255,255,255,0.35);border-radius:4px;padding:0.2rem 0.5rem;cursor:pointer;font-size:0.75rem;">768px</button>` +
    `<button type="button" data-preview-vp="375" onclick="document.querySelector('main,article').style.maxWidth='375px';document.querySelector('main,article').style.margin='0 auto';" style="background:rgba(255,255,255,0.16);color:#fff;border:1px solid rgba(255,255,255,0.35);border-radius:4px;padding:0.2rem 0.5rem;cursor:pointer;font-size:0.75rem;">375px</button>` +
    `<a href="?theme=${toggleThemeTarget}" data-preview-theme-toggle="${toggleThemeTarget}" style="background:#ffffff;color:#002A86;text-decoration:none;border-radius:4px;padding:0.2rem 0.6rem;font-weight:600;font-size:0.75rem;">${toggleThemeLabel}</a>` +
    `</div>` +
    `</div>`
  );
}

/**
 * Express route handler for `GET /preview/pages/:token`.
 */
export async function homepagePreviewHandler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');

  const clientIp = clientIpFrom(req);

  if (!checkRateLimit(clientIp)) {
    return res.status(429).send('Too many preview requests. Please wait a minute and retry.');
  }

  const rawToken = String(req.params?.token || '').trim();
  if (!TOKEN_RE.test(rawToken)) {
    return res.status(404).send('Preview link not found.');
  }

  try {
    const db = await cds.connect.to('db');
    const {
      HomepagePreviewLinks,
      HomepageLayoutWorkspaces,
      HomepageLayoutRevisions,
    } = cds.entities(NS);

    const tokenHash = createHash('sha256').update(rawToken, 'utf8').digest('hex');
    const link = await db.run(
      SELECT.one.from(HomepagePreviewLinks).where({ tokenHash }),
    );
    if (!link) {
      return res.status(404).send('Preview link not found.');
    }

    const nowMs = Date.now();
    if (link.revokedAt) {
      return res.status(410).send('This stakeholder preview link has been revoked.');
    }
    if (link.expiresAt && Date.parse(link.expiresAt) <= nowMs) {
      return res.status(410).send('This stakeholder preview link has expired.');
    }

    const ws = await db.run(
      SELECT.one.from(HomepageLayoutWorkspaces).where({ ID: link.workspace_ID }),
    );
    if (!ws) {
      return res.status(404).send('Workspace not found.');
    }

    let layoutJson = ws.draftLayoutJson;
    let revisionLabel = `Working Draft (r${ws.draftRevision ?? 1})`;
    if (link.revisionNumber != null) {
      const rev = await db.run(
        SELECT.one
          .from(HomepageLayoutRevisions)
          .columns('layoutJson', 'kind', 'revisionNumber')
          .where({ workspace_ID: ws.ID, revisionNumber: link.revisionNumber }),
      );
      if (!rev?.layoutJson) {
        return res.status(404).send('Target revision not found.');
      }
      layoutJson = rev.layoutJson;
      revisionLabel = `Revision #${rev.revisionNumber} (${rev.kind})`;
    }

    const doc = JSON.parse(layoutJson);
    const dark = String(req.query?.theme || '').toLowerCase() === 'dark';
    const wsMeta = PAGE_WORKSPACE_BY_SLUG[ws.pageSlug];
    const bannerHtml = buildPreviewBannerHtml({
      workspaceTitle: ws.title || wsMeta?.label || ws.pageSlug,
      pageSlug: ws.pageSlug,
      revisionLabel,
      label: link.label,
      expiresAt: link.expiresAt,
      dark,
    });

    const rendered = await renderFullWorkspacePageHtml(db, doc, {
      dark,
      includeHidden: false,
      extraTopBannerHtml: bannerHtml,
    });

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(rendered.fullHtml);
  } catch (err) {
    LOG.error('[preview] render failed:', err?.message ?? err);
    return res.status(500).send('Failed to render stakeholder preview.');
  }
}
