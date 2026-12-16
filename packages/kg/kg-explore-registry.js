// packages/kg/kg-explore-registry.js
//
// Single source of truth for the /explore/ Knowledge Graph Explorer (#3497):
//   - All 19 entity types (lockstep with KG_IRI_PREFIXES in kg-projection.js)
//   - All 21 public relationship predicates (lockstep with KG_QUERY.hdbprocedure)
//   - 6 Curated Lenses aligned with Ontology Studio (#3473)
//   - SAP Horizon Morning (light) & Evening (dark) semantic palettes
//   - Outbound URL resolution for all 19 entity types (XSS-safe)
//   - Node-ID parsing (<short>:<slug>) and Ontology Studio deep-link builders
//
// Zero runtime dependencies so this module can be imported in Node (backend +
// tests) and bundled cleanly in browser/Vite environments.

export const EXPLORE_SHORT_BY_TYPE = Object.freeze({
  tutorial: 't',
  concept: 'c',
  mission: 'm',
  group: 'g',
  product: 'p',
  category: 'k',
  tag: 'x',
  'learning-journey': 'lj',
  'blog-post': 'bp',
  'discovery-mission': 'dm',
  video: 'vd',
  'api-doc': 'ad',
  sample: 'sa',
  'help-doc': 'hd',
  'community-event': 'ce',
  'devtoberfest-session': 'dtf',
  'teched-session': 'tes',
  'teched-speaker': 'tsp',
  'teched-track': 'ttr',
});

export const EXPLORE_TYPE_BY_SHORT = Object.freeze(
  Object.fromEntries(
    Object.entries(EXPLORE_SHORT_BY_TYPE).map(([type, short]) => [short, type]),
  ),
);

export const EXPLORE_ENTITY_TYPES = Object.freeze(Object.keys(EXPLORE_SHORT_BY_TYPE));

export const EXPLORE_PREDICATES = Object.freeze([
  'teaches',
  'requires',
  'relatedTo',
  'extends',
  'partOf',
  'taggedWith',
  'aboutProduct',
  'inCategory',
  'coCompletedWith',
  'covers',
  'journeyPrerequisite',
  'discusses',
  'officialReferenceFor',
  'embodies',
  'explains',
  'presents',
  'aboutTutorial',
  'inTrack',
  'presentedBy',
  'partOfPortfolio',
  'canonicalConcept',
]);

