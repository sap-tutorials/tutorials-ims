// srv/lib/kg-projection.js
// Project CDS state into RDF N-Triples per the 8-predicate ontology.
// See docs/superpowers/specs/2026-06-17-knowledge-graph-design.md
// section "Ontology - predicates in the graph".
//
// Two layers:
//   - projectFromFixtures(fixtures, batchSize) - pure async generator,
//     unit-tested. Takes a pre-loaded snapshot of CDS state.
//   - projectTriples({ db, batchSize }) - production path. Loads the
//     snapshot from CDS QL, then delegates. NOT unit-tested here; the
//     hybrid test (Task 4.5) exercises it.
//
// The caller (kg-graph-rebuild.js, downstream PR 4 dispatch) wraps each
// batch in `INSERT DATA { GRAPH <kg:tutorials> { ... } }` and dispatches
// to the SPARQL client.

import { isWithinTTL } from '@tutorials/core/external-content-ttl.js';

// ---------------------------------------------------------------------------
// IRI prefixes
// ---------------------------------------------------------------------------

const KG = 'https://developers.sap.com/kg/';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const KG_CONCEPT = `${KG}Concept`;
const KG_TUTORIAL = `${KG}Tutorial`;
const KG_MISSION = `${KG}Mission`;
const KG_GROUP = `${KG}Group`;
const KG_TAG = `${KG}Tag`;
const KG_PRODUCT = `${KG}Product`;
const KG_CATEGORY = `${KG}Category`;

/**
 * Percent-encode characters that would corrupt an IRI per RFC 3986/3987.
 * Used as a defense-in-depth for slug inputs into iri{Concept,Tutorial,...}
 * helpers, since real-world tag values like 'software-product>foo' contain
 * '>' which would otherwise close the IRI at the first '>' and produce
 * invalid SPARQL.
 *
 * Reserved by RFC 3986 section 2.2: gen-delims minus '/' (we keep '/'
 * because slug segments may contain it intentionally, e.g. 'foo/bar' as
 * a hierarchical key). The full list we encode:
 *   < > " { } | ^ ` (and space)
 * Plus control chars (U+0000–U+001F, U+007F).
 *
 * `/`, `:`, `?`, `#` etc. are kept as-is — slug semantics may rely on them.
 *
 * Exported so the unit test can assert escape behaviour directly.
 */
// Characters that MUST be percent-encoded inside an IRI: control chars
// (U+0000–U+001F, U+007F), space, and the IRI-reserved set
// `< > " { } | ^ \` \\`. The class is built via new RegExp() because the
// raw character class plus a backtick is fiddly inside a JS template
// literal; a plain regex literal would also need careful escaping.
const IRI_UNSAFE_RE = new RegExp(
  '[\\u0000-\\u001F\\u007F <>"{}|^`\\\\]',
  'g'
);
export function iriEscapeSegment(s) {
  if (typeof s !== 'string') return '';
  return s.replace(IRI_UNSAFE_RE, (ch) => {
    return '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0');
  });
}

const iri = (s) => `<${s}>`;
const iriConcept = (slug) => iri(`${KG}concept/${iriEscapeSegment(slug)}`);
const iriTutorial = (slug) => iri(`${KG}tutorial/${iriEscapeSegment(slug)}`);
const iriMission = (slug) => iri(`${KG}mission/${iriEscapeSegment(slug)}`);
const iriGroup = (slug) => iri(`${KG}group/${iriEscapeSegment(slug)}`);
const iriTag = (slug) => iri(`${KG}tag/${iriEscapeSegment(slug)}`);
const iriProduct = (slug) => iri(`${KG}product/${iriEscapeSegment(slug)}`);
const iriCategory = (slug) => iri(`${KG}category/${iriEscapeSegment(slug)}`);
const iriPredicate = (name) => iri(`${KG}${name}`);

/**
 * Single source of truth for the entity-IRI prefix registry. Every entity
 * type emitted by the projection above has a matching entry here. Other
 * modules (e.g. srv/lib/kg-explore-data.js) MUST derive their type maps
 * from this constant rather than hard-coding the prefixes — otherwise a
 * new entity type can be added to the projection but forgotten in the
 * reverse-mapping at parse time, silently dropping rows (issue #446
 * code-review Fix 3).
 *
 * A lockstep unit test in test/unit/srv/kg-explore-data-iri-types.test.js
 * asserts the registry stays in sync with the 7 iri* helpers above.
 */
export const KG_IRI_PREFIXES = Object.freeze({
  tutorial: `${KG}tutorial/`,
  concept:  `${KG}concept/`,
  mission:  `${KG}mission/`,
  group:    `${KG}group/`,
  product:  `${KG}product/`,
  category: `${KG}category/`,
  tag:      `${KG}tag/`,
  'learning-journey': `${KG}learning-journey/`,
  'blog-post': `${KG}blog-post/`,
  'discovery-mission': `${KG}discovery-mission/`,
  'video': `${KG}video/`,
  'api-doc': `${KG}api-doc/`,
  'sample': `${KG}sample/`,           // Phase 4.6 (#747)
  'help-doc': `${KG}help-doc/`,       // Phase 4.7 (#748)
  'community-event': `${KG}community-event/`,   // Phase 4.8 (#765)
  'devtoberfest-session': `${KG}devtoberfest-session/`,   // #2311
  'teched-session': `${KG}teched-session/`,   // #2312
  'teched-speaker': `${KG}teched-speaker/`,   // #2312
  'teched-track':   `${KG}teched-track/`,     // #2312
});

/**
 * Phase 4 (#447) IRI helper for learning-journey content. Emission is
 * deferred to Phase 4.1 Task 2 — the helper is registered now so the
 * lockstep test and projection downstream wiring stay in sync.
 *
 * Slug is escaped per iriEscapeSegment (matches iriBlogPost / iriVideo /
 * iriDiscoveryMission / iriApiDoc and the 7 Phase 1-3 helpers above).
 * Latent today since learning-journey slugs are lowercase-only by
 * @assert.unique constraint, but defense-in-depth — see #725.
 */
export function iriLearningJourney(slug) {
  return KG_IRI_PREFIXES['learning-journey'] + iriEscapeSegment(slug);
}

/**
 * Phase 4.2 (#447): IRI helper for blog posts.
 */
export function iriBlogPost(slug) {
  return `${KG_IRI_PREFIXES['blog-post']}${iriEscapeSegment(slug)}`;
}

/**
 * Phase 4.3 (#447): IRI helper for Discovery Center missions.
 */
export function iriDiscoveryMission(slug) {
  return `${KG_IRI_PREFIXES['discovery-mission']}${iriEscapeSegment(slug)}`;
}

/**
 * Phase 4.4 (#447): IRI helper for SAP Developers YouTube videos.
 */
export function iriVideo(slug) {
  return `${KG_IRI_PREFIXES['video']}${iriEscapeSegment(slug)}`;
}

/**
 * Phase 4.5 (#746): IRI helper for api-doc content. Slug is escaped per
 * iriEscapeSegment to handle unusual api.sap.com sourceId formats (the
 * canonicalizer in srv/lib/seed-api-docs.js already lowercases and replaces
 * non-[a-z0-9_-] chars with underscore; iriEscapeSegment is defense-in-depth
 * in case a future YAML loader emits a slug with reserved IRI chars).
 */
export function iriApiDoc(slug) {
  return `${KG_IRI_PREFIXES['api-doc']}${iriEscapeSegment(slug)}`;
}

/**
 * Phase 4.6 (#747): IRI helper for code-sample content. Emission is
 * deferred to Phase 4.6 Task 2 — the helper is registered now so the
 * lockstep test and projection downstream wiring stay in sync.
 *
 * Slug is escaped per iriEscapeSegment to handle unusual GitHub
 * org/repo formats (canonicalization in srv/lib/sap-samples-fetcher.js
 * lowercases and replaces non-[a-z0-9_] chars with underscore;
 * iriEscapeSegment is defense-in-depth).
 */
export function iriSample(slug) {
  return `${KG_IRI_PREFIXES['sample']}${iriEscapeSegment(slug)}`;
}

/**
 * Phase 4.7 (#748) IRI helper for narrative documentation pages
 * (help.sap.com + cap.cloud.sap + ui5.sap.com). Slug is already
 * canonicalized to lowercase per spec §4.1; escape defensively.
 */
export function iriHelpDoc(slug) {
  return `${KG_IRI_PREFIXES['help-doc']}${iriEscapeSegment(slug)}`;
}

export function iriCommunityEvent(slug) {
  return KG_IRI_PREFIXES['community-event'] + iriEscapeSegment(slug);
}

/**
 * #2311: IRI helper for Devtoberfest Planner sessions. Slug is
 * 'dtf-<sessionCode|canonicalized-ID>' (canonicalized in the fetch job);
 * escape defensively like the other Phase-4 helpers.
 */
export function iriDevtoberfestSession(slug) {
  return KG_IRI_PREFIXES['devtoberfest-session'] + iriEscapeSegment(slug);
}

/**
 * #2312: IRI helpers for SAP TechEd 2026 sessions, speakers, and tracks.
 * Slugs are kebab-case stable ids assigned at ingest (see db/external/teched.cds);
 * escape defensively like the other Phase-4 helpers.
 */
export function iriTechEdSession(slug) {
  return KG_IRI_PREFIXES['teched-session'] + iriEscapeSegment(slug);
}

export function iriTechEdSpeaker(slug) {
  return KG_IRI_PREFIXES['teched-speaker'] + iriEscapeSegment(slug);
}

export function iriTechEdTrack(slug) {
  return KG_IRI_PREFIXES['teched-track'] + iriEscapeSegment(slug);
}

/**
 * Escape a string literal per the N-Triples grammar. Returns the escaped
 * BODY (without the surrounding quotes). Order of replacements matters:
 * backslash MUST be escaped first.
 *
 * https://www.w3.org/TR/n-triples/#grammar-production-STRING_LITERAL_QUOTE
 */
function escapeLiteral(s) {
  if (s == null) return '';
  return String(s)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
}

/** Build an N-Triples line ending in ` .`. */
function triple(subject, predicate, object) {
  return `${subject} ${predicate} ${object} .`;
}

/** Build a literal-object triple. */
function literalTriple(subject, predicate, value) {
  return `${subject} ${predicate} "${escapeLiteral(value)}" .`;
}

// ---------------------------------------------------------------------------
// Pure projection from a fixture snapshot
// ---------------------------------------------------------------------------

/**
 * Pure async generator that yields batches of N-Triples strings from a
 * pre-loaded CDS-state snapshot.
 *
 * Fixture shape:
 *   {
 *     concepts: [{ slug, name, description, status }],
 *     links: [
 *       { tutorial_slug, predicate:'teaches', concept_slug },
 *       { tutorial_slug, predicate:'extends', extendsTutorial_slug }
 *     ],
 *     edges: [{ source_slug, target_slug, predicate, status }],
 *     tutorials: [{ slug, missions: [missionSlug,...], tags: [tagSlug,...] }],
 *     missions: [{ slug, group_slug, categories: [categorySlug,...] }],
 *     coCompletions: { tutorialSlug: [{ slug, score }, ...] },
 *   }
 *
 * Filtering rules from the spec:
 *   - Only ACTIVE Concepts emit triples (and gate :teaches links).
 *   - Only ACTIVE ConceptEdges emit triples.
 *   - :aboutProduct is derived from tags matching ^software-product>.
 *
 * Batching: when the buffer hits `batchSize`, yield the full batch and
 * reset. Final partial batch is yielded at the end.
 */
