import cds from '@sap/cds';
import { computeKgSignal, buildKgRankFragment, buildCommunityRankFragment, KG_COMMUNITY_WEIGHT } from './lib/search-kg-signal.js';
import { resolveEmbeddingSettings } from './lib/chat-settings-resolver.js';
import { handleGetTutorialStep } from './lib/mcp-developer-tools.js';
import { handleSearchEvents } from './lib/mcp-events-search.js';
import { handleSearchTechEd } from './lib/mcp-teched-search.js';
import { handleSearchChannels } from './lib/mcp-channels-search.js';
import { semanticSearch, clampTopK } from './lib/semantic-search.js';
import { filterServableSlugs } from './lib/servable-slugs.js';
import { resolveSearchSettings } from './lib/runtime-config/search-settings.js';
import { createIpRateLimiter, IpRateLimitError } from './lib/ip-rate-limit.js';
import { lookupNamingTerms, expandQueryWithNaming } from './lib/naming/naming-queries.js'; // #3384 Phase 4, #3446
import { isFlagEnabled } from './lib/feature-flags/db-flags.js';
import { checkRateLimit as checkSharedRateLimit, clientIpFrom } from './lib/rate-limit/shared-limiter.js';
import { ANALYZE_RATE_LIMIT_PER_MIN } from './lib/prompt-optimizer/constants.js';
import { runAnalyzePipeline } from './lib/prompt-optimizer/pipeline.js';

const LOG = cds.log('search-service');

// #945: Cache ChatSettings for 30s to avoid a DB round-trip per search request.
// The flag rarely changes and 30s propagation is acceptable — same as other
// singleton-flag caches in the tree (see runtime-config/*-settings.js).
//
// The cache lives on globalThis (keyed by a Symbol) rather than in module-level
// `let`s: under Windows Vitest, cds.serve('SearchService').from('./srv/...') and
// the test's own `import '../search-service.js'` resolve to TWO module instances,
// so a plain module-level cache would diverge and _resetForTest() from the test
// copy would never clear the served handler's copy. globalThis is the one shared
// singleton across both — same reasoning as runtime-config/search-settings.js.
const CHAT_SETTINGS_TTL_MS = 30_000;
const _cacheStore = (globalThis[Symbol.for('ims.searchService.caches')] ??= {
  chatSettings: null,
  chatSettingsExpiresAt: 0,
  semLimiter: null,
  semLimiterAt: 0,
  semanticRecallCache: new Map(),
  semanticRecallInFlight: new Map(),
  semanticRecallTimeoutMs: null,
});
// Backfill fields if an earlier module load initialized _cacheStore before #3517.
_cacheStore.semanticRecallCache ??= new Map();
_cacheStore.semanticRecallInFlight ??= new Map();
if (_cacheStore.semanticRecallTimeoutMs === undefined) _cacheStore.semanticRecallTimeoutMs = null;

async function readChatSettings() {
  const now = Date.now();
  if (_cacheStore.chatSettings && now < _cacheStore.chatSettingsExpiresAt) return _cacheStore.chatSettings;
  try {
    const { ChatSettings } = cds.entities('com.sap.developers.ims');
    const row = await SELECT.one.from(ChatSettings);
    _cacheStore.chatSettings = row || {};
    _cacheStore.chatSettingsExpiresAt = now + CHAT_SETTINGS_TTL_MS;
    return _cacheStore.chatSettings;
  } catch (err) {
    LOG.warn('readChatSettings failed', err.message);
    // Cache the empty result briefly so a failing DB doesn't flood retries.
    _cacheStore.chatSettings = {};
    _cacheStore.chatSettingsExpiresAt = now + 5_000;
    return _cacheStore.chatSettings;
  }
}

/** Test-only seam: override the semantic recall timeout (ms) for fast unit tests. */
export function _setSemanticRecallTimeoutForTest(ms) {
  _cacheStore.semanticRecallTimeoutMs = typeof ms === 'number' && ms > 0 ? ms : null;
}

/** Reset internal caches — test-only. */
export function _resetForTest() {
  _cacheStore.chatSettings = null;
  _cacheStore.chatSettingsExpiresAt = 0;
  _cacheStore.semLimiter = null;
  _cacheStore.semLimiterAt = 0;
  _cacheStore.semanticRecallCache.clear();
  _cacheStore.semanticRecallInFlight.clear();
  _cacheStore.semanticRecallTimeoutMs = null;
}

// #2246: dedicated per-IP rate limiter for semantic_search — the one anon tool
// that costs an AI Core embed per uncached query. Lives in the handler (not the
// Express /search mount) so it covers BOTH the OData /search invocation AND the
// MCP /mcp/search tool call uniformly, without throttling the cheaper anon tools.
// Reuses the DB-backed SearchSettings budget (resolveSearchSettings, 5s cache);
// counter resets on rebuild within the cache window, matching the /search mount.
const SEM_LIMITER_TTL_MS = 5_000;

async function getSemanticLimiter() {
  const now = Date.now();
  if (_cacheStore.semLimiter && (now - _cacheStore.semLimiterAt) < SEM_LIMITER_TTL_MS) return _cacheStore.semLimiter;
  const { rateLimitMax, rateLimitWindowMs } = await resolveSearchSettings();
  _cacheStore.semLimiter = createIpRateLimiter({ windowMs: rateLimitWindowMs, max: rateLimitMax });
  _cacheStore.semLimiterAt = now;
  return _cacheStore.semLimiter;
}