// SAP Horizon semantic palette (Morning light + Evening dark high-contrast)
export const EXPLORE_ENTITY_META = Object.freeze({
  concept: Object.freeze({
    type: 'concept',
    short: 'c',
    label: 'Concept',
    plural: 'Concepts',
    category: 'core',
    ontologyClass: 'kg:Concept',
    ontologyLens: 'core-learning',
    colorLight: '#5D36FF', // Horizon Indigo 7
    colorDark: '#9B7BFF',
    icon: 'org-chart',
  }),
  tutorial: Object.freeze({
    type: 'tutorial',
    short: 't',
    label: 'Tutorial',
    plural: 'Tutorials',
    category: 'core',
    ontologyClass: 'kg:Tutorial',
    ontologyLens: 'core-learning',
    colorLight: '#0070F2', // Horizon Blue 7 (sapBrandColor)
    colorDark: '#4DB1FF',
    icon: 'course-book',
  }),
  mission: Object.freeze({
    type: 'mission',
    short: 'm',
    label: 'Mission',
    plural: 'Missions',
    category: 'core',
    ontologyClass: 'kg:Mission',
    ontologyLens: 'core-learning',
    colorLight: '#188918', // Horizon Green 7
    colorDark: '#5DC122',
    icon: 'flight',
  }),
  group: Object.freeze({
    type: 'group',
    short: 'g',
    label: 'Tutorial Group',
    plural: 'Tutorial Groups',
    category: 'core',
    ontologyClass: 'kg:Group',
    ontologyLens: 'core-learning',
    colorLight: '#046C7A', // Horizon Teal 8
    colorDark: '#2CE0BF',
    icon: 'course-program',
  }),
  product: Object.freeze({
    type: 'product',
    short: 'p',
    label: 'SAP Product',
    plural: 'SAP Products',
    category: 'naming',
    ontologyClass: 'kg:Product',
    ontologyLens: 'naming-portfolio',
    colorLight: '#C35500', // Horizon Mango 8
    colorDark: '#FF9A3C',
    icon: 'database',
  }),
  category: Object.freeze({
    type: 'category',
    short: 'k',
    label: 'Category',
    plural: 'Categories',
    category: 'core',
    ontologyClass: 'kg:Category',
    ontologyLens: 'core-learning',
    colorLight: '#5B738B', // Horizon Grey 6
    colorDark: '#9EB2C5',
    icon: 'documents',
  }),
  tag: Object.freeze({
    type: 'tag',
    short: 'x',
    label: 'Tag',
    plural: 'Tags',
    category: 'core',
    ontologyClass: 'kg:Tag',
    ontologyLens: 'full',
    colorLight: '#788FA6', // Horizon Grey 5
    colorDark: '#B0C2D4',
    icon: 'chain-link',
  }),
  'learning-journey': Object.freeze({
    type: 'learning-journey',
    short: 'lj',
    label: 'Learning Journey',
    plural: 'Learning Journeys',
    category: 'external',
    ontologyClass: 'kg:LearningJourney',
    ontologyLens: 'external-ecosystem',
    colorLight: '#07838F', // Horizon Teal 7
    colorDark: '#45E6D3',
    icon: 'learning-assistant',
  }),
  'help-doc': Object.freeze({
    type: 'help-doc',
    short: 'hd',
    label: 'SAP Help Doc',
    plural: 'SAP Help Docs',
    category: 'external',
    ontologyClass: 'kg:HelpDoc',
    ontologyLens: 'external-ecosystem',
    colorLight: '#0057D2', // Horizon Blue 8
    colorDark: '#73C2FF',
    icon: 'document',
  }),
  'api-doc': Object.freeze({
    type: 'api-doc',
    short: 'ad',
    label: 'API Reference',
    plural: 'API References',
    category: 'external',
    ontologyClass: 'kg:ApiDoc',
    ontologyLens: 'external-ecosystem',
    colorLight: '#470CED', // Horizon Indigo 8
    colorDark: '#B296FF',
    icon: 'command-line-interfaces',
  }),
  sample: Object.freeze({
    type: 'sample',
    short: 'sa',
    label: 'Code Sample',
    plural: 'Code Samples',
    category: 'external',
    ontologyClass: 'kg:Sample',
    ontologyLens: 'external-ecosystem',
    colorLight: '#256F3A', // Horizon Green 8
    colorDark: '#72D66A',
    icon: 'developer-settings',
  }),
  'blog-post': Object.freeze({
    type: 'blog-post',
    short: 'bp',
    label: 'Blog Post',
    plural: 'Blog Posts',
    category: 'external',
    ontologyClass: 'kg:BlogPost',
    ontologyLens: 'external-ecosystem',
    colorLight: '#AA0808', // Horizon Red 8
    colorDark: '#FF7B7B',
    icon: 'newspaper',
  }),
  video: Object.freeze({
    type: 'video',
    short: 'vd',
    label: 'Video',
    plural: 'Videos',
    category: 'external',
    ontologyClass: 'kg:Video',
    ontologyLens: 'external-ecosystem',
    colorLight: '#DF1278', // Horizon Raspberry 7
    colorDark: '#FF6EB4',
    icon: 'sys-monitor',
  }),
  'discovery-mission': Object.freeze({
    type: 'discovery-mission',
    short: 'dm',
    label: 'Discovery Center Mission',
    plural: 'Discovery Missions',
    category: 'external',
    ontologyClass: 'kg:DiscoveryMission',
    ontologyLens: 'external-ecosystem',
    colorLight: '#A93E00', // Horizon Mango 9
    colorDark: '#FFB464',
    icon: 'bbyd-active-sales',
  }),
  'community-event': Object.freeze({
    type: 'community-event',
    short: 'ce',
    label: 'Community Event',
    plural: 'Community Events',
    category: 'events',
    ontologyClass: 'kg:CommunityEvent',
    ontologyLens: 'events-teched',
    colorLight: '#B81D65', // Horizon Pink 8
    colorDark: '#FF85BC',
    icon: 'discussion-2',
  }),
  'devtoberfest-session': Object.freeze({
    type: 'devtoberfest-session',
    short: 'dtf',
    label: 'Devtoberfest Session',
    plural: 'Devtoberfest Sessions',
    category: 'events',
    ontologyClass: 'kg:DevtoberfestSession',
    ontologyLens: 'events-teched',
    colorLight: '#D20A0A', // Horizon Red 7
    colorDark: '#FF6666',
    icon: 'post',
  }),
  'teched-session': Object.freeze({
    type: 'teched-session',
    short: 'tes',
    label: 'SAP TechEd Session',
    plural: 'TechEd Sessions',
    category: 'events',
    ontologyClass: 'kg:TechEdSession',
    ontologyLens: 'events-teched',
    colorLight: '#A100C2', // Horizon Pink/Purple 7
    colorDark: '#E17BFF',
    icon: 'course-program',
  }),
  'teched-track': Object.freeze({
    type: 'teched-track',
    short: 'ttr',
    label: 'TechEd Track',
    plural: 'TechEd Tracks',
    category: 'events',
    ontologyClass: 'kg:TechEdTrack',
    ontologyLens: 'events-teched',
    colorLight: '#7800A4', // Horizon Purple 8
    colorDark: '#C97BFF',
    icon: 'org-chart',
  }),
  'teched-speaker': Object.freeze({
    type: 'teched-speaker',
    short: 'tsp',
    label: 'TechEd Speaker',
    plural: 'TechEd Speakers',
    category: 'events',
    ontologyClass: 'kg:TechEdSpeaker',
    ontologyLens: 'events-teched',
    colorLight: '#5C5C5C',
    colorDark: '#B8C4D0',
    icon: 'employee',
  }),
});