export async function* projectFromFixtures(fixtures, batchSize = 5000) {
  const {
    concepts = [],
    links = [],
    edges = [],
    tutorials = [],
    missions = [],
    groups = [],
    tags = [],
    categories = [],
    coCompletions = {},
  } = fixtures || {};

  // Pre-compute the set of ACTIVE concept slugs so :teaches and :requires
  // can drop links that point at MERGED / VETOED concepts cheaply.
  const activeConcepts = new Set(
    concepts.filter((c) => c.status === 'ACTIVE').map((c) => c.slug)
  );

  const tagLabelBySlug = new Map(
    (tags || []).filter((t) => t && t.name).map((t) => [t.name, t.label || t.name])
  );
  const groupTitleBySlug = new Map(
    (groups || []).filter((g) => g && g.slug).map((g) => [g.slug, g.title || g.slug])
  );
  const categoryLabelBySlug = new Map(
    (categories || []).filter((c) => c && c.slug).map((c) => [c.slug, c.label || c.slug])
  );

  let buffer = [];

  // Section 1 - ACTIVE Concepts: type, slug, name, rdfs:label
  for (const c of concepts) {
    if (c.status !== 'ACTIVE') continue;
    buffer.push(triple(iriConcept(c.slug), iri(RDF_TYPE), iri(KG_CONCEPT)));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    buffer.push(literalTriple(iriConcept(c.slug), iriPredicate('slug'), c.slug));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    if (c.name != null) {
      buffer.push(literalTriple(iriConcept(c.slug), iriPredicate('name'), c.name));
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
      buffer.push(literalTriple(iriConcept(c.slug), iri(RDFS_LABEL), c.name));
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    }
  }

  // Section 2 - TutorialConceptLinks
  for (const l of links) {
    if (l.predicate === 'teaches') {
      // Drop if the concept is not ACTIVE. The extractor stores the link
      // even when the concept is later VETOED/MERGED; the projection is
      // the gate.
      if (!activeConcepts.has(l.concept_slug)) continue;
      buffer.push(
        triple(iriTutorial(l.tutorial_slug), iriPredicate('teaches'), iriConcept(l.concept_slug))
      );
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    } else if (l.predicate === 'extends') {
      buffer.push(
        triple(iriTutorial(l.tutorial_slug), iriPredicate('extends'), iriTutorial(l.extendsTutorial_slug))
      );
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    }
  }

  // Section 3 - ConceptEdges (requires, relatedTo)
  for (const e of edges) {
    if (e.status !== 'ACTIVE') continue;
    // If activeConcepts is populated, drop edges whose endpoints aren't
    // in it - those would project to dangling concept IRIs. When the set
    // is empty (test fixtures may omit concepts), be permissive.
    if (activeConcepts.size > 0) {
      if (!activeConcepts.has(e.source_slug) || !activeConcepts.has(e.target_slug)) continue;
    }
    buffer.push(
      triple(iriConcept(e.source_slug), iriPredicate(e.predicate), iriConcept(e.target_slug))
    );
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
  }

  // Section 4 - Tutorials: rdf:type, slug, rdfs:label, partOf (mission), taggedWith, aboutProduct
  // Visibility gate (#3473): never emit UNLISTED or ROLE_GATED tutorials into the
  // public ABox graph (prevents leaking restricted tutorial titles/slugs via public SPARQL).
  const tagSlugs = new Set();
  const productSlugs = new Set();
  for (const t of tutorials) {
    if (!t || !t.slug) continue;
    if (t.visibility && t.visibility !== 'LISTED') continue;
    const tIri = iriTutorial(t.slug);
    buffer.push(triple(tIri, iri(RDF_TYPE), iri(KG_TUTORIAL)));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    buffer.push(literalTriple(tIri, iriPredicate('slug'), t.slug));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    buffer.push(literalTriple(tIri, iri(RDFS_LABEL), t.title || t.slug));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }

    for (const missionSlug of t.missions || []) {
      buffer.push(triple(tIri, iriPredicate('partOf'), iriMission(missionSlug)));
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    }
    for (const tagSlug of t.tags || []) {
      tagSlugs.add(tagSlug);
      buffer.push(triple(tIri, iriPredicate('taggedWith'), iriTag(tagSlug)));
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
      // aboutProduct: tags of shape "software-product>...". Extract the
      // suffix as the product slug.
      const m = /^software-product>(.+)$/.exec(tagSlug);
      if (m) {
        const productSlug = m[1];
        productSlugs.add(productSlug);
        buffer.push(triple(tIri, iriPredicate('aboutProduct'), iriProduct(productSlug)));
        if (buffer.length >= batchSize) { yield buffer; buffer = []; }
      }
    }
  }

  // Emit rdf:type, kg:slug, rdfs:label for referenced Tag and Product nodes (#3473).
  for (const tagSlug of tagSlugs) {
    const tagIri = iriTag(tagSlug);
    buffer.push(triple(tagIri, iri(RDF_TYPE), iri(KG_TAG)));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    buffer.push(literalTriple(tagIri, iriPredicate('slug'), tagSlug));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    buffer.push(literalTriple(tagIri, iri(RDFS_LABEL), tagLabelBySlug.get(tagSlug) || tagSlug));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
  }
  for (const productSlug of productSlugs) {
    const prodIri = iriProduct(productSlug);
    buffer.push(triple(prodIri, iri(RDF_TYPE), iri(KG_PRODUCT)));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    buffer.push(literalTriple(prodIri, iriPredicate('slug'), productSlug));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    const prodLabel = tagLabelBySlug.get(`software-product>${productSlug}`) || productSlug;
    buffer.push(literalTriple(prodIri, iri(RDFS_LABEL), prodLabel));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
  }

  // Section 5 - Missions: rdf:type, slug, rdfs:label, partOf (group), inCategory
  const groupSlugs = new Set((groups || []).filter((g) => g && g.slug).map((g) => g.slug));
  const categorySlugs = new Set((categories || []).filter((c) => c && c.slug).map((c) => c.slug));
  for (const m of missions) {
    if (!m || !m.slug) continue;
    const mIri = iriMission(m.slug);
    buffer.push(triple(mIri, iri(RDF_TYPE), iri(KG_MISSION)));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    buffer.push(literalTriple(mIri, iriPredicate('slug'), m.slug));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    buffer.push(literalTriple(mIri, iri(RDFS_LABEL), m.title || m.slug));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }

    if (m.group_slug) {
      groupSlugs.add(m.group_slug);
      buffer.push(triple(mIri, iriPredicate('partOf'), iriGroup(m.group_slug)));
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    }
    for (const categorySlug of m.categories || []) {
      categorySlugs.add(categorySlug);
      buffer.push(triple(mIri, iriPredicate('inCategory'), iriCategory(categorySlug)));
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    }
  }

  // Emit rdf:type, kg:slug, rdfs:label for Group and Category nodes (#3473).
  for (const groupSlug of groupSlugs) {
    const gIri = iriGroup(groupSlug);
    buffer.push(triple(gIri, iri(RDF_TYPE), iri(KG_GROUP)));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    buffer.push(literalTriple(gIri, iriPredicate('slug'), groupSlug));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    buffer.push(literalTriple(gIri, iri(RDFS_LABEL), groupTitleBySlug.get(groupSlug) || groupSlug));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
  }
  for (const categorySlug of categorySlugs) {
    const catIri = iriCategory(categorySlug);
    buffer.push(triple(catIri, iri(RDF_TYPE), iri(KG_CATEGORY)));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    buffer.push(literalTriple(catIri, iriPredicate('slug'), categorySlug));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    buffer.push(literalTriple(catIri, iri(RDFS_LABEL), categoryLabelBySlug.get(categorySlug) || categorySlug));
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
  }

  // Section 6 - Top-N co-completions (Tutorial -> Tutorial)
  // TODO(spec): the spec mentions a weight on :coCompletedWith. N-Triples
  // is plain (subject, predicate, object) so a weight needs reification or
  // a named-graph carrier. PR 5's neighborhood SPARQL re-ranks externally,
  // so Phase 1 emits the bare connection only. Revisit when Phase 2 needs
  // the weight in-graph.
  //
  // Phase 3 (issue #446) adds k-anonymity at the projection layer
  // (spec §2.3): drop edges whose raw co-completion count is below K=10.
  // The predicate is a binary edge (no count carried in the triple), so
  // the gate alone is sufficient protection — raw counts never reach RDF.
  // Flatten the {source: [{slug, score}]} map into per-edge rows and
  // delegate to buildCoCompletionTriples so the gate is unit-testable in
  // isolation.
  const coRows = [];
  for (const sourceSlug of Object.keys(coCompletions)) {
    for (const item of coCompletions[sourceSlug] || []) {
      const targetSlug = item && item.slug;
      if (!targetSlug) continue;
      coRows.push({ sourceSlug, targetSlug, count: item.score ?? 0 });
    }
  }
  for (const t of buildCoCompletionTriples(coRows)) {
    buffer.push(t);
    if (buffer.length >= batchSize) { yield buffer; buffer = []; }
  }

  // Section 7 — Phase 4.1 (#447) learning-journey triples. Optional input:
  // when the fixture omits the learning-journey sections (Phase 1-3 tests),
  // emission is silently skipped.
  const { journeys = [], links: journeyLinks = [], prereqs: journeyPrereqs = [] } =
    (fixtures && fixtures.learningJourneys) || {};
  if (journeys.length > 0) {
    for (const t of buildLearningJourneyTriples({
      journeys, links: journeyLinks, prereqs: journeyPrereqs,
    })) {
      buffer.push(t);
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    }
  }

  // Section 8 — Phase 4.2 (#447) blog-post triples. Same optional shape
  // as section 7: when the fixture omits blog posts, emission is skipped.
  const { posts: blogPosts = [], links: blogPostLinks = [] } =
    (fixtures && fixtures.blogPosts) || {};
  if (blogPosts.length > 0) {
    for (const t of buildBlogPostTriples({ posts: blogPosts, links: blogPostLinks })) {
      buffer.push(t);
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    }
  }

  // Section 9 — Phase 4.3 (#447) discovery-mission triples. Same optional
  // shape as sections 7-8: when the fixture omits discovery missions,
  // emission is skipped.
  const { missions: dmRows = [], links: dmLinks = [] } =
    (fixtures && fixtures.discoveryMissions) || {};
  if (dmRows.length > 0) {
    for (const t of buildDiscoveryMissionTriples({ missions: dmRows, links: dmLinks })) {
      buffer.push(t);
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    }
  }

  // Section 10 — Phase 4.4 (#447) video triples. Same optional shape as
  // sections 7-9: when the fixture omits videos, emission is skipped.
  const { videos: videoRows = [], links: videoLinks = [] } =
    (fixtures && fixtures.videos) || {};
  if (videoRows.length > 0) {
    for (const t of buildVideoTriples({ videos: videoRows, links: videoLinks })) {
      buffer.push(t);
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    }
  }

  // Section 11 — Phase 4.5 (#746) api-doc triples. Same optional shape as
  // sections 7-10: when the fixture omits api-docs, emission is skipped.
  const { apiDocs: apiDocRows = [], links: apiDocLinks = [] } =
    (fixtures && fixtures.apiDocs) || {};
  if (apiDocRows.length > 0) {
    for (const t of buildApiDocTriples({ apiDocs: apiDocRows, links: apiDocLinks })) {
      buffer.push(t);
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    }
  }

  // Section 12 — Phase 4.6 (#747) sample triples. Same optional shape as
  // sections 7-11: when the fixture omits samples, emission is skipped.
  const { samples: sampleRows = [], links: sampleLinks = [] } =
    (fixtures && fixtures.samples) || {};
  if (sampleRows.length > 0) {
    for (const t of buildSampleTriples({ samples: sampleRows, links: sampleLinks })) {
      buffer.push(t);
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    }
  }

  // Section 13 — Phase 4.7 (#748) help-doc triples. Same optional shape as
  // sections 7-12: when the fixture omits helpDocs, emission is skipped.
  const { helpDocs: helpDocRows = [], links: helpDocLinks = [] } =
    (fixtures && fixtures.helpDocs) || {};
  if (helpDocRows.length > 0) {
    for (const t of buildHelpDocTriples({ helpDocs: helpDocRows, links: helpDocLinks })) {
      buffer.push(t);
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    }
  }

  // Section 14 — Phase 4.8 (#765) community-event triples. Same optional
  // shape: when the fixture omits communityEvents, emission is skipped.
  const { events: eventRows = [], links: eventLinks = [] } =
    (fixtures && fixtures.communityEvents) || {};
  if (eventRows.length > 0) {
    for (const t of buildCommunityEventTriples({ events: eventRows, links: eventLinks })) {
      buffer.push(t);
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    }
  }

  // Section 15 — #2311 Devtoberfest-session triples. Same optional shape:
  // when the fixture omits devtoberfestSessions, emission is skipped.
  const { sessions: dtfSessionRows = [], links: dtfSessionLinks = [] } =
    (fixtures && fixtures.devtoberfestSessions) || {};
  if (dtfSessionRows.length > 0) {
    for (const t of buildDevtoberfestSessionTriples({ sessions: dtfSessionRows, links: dtfSessionLinks })) {
      buffer.push(t);
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    }
  }

  // Section 16 — #2312 TechEd-session triples. Same optional shape: when the
  // fixture omits techedSessions, emission is skipped.
  const {
    sessions: teSessionRows = [], links: teSessionLinks = [],
    tracks: teTrackRows = [], speakers: teSpeakerRows = [],
  } = (fixtures && fixtures.techedSessions) || {};
  if (teSessionRows.length > 0) {
    for (const t of buildTechEdSessionTriples({
      sessions: teSessionRows, links: teSessionLinks,
      tracks: teTrackRows, speakers: teSpeakerRows,
    })) {
      buffer.push(t);
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    }
  }

  // Section 17 — #3480 Scoped Naming Center enrichment on linked ACTIVE
  // Concepts: public-safe metadata literals, :altLabel aliases, filtered
  // Concept↔Concept :partOfPortfolio edges (excluding generic umbrella buckets),
  // and software-product> tag ↔ Concept :canonicalConcept bridges.
  // Optional input: omitted in pre-#3480 fixtures so existing tests stay unchanged.
  if (fixtures && fixtures.conceptNaming) {
    const {
      aliases: conceptAliases = [],
      entries: namingEntries = [],
    } = fixtures.conceptNaming;
    for (const t of buildConceptNamingTriples({
      activeConcepts,
      conceptAliases,
      namingEntries,
      productSlugs: [...productSlugs],
    })) {
      buffer.push(t);
      if (buffer.length >= batchSize) { yield buffer; buffer = []; }
    }
  }

  if (buffer.length > 0) yield buffer;
}

