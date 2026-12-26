// srv/lib/ontology/core.js
// Workspace-first shim for `@tutorials/ontology` (#3473).
// Resolves from workspace package in local dev/unit tests and falls back to the
// esbuild bundle (`srv/lib/_shared/ontology.bundle.mjs`) at CF deploy time.

let mod;
try {
  mod = await import('@tutorials/ontology');
} catch {
  mod = await import('../_shared/ontology.bundle.mjs');
}

export const {
  NS,
  DEFAULT_PREFIXES,
  CORE_ONTOLOGY_IRI,
  PORTAL_ABOX_GRAPH_IRI,
  KNOWN_DATATYPES,
  IRI_RE,
  PN_PREFIX_RE,
  validatePrefixesMap,
  compactIri,
  expandIri,
  extractHeaderComments,
  parseTurtleToModel,
  readRdfList,
  extractShaclShapes,
  extractDatatypeProperties,
  extractObjectProperties,
  extractClasses,
  getInheritedProperties,
  applySemanticCommand,
  computeModelStats,
  serializeTurtle,
  serializeNTriples,
  normalizeFormat,
  serializeJsonLd,
  parseJsonLdToStore,
  serializeRdfXml,
  parseRdfXmlToStore,
  parseRdfFormat,
  serializeRdfFormat,
  convertRdfFormat,
  validateOntology,
  MAX_PUBLIC_SPARQL_LIMIT,
  MAX_PUBLIC_SPARQL_OFFSET,
  MAX_PUBLIC_SPARQL_CHARS,
  MAX_PUBLIC_TRIPLE_PATTERNS,
  SparqlGuardError,
  guardPublicSparql,
  inspectAdminSparql,
} = mod;