export const EXPLORE_PREDICATE_META = Object.freeze({
  teaches: Object.freeze({
    predicate: 'teaches',
    label: 'Teaches',
    inverseLabel: 'Taught by',
    category: 'core',
    colorLight: '#0070F2',
    colorDark: '#4DB1FF',
    directed: true,
    dashed: false,
  }),
  requires: Object.freeze({
    predicate: 'requires',
    label: 'Requires',
    inverseLabel: 'Required by',
    category: 'core',
    colorLight: '#D20A0A',
    colorDark: '#FF6B6B',
    directed: true,
    dashed: false,
  }),
  relatedTo: Object.freeze({
    predicate: 'relatedTo',
    label: 'Related to',
    inverseLabel: 'Related to',
    category: 'core',
    colorLight: '#5D36FF',
    colorDark: '#9B7BFF',
    directed: false,
    dashed: true,
  }),
  extends: Object.freeze({
    predicate: 'extends',
    label: 'Extends',
    inverseLabel: 'Extended by',
    category: 'core',
    colorLight: '#07838F',
    colorDark: '#45E6D3',
    directed: true,
    dashed: false,
  }),
  partOf: Object.freeze({
    predicate: 'partOf',
    label: 'Part of',
    inverseLabel: 'Contains',
    category: 'core',
    colorLight: '#188918',
    colorDark: '#5DC122',
    directed: true,
    dashed: false,
  }),
  taggedWith: Object.freeze({
    predicate: 'taggedWith',
    label: 'Tagged with',
    inverseLabel: 'Tags',
    category: 'core',
    colorLight: '#788FA6',
    colorDark: '#8FA4BA',
    directed: true,
    dashed: true,
  }),
  aboutProduct: Object.freeze({
    predicate: 'aboutProduct',
    label: 'About product',
    inverseLabel: 'Referenced by',
    category: 'naming',
    colorLight: '#C35500',
    colorDark: '#FF9A3C',
    directed: true,
    dashed: false,
  }),
  inCategory: Object.freeze({
    predicate: 'inCategory',
    label: 'In category',
    inverseLabel: 'Includes',
    category: 'core',
    colorLight: '#5B738B',
    colorDark: '#9EB2C5',
    directed: true,
    dashed: true,
  }),
  coCompletedWith: Object.freeze({
    predicate: 'coCompletedWith',
    label: 'Often completed with',
    inverseLabel: 'Often completed with',
    category: 'core',
    colorLight: '#0057D2',
    colorDark: '#66B8FF',
    directed: false,
    dashed: true,
  }),
  covers: Object.freeze({
    predicate: 'covers',
    label: 'Covers',
    inverseLabel: 'Covered by',
    category: 'external',
    colorLight: '#046C7A',
    colorDark: '#2CE0BF',
    directed: true,
    dashed: false,
  }),
  journeyPrerequisite: Object.freeze({
    predicate: 'journeyPrerequisite',
    label: 'Journey prerequisite',
    inverseLabel: 'Unlocks journey',
    category: 'external',
    colorLight: '#B52B00',
    colorDark: '#FF8566',
    directed: true,
    dashed: false,
  }),
  discusses: Object.freeze({
    predicate: 'discusses',
    label: 'Discusses',
    inverseLabel: 'Discussed in',
    category: 'external',
    colorLight: '#AA0808',
    colorDark: '#FF7B7B',
    directed: true,
    dashed: false,
  }),
  officialReferenceFor: Object.freeze({
    predicate: 'officialReferenceFor',
    label: 'Official API reference for',
    inverseLabel: 'API references',
    category: 'external',
    colorLight: '#470CED',
    colorDark: '#B296FF',
    directed: true,
    dashed: false,
  }),
  embodies: Object.freeze({
    predicate: 'embodies',
    label: 'Embodies in code',
    inverseLabel: 'Code samples',
    category: 'external',
    colorLight: '#256F3A',
    colorDark: '#72D66A',
    directed: true,
    dashed: false,
  }),
  explains: Object.freeze({
    predicate: 'explains',
    label: 'Explains (Help Doc)',
    inverseLabel: 'Explained in',
    category: 'external',
    colorLight: '#0040B0',
    colorDark: '#73C2FF',
    directed: true,
    dashed: false,
  }),
  presents: Object.freeze({
    predicate: 'presents',
    label: 'Presents',
    inverseLabel: 'Presented in',
    category: 'events',
    colorLight: '#DF1278',
    colorDark: '#FF6EB4',
    directed: true,
    dashed: false,
  }),
  aboutTutorial: Object.freeze({
    predicate: 'aboutTutorial',
    label: 'Features tutorial',
    inverseLabel: 'Featured in session',
    category: 'events',
    colorLight: '#B81D65',
    colorDark: '#FF85BC',
    directed: true,
    dashed: false,
  }),
  inTrack: Object.freeze({
    predicate: 'inTrack',
    label: 'In TechEd track',
    inverseLabel: 'Track sessions',
    category: 'events',
    colorLight: '#7800A4',
    colorDark: '#C97BFF',
    directed: true,
    dashed: false,
  }),
  presentedBy: Object.freeze({
    predicate: 'presentedBy',
    label: 'Presented by',
    inverseLabel: 'Presents session',
    category: 'events',
    colorLight: '#A100C2',
    colorDark: '#E17BFF',
    directed: true,
    dashed: true,
  }),
  partOfPortfolio: Object.freeze({
    predicate: 'partOfPortfolio',
    label: 'Part of SAP portfolio',
    inverseLabel: 'Portfolio includes',
    category: 'naming',
    colorLight: '#E76500',
    colorDark: '#FFB464',
    directed: true,
    dashed: false,
  }),
  canonicalConcept: Object.freeze({
    predicate: 'canonicalConcept',
    label: 'Canonical concept',
    inverseLabel: 'Canonical for product',
    category: 'naming',
    colorLight: '#A93E00',
    colorDark: '#FF9A3C',
    directed: true,
    dashed: false,
  }),
});

