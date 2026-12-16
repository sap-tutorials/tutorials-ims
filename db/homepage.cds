namespace com.sap.developers.ims;

using { managed, cuid } from '@sap/cds/common';
using { com.sap.developers.ims.external as ext } from './external-content';

// Source-of-truth for every shelf entry on the new homepage and verb sub-pages.
// Spec: docs/superpowers/specs/2026-06-27-639-developer-homepage-design.md §10.1

type HomepageVerb : String enum {
  // (#1029) MODEL is the data-platform verb — HANA Cloud, Datasphere,
  // Business Data Cloud, SAC. Slotted between INTEGRATE and OPERATE
  // (sortOrder 35) so the spine reads app → integration → data-as-product
  // → run → AI → community. CAP CDS stays under BUILD (app-modeling).
  LEARN; BUILD; INTEGRATE; MODEL; OPERATE; AI; CONNECT;
}

type HomepageShelf : String enum {
  START_HERE; REFERENCE; TOOLS; KEEP_CURRENT;
}

type HomepageBadge : String enum {
  NEW; UPDATED; HIDDEN_GEM; THIRD_PARTY;
}

type HomepageLinkStatus : String enum {
  OK; BROKEN; SLOW; UNKNOWN;
}

// (#759) Authoring lifecycle for explainer content. AI bulk-fill skips
// REVIEWED rows; per-row regenerate works on all statuses (with confirm
// dialog for REVIEWED). Spec §2.1.
type AuthoringStatus : String enum {
  BLANK;      // never seeded
  AI_SEEDED;  // last write was the AI generator
  REVIEWED;   // human has confirmed; bulk-fill skips
}

@assert.unique.verbUrl: [verb, url]
entity HomepageShelves : cuid, managed {
  verb        : HomepageVerb       @mandatory @assert.range;
  shelf       : HomepageShelf      @mandatory @assert.range;
  sortOrder   : Integer            default 100;
  title       : String(120)        @mandatory;
  url         : String(500)        @mandatory;
  description : String(280);
  badge       : HomepageBadge      @assert.range;
  isExternal  : Boolean            default true;
  isActive    : Boolean            default true;
  // (#1651) When true the destination requires a sign-in before it is
  // usable — the directory footer + verb sub-pages render a padlock
  // affordance so visitors know a logon is expected. Admin-editable;
  // deliberately absent from the seed CSV (like linkStatus/lastChecked)
  // so an HDI redeploy never wipes admin-curated values.
  requiresLogin : Boolean          default false;
  lastChecked : Timestamp;
  linkStatus  : HomepageLinkStatus default 'UNKNOWN' @assert.range;
  // Admin override for the automated link-health check. When set, the job
  // applies this value to linkStatus without fetching the URL, silencing
  // false-BROKEN alerts on auth-gated, geo-restricted, or bot-detecting URLs.
  // (#1726) The /build/homepage-shelves feed ALSO coalesces this over
  // linkStatus at bake time, so an admin-pinned override takes effect on the
  // catalog rebuild the save triggers — not only after the next nightly run.
  // Clear (set to null) to re-enable automatic detection on the next run.
  linkStatusOverride : HomepageLinkStatus @assert.range;
  // (#759) Explainer content — see spec §2.4. tagline + whyItMatters
  // fill the popover; description stays as a third paragraph for
  // graceful fallback during phased rollout.
  tagline         : String(140);
  whyItMatters    : String(800);
  authoringStatus : AuthoringStatus default 'BLANK' @assert.range;
  // (#763) Persona tag scoring — see design §5.1.
  // Grammar: '<field>:<value>' drawn from PROFILE_VOCAB
  //   role:{developer,architect,sysadmin,student}
  //   deployment:{cloud,onprem}
  //   cloud:{btp,aws,azure,gcp,alibaba,oracle,ibm}
  // Save-time validator in srv/admin-service.js rejects typos.
  personaTags   : array of String(40);
  personaWeight : Integer default 0;
  personaHidden : array of String(40);
}

// Hand-curated map of legacy URLs → new URLs. Approuter fetches via
// /api/redirects/active and refreshes hourly. Spec §10.2.
@assert.unique.fromPath: [fromPath]
entity LegacyRedirects : cuid, managed {
  fromPath   : String(500) @mandatory;
  toPath     : String(500) @mandatory;
  statusCode : Integer     default 301;
  isPattern  : Boolean     default false;
  isActive   : Boolean     default true;
  hitCount   : Integer     default 0;
}