// ---------------------------------------------------------------------------
// Co-completion k-anonymity helper (exported for unit tests)
// ---------------------------------------------------------------------------

/**
 * K-anonymity floor for :coCompletedWith projection (spec §2.3, K=10).
 *
 * Input rows: `[{ sourceSlug, targetSlug, count }, ...]`. Rows with
 * `count < 10` are dropped — the raw count never reaches the RDF graph.
 *
 * The predicate is a binary edge in the current N-Triples shape (no count
 * literal is emitted), so the drop gate alone is the structural protection.
 * If a future change adds a reified count, the FLOOR-by-10 rounding goes
 * here too.
 *
 * @param {Array<{sourceSlug: string, targetSlug: string, count: number}>} rows
 * @returns {string[]} N-Triple strings, one per surviving edge.
 */
export function buildCoCompletionTriples(rows) {
  const out = [];
  for (const r of rows || []) {
    if (!r || !r.sourceSlug || !r.targetSlug) continue;
    // `Number.isFinite` rejects NaN and ±Infinity (typeof both is 'number',
    // and every comparison with NaN is false — so `NaN < 10` is false and a
    // bare `r.count < 10` check would let NaN rows slip through).
    if (typeof r.count !== 'number' || !Number.isFinite(r.count) || r.count < 10) continue;
    out.push(
      triple(iriTutorial(r.sourceSlug), iriPredicate('coCompletedWith'), iriTutorial(r.targetSlug))
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// Phase 4.1 (#447) — Learning Journey triple builder
// ---------------------------------------------------------------------------

const KG_LEARNING_JOURNEY = `${KG}LearningJourney`;

/**
 * Emit N-Triples for Learning Journeys + their concept-cover + prerequisite
 * edges. Gated by `isWithinTTL('learning-journey', lastSeenAt)` so stale
 * rows silently drop. Triples for links/prereqs whose endpoints aren't
 * visible (TTL-filtered or not present in the input) are also silently
 * dropped.
 *
 * @param {object} args
 * @param {Array<{slug, title, lastSeenAt}>} args.journeys
 * @param {Array<{journeySlug, conceptSlug, predicate?}>} args.links
 * @param {Array<{journeySlug, prereqSlug}>} args.prereqs
 * @returns {string[]} N-Triples
 */
export function buildLearningJourneyTriples({ journeys = [], links = [], prereqs = [] } = {}) {
  const triples = [];
  const visibleJourneySlugs = new Set();

  for (const j of journeys) {
    if (!j || !j.slug) continue;
    if (!isWithinTTL('learning-journey', j.lastSeenAt)) continue;
    visibleJourneySlugs.add(j.slug);
    const subj = iriLearningJourneyNoBrackets(j.slug);
    triples.push(triple(iri(subj), iri(RDF_TYPE), iri(KG_LEARNING_JOURNEY)));
    triples.push(literalTriple(iri(subj), iri(RDFS_LABEL), j.title ?? ''));
    triples.push(literalTriple(iri(subj), iriPredicate('slug'), j.slug));
  }

  for (const link of links) {
    if (!link || !link.journeySlug || !link.conceptSlug) continue;
    if (!visibleJourneySlugs.has(link.journeySlug)) continue;
    triples.push(triple(
      iri(iriLearningJourneyNoBrackets(link.journeySlug)),
      iriPredicate(link.predicate || 'covers'),
      iriConcept(link.conceptSlug)
    ));
  }

  for (const p of prereqs) {
    if (!p || !p.journeySlug || !p.prereqSlug) continue;
    if (!visibleJourneySlugs.has(p.journeySlug)) continue;
    if (!visibleJourneySlugs.has(p.prereqSlug)) continue;
    triples.push(triple(
      iri(iriLearningJourneyNoBrackets(p.journeySlug)),
      iriPredicate('journeyPrerequisite'),
      iri(iriLearningJourneyNoBrackets(p.prereqSlug))
    ));
  }

  return triples;
}

/**
 * Inner helper: returns the raw IRI string (no surrounding `<>` brackets).
 * The existing iriLearningJourney() helper returns the bare string; the
 * `triple()` helper expects pre-bracketed strings. Wrapping with iri()
 * keeps the call sites uniform with the other sections in this file.
 */
function iriLearningJourneyNoBrackets(slug) {
  return iriLearningJourney(slug);
}

// ---------------------------------------------------------------------------
// Phase 4.2 (#447) — Blog Post triple builder
// ---------------------------------------------------------------------------

const KG_BLOG_POST = `${KG}BlogPost`;

/**
 * Emit N-Triples for BlogPosts + their concept-discusses edges. Gated by
 * `isWithinTTL('blog-post', lastSeenAt)` so stale rows silently drop.
 * Triples for links whose endpoints aren't visible (TTL-filtered or not
 * present in the input) are also silently dropped.
 *
 * @param {object} args
 * @param {Array<{slug, title, postedAt, authorName, lastSeenAt}>} args.posts
 * @param {Array<{postSlug, conceptSlug, predicate?}>} args.links
 * @returns {string[]} N-Triples
 */
export function buildBlogPostTriples({ posts = [], links = [] } = {}) {
  const triples = [];
  const visiblePostSlugs = new Set();

  for (const p of posts) {
    if (!p || !p.slug) continue;
    if (!isWithinTTL('blog-post', p.lastSeenAt)) continue;
    visiblePostSlugs.add(p.slug);
    const subj = iriBlogPost(p.slug);
    triples.push(triple(iri(subj), iri(RDF_TYPE), iri(KG_BLOG_POST)));
    triples.push(literalTriple(iri(subj), iriPredicate('title'), p.title ?? ''));
    triples.push(literalTriple(iri(subj), iriPredicate('slug'), p.slug));
    if (p.postedAt != null) {
      triples.push(literalTriple(iri(subj), iriPredicate('postedAt'),
        p.postedAt instanceof Date ? p.postedAt.toISOString() : String(p.postedAt)));
    }
    if (p.authorName) {
      triples.push(literalTriple(iri(subj), iriPredicate('author'), p.authorName));
    }
  }

  for (const link of links) {
    if (!link || !link.postSlug || !link.conceptSlug) continue;
    if (!visiblePostSlugs.has(link.postSlug)) continue;
    triples.push(triple(
      iri(iriBlogPost(link.postSlug)),
      iriPredicate(link.predicate || 'discusses'),
      iriConcept(link.conceptSlug)
    ));
  }

  return triples;
}

// ---------------------------------------------------------------------------
// Phase 4.3 (#447) — Discovery Mission triple builder
// ---------------------------------------------------------------------------

const KG_DISCOVERY_MISSION = `${KG}DiscoveryMission`;

/**
 * Emit N-Triples for an array of DiscoveryMission rows + their concept-teaches
 * edges. Mirrors buildBlogPostTriples — takes arrays of all missions + all
 * links, iterates internally. Per-mission TTL gate via
 * isWithinTTL('discovery-mission', mission.lastSeenAt). Emits :rdf:type,
 * :title, :slug, :effortLevel, :categorySlug, and :teaches for each link.
 *
 * Phase 4.3 (#447).
 *
 * @param {object} args
 * @param {Array<{slug, title, effortLevel?, categorySlug?, lastSeenAt}>} args.missions
 * @param {Array<{missionSlug, conceptSlug, predicate?}>} args.links
 * @returns {string[]} N-Triples
 */
export function buildDiscoveryMissionTriples({ missions = [], links = [] } = {}) {
  const triples = [];
  const visibleMissionSlugs = new Set();

  for (const m of missions) {
    if (!m || !m.slug) continue;
    if (!isWithinTTL('discovery-mission', m.lastSeenAt)) continue;
    visibleMissionSlugs.add(m.slug);
    const subj = iriDiscoveryMission(m.slug);
    triples.push(triple(iri(subj), iri(RDF_TYPE), iri(KG_DISCOVERY_MISSION)));
    triples.push(literalTriple(iri(subj), iriPredicate('title'), m.title ?? ''));
    triples.push(literalTriple(iri(subj), iriPredicate('slug'), m.slug));
    if (m.effortLevel != null) {
      triples.push(literalTriple(iri(subj), iriPredicate('effortLevel'), String(m.effortLevel)));
    }
    if (m.categorySlug) {
      triples.push(literalTriple(iri(subj), iriPredicate('categorySlug'), m.categorySlug));
    }
  }

  for (const link of links) {
    if (!link || !link.missionSlug || !link.conceptSlug) continue;
    if (!visibleMissionSlugs.has(link.missionSlug)) continue;
    triples.push(triple(
      iri(iriDiscoveryMission(link.missionSlug)),
      iriPredicate(link.predicate || 'teaches'),
      iriConcept(link.conceptSlug)
    ));
  }

  return triples;
}

// ---------------------------------------------------------------------------
// Phase 4.4 (#447) — Video triple builder
// ---------------------------------------------------------------------------

const KG_VIDEO = `${KG}Video`;

/**
 * Emit N-Triples for an array of Video rows + their concept-teaches edges.
 * Mirrors buildDiscoveryMissionTriples — per-video TTL gate via
 * isWithinTTL('video', video.lastSeenAt). Emits :rdf:type, :title, :slug,
 * :publishedAt, :channelTitle, and :teaches for each link.
 *
 * Phase 4.4 (#447).
 *
 * @param {object} args
 * @param {Array<{slug, title, publishedAt?, channelTitle?, lastSeenAt}>} args.videos
 * @param {Array<{videoSlug, conceptSlug, predicate?}>} args.links
 * @returns {string[]} N-Triples
 */
export function buildVideoTriples({ videos = [], links = [] } = {}) {
  const triples = [];
  const visibleVideoSlugs = new Set();

  for (const v of videos) {
    if (!v || !v.slug) continue;
    if (!isWithinTTL('video', v.lastSeenAt)) continue;
    visibleVideoSlugs.add(v.slug);
    const subj = iriVideo(v.slug);
    triples.push(triple(iri(subj), iri(RDF_TYPE), iri(KG_VIDEO)));
    triples.push(literalTriple(iri(subj), iriPredicate('title'), v.title ?? ''));
    triples.push(literalTriple(iri(subj), iriPredicate('slug'), v.slug));
    if (v.publishedAt != null) {
      triples.push(literalTriple(iri(subj), iriPredicate('publishedAt'),
        v.publishedAt instanceof Date ? v.publishedAt.toISOString() : String(v.publishedAt)));
    }
    if (v.channelTitle) {
      triples.push(literalTriple(iri(subj), iriPredicate('channelTitle'), v.channelTitle));
    }
  }

  for (const link of links) {
    if (!link || !link.videoSlug || !link.conceptSlug) continue;
    if (!visibleVideoSlugs.has(link.videoSlug)) continue;
    triples.push(triple(
      iri(iriVideo(link.videoSlug)),
      iriPredicate(link.predicate || 'teaches'),
      iriConcept(link.conceptSlug)
    ));
  }

  return triples;
}

// ---------------------------------------------------------------------------
// Phase 4.5 (#746) — Api-Doc triple builder
// ---------------------------------------------------------------------------

const KG_API_DOC = `${KG}ApiDoc`;

/**
 * Emit N-Triples for an array of ApiDoc rows + their concept-officialReferenceFor
 * edges. Mirrors buildVideoTriples — per-api-doc TTL gate via
 * isWithinTTL('api-doc', apiDoc.lastSeenAt). Emits :rdf:type, :title, :slug,
 * :category, :apiType, and :officialReferenceFor for each link.
 *
 * Phase 4.5 (#746).
 *
 * @param {object} args
 * @param {Array<{slug, title, category?, apiType?, lastSeenAt}>} args.apiDocs
 * @param {Array<{apiDocSlug, conceptSlug, predicate?}>} args.links
 * @returns {string[]} N-Triples
 */
export function buildApiDocTriples({ apiDocs = [], links = [] } = {}) {
  const triples = [];
  const visibleApiDocSlugs = new Set();

  for (const a of apiDocs) {
    if (!a || !a.slug) continue;
    if (!isWithinTTL('api-doc', a.lastSeenAt)) continue;
    visibleApiDocSlugs.add(a.slug);
    const subj = iriApiDoc(a.slug);
    triples.push(triple(iri(subj), iri(RDF_TYPE), iri(KG_API_DOC)));
    triples.push(literalTriple(iri(subj), iriPredicate('title'), a.title ?? ''));
    triples.push(literalTriple(iri(subj), iriPredicate('slug'), a.slug));
    if (a.category) {
      triples.push(literalTriple(iri(subj), iriPredicate('category'), a.category));
    }
    if (a.apiType) {
      triples.push(literalTriple(iri(subj), iriPredicate('apiType'), a.apiType));
    }
  }

  for (const link of links) {
    if (!link || !link.apiDocSlug || !link.conceptSlug) continue;
    if (!visibleApiDocSlugs.has(link.apiDocSlug)) continue;
    triples.push(triple(
      iri(iriApiDoc(link.apiDocSlug)),
      iriPredicate(link.predicate || 'officialReferenceFor'),
      iriConcept(link.conceptSlug)
    ));
  }

  return triples;
}

// ---------------------------------------------------------------------------
// Phase 4.6 (#747) — Sample triple builder
// ---------------------------------------------------------------------------

const KG_SAMPLE = `${KG}Sample`;

/**
 * Emit N-Triples for an array of Sample rows + their concept-embodies edges.
 * Mirrors buildApiDocTriples / buildVideoTriples — per-sample TTL gate via
 * isWithinTTL('sample', sample.lastSeenAt). Emits :rdf:type, :title, :slug,
 * :language, :stars, :lastCommitAt and :embodies for each link.
 *
 * Phase 4.6 (#747).
 *
 * @param {object} args
 * @param {Array<{slug, title, language?, stars?, lastCommitAt?, lastSeenAt}>} args.samples
 * @param {Array<{sampleSlug, conceptSlug, predicate?}>} args.links
 * @returns {string[]} N-Triples
 */
export function buildSampleTriples({ samples = [], links = [] } = {}) {
  const triples = [];
  const visibleSampleSlugs = new Set();

  for (const s of samples) {
    if (!s || !s.slug) continue;
    if (!isWithinTTL('sample', s.lastSeenAt)) continue;
    visibleSampleSlugs.add(s.slug);
    const subj = iriSample(s.slug);
    triples.push(triple(iri(subj), iri(RDF_TYPE), iri(KG_SAMPLE)));
    triples.push(literalTriple(iri(subj), iriPredicate('title'), s.title ?? ''));
    triples.push(literalTriple(iri(subj), iriPredicate('slug'), s.slug));
    if (s.language) {
      triples.push(literalTriple(iri(subj), iriPredicate('language'), s.language));
    }
    if (s.stars != null) {
      triples.push(literalTriple(iri(subj), iriPredicate('stars'), String(s.stars)));
    }
    if (s.lastCommitAt != null) {
      triples.push(literalTriple(iri(subj), iriPredicate('lastCommitAt'),
        s.lastCommitAt instanceof Date ? s.lastCommitAt.toISOString() : String(s.lastCommitAt)));
    }
  }

  for (const link of links) {
    if (!link || !link.sampleSlug || !link.conceptSlug) continue;
    if (!visibleSampleSlugs.has(link.sampleSlug)) continue;
    triples.push(triple(
      iri(iriSample(link.sampleSlug)),
      iriPredicate(link.predicate || 'embodies'),
      iriConcept(link.conceptSlug)
    ));
  }

  return triples;
}

// ---------------------------------------------------------------------------
// Phase 4.7 (#748) — HelpDoc triple builder
// ---------------------------------------------------------------------------

const KG_HELP_DOC = `${KG}HelpDoc`;

/**
 * Predicate IRI for the `explains` relationship between a help-doc and a
 * concept. Exported so callers (payload builders, graph-widening code) can
 * reference the canonical string without duplicating the prefix.
 */
export const IMS_EXPLAINS = `${KG}explains`;

/**
 * Phase 4.7 (#748): emit N-Triples for help-doc graph nodes + their
 * concept `explains` edges. Gated by `isWithinTTL('help-doc', lastSeenAt)`.
 * Anchor is stored on the link but NOT emitted as a triple — it's an
 * HTTP-URL-fragment detail consumed by the payload builder and the Hugo
 * template, not a graph-relevance concept.
 *
 * Mirrors buildSampleTriples / buildApiDocTriples: per-doc TTL gate,
 * link filter dropping rows whose parent is dropped by TTL.
 *
 * @param {object} args
 * @param {Array<{slug, source, product, section?, title, url, lastSeenAt}>} args.helpDocs
 * @param {Array<{helpDocSlug, conceptSlug, predicate?, anchor?}>} args.links
 * @returns {string[]} N-Triples lines
 */
export function buildHelpDocTriples({ helpDocs = [], links = [] } = {}) {
  const triples = [];
  const visibleHelpDocSlugs = new Set();

  for (const doc of helpDocs) {
    if (!doc || !doc.slug) continue;
    if (!isWithinTTL('help-doc', doc.lastSeenAt)) continue;
    visibleHelpDocSlugs.add(doc.slug);
    const subj = iriHelpDoc(doc.slug);
    triples.push(triple(iri(subj), iri(RDF_TYPE), iri(KG_HELP_DOC)));
    triples.push(literalTriple(iri(subj), iriPredicate('title'), doc.title ?? ''));
    triples.push(literalTriple(iri(subj), iriPredicate('slug'), doc.slug));
    if (doc.source) {
      triples.push(literalTriple(iri(subj), iriPredicate('source'), doc.source));
    }
    if (doc.product) {
      triples.push(literalTriple(iri(subj), iriPredicate('product'), doc.product));
    }
    if (doc.section) {
      triples.push(literalTriple(iri(subj), iriPredicate('section'), doc.section));
    }
    if (doc.url) {
      triples.push(literalTriple(iri(subj), iriPredicate('url'), doc.url));
    }
  }

  for (const link of links) {
    if (!link || !link.helpDocSlug || !link.conceptSlug) continue;
    if (!visibleHelpDocSlugs.has(link.helpDocSlug)) continue;
    triples.push(triple(
      iri(iriHelpDoc(link.helpDocSlug)),
      iriPredicate(link.predicate || 'explains'),
      iriConcept(link.conceptSlug)
    ));
    // Anchor is NOT emitted — payload-only field.
  }

  return triples;
}

// ---------------------------------------------------------------------------
// Production path - load snapshot from CDS QL
// ---------------------------------------------------------------------------

// Phase 4.8 (#765) — community-event predicate + node type.
export const IMS_COVERS = `${KG}covers`;
const KG_COMMUNITY_EVENT = `${KG}CommunityEvent`;

/**
 * Phase 4.8 (#765): emit N-Triples for community-event graph nodes + their
 * concept `covers` edges. TTL gate is date-aware: uses endDate + 30-day
 * grace when present, falls back to startDate. Mirrors the shape of
 * buildHelpDocTriples with per-event TTL and link filter that drops rows
 * whose parent is dropped.
 *
 * @param {object} args
 * @param {Array<{slug, title, url, eventType?, source?, location?, scope?, virtualOrInPerson?, startDate?, endDate?, lastSeenAt}>} args.events
 * @param {Array<{event_slug, conceptSlug, predicate?}>} args.links
 * @returns {string[]} N-Triples lines
 */
export function buildCommunityEventTriples({ events = [], links = [] } = {}) {
  const triples = [];
  const visibleSlugs = new Set();

  for (const ev of events) {
    if (!ev || !ev.slug) continue;
    // Date-aware TTL — endDate + 30-day grace; fall back to startDate when
    // endDate is null (still-running series, RSS without end field, ...).
    const decayDate = ev.endDate ?? ev.startDate ?? null;
    if (!isWithinTTL('community-event', ev.lastSeenAt, decayDate)) continue;
    visibleSlugs.add(ev.slug);
    const subj = iriCommunityEvent(ev.slug);
    triples.push(triple(iri(subj), iri(RDF_TYPE), iri(KG_COMMUNITY_EVENT)));
    triples.push(literalTriple(iri(subj), iriPredicate('slug'), ev.slug));
    if (ev.title)             triples.push(literalTriple(iri(subj), iriPredicate('title'), ev.title));
    if (ev.eventType)         triples.push(literalTriple(iri(subj), iriPredicate('eventType'), ev.eventType));
    if (ev.source)            triples.push(literalTriple(iri(subj), iriPredicate('source'), ev.source));
    if (ev.location)          triples.push(literalTriple(iri(subj), iriPredicate('location'), ev.location));
    if (ev.scope)             triples.push(literalTriple(iri(subj), iriPredicate('scope'), ev.scope));
    if (ev.virtualOrInPerson) triples.push(literalTriple(iri(subj), iriPredicate('virtualOrInPerson'), ev.virtualOrInPerson));
    if (ev.url)               triples.push(literalTriple(iri(subj), iriPredicate('url'), ev.url));
  }

  for (const link of links) {
    if (!link || !link.event_slug || !link.conceptSlug) continue;
    if (!visibleSlugs.has(link.event_slug)) continue;
    triples.push(triple(
      iri(iriCommunityEvent(link.event_slug)),
      iriPredicate(link.predicate || 'covers'),
      iriConcept(link.conceptSlug)
    ));
  }

  return triples;
}

// #2311 — Devtoberfest-session predicate + node type.
export const IMS_PRESENTS = `${KG}presents`;
const KG_DEVTOBERFEST_SESSION = `${KG}DevtoberfestSession`;

/**
 * #2311: emit N-Triples for Devtoberfest-session graph nodes + their concept
 * `presents` edges. Mirrors buildCommunityEventTriples. Standard (non-date-
 * aware) TTL via isWithinTTL('devtoberfest-session', lastSeenAt).
 *
 * Bridge edge: when a session carries activityTaskSlug (its Planner Activity's
 * TASKSLUG when the Activity is a tutorial), emit an extra
 * `session :aboutTutorial tutorial` edge so the session connects into the
 * existing tutorial subgraph. Only emitted for TUTORIAL-typed activities —
 * puzzle/other task types have no tutorial IRI to point at.
 *
 * @param {object} args
 * @param {Array<{slug, title, url, youtubeUrl?, sessionCode?, speakerNames?,
 *   scheduledStart?, activityTaskSlug?, activityTaskType?, lastSeenAt}>} args.sessions
 * @param {Array<{session_slug, conceptSlug, predicate?}>} args.links
 * @returns {string[]} N-Triples lines
 */
export function buildDevtoberfestSessionTriples({ sessions = [], links = [] } = {}) {
  const triples = [];
  const visibleSlugs = new Set();

  for (const s of sessions) {
    if (!s || !s.slug) continue;
    if (!isWithinTTL('devtoberfest-session', s.lastSeenAt)) continue;
    visibleSlugs.add(s.slug);
    const subj = iriDevtoberfestSession(s.slug);
    triples.push(triple(iri(subj), iri(RDF_TYPE), iri(KG_DEVTOBERFEST_SESSION)));
    triples.push(literalTriple(iri(subj), iriPredicate('slug'), s.slug));
    if (s.title)          triples.push(literalTriple(iri(subj), iriPredicate('title'), s.title));
    if (s.sessionCode)    triples.push(literalTriple(iri(subj), iriPredicate('sessionCode'), s.sessionCode));
    if (s.speakerNames)   triples.push(literalTriple(iri(subj), iriPredicate('speakerNames'), s.speakerNames));
    if (s.youtubeUrl)     triples.push(literalTriple(iri(subj), iriPredicate('youtubeUrl'), s.youtubeUrl));
    if (s.url)            triples.push(literalTriple(iri(subj), iriPredicate('url'), s.url));
    // Bridge into the tutorial subgraph. TASKTYPE is uppercase from the
    // Planner facade ('TUTORIAL' | 'PUZZLE' | ...); only tutorials are graph
    // nodes we can point at. Tutorial slugs are lowercase-canonical.
    if (s.activityTaskSlug && String(s.activityTaskType || '').toUpperCase() === 'TUTORIAL') {
      triples.push(triple(
        iri(subj),
        iriPredicate('aboutTutorial'),
        iriTutorial(String(s.activityTaskSlug).toLowerCase())
      ));
    }
  }

  for (const link of links) {
    if (!link || !link.session_slug || !link.conceptSlug) continue;
    if (!visibleSlugs.has(link.session_slug)) continue;
    triples.push(triple(
      iri(iriDevtoberfestSession(link.session_slug)),
      iriPredicate(link.predicate || 'presents'),
      iriConcept(link.conceptSlug)
    ));
  }

  return triples;
}

// #2312 — SAP TechEd session predicates + node types.
export const IMS_IN_TRACK = `${KG}inTrack`;
export const IMS_PRESENTED_BY = `${KG}presentedBy`;
const KG_TECHED_SESSION = `${KG}TechEdSession`;
const KG_TECHED_SPEAKER = `${KG}TechEdSpeaker`;
const KG_TECHED_TRACK = `${KG}TechEdTrack`;

/**
 * #2312: emit N-Triples for SAP TechEd 2026 session graph nodes, their concept
 * `covers` edges (from TechEdSessionConceptLinks), and structural edges to
 * their track (`inTrack`) and speakers (`presentedBy`). Mirrors
 * buildCommunityEventTriples: date-aware TTL via scheduledEnd + 30-day grace
 * (falls back to scheduledStart), and a link/edge filter that drops rows whose
 * parent session was dropped.
 *
 * Track and speaker nodes are emitted only when referenced by at least one
 * visible session — no orphan nodes leak past the TTL gate. Empty until Unit 2
 * populates TechEdSessionConceptLinks; the projection is additive and safe.
 *
 * @param {object} args
 * @param {Array<{slug, title, sessionCode?, room?, venue?, youtubeUrl?, url?,
 *   track_slug?, speakerSlugs?, scheduledStart?, scheduledEnd?, lastSeenAt}>} args.sessions
 * @param {Array<{session_slug, conceptSlug, predicate?}>} args.links
 * @param {Array<{slug, name?}>} args.tracks
 * @param {Array<{slug, name?}>} args.speakers
 * @returns {string[]} N-Triples lines
 */
export function buildTechEdSessionTriples({ sessions = [], links = [], tracks = [], speakers = [] } = {}) {
  const triples = [];
  const visibleSlugs = new Set();
  const trackNameBySlug = new Map(tracks.map((t) => [t.slug, t.name]));
  const speakerNameBySlug = new Map(speakers.map((s) => [s.slug, s.name]));
  const referencedTracks = new Set();
  const referencedSpeakers = new Set();

  for (const s of sessions) {
    if (!s || !s.slug) continue;
    // Date-aware TTL — scheduledEnd + 30-day grace; fall back to scheduledStart
    // when scheduledEnd is null. Mirrors community-event gating.
    const decayDate = s.scheduledEnd ?? s.scheduledStart ?? null;
    if (!isWithinTTL('teched-session', s.lastSeenAt, decayDate)) continue;
    visibleSlugs.add(s.slug);
    const subj = iriTechEdSession(s.slug);
    triples.push(triple(iri(subj), iri(RDF_TYPE), iri(KG_TECHED_SESSION)));
    triples.push(literalTriple(iri(subj), iriPredicate('slug'), s.slug));
    if (s.title)       triples.push(literalTriple(iri(subj), iriPredicate('title'), s.title));
    if (s.sessionCode) triples.push(literalTriple(iri(subj), iriPredicate('sessionCode'), s.sessionCode));
    if (s.venue)       triples.push(literalTriple(iri(subj), iriPredicate('venue'), s.venue));
    if (s.room)        triples.push(literalTriple(iri(subj), iriPredicate('room'), s.room));
    if (s.youtubeUrl)  triples.push(literalTriple(iri(subj), iriPredicate('youtubeUrl'), s.youtubeUrl));
    if (s.url)         triples.push(literalTriple(iri(subj), iriPredicate('url'), s.url));

    // Structural edge to the session's track.
    if (s.track_slug) {
      referencedTracks.add(s.track_slug);
      triples.push(triple(iri(subj), iri(IMS_IN_TRACK), iri(iriTechEdTrack(s.track_slug))));
    }
    // Structural edges to the session's speakers.
    for (const speakerSlug of s.speakerSlugs || []) {
      if (!speakerSlug) continue;
      referencedSpeakers.add(speakerSlug);
      triples.push(triple(iri(subj), iri(IMS_PRESENTED_BY), iri(iriTechEdSpeaker(speakerSlug))));
    }
  }

  // Emit track nodes for tracks referenced by a visible session.
  for (const trackSlug of referencedTracks) {
    const tsubj = iriTechEdTrack(trackSlug);
    triples.push(triple(iri(tsubj), iri(RDF_TYPE), iri(KG_TECHED_TRACK)));
    triples.push(literalTriple(iri(tsubj), iriPredicate('slug'), trackSlug));
    const tname = trackNameBySlug.get(trackSlug);
    if (tname) triples.push(literalTriple(iri(tsubj), iriPredicate('name'), tname));
  }

  // Emit speaker nodes for speakers referenced by a visible session.
  for (const speakerSlug of referencedSpeakers) {
    const spsubj = iriTechEdSpeaker(speakerSlug);
    triples.push(triple(iri(spsubj), iri(RDF_TYPE), iri(KG_TECHED_SPEAKER)));
    triples.push(literalTriple(iri(spsubj), iriPredicate('slug'), speakerSlug));
    const spname = speakerNameBySlug.get(speakerSlug);
    if (spname) triples.push(literalTriple(iri(spsubj), iriPredicate('name'), spname));
  }

  for (const link of links) {
    if (!link || !link.session_slug || !link.conceptSlug) continue;
    if (!visibleSlugs.has(link.session_slug)) continue;
    triples.push(triple(
      iri(iriTechEdSession(link.session_slug)),
      iriPredicate(link.predicate || 'covers'),
      iriConcept(link.conceptSlug)
    ));
  }

  return triples;
}

// ---------------------------------------------------------------------------
// #3480 — Scoped Naming Center enrichment on linked ACTIVE Concepts
// ---------------------------------------------------------------------------

export const IMS_ALT_LABEL = `${KG}altLabel`;
export const IMS_PART_OF_PORTFOLIO = `${KG}partOfPortfolio`;
export const IMS_CANONICAL_CONCEPT = `${KG}canonicalConcept`;

/**
 * Generic Naming Center `relationships` umbrella buckets that are excluded
 * from Concept↔Concept `:partOfPortfolio` edge projection so mega-hubs
 * (2,000+ consulting services, "special names", etc.) cannot distort graph
 * traversal or neighborhood relevance (#3480).
 */
export const PORTFOLIO_UMBRELLA_DENYLIST = Object.freeze(new Set([
  'sap services and support',
  'sap technology',
  'special names',
  'cloud solutions from sap',
  'sap solution extensions',
  'sap rapid deployment solutions',
  'business networks',
  'non product',
]));

function toSlugKey(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function parseJsonStringArray(val, onMalformed) {
  if (Array.isArray(val)) return val.map((x) => String(x || '').trim()).filter(Boolean);
  let str = val;
  if (Buffer.isBuffer(val)) str = val.toString('utf8');
  else if (val instanceof Uint8Array) str = Buffer.from(val.buffer, val.byteOffset, val.byteLength).toString('utf8');
  if (typeof str === 'string' && str.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) return parsed.map((x) => String(x || '').trim()).filter(Boolean);
    } catch (err) {
      if (typeof onMalformed === 'function') onMalformed(err, str);
    }
  }
  return [];
}

/**
 * Emit strictly public-safe Naming Center RDF triples scoped to `ACTIVE`
 * Concepts (#3480):
 *   1. `:altLabel` literals from `ConceptAliases`, `approvedAbbreviation`, and `formerlyKnownAs`
 *   2. Public metadata literals on linked Concepts (`:namingRequestId`, `:nameType`,
 *      `:productCategory`, `:approvedAbbreviation`) — NEVER author-only fields
 *   3. Filtered `:partOfPortfolio` Concept→Concept edges when both endpoints are
 *      linked ACTIVE Concepts and the token is not in `PORTFOLIO_UMBRELLA_DENYLIST`
 *   4. `:canonicalConcept` bridges from `software-product><slug>` product IRIs
 *      to their canonical ACTIVE Concept IRI
 *
 * @param {object} args
 * @param {Set<string>|Array<{slug:string, status?:string}>} args.activeConcepts
 * @param {Array<{concept_slug:string, alias:string}>} [args.conceptAliases]
 * @param {Array<{concept_slug:string, requestId?:string, slug?:string, canonicalName?:string,
 *   nameType?:string, productCategory?:string, approvedAbbreviation?:string,
 *   formerlyKnownAs?:string[]|string, relationships?:string[]|string}>} [args.namingEntries]
 * @param {string[]} [args.productSlugs]
 * @returns {string[]} N-Triples lines
 */
export function buildConceptNamingTriples({
  activeConcepts,
  conceptAliases = [],
  namingEntries = [],
  productSlugs = [],
} = {}) {
  const activeSet = activeConcepts instanceof Set
    ? activeConcepts
    : new Set(
        (activeConcepts || [])
          .filter((c) => (typeof c === 'string' ? c : c && (!c.status || c.status === 'ACTIVE') && c.slug))
          .map((c) => (typeof c === 'string' ? c : c.slug))
      );

  if (activeSet.size === 0) return [];

  const triples = [];
  const emittedAltByConcept = new Map();
  const emitAltLabel = (conceptSlug, rawLabel) => {
    const label = String(rawLabel || '').trim();
    if (!label) return;
    const lower = label.toLowerCase();
    let seen = emittedAltByConcept.get(conceptSlug);
    if (!seen) {
      seen = new Set();
      emittedAltByConcept.set(conceptSlug, seen);
    }
    if (seen.has(lower)) return;
    seen.add(lower);
    triples.push(literalTriple(iriConcept(conceptSlug), iri(IMS_ALT_LABEL), label));
  };

  // Lookup maps for portfolio edges and software-product> tag bridges.
  const linkedByNameOrAbbr = new Map(); // lowercase canonicalName/abbr -> conceptSlug
  const conceptSlugByProductKey = new Map(); // kebab slug -> conceptSlug
  for (const slug of activeSet) {
    const key = toSlugKey(slug);
    if (key) conceptSlugByProductKey.set(key, slug);
  }

  // 1) ConceptAliases -> :altLabel + product-bridge lookup
  for (const a of conceptAliases || []) {
    if (!a || !a.concept_slug || !activeSet.has(a.concept_slug)) continue;
    emitAltLabel(a.concept_slug, a.alias);
    const k = toSlugKey(a.alias);
    if (k && !conceptSlugByProductKey.has(k)) {
      conceptSlugByProductKey.set(k, a.concept_slug);
    }
  }

  // 2) Linked NamingEntries -> public-safe literals + :altLabel + lookup maps
  const activeLinkedEntries = [];
  for (const n of namingEntries || []) {
    if (!n || !n.concept_slug || !activeSet.has(n.concept_slug)) continue;
    activeLinkedEntries.push(n);

    const subj = iriConcept(n.concept_slug);
    if (n.requestId) {
      triples.push(literalTriple(subj, iriPredicate('namingRequestId'), String(n.requestId)));
    }
    if (n.nameType) {
      triples.push(literalTriple(subj, iriPredicate('nameType'), String(n.nameType)));
    }
    if (n.productCategory) {
      triples.push(literalTriple(subj, iriPredicate('productCategory'), String(n.productCategory)));
    }

    if (n.canonicalName) {
      const cnLower = String(n.canonicalName).trim().toLowerCase();
      if (cnLower && !linkedByNameOrAbbr.has(cnLower)) {
        linkedByNameOrAbbr.set(cnLower, n.concept_slug);
      }
      const cnSlug = toSlugKey(n.canonicalName);
      if (cnSlug && !conceptSlugByProductKey.has(cnSlug)) {
        conceptSlugByProductKey.set(cnSlug, n.concept_slug);
      }
    }
    if (n.slug) {
      const nSlug = toSlugKey(n.slug);
      if (nSlug && !conceptSlugByProductKey.has(nSlug)) {
        conceptSlugByProductKey.set(nSlug, n.concept_slug);
      }
    }

    if (n.approvedAbbreviation) {
      for (const rawPart of String(n.approvedAbbreviation).split(';')) {
        const abbr = rawPart.trim();
        if (!abbr) continue;
        triples.push(literalTriple(subj, iriPredicate('approvedAbbreviation'), abbr));
        emitAltLabel(n.concept_slug, abbr);
        const abbrLower = abbr.toLowerCase();
        if (abbrLower.length >= 2 && !linkedByNameOrAbbr.has(abbrLower)) {
          linkedByNameOrAbbr.set(abbrLower, n.concept_slug);
        }
        const abbrSlug = toSlugKey(abbr);
        if (abbrSlug && abbrSlug.length >= 2 && !conceptSlugByProductKey.has(abbrSlug)) {
          conceptSlugByProductKey.set(abbrSlug, n.concept_slug);
        }
      }
    }

    for (const oldName of parseJsonStringArray(n.formerlyKnownAs)) {
      emitAltLabel(n.concept_slug, oldName);
      const oldSlug = toSlugKey(oldName);
      if (oldSlug && !conceptSlugByProductKey.has(oldSlug)) {
        conceptSlugByProductKey.set(oldSlug, n.concept_slug);
      }
    }
  }

  // 3) Filtered Concept↔Concept :partOfPortfolio edges
  const emittedPortfolioEdges = new Set();
  for (const n of activeLinkedEntries) {
    for (const rel of parseJsonStringArray(n.relationships)) {
      const relLower = rel.toLowerCase();
      if (!relLower || PORTFOLIO_UMBRELLA_DENYLIST.has(relLower)) continue;
      const targetConceptSlug = linkedByNameOrAbbr.get(relLower);
      if (!targetConceptSlug || targetConceptSlug === n.concept_slug) continue;
      if (!activeSet.has(targetConceptSlug)) continue;
      const edgeKey = `${n.concept_slug}->${targetConceptSlug}`;
      if (emittedPortfolioEdges.has(edgeKey)) continue;
      emittedPortfolioEdges.add(edgeKey);
      triples.push(
        triple(iriConcept(n.concept_slug), iri(IMS_PART_OF_PORTFOLIO), iriConcept(targetConceptSlug))
      );
    }
  }

  // 4) software-product> product IRIs -> canonical ACTIVE Concept bridge
  const emittedProductBridges = new Set();
  for (const rawProd of productSlugs || []) {
    if (!rawProd) continue;
    const prodKey = toSlugKey(rawProd);
    if (!prodKey || emittedProductBridges.has(rawProd)) continue;
    const targetConceptSlug = conceptSlugByProductKey.get(prodKey);
    if (!targetConceptSlug || !activeSet.has(targetConceptSlug)) continue;
    emittedProductBridges.add(rawProd);
    triples.push(
      triple(iriProduct(rawProd), iri(IMS_CANONICAL_CONCEPT), iriConcept(targetConceptSlug))
    );
  }

  return triples;
}

/**
 * Production projection. Loads CDS state into a fixture-shaped snapshot
 * and delegates to `projectFromFixtures`.
 *
 * @param {object} opts
 * @param {object} opts.db        - CDS db service (`cds.db`); injectable
 * @param {number} [opts.batchSize=5000]
 *
 * @yields {string[]} batches of N-Triples lines
 */
export async function* projectTriples({ db, batchSize = 5000 } = {}) {
  const fixtures = await loadFixtures(db);
  yield* projectFromFixtures(fixtures, batchSize);
}

/**
 * Build the fixture snapshot from CDS QL. Kept as a separate function so
 * the unit test can mock it later if needed; for now the hybrid test
 * exercises the end-to-end shape.
 *
 * NOTE - CDS QL plumbing here is intentionally simple. If the hybrid test
 * surfaces edge cases (e.g. tag association expand syntax for
 * Tutorial.tags), refine in PR 4 Task 4.5. The shape we MUST produce is
 * the one documented in the JSDoc of projectFromFixtures.
 */
async function loadFixtures(db) {
  const cdsMod = await import('@sap/cds');
  const cds = cdsMod.default || cdsMod;
  const {
    Concepts, TutorialConceptLinks, ConceptEdges,
    Tutorials, Missions, Groups, Tags, Categories,
    TutorialTags, MissionCategories,
    CompletionPaths, CompletionPathItems,
  } = cds.entities('com.sap.developers.ims');

  // Concepts - scalar fields only, no embedding LOB.
  const concepts = await db.run(
    SELECT.from(Concepts).columns('ID', 'slug', 'name', 'description', 'status')
  );

  // Build ID->slug maps for FK resolution.
  // Visibility gate (#3473): exclude UNLISTED and ROLE_GATED tutorials from
  // the public ABox projection (links referencing them also drop cleanly because
  // tutorialById only contains LISTED tutorials).
  const conceptById = new Map(concepts.map((c) => [c.ID, c.slug]));
  const allTutorials = await db.run(
    SELECT.from(Tutorials)
      .columns('ID', 'slug', 'title', 'visibility')
      .where`visibility is null or visibility = 'LISTED'`
  );
  const tutorialById = new Map(allTutorials.map((t) => [t.ID, t.slug]));
  const allMissions = await db.run(
    SELECT.from(Missions).columns('ID', 'slug', 'title', 'group_ID')
  );
  const missionSlugById = new Map(allMissions.map((m) => [m.ID, m.slug]));
  const allGroups = await db.run(SELECT.from(Groups).columns('ID', 'slug', 'title'));
  const groupSlugById = new Map(allGroups.map((g) => [g.ID, g.slug]));
  const allCategories = await db.run(SELECT.from(Categories).columns('ID', 'slug', 'label'));
  const categorySlugById = new Map(allCategories.map((c) => [c.ID, c.slug]));

  // TutorialConceptLinks - flatten associations to plain slug strings.
  const rawLinks = await db.run(
    SELECT.from(TutorialConceptLinks).columns(
      'tutorial_ID', 'predicate', 'concept_ID', 'extendsTutorial_ID'
    )
  );
  const links = [];
  for (const l of rawLinks) {
    const tutorialSlug = tutorialById.get(l.tutorial_ID);
    if (!tutorialSlug) continue;
    if (l.predicate === 'teaches' && l.concept_ID) {
      const conceptSlug = conceptById.get(l.concept_ID);
      if (!conceptSlug) continue;
      links.push({ tutorial_slug: tutorialSlug, predicate: 'teaches', concept_slug: conceptSlug });
    } else if (l.predicate === 'extends' && l.extendsTutorial_ID) {
      const otherSlug = tutorialById.get(l.extendsTutorial_ID);
      if (!otherSlug) continue;
      links.push({ tutorial_slug: tutorialSlug, predicate: 'extends', extendsTutorial_slug: otherSlug });
    }
  }

  // ConceptEdges
  const rawEdges = await db.run(
    SELECT.from(ConceptEdges).columns('source_ID', 'target_ID', 'predicate', 'status')
  );
  const edges = [];
  for (const e of rawEdges) {
    const sourceSlug = conceptById.get(e.source_ID);
    const targetSlug = conceptById.get(e.target_ID);
    if (!sourceSlug || !targetSlug) continue;
    edges.push({ source_slug: sourceSlug, target_slug: targetSlug, predicate: e.predicate, status: e.status });
  }

  // Tutorial tags
  const allTags = await db.run(SELECT.from(Tags).columns('ID', 'name', 'label'));
  const tagSlugById = new Map(allTags.map((t) => [t.ID, t.name]));
  const tutorialTags = await db.run(
    SELECT.from(TutorialTags).columns('tutorial_ID', 'tag_ID')
  );
  const tagsByTutorialId = new Map();
  for (const tt of tutorialTags) {
    const tagSlug = tagSlugById.get(tt.tag_ID);
    if (!tagSlug) continue;
    if (!tagsByTutorialId.has(tt.tutorial_ID)) tagsByTutorialId.set(tt.tutorial_ID, []);
    tagsByTutorialId.get(tt.tutorial_ID).push(tagSlug);
  }

  // Mission membership: CompletionPathItems(path -> CompletionPaths(mission -> Missions),
  //                                         tutorial -> Tutorials)
  const missionsByTutorialId = new Map();
  try {
    const cpItems = await db.run(
      SELECT.from(CompletionPathItems).columns('path_ID', 'tutorial_ID')
    );
    const paths = await db.run(
      SELECT.from(CompletionPaths).columns('ID', 'mission_ID')
    );
    const missionByPathId = new Map(paths.map((p) => [p.ID, p.mission_ID]));
    for (const it of cpItems) {
      if (!it.tutorial_ID) continue;
      const missionId = missionByPathId.get(it.path_ID);
      if (!missionId) continue;
      const missionSlug = missionSlugById.get(missionId);
      if (!missionSlug) continue;
      if (!missionsByTutorialId.has(it.tutorial_ID)) missionsByTutorialId.set(it.tutorial_ID, new Set());
      missionsByTutorialId.get(it.tutorial_ID).add(missionSlug);
    }
  } catch (err) {
    // CompletionPaths may be missing in light test DBs - degrade gracefully.
    // Log so we don't silently produce a graph with zero :partOf
    // Tutorial-Mission edges in production. Per memory
    // [[feedback_silent_swallow_hides_dead_code]] (2026-06-17).
    const log = cds.log('kg-projection');
    log.warn(
      `kg-projection: CompletionPathItems load failed; mission membership will be empty. err=${err && err.message ? err.message : String(err)}`
    );
  }

  const tutorials = allTutorials.map((t) => ({
    slug: t.slug,
    title: t.title || t.slug,
    missions: [...(missionsByTutorialId.get(t.ID) || [])],
    tags: tagsByTutorialId.get(t.ID) || [],
  }));

  // Mission categories
  const missionCategories = await db.run(
    SELECT.from(MissionCategories).columns('mission_ID', 'category_ID')
  );
  const categoriesByMissionId = new Map();
  for (const mc of missionCategories) {
    const slug = categorySlugById.get(mc.category_ID);
    if (!slug) continue;
    if (!categoriesByMissionId.has(mc.mission_ID)) categoriesByMissionId.set(mc.mission_ID, []);
    categoriesByMissionId.get(mc.mission_ID).push(slug);
  }

  const missionsOut = allMissions.map((m) => ({
    slug: m.slug,
    title: m.title || m.slug,
    group_slug: m.group_ID ? groupSlugById.get(m.group_ID) : null,
    categories: categoriesByMissionId.get(m.ID) || [],
  }));

  // Co-completions - top-10 per tutorial, from analytics.
  const coCompletionsMod = await import('@tutorials/core/co-completion.js');
  const coCompletions = await coCompletionsMod.computeCoCompletions({ topN: 10 });

  // Phase 4.1 (#447) — Learning Journeys + cover/prereq link rows. The
  // load is best-effort: when the LearningJourneys table is empty (cron
  // hasn't run yet) or absent (Phase 1-3 test DBs), an empty bundle is
  // returned and the projection emits zero learning-journey triples.
  let learningJourneys = { journeys: [], links: [], prereqs: [] };
  try {
    const {
      LearningJourneys,
      LearningJourneyConceptLinks,
      LearningJourneyPrerequisites,
    } = cds.entities('com.sap.developers.ims.external');

    const journeyRows = await db.run(
      SELECT.from(LearningJourneys).columns('ID', 'slug', 'title', 'lastSeenAt')
    );
    const journeySlugById = new Map(journeyRows.map((j) => [j.ID, j.slug]));

    const linkRows = await db.run(
      SELECT.from(LearningJourneyConceptLinks)
        .columns('journey_ID', 'concept_ID', 'predicate')
    );
    const links = [];
    for (const l of linkRows) {
      const journeySlug = journeySlugById.get(l.journey_ID);
      const conceptSlug = conceptById.get(l.concept_ID);
      if (!journeySlug || !conceptSlug) continue;
      links.push({ journeySlug, conceptSlug, predicate: l.predicate || 'covers' });
    }

    const prereqRows = await db.run(
      SELECT.from(LearningJourneyPrerequisites)
        .columns('journey_ID', 'prerequisite_ID')
    );
    const prereqs = [];
    for (const p of prereqRows) {
      const journeySlug = journeySlugById.get(p.journey_ID);
      const prereqSlug = journeySlugById.get(p.prerequisite_ID);
      if (!journeySlug || !prereqSlug) continue;
      prereqs.push({ journeySlug, prereqSlug });
    }

    learningJourneys = {
      journeys: journeyRows.map((j) => ({
        slug: j.slug, title: j.title, lastSeenAt: j.lastSeenAt,
      })),
      links,
      prereqs,
    };
  } catch (err) {
    const log = cds.log('kg-projection');
    log.warn(
      `kg-projection: LearningJourneys load failed; journey triples will be empty. err=${err && err.message ? err.message : String(err)}`
    );
  }

  // Phase 4.2 (#447) — Blog posts + concept-discusses link rows. Same best-
  // effort pattern as Learning Journeys above.
  let blogPosts = { posts: [], links: [] };
  try {
    const { BlogPosts, BlogPostConceptLinks } = cds.entities('com.sap.developers.ims.external');
    const postRows = await db.run(
      SELECT.from(BlogPosts).columns('ID', 'slug', 'title', 'postedAt', 'authorName', 'lastSeenAt')
    );
    const postSlugById = new Map(postRows.map((p) => [p.ID, p.slug]));

    const linkRows = await db.run(
      SELECT.from(BlogPostConceptLinks).columns('post_ID', 'concept_ID', 'predicate')
    );
    const blogLinks = [];
    for (const l of linkRows) {
      const postSlug = postSlugById.get(l.post_ID);
      const conceptSlug = conceptById.get(l.concept_ID);
      if (!postSlug || !conceptSlug) continue;
      blogLinks.push({ postSlug, conceptSlug, predicate: l.predicate || 'discusses' });
    }

    blogPosts = {
      posts: postRows.map((p) => ({
        slug: p.slug, title: p.title, postedAt: p.postedAt,
        authorName: p.authorName, lastSeenAt: p.lastSeenAt,
      })),
      links: blogLinks,
    };
  } catch (err) {
    const log = cds.log('kg-projection');
    log.warn(
      `kg-projection: BlogPosts load failed; blog-post triples will be empty. err=${err && err.message ? err.message : String(err)}`
    );
  }

  // Phase 4.3 (#447) — Discovery missions + concept-teaches link rows. Same
  // best-effort pattern as Learning Journeys + Blog Posts above.
  let discoveryMissions = { missions: [], links: [] };
  try {
    const { DiscoveryMissions, DiscoveryMissionConceptLinks } = cds.entities('com.sap.developers.ims.external');
    const missionRows = await db.run(
      SELECT.from(DiscoveryMissions).columns('ID', 'slug', 'title', 'effortLevel', 'categorySlug', 'lastSeenAt')
    );
    const missionSlugById = new Map(missionRows.map((m) => [m.ID, m.slug]));

    const dmLinkRows = await db.run(
      SELECT.from(DiscoveryMissionConceptLinks).columns('mission_ID', 'concept_ID', 'predicate')
    );
    const dmLinks = [];
    for (const l of dmLinkRows) {
      const missionSlug = missionSlugById.get(l.mission_ID);
      const conceptSlug = conceptById.get(l.concept_ID);
      if (!missionSlug || !conceptSlug) continue;
      dmLinks.push({ missionSlug, conceptSlug, predicate: l.predicate || 'teaches' });
    }

    discoveryMissions = {
      missions: missionRows.map((m) => ({
        slug: m.slug, title: m.title, effortLevel: m.effortLevel,
        categorySlug: m.categorySlug, lastSeenAt: m.lastSeenAt,
      })),
      links: dmLinks,
    };
  } catch (err) {
    const log = cds.log('kg-projection');
    log.warn(
      `kg-projection: DiscoveryMissions load failed; discovery-mission triples will be empty. err=${err && err.message ? err.message : String(err)}`
    );
  }

  // Phase 4.4 (#447) — Videos + concept-teaches link rows. Same best-effort
  // pattern as Learning Journeys / Blog Posts / Discovery Missions above.
  // CRITICAL: Videos.description is LargeString (NCLOB) on HANA — DO NOT
  // include it in the SELECT here (LOB locator may expire before triple
  // emission). The projection doesn't need description anyway; it only emits
  // title, slug, publishedAt, channelTitle.
  let videos = { videos: [], links: [] };
  try {
    const { Videos, VideoConceptLinks } = cds.entities('com.sap.developers.ims.external');
    const videoRows = await db.run(
      SELECT.from(Videos).columns('ID', 'slug', 'title', 'publishedAt', 'channelTitle', 'lastSeenAt')
    );
    const videoSlugById = new Map(videoRows.map((v) => [v.ID, v.slug]));

    const vLinkRows = await db.run(
      SELECT.from(VideoConceptLinks).columns('video_ID', 'concept_ID', 'predicate')
    );
    const vLinks = [];
    for (const l of vLinkRows) {
      const videoSlug = videoSlugById.get(l.video_ID);
      const conceptSlug = conceptById.get(l.concept_ID);
      if (!videoSlug || !conceptSlug) continue;
      vLinks.push({ videoSlug, conceptSlug, predicate: l.predicate || 'teaches' });
    }

    videos = {
      videos: videoRows.map((v) => ({
        slug: v.slug, title: v.title, publishedAt: v.publishedAt,
        channelTitle: v.channelTitle, lastSeenAt: v.lastSeenAt,
      })),
      links: vLinks,
    };
  } catch (err) {
    const log = cds.log('kg-projection');
    log.warn(
      `kg-projection: Videos load failed; video triples will be empty. err=${err && err.message ? err.message : String(err)}`
    );
  }

  // Phase 4.5 (#746) — ApiDocs + concept-officialReferenceFor link rows.
  // Same best-effort pattern as Learning Journeys / Blog Posts / Discovery
  // Missions / Videos above.
  // CRITICAL: ApiDocs.description is LargeString (NCLOB) on HANA — DO NOT
  // include it in the SELECT here (LOB locator may expire before triple
  // emission). The projection doesn't need description anyway; it only emits
  // title, slug, category, apiType.
  let apiDocs = { apiDocs: [], links: [] };
  try {
    const { ApiDocs, ApiDocConceptLinks } = cds.entities('com.sap.developers.ims.external');
    const apiDocRows = await db.run(
      SELECT.from(ApiDocs).columns('ID', 'slug', 'title', 'category', 'apiType', 'lastSeenAt')
    );
    const apiDocSlugById = new Map(apiDocRows.map((a) => [a.ID, a.slug]));

    const aLinkRows = await db.run(
      SELECT.from(ApiDocConceptLinks).columns('apiDoc_ID', 'concept_ID', 'predicate')
    );
    const aLinks = [];
    for (const l of aLinkRows) {
      const apiDocSlug = apiDocSlugById.get(l.apiDoc_ID);
      const conceptSlug = conceptById.get(l.concept_ID);
      if (!apiDocSlug || !conceptSlug) continue;
      aLinks.push({ apiDocSlug, conceptSlug, predicate: l.predicate || 'officialReferenceFor' });
    }

    apiDocs = {
      apiDocs: apiDocRows.map((a) => ({
        slug: a.slug, title: a.title, category: a.category,
        apiType: a.apiType, lastSeenAt: a.lastSeenAt,
      })),
      links: aLinks,
    };
  } catch (err) {
    const log = cds.log('kg-projection');
    log.warn(
      `kg-projection: ApiDocs load failed; api-doc triples will be empty. err=${err && err.message ? err.message : String(err)}`
    );
  }

  // Phase 4.6 (#747) — Samples + concept-embodies link rows.
  // Same best-effort pattern as sibling external content types above.
  // CRITICAL: Samples.description is LargeString (NCLOB) on HANA — DO NOT
  // include it in the SELECT here (LOB locator may expire before triple
  // emission). The projection doesn't need description anyway; it only emits
  // title, slug, language, stars, lastCommitAt.
  let samples = { samples: [], links: [] };
  try {
    const { Samples, SampleConceptLinks } = cds.entities('com.sap.developers.ims.external');
    const sampleRows = await db.run(
      SELECT.from(Samples).columns('ID', 'slug', 'title', 'language', 'stars', 'lastCommitAt', 'lastSeenAt')
    );
    const sampleSlugById = new Map(sampleRows.map((s) => [s.ID, s.slug]));

    const sLinkRows = await db.run(
      SELECT.from(SampleConceptLinks).columns('sample_ID', 'concept_ID', 'predicate')
    );
    const sLinks = [];
    for (const l of sLinkRows) {
      const sampleSlug = sampleSlugById.get(l.sample_ID);
      const conceptSlug = conceptById.get(l.concept_ID);
      if (!sampleSlug || !conceptSlug) continue;
      sLinks.push({ sampleSlug, conceptSlug, predicate: l.predicate || 'embodies' });
    }

    samples = {
      samples: sampleRows.map((s) => ({
        slug: s.slug, title: s.title, language: s.language,
        stars: s.stars, lastCommitAt: s.lastCommitAt, lastSeenAt: s.lastSeenAt,
      })),
      links: sLinks,
    };
  } catch (err) {
    const log = cds.log('kg-projection');
    log.warn(
      `kg-projection: Samples load failed; sample triples will be empty. err=${err && err.message ? err.message : String(err)}`
    );
  }

  // Phase 4.7 (#748) — HelpDocs + concept-explains link rows.
  // Same best-effort pattern as sibling external content types above.
  // CRITICAL: HelpDocs.description is LargeString (NCLOB) on HANA — DO NOT
  // include it in the SELECT here (LOB locator may expire before triple
  // emission — 1st of 4 LOB-locator read sites per spec §10.1). The
  // projection doesn't need description anyway.
  let helpDocs = { helpDocs: [], links: [] };
  try {
    const { HelpDocs, HelpDocConceptLinks } = cds.entities('com.sap.developers.ims.external');
    const helpDocRows = await db.run(
      SELECT.from(HelpDocs).columns('ID', 'slug', 'source', 'product', 'section', 'title', 'url', 'lastSeenAt')
    );
    const helpDocSlugById = new Map(helpDocRows.map((h) => [h.ID, h.slug]));

    const hLinkRows = await db.run(
      SELECT.from(HelpDocConceptLinks).columns('helpDoc_ID', 'concept_ID', 'predicate', 'anchor')
    );
    const hLinks = [];
    for (const l of hLinkRows) {
      const helpDocSlug = helpDocSlugById.get(l.helpDoc_ID);
      const conceptSlug = conceptById.get(l.concept_ID);
      if (!helpDocSlug || !conceptSlug) continue;
      hLinks.push({
        helpDocSlug, conceptSlug,
        predicate: l.predicate || 'explains',
        anchor: l.anchor ?? null,
      });
    }

    helpDocs = {
      helpDocs: helpDocRows.map((h) => ({
        slug: h.slug, source: h.source, product: h.product, section: h.section,
        title: h.title, url: h.url, lastSeenAt: h.lastSeenAt,
      })),
      links: hLinks,
    };
  } catch (err) {
    const log = cds.log('kg-projection');
    log.warn(
      `kg-projection: HelpDocs load failed; help-doc triples will be empty. err=${err && err.message ? err.message : String(err)}`
    );
  }

  // Phase 4.8 (#765): community-event fixtures. LOB-safe — never SELECT the
  // description LargeString/NCLOB alongside metadata (locator can expire
  // before triple emission on HANA).
  let communityEvents = { events: [], links: [] };
  try {
    const { CommunityEvents, CommunityEventConceptLinks } = cds.entities('com.sap.developers.ims.external');
    const eventRows = await db.run(
      SELECT.from(CommunityEvents).columns(
        'ID', 'slug', 'eventType', 'source', 'title', 'url',
        'location', 'scope', 'virtualOrInPerson', 'startDate', 'endDate',
        'lastSeenAt', 'pinUntil',
      )
    );
    const eventSlugById = new Map(eventRows.map((r) => [r.ID, r.slug]));
    const eLinkRows = await db.run(
      SELECT.from(CommunityEventConceptLinks).columns('event_ID', 'concept_ID', 'predicate', 'confidence')
    );
    const eLinks = [];
    for (const l of eLinkRows) {
      const event_slug = eventSlugById.get(l.event_ID);
      const conceptSlug = conceptById.get(l.concept_ID);
      if (!event_slug || !conceptSlug) continue;
      eLinks.push({
        event_slug, conceptSlug,
        predicate: l.predicate || 'covers',
      });
    }
    communityEvents = {
      events: eventRows.map((e) => ({
        slug: e.slug, eventType: e.eventType, source: e.source, title: e.title,
        url: e.url, location: e.location, scope: e.scope,
        virtualOrInPerson: e.virtualOrInPerson,
        startDate: e.startDate, endDate: e.endDate,
        lastSeenAt: e.lastSeenAt,
      })),
      links: eLinks,
    };
  } catch (err) {
    const log = cds.log('kg-projection');
    log.warn(
      `kg-projection: CommunityEvents load failed; community-event triples will be empty. err=${err && err.message ? err.message : String(err)}`
    );
  }

  // #2311: Devtoberfest-session fixtures. LOB-safe — never SELECT the
  // description LargeString/NCLOB (session abstract) alongside metadata
  // (locator can expire before triple emission on HANA).
  let devtoberfestSessions = { sessions: [], links: [] };
  try {
    const { DevtoberfestSessions, DevtoberfestSessionConceptLinks } = cds.entities('com.sap.developers.ims.external');
    // Independent reads — run concurrently; map-building depends on neither's completion order.
    const [sessionRows, sLinkRows] = await Promise.all([
      db.run(
        SELECT.from(DevtoberfestSessions).columns(
          'ID', 'slug', 'title', 'url', 'youtubeUrl', 'sessionCode',
          'speakerNames', 'scheduledStart', 'activityTaskSlug', 'activityTaskType',
          'lastSeenAt', 'pinUntil',
        )
      ),
      db.run(
        SELECT.from(DevtoberfestSessionConceptLinks).columns('session_ID', 'concept_ID', 'predicate', 'confidence')
      ),
    ]);
    const sessionSlugById = new Map(sessionRows.map((r) => [r.ID, r.slug]));
    const sLinks = [];
    for (const l of sLinkRows) {
      const session_slug = sessionSlugById.get(l.session_ID);
      const conceptSlug = conceptById.get(l.concept_ID);
      if (!session_slug || !conceptSlug) continue;
      sLinks.push({
        session_slug, conceptSlug,
        predicate: l.predicate || 'presents',
      });
    }
    devtoberfestSessions = {
      sessions: sessionRows.map((s) => ({
        slug: s.slug, title: s.title, url: s.url, youtubeUrl: s.youtubeUrl,
        sessionCode: s.sessionCode, speakerNames: s.speakerNames,
        scheduledStart: s.scheduledStart,
        activityTaskSlug: s.activityTaskSlug, activityTaskType: s.activityTaskType,
        lastSeenAt: s.lastSeenAt,
      })),
      links: sLinks,
    };
  } catch (err) {
    const log = cds.log('kg-projection');
    log.warn(
      `kg-projection: DevtoberfestSessions load failed; devtoberfest-session triples will be empty. err=${err && err.message ? err.message : String(err)}`
    );
  }

  // #2312: TechEd-session fixtures. LOB-safe — never SELECT the abstract/bio/
  // description LargeString/NCLOB alongside metadata (locator can expire before
  // triple emission on HANA). Tracks/speakers loaded for structural edges +
  // node labels; the session↔speaker junction is resolved to slug arrays here.
  let techedSessions = { sessions: [], links: [], tracks: [], speakers: [] };
  try {
    const {
      TechEdSessions, TechEdSessionConceptLinks, TechEdTracks,
      TechEdSpeakers, TechEdSessionSpeakers,
    } = cds.entities('com.sap.developers.ims.external');

    // Five independent reads — run concurrently. LOB-safe: none of these SELECTs
    // pull an abstract/bio/description LargeString. Map-building below depends on
    // the resolved rows, not on completion order between the reads.
    const [teTrackRows, teSpeakerRows, teSessionRows, junctionRows, teLinkRows] = await Promise.all([
      db.run(SELECT.from(TechEdTracks).columns('ID', 'slug', 'name', 'lastSeenAt')),
      db.run(SELECT.from(TechEdSpeakers).columns('ID', 'slug', 'name', 'lastSeenAt')),
      db.run(
        SELECT.from(TechEdSessions).columns(
          'ID', 'slug', 'title', 'sessionCode', 'room', 'venue',
          'youtubeUrl', 'url', 'scheduledStart', 'scheduledEnd',
          'track_ID', 'lastSeenAt', 'pinUntil',
        )
      ),
      db.run(SELECT.from(TechEdSessionSpeakers).columns('session_ID', 'speaker_ID')),
      db.run(SELECT.from(TechEdSessionConceptLinks).columns('session_ID', 'concept_ID', 'predicate', 'confidence')),
    ]);
    const trackSlugById = new Map(teTrackRows.map((r) => [r.ID, r.slug]));
    const speakerSlugById = new Map(teSpeakerRows.map((r) => [r.ID, r.slug]));
    const sessionSlugById = new Map(teSessionRows.map((r) => [r.ID, r.slug]));

    // Resolve the session↔speaker junction into per-session speaker-slug arrays.
    const speakerSlugsBySessionId = new Map();
    for (const j of junctionRows) {
      const spSlug = speakerSlugById.get(j.speaker_ID);
      if (!spSlug) continue;
      if (!speakerSlugsBySessionId.has(j.session_ID)) speakerSlugsBySessionId.set(j.session_ID, []);
      speakerSlugsBySessionId.get(j.session_ID).push(spSlug);
    }

    const teLinks = [];
    for (const l of teLinkRows) {
      const session_slug = sessionSlugById.get(l.session_ID);
      const conceptSlug = conceptById.get(l.concept_ID);
      if (!session_slug || !conceptSlug) continue;
      teLinks.push({
        session_slug, conceptSlug,
        predicate: l.predicate || 'covers',
      });
    }

    techedSessions = {
      sessions: teSessionRows.map((s) => ({
        slug: s.slug, title: s.title, sessionCode: s.sessionCode,
        room: s.room, venue: s.venue, youtubeUrl: s.youtubeUrl, url: s.url,
        scheduledStart: s.scheduledStart, scheduledEnd: s.scheduledEnd,
        track_slug: trackSlugById.get(s.track_ID) || null,
        speakerSlugs: speakerSlugsBySessionId.get(s.ID) || [],
        lastSeenAt: s.lastSeenAt,
      })),
      links: teLinks,
      tracks: teTrackRows.map((t) => ({ slug: t.slug, name: t.name })),
      speakers: teSpeakerRows.map((sp) => ({ slug: sp.slug, name: sp.name })),
    };
  } catch (err) {
    const log = cds.log('kg-projection');
    log.warn(
      `kg-projection: TechEdSessions load failed; teched-session triples will be empty. err=${err && err.message ? err.message : String(err)}`
    );
  }

  // #3480: Scoped Naming Center + ConceptAliases fixtures for linked ACTIVE
  // Concepts. Strictly public-safe columns only (never usageGuidance,
  // incorrectTermsRaw, brandUrl, or embedding). HANA NCLOB columns
  // (`formerlyKnownAs`, `relationships`) are read via TO_NVARCHAR(SUBSTRING(...))
  // so LOB locators never expire during projection.
  let conceptNaming = null;
  try {
    const { ConceptAliases, NamingEntries } = cds.entities('com.sap.developers.ims');
    const isHanaDb = db?.kind === 'hana' || db?.options?.kind === 'hana' || db?.constructor?.name === 'HANAService';

    const aliasRows = ConceptAliases
      ? (await db.run(SELECT.from(ConceptAliases).columns('concept_ID', 'alias'))) || []
      : [];
    const aliases = [];
    for (const a of aliasRows) {
      const concept_slug = conceptById.get(a.concept_ID);
      if (concept_slug && a.alias) aliases.push({ concept_slug, alias: a.alias });
    }

    let rawNamingRows = [];
    if (NamingEntries) {
      if (isHanaDb) {
        rawNamingRows = (await db.run(
          `SELECT "REQUESTID" AS "requestId", "SLUG" AS "slug",
                  "CANONICALNAME" AS "canonicalName", "NAMETYPE" AS "nameType",
                  "PRODUCTCATEGORY" AS "productCategory",
                  "APPROVEDABBREVIATION" AS "approvedAbbreviation",
                  TO_NVARCHAR(SUBSTRING("FORMERLYKNOWNAS", 1, 4000)) AS "formerlyKnownAs",
                  TO_NVARCHAR(SUBSTRING("RELATIONSHIPS", 1, 4000)) AS "relationships",
                  "CONCEPT_ID" AS "concept_ID"
           FROM "COM_SAP_DEVELOPERS_IMS_NAMINGENTRIES"
           WHERE "CONCEPT_ID" IS NOT NULL AND ("STATUS" IS NULL OR "STATUS" = 'Approved')`,
        )) || [];
      } else {
        rawNamingRows = (await db.run(
          SELECT.from(NamingEntries)
            .columns(
              'requestId', 'slug', 'canonicalName', 'nameType',
              'productCategory', 'approvedAbbreviation',
              'formerlyKnownAs', 'relationships', 'concept_ID',
            )
            .where`concept_ID is not null and (status is null or status = 'Approved')`,
        )) || [];
      }
    }

    const log = cds.log('kg-projection');
    const entries = [];
    for (const n of rawNamingRows) {
      const concept_slug = conceptById.get(n.concept_ID);
      if (!concept_slug) continue;
      const warnMalformed = (field) => (err, raw) => {
        log.warn(
          `kg-projection: NamingEntries(${n.requestId || concept_slug}).${field} JSON parse failed (len=${raw.length}; possible truncation): ${err?.message || err}`
        );
      };
      entries.push({
        concept_slug,
        requestId: n.requestId ?? null,
        slug: n.slug ?? null,
        canonicalName: n.canonicalName ?? null,
        nameType: n.nameType ?? null,
        productCategory: n.productCategory ?? null,
        approvedAbbreviation: n.approvedAbbreviation ?? null,
        formerlyKnownAs: parseJsonStringArray(n.formerlyKnownAs, warnMalformed('formerlyKnownAs')),
        relationships: parseJsonStringArray(n.relationships, warnMalformed('relationships')),
      });
    }

    if (aliases.length > 0 || entries.length > 0) {
      conceptNaming = { aliases, entries };
    }
  } catch (err) {
    const log = cds.log('kg-projection');
    log.warn(
      `kg-projection: ConceptAliases/NamingEntries load failed; conceptNaming triples will be empty. err=${err && err.message ? err.message : String(err)}`
    );
  }

  return {
    concepts: concepts.map((c) => ({
      slug: c.slug, name: c.name, description: c.description, status: c.status,
    })),
    links,
    edges,
    tutorials,
    missions: missionsOut,
    groups: allGroups.map((g) => ({ slug: g.slug, title: g.title || g.slug })),
    tags: allTags.map((t) => ({ name: t.name, label: t.label || t.name })),
    categories: allCategories.map((c) => ({ slug: c.slug, label: c.label || c.slug })),
    coCompletions,
    learningJourneys,
    blogPosts,
    discoveryMissions,
    videos,
    apiDocs,
    samples,
    helpDocs,
    communityEvents,
    devtoberfestSessions,
    techedSessions,
    ...(conceptNaming ? { conceptNaming } : {}),
  };
}