export const EXPLORE_LENSES = Object.freeze([
  Object.freeze({
    key: 'topic-galaxies',
    label: 'Topic Galaxies',
    shortLabel: 'Galaxies',
    description: 'Macro super-graph of Louvain topic communities. Click any galaxy to inspect or zoom into its concepts and tutorials.',
    mode: 'galaxies',
    ontologyLens: 'core-learning',
    nodeTypes: EXPLORE_ENTITY_TYPES,
    predicates: EXPLORE_PREDICATES,
  }),
  Object.freeze({
    key: 'core-learning',
    label: 'Core Learning',
    shortLabel: 'Core Learning',
    description: 'Concepts, tutorials, missions, and tutorial groups connected by learning prerequisites and skill progressions.',
    mode: 'nodes',
    ontologyLens: 'core-learning',
    nodeTypes: Object.freeze(['concept', 'tutorial', 'mission', 'group']),
    predicates: Object.freeze(['teaches', 'requires', 'relatedTo', 'extends', 'partOf', 'coCompletedWith']),
  }),
  Object.freeze({
    key: 'naming-portfolio',
    label: 'Naming & Portfolio',
    shortLabel: 'Naming & Portfolio',
    description: 'SAP Naming Center canonical concepts, approved product terminology, and portfolio hierarchies (#3480).',
    mode: 'nodes',
    ontologyLens: 'naming-portfolio',
    nodeTypes: Object.freeze(['concept', 'product']),
    predicates: Object.freeze(['partOfPortfolio', 'canonicalConcept', 'requires', 'relatedTo', 'aboutProduct']),
  }),
  Object.freeze({
    key: 'external-ecosystem',
    label: 'External Ecosystem',
    shortLabel: 'Ecosystem',
    description: 'Concepts bridged to SAP Learning Journeys, Help Docs, API References, GitHub Samples, Blogs, Videos, and Discovery Missions.',
    mode: 'nodes',
    ontologyLens: 'external-ecosystem',
    nodeTypes: Object.freeze([
      'concept', 'learning-journey', 'help-doc', 'api-doc', 'sample',
      'blog-post', 'video', 'discovery-mission',
    ]),
    predicates: Object.freeze([
      'covers', 'journeyPrerequisite', 'discusses', 'officialReferenceFor',
      'embodies', 'explains', 'teaches', 'requires', 'relatedTo',
    ]),
  }),
  Object.freeze({
    key: 'events-teched',
    label: 'Events & TechEd',
    shortLabel: 'Events & TechEd',
    description: 'SAP TechEd sessions, tracks, speakers, Devtoberfest sessions, and Community Events linked to concepts and tutorials.',
    mode: 'nodes',
    ontologyLens: 'events-teched',
    nodeTypes: Object.freeze([
      'teched-session', 'teched-track', 'teched-speaker',
      'devtoberfest-session', 'community-event', 'concept', 'tutorial',
    ]),
    predicates: Object.freeze([
      'inTrack', 'presentedBy', 'covers', 'presents', 'aboutTutorial', 'teaches', 'relatedTo',
    ]),
  }),
  Object.freeze({
    key: 'full',
    label: 'Full Graph',
    shortLabel: 'Full Graph',
    description: 'All 19 entity types and 21 public relationship predicates in the SAP Developers Knowledge Graph.',
    mode: 'nodes',
    ontologyLens: 'full',
    nodeTypes: EXPLORE_ENTITY_TYPES,
    predicates: EXPLORE_PREDICATES,
  }),
]);