// Runtime homepage feature config (singleton). Auto-init handler in
// srv/admin-service.js inserts a default row on first read (matches the
// existing pattern for ChatSettings et al.).
// Spec §17 resolution 3.
entity HomepageConfig : cuid, managed {
  developerNewsPlaylistId : String(64);  // YouTube playlist ID for the featured Friday show
  videoBandEnabled        : Boolean default true;
  eventsBandEnabled       : Boolean default true;
  communityLaneEnabled    : Boolean default true;
  // (#763) Kill switch for the personalized-homepage feature.
  // Default false at first migration so a deploy doesn't flip the page
  // for every signed-in user; admin enables via /admin-ui/#homepage.
  personalizationEnabled  : Boolean default false;
  // #1030 — feature flag for the auto-pulled events band. When false, the
  // endpoint falls back to reading the legacy manually-curated `Events` entity
  // (the pre-#1030 behavior), giving us a redeploy-free rollback path.
  eventsBandAutoPullEnabled : Boolean default true;
  // (#1031) Video band tuning knobs. Total tiles = anchor + rotation (deduped
  // by youtubeVideoId). Set videoBandRotationCount = 0 to disable the
  // popularity slots while keeping the band otherwise unchanged.
  videoBandAnchorCount        : Integer default 3;
  videoBandRotationCount      : Integer default 3;
  videoBandRotationWindowDays : Integer default 90;
  // #1034 SAP News developer-relevance filter rollout flag. Two-layer with
  // env HOMEPAGE_NEWS_RELEVANCE_ENABLED: either falsy → legacy pass-through.
  newsRelevanceEnabled    : Boolean default false;
  // Public site base URL used by the homepage link-health job to resolve
  // root-relative shelf / For-You links (e.g. /missions/) into absolute URLs
  // before the reachability probe. Node's fetch() rejects relative URLs, so
  // without a base every internal link was falsely reported BROKEN. Blank →
  // the job falls back to https://developers.sap.com. Set per-space (e.g. the
  // DEV approuter URL) via /admin-ui/#homepage.
  publicBaseUrl           : String(500);
  // (#3474) Two-tier WYSIWYG Homepage Editor publish policy.
  // Default false: only SuperAdmin may publish/schedule/rollback live layouts.
  // SuperAdmin write-guard enforced in srv/admin-service.js.
  editorAllowAdminPublish : Boolean default false;
  // (#3474) Runtime kill switch for WYSIWYG layout engine rendering.
  // When false, Hugo and CAP fall back cleanly to legacy partials.
  layoutEngineEnabled     : Boolean default true;
}

// (#759) Per-verb explainer content. Cardinality is fixed (6 rows, one
// per HomepageVerb enum value). The admin Fiori app (PR 3) hides
// Create/Delete actions and renders verbKey read-only; the DB schema
// itself is open and admin-mutable. Spec §2.2.
@assert.unique.verbKey: [verbKey]
entity VerbDefinitions : cuid, managed {
  verbKey         : HomepageVerb @mandatory @assert.range;
  label           : String(40)   @mandatory;
  iconName        : String(40);
  sortOrder       : Integer      default 100;
  tagline         : String(140);
  whyItMatters    : String(800);
  authoringStatus : AuthoringStatus default 'BLANK' @assert.range;
}

// (#759) Per-shelf-category explainer content. Cardinality is fixed
// (4 rows, one per HomepageShelf enum value). Content is shared across
// all 7 verb sub-pages — REFERENCE means the same thing on /learn/ and
// /operate/. The admin Fiori app (PR 3) enforces the fixed cardinality;
// the DB schema itself is open. Spec §2.3.
@assert.unique.shelfKey: [shelfKey]
entity ShelfDefinitions : cuid, managed {
  shelfKey        : HomepageShelf @mandatory @assert.range;
  label           : String(40)    @mandatory;
  // (#1039) Optional Fiori icon name (e.g. 'learning-assistant', 'document',
  // 'wrench', 'newspaper'). Rendered by the verb-page shelf header (verb
  // sub-pages `/learn/`, `/build/`, etc.) inside <ui5-icon>. Empty → no icon;
  // no default fallback glyph. Same pattern as VerbDefinitions.iconName.
  iconName        : String(40);
  sortOrder       : Integer       default 100;
  tagline         : String(140);
  whyItMatters    : String(800);
  authoringStatus : AuthoringStatus default 'BLANK' @assert.range;
}

// (#763) For-you row candidates. Distinct from HomepageShelves because
// being featured in For-you is orthogonal to being in the directory
// footer. Design §5.2.
type ForYouKind : String enum { tutorial; mission; video; blog; shelf; }

entity HomepageForYouCandidates : cuid, managed {
  kind          : ForYouKind    @mandatory @assert.range;
  targetSlug    : String(200)   @mandatory;
  title         : String(255)   @mandatory;
  description   : String(500);
  imageUrl      : String(500);
  personaTags   : array of String(40);
  personaWeight : Integer       default 0;
  personaHidden : array of String(40);
  sortOrder     : Integer       default 100;
  active        : Boolean       default true;
  linkStatus    : HomepageLinkStatus default 'UNKNOWN' @assert.range;
  lastChecked   : Timestamp;
  // Admin override — same semantics as HomepageShelves.linkStatusOverride.
  // Set to silence false-BROKEN on auth-gated / geo-restricted slugs;
  // clear to re-enable automatic detection.
  linkStatusOverride : HomepageLinkStatus @assert.range;
}
/**
 * (#1031) Materialised rotation slot set for the homepage video band.
 *
 * Rewritten every 4h by srv/jobs/reshuffle-video-rotation.js and on-demand
 * by AdminService.recomputeHomepageVideoRotation. Read by
 * HomepageService.videos() as the "popular / recently active" pool that
 * fills slots after the anchor slots.
 *
 * Sidecar pattern parallels FeaturedTopicsSnapshot (#1032), ConceptRank,
 * TutorialRank, KgIsolation.
 */
entity HomepageVideoRotation : cuid {
  video    : Association to ext.Videos @assert.notNull;
  rank     : Integer @assert.notNull;   // 1 = highest velocity in rotation
  pickedAt : Timestamp @cds.on.insert: $now;
}