// Derive the originating client IP from the leftmost X-Forwarded-For entry
// (BTP Gorouter strips client-supplied XFF before AppRouter), falling back to
// req.ip. MCP invocations may carry no Express request — those share one 'anon'
// bucket, which still bounds the expensive path.
function clientIpOf(req) {
  const httpReq = req.http?.req;
  const xff = String(httpReq?.headers?.['x-forwarded-for'] || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  return xff[0] || httpReq?.ip || 'anon';
}

// #1171: Resolve the community-overlap rank weight. Admin-editable
// ChatSettings.communityRankWeight is the source of truth; when it is unset
// (null/undefined — e.g. an env whose row predates the column, or a fresh
// deploy before the admin touches it) we fall back to the legacy
// KG_COMMUNITY_WEIGHT env const so existing cf set-env deployments keep working.
// Any non-finite or negative value collapses to 0 (OFF). The caller only invokes
// this after confirming searchKgRerankEnabled, so a 0 here means "KG rerank on,
// community term off" — exactly the pre-#1171 behaviour.
function resolveCommunityWeight(settings) {
  const fromSettings = settings?.communityRankWeight;
  if (fromSettings != null) {
    const n = Number(fromSettings);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  return KG_COMMUNITY_WEIGHT;   // env fallback (already parsed + clamped >= 0)
}

// Word-boundary normalizer used by both the search predicate AND the rank
// CASE-WHEN. Returns an SQL fragment string that pads separator characters
// with spaces so " % term % " word-boundary LIKE works on hyphenated tags
// (sap-btp--abap-...), namespaced tags (products>sap-hana), and prose
// punctuation. Single source of truth — keeps rank in lock-step with match.
function _padCol(col) {
  return `(' '||replace(replace(replace(replace(replace(replace(replace(replace(replace(`
    + `lower(coalesce(${col},'')),'-',' '),'.',' '),',',' '),'/',' '),'>',' '),`
    + `'(',' '),')',' '),':',' '),';',' ')||' ')`;
}

// Common English stopwords that show up mid-typing and would otherwise
// AND-away legitimate results ("abap in " produces tokens ['abap','in']; the
// AND-semantics below then requires every corpus row to contain a standalone
// `in` word, which drops the abap catalogue to zero). Applied AFTER the
// length ≥ 2 filter. Deliberately tight — domain terms like `js`, `vr`, `ai`
// are NOT stopwords. If ALL tokens are stopwords the query falls through to
// length-0 (same behaviour as an empty search box).
const STOPWORDS = new Set([
  'a', 'an', 'and', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'is', 'it',
  'of', 'on', 'or', 'so', 'the', 'to', 'with',
]);

// #3517: Separator parity with `_padCol()` (same 9 characters replaced with spaces)
// so queries and Naming Center expansions containing `/`, `.`, `,`, `-`, etc.
// (e.g. "S/4HANA", "Node.js", "fiori-elements", "SAP BTP, ABAP environment")
// tokenize into the exact same words `_padCol()` produces on the DB columns.
const SEPARATOR_RE = /[-.,/>():;]+/g;

// #3517: Word-start prefix matching threshold.
// Short 2–4 char tokens (`cap`, `ai`, `ui`, `java`, `rest`, `port`, `form`) stay
// strict whole-word (`% tok %`) so `CAP` never matches `Capture`/`Capability` and
// `Java` never matches `JavaScript`. Tokens >= 5 chars (`author`, `deploy`, `embed`,
// `agent`, `fiori`, `4hana`, `tutorial`, `mission`) match word-start prefixes
// (`% tok%`), fixing `?q=author&type=mission` → `Tutorial Authoring` and inflectional
// variants while ranking exact whole-word matches above prefix-only matches.
const PREFIX_MIN_LEN = 5;

// #3517: Knowledge Graph + Semantic Embedding recall thresholds & caps.
// Calibrated against live PROD cosine distributions (gibberish noise sits at ~0.29,
// background unrelated concepts at ~0.29–0.31, while genuine Steampunk/author/product
// matches sit at >= 0.34 for KG and >= 0.35 for TutorialEmbedding).
const SAFE_SLUG_RE = /^[a-z0-9-]+$/;
const KG_RECALL_MIN_SCORE = 0.34;
const KG_RECALL_MAX_SLUGS = 30;
const SEMANTIC_WEIGHT = 1.5;
const SEMANTIC_RECALL_MIN_CHARS = 3;
const SEMANTIC_RECALL_MIN_SCORE = 0.35;
const SEMANTIC_RECALL_MAX_SLUGS = 20;
const SEMANTIC_RECALL_TIMEOUT_MS = 3500;
const SEMANTIC_RECALL_CACHE_MAX = 500;
const SEMANTIC_RECALL_TTL_MS = 5 * 60 * 1000;
const SEMANTIC_RECALL_EMPTY_TTL_MS = 60 * 1000;
const MAX_COMBINED_RECALL_SLUGS = 40;
const SEM_TIMEOUT = Symbol('semantic-recall:timeout');

export function tokenizeSearchPhrase(term) {
  const segments = String(term ?? '')
    .toLowerCase()
    .replace(SEPARATOR_RE, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const tokens = segments.filter((t) => t.length >= 2 && !STOPWORDS.has(t));
  if (tokens.length > 0) return [...new Set(tokens)];
  // #3517: Separator-split queries made only of 1-char non-stopword pieces
  // (e.g. "S/4" while typing "S/4HANA", or "C/4", or "x/y") must NOT collapse
  // to an empty WHERE that returns the entire catalog. Preserve the joined
  // normalized phrase ("s 4") so prefix LIKE '% s 4%' matches "SAP S/4HANA"
  // and "x/y" cleanly returns 0 results. Pure-stopword queries ("in", "the")
  // still return [] as before.
  if (segments.length >= 2 && segments.some((s) => !STOPWORDS.has(s))) {
    return [segments.join(' ')];
  }
  return [];
}

function _safeToken(tok) {
  return String(tok).replace(/[%_'\\"]/g, '');
}

function _isPrefixToken(tok) {
  const safe = _safeToken(tok);
  return safe.length >= PREFIX_MIN_LEN || safe.includes(' ');
}

// Build the per-column LIKE literal. Tokens are sanitized to remove %/_/'/\\/"
// before quoting so inlining inside `'...'` cannot break out or inject SQL.
function _safeExactLiteral(tok) {
  const safe = _safeToken(tok);
  return `'% ${safe} %'`;
}

function _safeMatchLiteral(tok) {
  const safe = _safeToken(tok);
  return (safe.length >= PREFIX_MIN_LEN || safe.includes(' '))
    ? `'% ${safe}%'`
    : `'% ${safe} %'`;
}

function _tokenAnyColumnSQL(tok) {
  const lit = _safeMatchLiteral(tok);
  return `(${_padCol('title')} like ${lit} or ${_padCol('description')} like ${lit} or ${_padCol('primaryTag')} like ${lit} or ${_padCol('tagBag')} like ${lit})`;
}

// #3517: Extract high-confidence KG tutorial slugs for search recall.
function extractKgRecallSlugs(signal) {
  if (!signal?.slugScores || signal.slugScores.size === 0) return [];
  let topScore = 0;
  for (const s of signal.slugScores.values()) {
    const n = Number(s);
    if (Number.isFinite(n) && n > topScore) topScore = n;
  }
  const floor = topScore >= 0.6
    ? Math.max(KG_RECALL_MIN_SCORE, topScore * 0.35)
    : KG_RECALL_MIN_SCORE;
  const candidates = [];
  for (const [slug, score] of signal.slugScores) {
    const s = String(slug || '').toLowerCase();
    const n = Number(score);
    if (!SAFE_SLUG_RE.test(s) || !Number.isFinite(n) || n < floor) continue;
    candidates.push([s, n]);
  }
  candidates.sort((a, b) => b[1] - a[1]);
  return candidates.slice(0, KG_RECALL_MAX_SLUGS).map(([s]) => s);
}

function _semCacheGet(key) {
  const entry = _cacheStore.semanticRecallCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    _cacheStore.semanticRecallCache.delete(key);
    return null;
  }
  _cacheStore.semanticRecallCache.delete(key);
  _cacheStore.semanticRecallCache.set(key, entry);
  return entry.map;
}

function _semCachePut(key, map, ttlMs) {
  _cacheStore.semanticRecallCache.set(key, { map, expiresAt: Date.now() + ttlMs });
  while (_cacheStore.semanticRecallCache.size > SEMANTIC_RECALL_CACHE_MAX) {
    const oldest = _cacheStore.semanticRecallCache.keys().next().value;
    if (oldest === undefined) break;
    _cacheStore.semanticRecallCache.delete(oldest);
  }
}

// #3517: Cached, single-flight, rate-limited semantic tutorial-slug recall over
// TutorialEmbedding. Coalesces parallel SearchableItems + getFacets requests onto
// one embed + cosine scan, gates uncached anonymous calls behind the shared per-IP
// semantic rate limiter (fail-open to lexical search on 429 — never rejects the
// search), never caches transient timeouts/errors, and always fails open.
async function computeSemanticRecall(phrase, settings, { req } = {}) {
  if (!settings?.semanticSearchEnabled) return new Map();
  const phraseLower = String(phrase || '').trim().toLowerCase();
  if (phraseLower.length < SEMANTIC_RECALL_MIN_CHARS) return new Map();

  const model = settings.embeddingModel || 'text-embedding-3-small';
  const minScore = Math.max(SEMANTIC_RECALL_MIN_SCORE, Number(settings.embeddingMinScore) || 0);
  const key = `${model}::${minScore.toFixed(4)}::${phraseLower}`;

  const cached = _semCacheGet(key);
  if (cached) return cached;

  if (_cacheStore.semanticRecallInFlight.has(key)) {
    return _cacheStore.semanticRecallInFlight.get(key);
  }

  // Gate uncached embeds behind the per-IP semantic limiter (fail-open to lexical
  // search when exhausted — never 429 the Navigator or cache the rate-limited skip).
  try {
    const limiter = await getSemanticLimiter();
    limiter.check(clientIpOf(req || {}));
  } catch (err) {
    if (err instanceof IpRateLimitError) {
      return new Map();
    }
    LOG.warn('semantic recall rate limiter check failed; skipping semantic recall:', err.message);
    return new Map();
  }

  const timeoutMs = _cacheStore.semanticRecallTimeoutMs ?? SEMANTIC_RECALL_TIMEOUT_MS;
  const promise = (async () => {
    let timer;
    try {
      const timeoutPromise = new Promise((resolve) => {
        timer = setTimeout(() => resolve(SEM_TIMEOUT), timeoutMs);
        timer?.unref?.();
      });
      const rows = await Promise.race([
        semanticSearch({
          query: phrase,
          corpus: 'tutorials',
          topK: 25,
          minScore,
          settings,
        }),
        timeoutPromise,
      ]);
      // Never poison the cache with an empty map on transient timeout.
      if (rows === SEM_TIMEOUT) {
        LOG.warn('semantic recall timed out; falling back to lexical/KG search');
        return new Map();
      }
      const slugScores = new Map();
      if (Array.isArray(rows)) {
        for (const r of rows) {
          const slug = String(r?.slug || '').toLowerCase();
          const score = Number(r?.score);
          if (!SAFE_SLUG_RE.test(slug) || !Number.isFinite(score) || score < minScore) continue;
          const prev = slugScores.get(slug) ?? 0;
          if (score > prev) slugScores.set(slug, Number(score.toFixed(4)));
          if (slugScores.size >= SEMANTIC_RECALL_MAX_SLUGS) break;
        }
      }
      const ttl = slugScores.size > 0 ? SEMANTIC_RECALL_TTL_MS : SEMANTIC_RECALL_EMPTY_TTL_MS;
      _semCachePut(key, slugScores, ttl);
      return slugScores;
    } catch (err) {
      LOG.warn('semantic recall failed; continuing without semantic recall:', err.message);
      return new Map();
    } finally {
      clearTimeout(timer);
      _cacheStore.semanticRecallInFlight.delete(key);
    }
  })();

  _cacheStore.semanticRecallInFlight.set(key, promise);
  return promise;
}

// #3517: Searched-CASE rank fragment for semantic-embedding scores (HANA-safe, #1214).
export function buildSemanticRankFragment(slugScores) {
  if (!slugScores || slugScores.size === 0) return '';
  const parts = [];
  for (const [slug, score] of slugScores) {
    if (typeof slug !== 'string' || !SAFE_SLUG_RE.test(slug)) continue;
    const s = Number(score);
    if (!Number.isFinite(s) || s <= 0) continue;
    parts.push(`when slug = '${slug}' then ${s.toFixed(4)}`);
  }
  if (parts.length === 0) return '';
  return `+ ${SEMANTIC_WEIGHT.toFixed(2)} * (case ${parts.join(' ')} else 0 end)`;
}

function _isHanaDb(db) {
  return db?.kind === 'hana' || db?.options?.kind === 'hana' || db?.constructor?.name === 'HANAService';
}

// #3517: Resolve KG + Semantic recall slugs and rank fragments once per search phrase.
// Shared across SearchableItems, getFacets, and search_tutorials so card counts,
// facet counts, and MCP results stay in lock-step. Always fails open.
async function resolveSearchEnhancements(phrase, effectiveKgPhrase, { req, includeCommunity = false } = {}) {
  let kgFragment = '';
  let communityFragment = '';
  let semanticFragment = '';
  let kgSlugs = [];
  let semMap = new Map();

  try {
    const settings = await readChatSettings();
    const runKg = async () => {
      if (!settings?.searchKgRerankEnabled) return;
      try {
        const { model: embeddingModel } = await resolveEmbeddingSettings();
        const signal = await computeKgSignal({
          phrase: effectiveKgPhrase,
          db: cds.db,
          embeddingModel,
          enabled: true,
        });
        kgFragment = buildKgRankFragment(signal);
        kgSlugs = extractKgRecallSlugs(signal);
        if (includeCommunity) {
          // #1171 — additive, independent community-overlap term. weight 0 => ''.
          // Source of truth is the admin-editable ChatSettings.communityRankWeight;
          // the KG_COMMUNITY_WEIGHT env var remains a fallback for envs that
          // haven't set the column (null/undefined → resolveCommunityWeight
          // reads process.env, else 0). This keeps the weight operator-controllable
          // from /admin-ui/#joule without a redeploy.
          communityFragment = await buildCommunityRankFragment({
            signal,
            db: cds.db,
            weight: resolveCommunityWeight(settings),
          });
        }
      } catch (err) {
        LOG.warn('KG signal computation failed; falling back to lexical rank', err.message);
      }
    };

    const runSemantic = async () => {
      if (!settings?.semanticSearchEnabled) return;
      semMap = await computeSemanticRecall(phrase, settings, { req });
      semanticFragment = buildSemanticRankFragment(semMap);
    };

    // Run in parallel on HANA for lowest latency; run sequentially on SQLite
    // in-memory pools so concurrent raw queries never spawn a blank pool connection.
    if (_isHanaDb(cds.db)) {
      await Promise.all([runKg(), runSemantic()]);
    } else {
      await runKg();
      await runSemantic();
    }
  } catch (err) {
    LOG.warn('resolveSearchEnhancements failed; falling back to lexical search', err.message);
  }

  const recallSet = new Set();
  for (const s of kgSlugs) {
    if (recallSet.size >= MAX_COMBINED_RECALL_SLUGS) break;
    recallSet.add(s);
  }
  for (const s of semMap.keys()) {
    if (recallSet.size >= MAX_COMBINED_RECALL_SLUGS) break;
    recallSet.add(s);
  }

  return {
    recallSlugs: [...recallSet],
    kgFragment,
    communityFragment,
    semanticFragment,
  };
}

// Word-boundary + safe prefix search across @cds.search columns
// (title, description, primaryTag, tagBag), optionally combined with
// bidirectional Naming Center query variants (#3446) and KG/semantic recall
// tutorial slugs (#3517).
//
// Each variant's tokens AND together, and variants + recall slugs OR together
// inside a SINGLE outer parenthesis so OData $filter clauses (`taskType eq ...`,
// `experienceTag eq ...`) always AND cleanly outside the OR.
function applyWordBoundarySearch(query, term, variants = null, recallSlugs = []) {
  const rawVariants = Array.isArray(variants) && variants.length > 1 ? variants : [term];
  const variantTokenSets = [];
  const seenKeys = new Set();
  for (let i = 0; i < rawVariants.length; i++) {
    const toks = tokenizeSearchPhrase(rawVariants[i]);
    if (!toks.length) continue;
    const key = [...toks].sort().join(' ');
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    variantTokenSets.push({ toks, isPrimary: i === 0 });
  }

  const safeRecall = (Array.isArray(recallSlugs) ? recallSlugs : [])
    .map((s) => String(s || '').toLowerCase())
    .filter((s) => SAFE_SLUG_RE.test(s))
    .slice(0, MAX_COMBINED_RECALL_SLUGS);

  if (!variantTokenSets.length && !safeRecall.length) {
    return { primaryTokens: [], variantTokens: [] };
  }

  const clauses = [];
  const primaryTokens = [];
  const primarySet = new Set();
  const variantTokens = [];
  const seenVariantTok = new Set();

  for (const { toks, isPrimary } of variantTokenSets) {
    const tokenClauses = [];
    for (const tok of toks) {
      const safe = _safeToken(tok);
      if (!safe) continue;
      tokenClauses.push(_tokenAnyColumnSQL(safe));
      if (isPrimary) {
        if (!primarySet.has(safe)) {
          primarySet.add(safe);
          primaryTokens.push(safe);
        }
      } else if (!primarySet.has(safe) && !seenVariantTok.has(safe)) {
        seenVariantTok.add(safe);
        variantTokens.push(safe);
      }
    }
    if (tokenClauses.length) {
      clauses.push(`(${tokenClauses.join(' and ')})`);
    }
  }

  if (safeRecall.length > 0) {
    const slugList = safeRecall.map((s) => `'${s}'`).join(', ');
    clauses.push(`(taskType = 'TUTORIAL' and slug in (${slugList}))`);
  }

  if (clauses.length === 1) {
    query.where(cds.parse.expr(clauses[0]));
  } else if (clauses.length > 1) {
    query.where(cds.parse.expr(`(${clauses.join(' or ')})`));
  }

  return { primaryTokens, variantTokens };
}

// #3446 / #3517: Shared bidirectional SAP Naming Center expansion + KG/semantic
// recall + word-boundary/prefix filter. Used identically by OData SearchableItems
// ($search), MCP search_tutorials, and getFacets so result rows and facet chip
// counts always stay in lock-step.
async function applyNamingAwareSearch(query, phrase, { req, includeCommunity = false } = {}) {
  let queryVariants = [phrase];
  let effectiveKgPhrase = phrase;
  try {
    const expanded = await expandQueryWithNaming(phrase);
    if (Array.isArray(expanded?.queryVariants) && expanded.queryVariants.length > 1) {
      queryVariants = expanded.queryVariants;
    }
    if (expanded?.expandedQuery) {
      effectiveKgPhrase = expanded.expandedQuery;
    }
  } catch {
    // fail-open to raw phrase
  }

  const enhancements = await resolveSearchEnhancements(phrase, effectiveKgPhrase, { req, includeCommunity });
  const { primaryTokens, variantTokens } = applyWordBoundarySearch(
    query,
    phrase,
    queryVariants,
    enhancements.recallSlugs,
  );
  return {
    tokens: primaryTokens,
    variantTokens,
    effectiveKgPhrase,
    ...enhancements,
  };
}

function _columnAnyTokenExactSQL(col, tokens) {
  return tokens
    .map((tok) => `${_padCol(col)} like ${_safeExactLiteral(tok)}`)
    .join(' or ');
}

function _columnAnyTokenMatchSQL(col, tokens) {
  return tokens
    .map((tok) => `${_padCol(col)} like ${_safeMatchLiteral(tok)}`)
    .join(' or ');
}

function _columnTierCaseSQL(col, tokens, exactWeight, prefixWeight, hasPrefixTokens) {
  const exactOr = _columnAnyTokenExactSQL(col, tokens);
  if (!hasPrefixTokens) {
    return `case when (${exactOr}) then ${exactWeight} else 0 end`;
  }
  const matchOr = _columnAnyTokenMatchSQL(col, tokens);
  return `case when (${exactOr}) then ${exactWeight} when (${matchOr}) then ${prefixWeight} else 0 end`;
}

// Append a `_searchRank` SQL column (CASE-WHEN sum) to req.query.SELECT.columns
// and prepend `_searchRank DESC` to req.query.SELECT.orderBy. Rank arithmetic:
//   +3 exact title (+2.5 prefix title for tokens >= 5 chars)
//   +2 exact description (+1.5 prefix description)
//   +1 exact primaryTag/tagBag (+0.75 prefix tag)
//   +2 MISSION/GROUP type-boost (#3112)
//   Naming Center variant-only hits (when primaryTokens didn't match):
//     +2 title / +1.25 desc / +0.5 tag (keeps direct matches ranked above variants)
//   + 2.00 * kgScore (#945) + communityFragment (#1171) + 1.50 * semScore (#3517)
//
// Crucial: this runs INSIDE the SELECT, so the DB orders by rank BEFORE
// applying $top/$skip. Title hits never get stranded on later pages.
function attachSearchRank(
  query,
  tokens,
  kgFragment = '',
  communityFragment = '',
  { variantTokens = [], semanticFragment = '' } = {},
) {
  const hasPrimary = Array.isArray(tokens) && tokens.length > 0;
  const hasVariants = Array.isArray(variantTokens) && variantTokens.length > 0;
  if (!hasPrimary && !hasVariants && !kgFragment && !semanticFragment) return;

  const parts = [];
  if (hasPrimary) {
    const hasPrefix = tokens.some(_isPrefixToken);
    parts.push(_columnTierCaseSQL('title', tokens, 3, 2.5, hasPrefix));
    parts.push(_columnTierCaseSQL('description', tokens, 2, 1.5, hasPrefix));

    const primExact = _columnAnyTokenExactSQL('primaryTag', tokens);
    const tagExact = _columnAnyTokenExactSQL('tagBag', tokens);
    if (!hasPrefix) {
      parts.push(`case when (${primExact} or ${tagExact}) then 1 else 0 end`);
    } else {
      const primMatch = _columnAnyTokenMatchSQL('primaryTag', tokens);
      const tagMatch = _columnAnyTokenMatchSQL('tagBag', tokens);
      parts.push(`case when (${primExact} or ${tagExact}) then 1 when (${primMatch} or ${tagMatch}) then 0.75 else 0 end`);
    }

    if (hasVariants) {
      const pTitle = _columnAnyTokenMatchSQL('title', tokens);
      const pDesc = _columnAnyTokenMatchSQL('description', tokens);
      const pPrim = _columnAnyTokenMatchSQL('primaryTag', tokens);
      const pTag = _columnAnyTokenMatchSQL('tagBag', tokens);
      const vTitle = _columnAnyTokenMatchSQL('title', variantTokens);
      const vDesc = _columnAnyTokenMatchSQL('description', variantTokens);
      const vPrim = _columnAnyTokenMatchSQL('primaryTag', variantTokens);
      const vTag = _columnAnyTokenMatchSQL('tagBag', variantTokens);
      parts.push(
        `case when not (${pTitle} or ${pDesc} or ${pPrim} or ${pTag}) then (` +
        `case when (${vTitle}) then 2 else 0 end + ` +
        `case when (${vDesc}) then 1.25 else 0 end + ` +
        `case when (${vPrim} or ${vTag}) then 0.5 else 0 end` +
        `) else 0 end`,
      );
    }
  } else if (hasVariants) {
    const vTitle = _columnAnyTokenMatchSQL('title', variantTokens);
    const vDesc = _columnAnyTokenMatchSQL('description', variantTokens);
    const vPrim = _columnAnyTokenMatchSQL('primaryTag', variantTokens);
    const vTag = _columnAnyTokenMatchSQL('tagBag', variantTokens);
    parts.push(`case when (${vTitle}) then 2 else 0 end`);
    parts.push(`case when (${vDesc}) then 1.25 else 0 end`);
    parts.push(`case when (${vPrim} or ${vTag}) then 0.5 else 0 end`);
  }

  parts.push(`case when taskType in ('MISSION','GROUP') then 2 else 0 end`);

  const rankSQL =
    `(${parts.join(' + ')}` +
    (kgFragment ? ` ${kgFragment}` : '') +
    (communityFragment ? ` ${communityFragment}` : '') +
    (semanticFragment ? ` ${semanticFragment}` : '') +
    `)`;

  // cds.parse.expr is the documented public API for parsing an SQL expression
  // string into a CSN xpr node. Replaces an earlier synthetic-template-literal
  // trick (cds.ql.expr with a hand-rolled `raw` array) which depended on an
  // undocumented internal contract.
  const rankExpr = cds.parse.expr(rankSQL);

  const sel = query.SELECT;
  // No explicit projection (e.g. internal srv.run(SELECT.from(...).search(...))
  // hands us a SELECT with no .columns) → CAP will auto-expand to all view
  // elements. Adding our own column entry here breaks that auto-expansion on
  // a UNION-ALL view (cqn4sql can't resolve a literal '*' ref against
  // SearchableItems' element set). Internal callers don't need ranking, so
  // skip — the after('READ') hook's _searchRank-strip becomes a no-op.
  if (!sel.columns) return;
  sel.columns.push({ ...rankExpr, as: '_searchRank' });

  // Prepend rank-DESC so any preexisting orderBy becomes the tiebreaker.
  sel.orderBy = [{ ref: ['_searchRank'], sort: 'desc' }, ...(sel.orderBy ?? [])];
}

export default class SearchService extends cds.ApplicationService {
  init() {
    const { SearchableItems } = this.entities;

    // bodyText is projected so $search can match indexed full-text content,
    // but we strip it from responses to keep OData payloads small and avoid
    // exposing the raw indexed text. (Using @cds.api.ignore would also hide
    // it from the runtime $search element list, defeating the purpose.)
    // _searchRank is the ranking column appended in before('READ'); it is
    // internal, never exposed to OData consumers. The client-visible field
    // is `searchScore` (virtual on the projection), populated here from
    // _searchRank before the internal name is stripped (#945).
    this.after('READ', SearchableItems, (results) => {
      // Count round-trips return a Number, not an array — return early.
      if (results == null || typeof results === 'number') return;
      const rows = Array.isArray(results) ? results : [results];
      for (const r of rows) {
        if (!r) continue;
        if ('bodyText' in r) delete r.bodyText;
        if ('_searchRank' in r) {
          // Copy the composite rank into the virtual `searchScore` field so
          // OData clients can $select it. Non-search reads never set
          // _searchRank, so searchScore stays null / unset.
          if (r._searchRank !== null && r._searchRank !== undefined) {
            r.searchScore = Number(Number(r._searchRank).toFixed(4));
          }
          delete r._searchRank;
        }
      }
    });

    // Replace CAP's built-in $search emission with the word-boundary clause
    // above. CAP would otherwise emit either FUZZY (cds.hana.fuzzy: number) or
    // LOWER(...) LIKE '%term%' (cds.hana.fuzzy: false) — both produce too much
    // noise on short acronyms (CAP/ABAP/HANA).
    //
    // #945: The rank formula extends to `fuzzy + KG_WEIGHT * kg_score` via
    // the KG signal helper. Signal is cached (in-process, 5-min TTL) so
    // repeated searches for the same phrase (paging, Joule follow-up in the
    // same turn) pay the embed cost once.
    this.before('READ', SearchableItems, async (req) => {
      const sel = req.query?.SELECT;
      // #3112: apply the word-boundary filter + rank on EVERY read, including when
      // sel.count is truthy. CAP dispatches $count=true as a SINGLE read (this query
      // renders the cards) and derives the count by cloning the already-processed
      // query — it keeps .where and drops orderBy/limit, so the count reflects our
      // filter and the clone never carries the rank orderBy. The island ALWAYS sends
      // $count=true, so the old `|| sel.count` bail suppressed the filter + rank on the
      // live cards query (missions buried; count = CAP default-$search set, not ours).
      // attachSearchRank self-bails when there is no explicit projection (sel.columns
      // absent), which covers pure COUNT(*) round-trips and internal srv.run callers —
      // so no _searchRank column is ever pushed onto a projection-less count query.
      if (!sel) return;
      const search = sel.search;
      if (!Array.isArray(search) || !search.length) return;
      const phrase = search.map((e) => e?.val ?? '').join(' ').trim();
      if (!phrase) return;
      delete sel.search;
      // #3446 / #3517: Bidirectionally expand SAP Naming Center terms (including
      // codenames like "Steampunk" and approved abbreviations), pull high-confidence
      // KG + semantic-embedding recall slugs when enabled, and apply separator-normalized
      // word-boundary / prefix search.
      const {
        tokens,
        variantTokens,
        kgFragment,
        communityFragment,
        semanticFragment,
      } = await applyNamingAwareSearch(req.query, phrase, { req, includeCommunity: true });

      attachSearchRank(req.query, tokens, kgFragment, communityFragment, {
        variantTokens,
        semanticFragment,
      });
    });

    /**
     * MCP curated tool: fuzzy full-text search across published tutorials.
     *
     * @param query      Search terms (word-boundary matching, stopword-filtered).
     * @param tags       Optional exact-match filter on tutorial primary tag.
     * @param experience Optional experience-level filter.
     * @param limit      Max results (default 10, hard max 100).
     * @returns          Array of { slug, title, snippet, tags } ordered by relevance.
     */
    this.on('search_tutorials', async (req) => {
      const { query, tags, experience } = req.data;
      const limit = Math.min(Math.max(req.data.limit ?? 10, 1), 100);

      const { SearchableItems } = this.entities;
      const q = SELECT.from(SearchableItems)
        .columns('slug', 'title', 'description', 'primaryTag', 'experienceTag')
        .limit(limit)
        .where({ taskType: 'TUTORIAL' });

      // Apply word-boundary + Naming Center + KG/semantic recall across
      // title/description/primaryTag/tagBag. Reuses the exact same predicate
      // and rank builder as OData SearchableItems so match/rank semantics stay
      // identical across Navigator, facets, and MCP.
      if (query) {
        const {
          tokens,
          variantTokens,
          kgFragment,
          semanticFragment,
        } = await applyNamingAwareSearch(q, query, { req });
        attachSearchRank(q, tokens, kgFragment, '', {
          variantTokens,
          semanticFragment,
        });
      }

      // Clamp caller-controlled `tags` before it reaches the CQN builder.
      // Anonymous MCP callers control this array; an unbounded {in: tags}
      // emits one bound param per element and blows the HANA packet size
      // (same defect class as #1103/#1108/#1110). 50 is well above any
      // legitimate tag-filter use.
      const tagList = Array.isArray(tags) ? tags.slice(0, 50) : [];
      if (tagList.length) q.where({ primaryTag: { in: tagList } });
      if (experience)     q.where({ experienceTag: experience });

      const rows = await cds.db.run(q);
      // #2631: drop any hit whose slug has no servable content in ContentCurrent
      // (soft-deleted / unpublished — the /tutorials/<slug> link would 404).
      // Fail-open inside the helper keeps results if the check itself errors.
      const servable = await filterServableSlugs(cds.db, rows.map(r => r.slug));
      return rows
        .filter(r => servable.has((r.slug ?? '').toLowerCase()))
        .map(r => ({
          slug:    (r.slug ?? '').toLowerCase(),
          title:   r.title ?? '',
          snippet: (r.description ?? '').slice(0, 240),
          tags:    r.primaryTag ? [r.primaryTag] : [],
        }));
    });

    /**
     * MCP curated tool: list published missions with tutorial counts.
     *
     * @param tags  Optional primaryTag filter (any-match).
     * @param limit Max results (default 20, hard max 50).
     * @returns     Array of { slug, title, description, tutorialCount } ordered by title.
     */
    this.on('list_missions', async (req) => {
      const { tags } = req.data;
      const limit = Math.min(Math.max(req.data.limit ?? 20, 1), 50);
      const { Missions, CompletionPaths, CompletionPathItems } = cds.entities('com.sap.developers.ims');

      const mq = SELECT.from(Missions)
        .columns('ID', 'slug', 'title', 'description')
        .where({ published: true })
        .orderBy('title asc')
        .limit(limit);

      // Clamp caller-controlled `tags` (anonymous MCP surface) — see the
      // note in search_tutorials. Prevents an unbounded {in: tags} from
      // blowing the HANA packet size.
      const tagList = Array.isArray(tags) ? tags.slice(0, 50) : [];
      if (tagList.length) mq.where({ primaryTag: { in: tagList } });

      const missions = await cds.db.run(mq);
      if (!missions.length) return [];

      // Two-query approach: avoid fragile CQL aggregate JOIN on SQLite.
      // Fetch CompletionPathItems counts grouped by mission_ID via
      // CompletionPaths (which carries the mission_ID foreign key).
      const missionIds = missions.map(m => m.ID);
      const paths = await cds.db.run(
        SELECT.from(CompletionPaths)
          .columns('ID', 'mission_ID')
          .where({ mission_ID: { in: missionIds } })
      );
      const pathIds = paths.map(p => p.ID);
      const countByMission = new Map(missionIds.map(id => [id, 0]));
      if (pathIds.length) {
        const items = await cds.db.run(
          SELECT.from(CompletionPathItems)
            .columns('path_ID')
            .where({ path_ID: { in: pathIds }, taskType: 'TUTORIAL' })
        );
        for (const path of paths) {
          const n = items.filter(i => i.path_ID === path.ID).length;
          countByMission.set(path.mission_ID, (countByMission.get(path.mission_ID) ?? 0) + n);
        }
      }

      return missions.map(m => ({
        slug:          (m.slug ?? '').toLowerCase(),
        title:         m.title ?? '',
        description:   m.description ?? '',
        tutorialCount: countByMission.get(m.ID) ?? 0,
      }));
    });

    /**
     * MCP curated tool: fetch a published mission by slug with ordered tutorial list.
     *
     * @param slug Mission slug (lowercased server-side; case-insensitive).
     * @returns    { slug, title, description, tutorials: [{ slug, title, order }] }
     *             or null when no published mission matches.
     */
    this.on('get_mission', async (req) => {
      const slug = (req.data.slug ?? '').toLowerCase();
      if (!slug) return null;

      const { Missions, CompletionPaths, CompletionPathItems } = cds.entities('com.sap.developers.ims');

      // slug-canonical: pre-canonicalized
      const mission = await SELECT.one.from(Missions)
        .columns('ID', 'slug', 'title', 'description')
        // slug-canonical: pre-canonicalized
        .where({ slug, published: true });
      if (!mission) return null;

      // Two-query pattern (mirrors list_missions): fetch paths for this mission,
      // then items in those paths filtered to TUTORIAL taskType only.
      const paths = await cds.db.run(
        SELECT.from(CompletionPaths)
          .columns('ID')
          .where({ mission_ID: mission.ID })
      );
      const pathIds = paths.map(p => p.ID);

      let tutorials = [];
      if (pathIds.length) {
        const items = await cds.db.run(
          SELECT.from(CompletionPathItems)
            .columns('tutorial_ID', 'itemOrder')
            .where({ path_ID: { in: pathIds }, taskType: 'TUTORIAL' })
            .orderBy('itemOrder asc')
        );
        if (items.length) {
          const tutorialIds = items.map(i => i.tutorial_ID).filter(Boolean);
          if (tutorialIds.length) {
            const { Tutorials } = cds.entities('com.sap.developers.ims');
            const tutRows = await cds.db.run(
              SELECT.from(Tutorials)
                .columns('ID', 'slug', 'title', 'status', 'visibility')
                .where({ ID: { in: tutorialIds } })
            );
            // Drop soft-deleted (INACTIVE) and ROLE_GATED tutorials so anonymous
            // MCP callers never see tombstones or pre-release items. Match
            // views.cds semantics: ACTIVE = (status is null OR status = 'ACTIVE').
            const isActive = (s) => s == null || s === 'ACTIVE';
            const canSeePreRelease = Boolean(req.user?.is?.('Tutorial.PreRelease'));
            const isVisible = (v) => canSeePreRelease || (v ?? null) !== 'ROLE_GATED';
            const tutMap = new Map(
              tutRows.filter(t => isActive(t.status) && isVisible(t.visibility ?? t.VISIBILITY)).map(t => [t.ID, t]),
            );
            tutorials = items
              .map(i => {
                const tut = tutMap.get(i.tutorial_ID);
                if (!tut) return null;
                return {
                  slug:  (tut.slug ?? '').toLowerCase(),
                  title: tut.title ?? '',
                  order: i.itemOrder ?? 0,
                };
              })
              .filter(Boolean);
          }
        }
      }

      return {
        slug:        (mission.slug ?? '').toLowerCase(),
        title:       mission.title ?? '',
        description: mission.description ?? '',
        tutorials,
      };
    });

    /**
     * MCP curated tool: fetch an ACTIVE tutorial by slug with ordered step list.
     *
     * @param slug  Tutorial slug (case-insensitive; lowercased server-side).
     * @returns     { slug, title, description, tags, steps } or null when
     *              the slug is empty, unknown, or the tutorial is INACTIVE.
     */
    this.on('get_tutorial', async (req) => {
      const slug = (req.data.slug ?? '').toLowerCase();
      if (!slug) return null;

      const { Tutorials, Steps } = cds.entities('com.sap.developers.ims');

      // slug-canonical: pre-canonicalized
      const tutorial = await SELECT.one.from(Tutorials)
        .columns('ID', 'slug', 'title', 'description', 'primaryTag', 'visibility')
        // slug-canonical: pre-canonicalized
        .where({ slug, status: 'ACTIVE' });
      if (!tutorial) return null;
      if ((tutorial.visibility ?? tutorial.VISIBILITY) === 'ROLE_GATED' && !req.user?.is?.('Tutorial.PreRelease')) {
        return null;
      }

      const stepRows = await cds.db.run(
        SELECT.from(Steps)
          .columns('stepOrder', 'title')
          .where({ tutorial_ID: tutorial.ID, status: 'ACTIVE' })
          .orderBy('stepOrder asc')
      );

      return {
        slug:        (tutorial.slug ?? '').toLowerCase(),
        title:       tutorial.title ?? '',
        description: tutorial.description ?? '',
        tags:        tutorial.primaryTag ? [tutorial.primaryTag] : [],
        steps:       stepRows.map(s => ({ number: s.stepOrder, title: s.title ?? '' })),
      };
    });

    this.on('getFacets', async (req) => {
      const { search, taskTypes, experience, products, isNewCutoffISO } = req.data;

      // CAP's .search() composed with .groupBy() over a UNION ALL view emits
      // SQL that returns empty groups on HANA (chip counts came back as 0
      // while the same .search() against the entity returned 500+ rows).
      // Fetch the filtered set once and bucket in Node — the result set is
      // already capped by the search predicate and we only need three small
      // dimensions, so this is cheap and avoids the broken composition.
      let q = SELECT.from(SearchableItems).columns('taskType', 'experienceTag', 'primaryTag');
      // Shares the cached, single-flight KG + semantic recall signals with
      // SearchableItems so facet chip counts stay in lock-step with the cards
      // without paying a duplicate embed or cosine scan.
      if (search) await applyNamingAwareSearch(q, search, { req });
      if (taskTypes?.length) q.where({ taskType: { in: taskTypes } });
      if (experience?.length) q.where({ experienceTag: { in: experience } });
      if (products?.length) q.where({ primaryTag: { in: products } });
      if (isNewCutoffISO) q.where`createdAt > ${isNewCutoffISO}`;
      const rows = await q;

      const bump = (map, key) => {
        if (!key) return;
        map.set(key, (map.get(key) ?? 0) + 1);
      };
      const typeMap = new Map();
      const expMap = new Map();
      const tagMap = new Map();
      for (const r of rows) {
        bump(typeMap, r.taskType);
        bump(expMap, r.experienceTag);
        bump(tagMap, r.primaryTag);
      }

      const toArr = (m) => [...m.entries()].map(([name, count]) => ({ name, count }));
      const tagCounts = toArr(tagMap).sort((a, b) => b.count - a.count).slice(0, 20);

      return {
        totalCount: rows.length,
        typeCounts: toArr(typeMap),
        experienceCounts: toArr(expMap),
        tagCounts,
      };
    });

    // (#1105 Task 13) Anonymous get_tutorial_step — reuses the DeveloperService
    // handler symbol. Published tutorial HTML is public; no auth required
    // (@requires:'any' on the CDS declaration in search-service-mcp.cds).
    this.on('get_tutorial_step', handleGetTutorialStep);

    // Tier 2 MCP tool — anonymous public search over the CommunityEvents
    // catalog (@requires:'any' in search-service-mcp.cds).
    this.on('search_events', handleSearchEvents);

    // Tier 2 MCP tool — anonymous public search over the TechEd 2026 session
    // catalog (@requires:'any' in search-service-mcp.cds).
    this.on('search_teched', handleSearchTechEd);

    // Tier 2 MCP tool — anonymous public search over the external-channels
    // catalog (@requires:'any' in search-service-mcp.cds).
    this.on('search_channels', handleSearchChannels);

    // #2246 — public anonymous semantic/vector search. The caller sends TEXT;
    // the server embeds it and returns scored content references (never vectors).
    // Gated by ChatSettings.semanticSearchEnabled (503 when off) and per-IP rate
    // limited here so both the OData /search and MCP /mcp/search mounts are
    // covered. Fails open ([]) on unexpected retrieval errors.
    this.on('semantic_search', async (req) => {
      const settings = await readChatSettings();
      if (!settings.semanticSearchEnabled) {
        return req.reject(503, 'Semantic search is not enabled.');
      }

      const ip = clientIpOf(req);
      try {
        const limiter = await getSemanticLimiter();
        limiter.check(ip);
      } catch (err) {
        if (err instanceof IpRateLimitError) {
          const retryAfter = err.retryAfterSec;
          try { req.http?.res?.set?.('Retry-After', String(retryAfter)); } catch { /* best-effort */ }
          return req.reject(429, `Rate limit exceeded. Retry after ${retryAfter}s.`);
        }
        throw err;
      }

      const { query, corpus, topK, minScore } = req.data;
      try {
        return await semanticSearch({
          query,
          corpus,
          topK: clampTopK(topK ?? settings.embeddingTopK ?? 5),
          minScore,
          settings,
        });
      } catch (err) {
        LOG.warn('semantic_search failed, returning []:', err.message);
        return [];
      }
    });

    // #3384 Phase 4 / #3446 — public anonymous SAP terminology lookup.
    // Strictly uses `audience: 'public'` so internal author-only brand guidance is
    // never exposed. Runs fast lexical lookup first (zero AI Core cost); only falls
    // back to vector similarity when lexical returns 0 matches AND
    // ChatSettings.semanticSearchEnabled is ON AND the caller is within the per-IP
    // semantic rate limit (fail-open to [] when off or rate-limited).
    this.on('lookup_sap_term', async (req) => {
      const { query, limit = 10 } = req.data || {};
      if (!query || typeof query !== 'string' || !query.trim()) return [];
      const clampedLimit = Math.min(Math.max(Number(limit) || 10, 1), 50);
      try {
        const lexicalHits = await lookupNamingTerms({
          query,
          limit: clampedLimit,
          audience: 'public',
          includeVectorFallback: false,
        });
        if (lexicalHits.length > 0) return lexicalHits;

        const settings = await readChatSettings();
        if (!settings.semanticSearchEnabled) return [];

        const ip = clientIpOf(req);
        try {
          const limiter = await getSemanticLimiter();
          limiter.check(ip);
        } catch (err) {
          if (err instanceof IpRateLimitError) {
            return [];
          }
          throw err;
        }

        return await lookupNamingTerms({
          query,
          limit: clampedLimit,
          audience: 'public',
          includeVectorFallback: true,
        });
      } catch (err) {
        LOG.warn('lookup_sap_term failed, returning []:', err.message);
        return [];
      }
    });

    // #3477 Step 5 — Anonymous MCP prompt grounding & deterministic blueprint (0 LLM tokens).
    this.on('analyze_and_ground_sap_prompt', async (req) => {
      if (!isFlagEnabled('PROMPT_OPTIMIZER_ENABLED')) {
        return req.reject(503, 'Prompt Optimizer is currently disabled.');
      }

      const ip = clientIpFrom(req?._?.req || req);
      const rl = await checkSharedRateLimit({
        tier: 'anon',
        clientKey: ip,
        routeClass: 'promptOptimizerAnalyze',
        windowMs: 60_000,
        max: ANALYZE_RATE_LIMIT_PER_MIN,
      });
      if (!rl.allowed) {
        return req.reject(429, `Rate limit exceeded for analyze_and_ground_sap_prompt. Retry after ${rl.retryAfterSec}s.`);
      }

      try {
        const res = await runAnalyzePipeline(req.data || {});
        return {
          targetRuntime: res.targetRuntime,
          synthesisMode: res.synthesisMode,
          namingFixes: res.namingFixes.map((f) => ({
            kind: f.kind,
            confidence: f.confidence,
            matchedText: f.matchedText,
            replacementText: f.replacementText,
            firstMentionText: f.firstMentionText,
            canonicalName: f.canonicalName,
            requestId: f.requestId,
            line: f.line,
            column: f.column,
            source: f.source,
            applied: Boolean(f.applied),
          })),
          detectedFacets: res.detectedFacets,
          appliedFacets: res.appliedFacets,
          concepts: res.concepts,
          prerequisites: res.prerequisites,
          groundedFrom: res.groundedFrom,
          structuredBlueprintMarkdown: res.optimizedPromptMarkdown,
          structuredBlueprintXml: res.optimizedPromptXml,
          jouleBundle: res.jouleBundle,
          variables: res.variables,
          rationales: res.rationales,
          qualityScore: res.qualityScore,
        };
      } catch (err) {
        if (err?.status === 400) return req.reject(400, err.message);
        LOG.warn('analyze_and_ground_sap_prompt failed:', err?.message || err);
        return req.reject(500, 'Prompt grounding failed.');
      }
    });

    return super.init();
  }
}