export const EXPLORE_LENS_BY_KEY = Object.freeze(
  Object.fromEntries(EXPLORE_LENSES.map((l) => [l.key, l])),
);

/**
 * Validate that an outbound URL uses a safe scheme (relative `/...`, `https://`, or `http://`).
 */
export function sanitizeExploreUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {
    return null;
  }
  return null;
}

export function safeDecodeSlug(slug) {
  if (typeof slug !== 'string') return ''
  try {
    return decodeURIComponent(slug)
  } catch {
    return slug
  }
}

/**
 * Resolve a safe outbound URL for any of the 19 KG entity types.
 * Never returns null for a known type + non-empty slug.
 */
export function buildEntityUrl(type, slug, externalUrl = null) {
  const safeSlug = typeof slug === 'string' ? slug.trim() : '';
  if (!safeSlug) return null;
  const safeExternal = sanitizeExploreUrl(externalUrl);
  // Decode once before re-encoding so pre-encoded IRI segments (e.g. `topic%3Eml`)
  // aren't double-encoded into `%253E`.
  const enc = encodeURIComponent(safeDecodeSlug(safeSlug));

  switch (type) {
    case 'tutorial':
      return `/tutorials/${enc}.html`;
    case 'concept':
      return `/concepts/${enc}/`;
    case 'mission':
      return `/mission.${enc}.html`;
    case 'group':
      return `/group.${enc}.html`;
    case 'product':
      return `/browse/?q=${enc}`;
    case 'category':
      return `/browse/?q=${enc}`;
    case 'tag':
      return `/browse/?tag=${enc}`;
    case 'teched-session':
      return safeExternal || `/teched/?q=${enc}`;
    case 'teched-track':
      return `/teched/?track=${enc}`;
    case 'teched-speaker':
      return `/teched/?q=${enc}`;
    case 'learning-journey':
      return safeExternal || `https://learning.sap.com/learning-journeys/${enc}`;
    case 'blog-post':
    case 'discovery-mission':
    case 'video':
    case 'api-doc':
    case 'sample':
    case 'help-doc':
    case 'community-event':
    case 'devtoberfest-session':
      return safeExternal || `/channels/?q=${enc}`;
    default:
      return safeExternal || null;
  }
}

