// packages/ontology/constants.js
// Canonical namespace IRIs, default prefixes, and XSD datatype allowlist
// for the developers.sap.com Knowledge Graph Ontology Studio (#3473).

export const NS = Object.freeze({
  KG:      'https://developers.sap.com/kg/',
  OWL:     'http://www.w3.org/2002/07/owl#',
  RDF:     'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  RDFS:    'http://www.w3.org/2000/01/rdf-schema#',
  XSD:     'http://www.w3.org/2001/XMLSchema#',
  SH:      'http://www.w3.org/ns/shacl#',
  SKOS:    'http://www.w3.org/2004/02/skos/core#',
  DCTERMS: 'http://purl.org/dc/terms/',
});

export const DEFAULT_PREFIXES = Object.freeze({
  kg:      NS.KG,
  owl:     NS.OWL,
  rdf:     NS.RDF,
  rdfs:    NS.RDFS,
  xsd:     NS.XSD,
  sh:      NS.SH,
  skos:    NS.SKOS,
  dcterms: NS.DCTERMS,
});

export const CORE_ONTOLOGY_IRI = 'https://developers.sap.com/kg/ontology/core';
export const PORTAL_ABOX_GRAPH_IRI = 'https://developers.sap.com/kg/tutorials-v3';

export const KNOWN_DATATYPES = Object.freeze(new Set([
  `${NS.XSD}string`,
  `${NS.XSD}boolean`,
  `${NS.XSD}integer`,
  `${NS.XSD}int`,
  `${NS.XSD}long`,
  `${NS.XSD}short`,
  `${NS.XSD}decimal`,
  `${NS.XSD}float`,
  `${NS.XSD}double`,
  `${NS.XSD}date`,
  `${NS.XSD}dateTime`,
  `${NS.XSD}time`,
  `${NS.XSD}duration`,
  `${NS.XSD}anyURI`,
  `${NS.XSD}nonNegativeInteger`,
  `${NS.XSD}positiveInteger`,
  `${NS.XSD}normalizedString`,
  `${NS.XSD}token`,
  `${NS.XSD}language`,
  `${NS.RDF}langString`,
  `${NS.RDF}HTML`,
  `${NS.RDFS}Literal`,
]));

export const IRI_RE = /^(?:https?:\/\/[A-Za-z0-9./_~:#?[\]@!$&'()*+,;=%-]+|urn:[A-Za-z0-9:._~-]+)$/;

// Turtle PN_PREFIX (empty prefix allowed for default `:`; non-empty cannot start/end with `.`).
export const PN_PREFIX_RE = /^(?:|[A-Za-z](?:[A-Za-z0-9._-]*[A-Za-z0-9_-])?)$/;

// Turtle PN_LOCAL safe subset (cannot end with `.`).
const PN_LOCAL_RE = /^[A-Za-z_](?:[A-Za-z0-9._-]*[A-Za-z0-9_-])?$/;

/**
 * Validate a prefix map `{ [prefix]: namespaceIri }` against Turtle PN_PREFIX
 * and safe IRI rules so unescaped prefixes can never corrupt or inject Turtle.
 * Throws TypeError on invalid entry; returns a sanitized shallow copy.
 */
export function validatePrefixesMap(prefixes) {
  if (!prefixes || typeof prefixes !== 'object' || Array.isArray(prefixes)) {
    throw new TypeError('prefixes must be a plain object mapping prefix to namespace IRI');
  }
  const clean = {};
  for (const [k, v] of Object.entries(prefixes)) {
    if (typeof k !== 'string' || !PN_PREFIX_RE.test(k)) {
      throw new TypeError(`Invalid Turtle prefix key: ${JSON.stringify(k)}`);
    }
    if (typeof v !== 'string' || !IRI_RE.test(v) || /[\s<>"{}|^`\\]/.test(v)) {
      throw new TypeError(`Invalid namespace IRI for prefix '${k}': ${JSON.stringify(v)}`);
    }
    clean[k] = v;
  }
  return clean;
}

/**
 * Compact a full IRI to a CURIE using the provided prefix map when possible,
 * otherwise return `<iri>`.
 */
export function compactIri(iri, prefixes = DEFAULT_PREFIXES) {
  if (typeof iri !== 'string' || !iri) return '';
  let bestPrefix = null;
  let bestNs = '';
  for (const [prefix, ns] of Object.entries(prefixes || {})) {
    if (typeof ns !== 'string' || !ns) continue;
    if (iri.startsWith(ns) && ns.length > bestNs.length) {
      const local = iri.slice(ns.length);
      if (PN_LOCAL_RE.test(local)) {
        bestPrefix = prefix;
        bestNs = ns;
      }
    }
  }
  if (bestPrefix !== null) {
    return `${bestPrefix}:${iri.slice(bestNs.length)}`;
  }
  return `<${iri}>`;
}

/**
 * Expand a CURIE or bracketed `<iri>` into a full IRI string.
 */
export function expandIri(value, prefixes = DEFAULT_PREFIXES) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('<') && trimmed.endsWith('>')) {
    return trimmed.slice(1, -1);
  }
  if (/^(?:https?:\/\/|urn:)/.test(trimmed)) {
    return trimmed;
  }
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx >= 0) {
    const prefix = trimmed.slice(0, colonIdx);
    const local = trimmed.slice(colonIdx + 1);
    const ns = prefixes?.[prefix];
    if (ns) return `${ns}${local}`;
  }
  return trimmed;
}