const VALID_NODE_SLUG_RE = /^(?:[a-z0-9]|%[0-9a-f]{2})(?:[a-z0-9._-]|%[0-9a-f]{2}){0,199}$/i;

/**
 * Parse a typed explore node ID (`<short>:<slug>`) into `{ type, short, slug, id }`.
 * Allows valid percent-encoded IRI segments (e.g. `x:topic%3Emachine-learning`
 * emitted by `iriEscapeSegment`) while blocking path traversal (`..`, `/`, `\`).
 */
export function parseExploreNodeId(rawId) {
  if (typeof rawId !== 'string') return null;
  const idx = rawId.indexOf(':');
  if (idx <= 0 || idx === rawId.length - 1) return null;
  const short = rawId.slice(0, idx).toLowerCase();
  const slug = rawId.slice(idx + 1).trim();
  const type = EXPLORE_TYPE_BY_SHORT[short];
  if (!type) return null;
  if (!VALID_NODE_SLUG_RE.test(slug)) return null;
  const decoded = safeDecodeSlug(slug);
  if (decoded.includes('..') || decoded.includes('/') || decoded.includes('\\')) return null;
  return { type, short, slug, id: `${short}:${slug}` };
}

/**
 * Build Ontology Studio deep links (class focus + SPARQL scratchpad preset)
 * for a given entity type and optional slug.
 */
export function buildOntologyLinks(type, slug = '') {
  const meta = EXPLORE_ENTITY_META[type];
  const classIri = meta?.ontologyClass || 'kg:Concept';
  const lens = meta?.ontologyLens || 'full';
  const studioUrl = `/ontology/?lens=${encodeURIComponent(lens)}&focus=${encodeURIComponent(classIri)}`;

  const safeSlug = typeof slug === 'string' && /^[a-z0-9._-]+$/i.test(slug) ? slug : '';
  const sparqlPreset = safeSlug
    ? `PREFIX kg: <https://developers.sap.com/kg/>\nSELECT ?p ?o WHERE {\n  <https://developers.sap.com/kg/${type}/${safeSlug}> ?p ?o .\n} LIMIT 50`
    : `PREFIX kg: <https://developers.sap.com/kg/>\nSELECT ?s ?p ?o WHERE {\n  ?s a ${classIri} ;\n     ?p ?o .\n} LIMIT 50`;

  const sparqlUrl = `/ontology/?lens=${encodeURIComponent(lens)}&sparql=${encodeURIComponent(sparqlPreset)}`;
  return { classIri, lens, studioUrl, sparqlUrl };
}
