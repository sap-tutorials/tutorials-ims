// packages/ontology/format-converters.js
// Isomorphic bidirectional RDF format converters for .ttl, .nt, .jsonld, and .owl/.rdf (RDF/XML).
// Zero native or DOM dependencies — runs identically in Node.js and browser Web Workers (#3473).

import { Parser, Store, DataFactory } from 'n3';
import { NS, DEFAULT_PREFIXES, compactIri, expandIri } from './constants.js';
import { parseTurtleToModel } from './rdf-model.js';
import { serializeTurtle, serializeNTriples } from './turtle-serializer.js';

const { namedNode, literal, blankNode, quad } = DataFactory;

const RDF_TYPE = `${NS.RDF}type`;
const XSD_STRING = `${NS.XSD}string`;

// Optional Node-only @sap-tutorials/cap-native acceleration.
// Guarded by `typeof process !== 'undefined'` with zero static `node:*` imports
// so browser Web Workers and Vite/Rollup bundles stay 100% isomorphic.
const NATIVE_MODULE_SPECIFIER = '@sap-tutorials/cap-native';
let _nativeCache; // undefined = unloaded, null = unavailable, object = loaded addon
let _nativeLoader = null;

function isNativeBypassed() {
  return (
    typeof process !== 'undefined'
    && (process.env?.CAP_NATIVE_COMPUTE_BYPASS === 'true'
      || process.env?.CAP_NATIVE_GUARDRAILS_BYPASS === 'true')
  );
}

function defaultNativeLoader() {
  if (typeof process === 'undefined' || !process.versions?.node) return null;
  if (typeof process.getBuiltinModule === 'function') {
    const nodeModule = process.getBuiltinModule('node:module');
    if (nodeModule && typeof nodeModule.createRequire === 'function') {
      return nodeModule.createRequire(import.meta.url)(NATIVE_MODULE_SPECIFIER);
    }
  }
  return null;
}

function getNativeRdfConverter() {
  if (isNativeBypassed()) return null;
  if (_nativeCache !== undefined) return _nativeCache;
  try {
    const mod = _nativeLoader ? _nativeLoader() : defaultNativeLoader();
    _nativeCache = mod && (
      typeof mod.convertRdfFormat === 'function'
      || typeof mod.parseRdfQuads === 'function'
    ) ? mod : null;
  } catch {
    _nativeCache = null;
  }
  return _nativeCache;
}

export function _setNativeRdfConverterLoaderForTest(loader = null) {
  _nativeCache = undefined;
  _nativeLoader = typeof loader === 'function' ? loader : null;
}

export function _isNativeRdfConverterActiveForTest() {
  return getNativeRdfConverter() !== null;
}

function nativeTermToN3(term, fallbackType) {
  if (term && typeof term === 'object') {
    const tt = term.termType || term.type || fallbackType;
    const val = String(term.value ?? '');
    if (tt === 'BlankNode' || tt === 'blank') return blankNode(val.replace(/^_:/, ''));
    if (tt === 'Literal' || tt === 'literal') {
      if (term.language) return literal(val, term.language);
      const dt = typeof term.datatype === 'string' ? term.datatype : term.datatype?.value;
      if (dt) return literal(val, namedNode(dt));
      return literal(val);
    }
    return namedNode(val);
  }
  const s = String(term ?? '');
  if (fallbackType === 'BlankNode' || fallbackType === 'blank' || s.startsWith('_:')) {
    return blankNode(s.replace(/^_:/, ''));
  }
  if (fallbackType === 'Literal' || fallbackType === 'literal') {
    return literal(s);
  }
  return namedNode(s);
}

function nativeQuadsToResult(raw) {
  const quadList = Array.isArray(raw) ? raw : (Array.isArray(raw?.quads) ? raw.quads : null);
  if (!quadList) return null;
  const store = new Store();
  for (const q of quadList) {
    if (!q || typeof q !== 'object') continue;
    const s = nativeTermToN3(q.subject, q.subjectType);
    const p = nativeTermToN3(q.predicate, 'NamedNode');
    let o;
    if (q.object && typeof q.object === 'object') {
      o = nativeTermToN3(q.object, q.objectType);
    } else if (q.objectType === 'Literal' || q.objectType === 'literal' || q.language || q.datatype) {
      const val = String(q.object ?? '');
      if (q.language) o = literal(val, q.language);
      else if (q.datatype) o = literal(val, namedNode(typeof q.datatype === 'string' ? q.datatype : q.datatype.value));
      else o = literal(val);
    } else {
      o = nativeTermToN3(q.object, q.objectType);
    }
    store.addQuad(quad(s, p, o));
  }
  const prefixes = { ...DEFAULT_PREFIXES, ...(raw && !Array.isArray(raw) && raw.prefixes ? raw.prefixes : {}) };
  const headerComments = raw && !Array.isArray(raw) && Array.isArray(raw.headerComments)
    ? raw.headerComments
    : [];
  return { store, prefixes, headerComments };
}

/**
 * Normalize format alias strings to canonical keys: 'ttl' | 'nt' | 'jsonld' | 'owl'.
 */
export function normalizeFormat(fmt) {
  const f = String(fmt || '').trim().toLowerCase().replace(/^\./, '');
  if (f === 'ttl' || f === 'turtle' || f === 'text/turtle') return 'ttl';
  if (f === 'nt' || f === 'ntriples' || f === 'n-triples' || f === 'application/n-triples') return 'nt';
  if (f === 'jsonld' || f === 'json-ld' || f === 'json' || f === 'application/ld+json') return 'jsonld';
  if (f === 'owl' || f === 'rdf' || f === 'rdfxml' || f === 'rdf+xml' || f === 'xml' || f === 'application/rdf+xml') return 'owl';
  throw new TypeError(`Unsupported RDF format: ${String(fmt)}`);
}

// ---------------------------------------------------------------------------
// JSON-LD Serializer & Parser (isomorphic @graph + @context representation)
// ---------------------------------------------------------------------------

export function serializeJsonLd(store, { prefixes = DEFAULT_PREFIXES } = {}) {
  const ctx = { ...prefixes };
  const bySubj = new Map();

  for (const q of store.getQuads(null, null, null, null)) {
    const sId = q.subject.termType === 'BlankNode'
      ? `_:${q.subject.value}`
      : compactIri(q.subject.value, ctx).replace(/^<(.*)>$/, '$1');
    if (!bySubj.has(sId)) bySubj.set(sId, { '@id': sId });
    const node = bySubj.get(sId);

    if (q.predicate.value === RDF_TYPE) {
      const tVal = q.object.termType === 'NamedNode'
        ? compactIri(q.object.value, ctx).replace(/^<(.*)>$/, '$1')
        : `_:${q.object.value}`;
      if (!node['@type']) node['@type'] = [];
      if (!node['@type'].includes(tVal)) node['@type'].push(tVal);
      continue;
    }

    const pKey = compactIri(q.predicate.value, ctx).replace(/^<(.*)>$/, '$1');
    if (!node[pKey]) node[pKey] = [];
    if (q.object.termType === 'NamedNode') {
      node[pKey].push({ '@id': compactIri(q.object.value, ctx).replace(/^<(.*)>$/, '$1') });
    } else if (q.object.termType === 'BlankNode') {
      node[pKey].push({ '@id': `_:${q.object.value}` });
    } else {
      const litObj = { '@value': q.object.value };
      if (q.object.language) {
        litObj['@language'] = q.object.language;
      } else if (q.object.datatype?.value && q.object.datatype.value !== XSD_STRING) {
        litObj['@type'] = compactIri(q.object.datatype.value, ctx).replace(/^<(.*)>$/, '$1');
      }
      node[pKey].push(litObj);
    }
  }

  // Deterministic ordering
  const graph = [...bySubj.values()]
    .sort((a, b) => a['@id'].localeCompare(b['@id']))
    .map((node) => {
      const sorted = { '@id': node['@id'] };
      if (node['@type']) {
        const types = [...node['@type']].sort();
        sorted['@type'] = types.length === 1 ? types[0] : types;
      }
      for (const k of Object.keys(node).filter((x) => x !== '@id' && x !== '@type').sort()) {
        const vals = node[k];
        sorted[k] = vals.length === 1 ? vals[0] : vals;
      }
      return sorted;
    });

  return JSON.stringify({ '@context': ctx, '@graph': graph }, null, 2) + '\n';
}

export function parseJsonLdToStore(jsonLdInput) {
  const doc = typeof jsonLdInput === 'string' ? JSON.parse(jsonLdInput) : jsonLdInput;
  if (!doc || typeof doc !== 'object') {
    throw new SyntaxError('JSON-LD input must be a JSON object or array');
  }
  const store = new Store();
  const prefixes = { ...DEFAULT_PREFIXES };
  if (doc['@context'] && typeof doc['@context'] === 'object' && !Array.isArray(doc['@context'])) {
    for (const [k, v] of Object.entries(doc['@context'])) {
      if (typeof v === 'string' && /^(?:https?:\/\/|urn:)/.test(v)) {
        prefixes[k] = v;
      }
    }
  }

  const toTerm = (rawId) => {
    if (typeof rawId !== 'string' || !rawId) {
      return blankNode(`b_${Math.random().toString(36).slice(2, 9)}`);
    }
    if (rawId.startsWith('_:')) return blankNode(rawId.slice(2));
    return namedNode(expandIri(rawId, prefixes));
  };

  const ingestNode = (node) => {
    if (!node || typeof node !== 'object') return null;
    const subj = toTerm(node['@id']);

    if (node['@type']) {
      const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
      for (const t of types) {
        if (typeof t === 'string') {
          store.addQuad(quad(subj, namedNode(RDF_TYPE), toTerm(t)));
        }
      }
    }

    for (const [key, rawVal] of Object.entries(node)) {
      if (key.startsWith('@')) continue;
      const predIri = expandIri(key, prefixes);
      if (!predIri) continue;
      const pred = namedNode(predIri);
      const vals = Array.isArray(rawVal) ? rawVal : [rawVal];
      for (const v of vals) {
        if (v == null) continue;
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          if (typeof v === 'number') {
            const dt = Number.isInteger(v) ? `${NS.XSD}integer` : `${NS.XSD}decimal`;
            store.addQuad(quad(subj, pred, literal(String(v), namedNode(dt))));
          } else if (typeof v === 'boolean') {
            store.addQuad(quad(subj, pred, literal(String(v), namedNode(`${NS.XSD}boolean`))));
          } else {
            store.addQuad(quad(subj, pred, literal(v)));
          }
        } else if (typeof v === 'object') {
          if ('@value' in v) {
            if (v['@language']) {
              store.addQuad(quad(subj, pred, literal(String(v['@value']), v['@language'])));
            } else if (v['@type']) {
              store.addQuad(quad(subj, pred, literal(String(v['@value']), namedNode(expandIri(v['@type'], prefixes)))));
            } else {
              store.addQuad(quad(subj, pred, literal(String(v['@value']))));
            }
          } else if ('@id' in v && Object.keys(v).length === 1) {
            store.addQuad(quad(subj, pred, toTerm(v['@id'])));
          } else {
            const nested = ingestNode(v);
            if (nested) store.addQuad(quad(subj, pred, nested));
          }
        }
      }
    }
    return subj;
  };

  const nodes = Array.isArray(doc)
    ? doc
    : Array.isArray(doc['@graph'])
      ? doc['@graph']
      : [doc];

  for (const n of nodes) ingestNode(n);

  return { store, prefixes };
}

// ---------------------------------------------------------------------------
// RDF/XML (.owl / .rdf) Serializer & Parser
// ---------------------------------------------------------------------------

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(str) {
  return String(str)
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function splitPredicateQName(iri, prefixes) {
  for (const [prefix, ns] of Object.entries(prefixes || {})) {
    if (iri.startsWith(ns)) {
      const local = iri.slice(ns.length);
      if (/^[A-Za-z_][A-Za-z0-9._-]*$/.test(local)) {
        return { prefix, local, ns };
      }
    }
  }
  const idx = Math.max(iri.lastIndexOf('#'), iri.lastIndexOf('/'));
  const ns = idx >= 0 ? iri.slice(0, idx + 1) : '';
  const local = idx >= 0 ? iri.slice(idx + 1) : iri;
  return { prefix: null, local: local || 'predicate', ns };
}

export function serializeRdfXml(store, { prefixes = DEFAULT_PREFIXES } = {}) {
  const nsMap = { ...DEFAULT_PREFIXES, ...prefixes };
  const extraNs = new Map();
  let extraIdx = 0;

  const qnameFor = (iri) => {
    const sp = splitPredicateQName(iri, nsMap);
    if (sp.prefix) return `${sp.prefix}:${sp.local}`;
    let p = extraNs.get(sp.ns);
    if (!p) {
      p = `ns${++extraIdx}`;
      extraNs.set(sp.ns, p);
      nsMap[p] = sp.ns;
    }
    return `${p}:${sp.local}`;
  };

  // Group triples by subject
  const bySubj = new Map();
  for (const q of store.getQuads(null, null, null, null)) {
    const key = `${q.subject.termType}:${q.subject.value}`;
    if (!bySubj.has(key)) bySubj.set(key, { term: q.subject, quads: [] });
    bySubj.get(key).quads.push(q);
    // Ensure predicate namespace is registered before emitting root xmlns attrs
    qnameFor(q.predicate.value);
  }

  const xmlnsAttrs = Object.entries(nsMap)
    .filter(([k]) => Boolean(k))
    .map(([k, v]) => `    xmlns:${k}="${escapeXml(v)}"`)
    .join('\n');

  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<rdf:RDF`,
    xmlnsAttrs,
    '>',
  ];

  const entries = [...bySubj.values()].sort((a, b) => a.term.value.localeCompare(b.term.value));
  for (const { term, quads } of entries) {
    const subjAttr = term.termType === 'BlankNode'
      ? `rdf:nodeID="${escapeXml(term.value)}"`
      : `rdf:about="${escapeXml(term.value)}"`;
    lines.push(`  <rdf:Description ${subjAttr}>`);
    const sortedQuads = [...quads].sort((a, b) => {
      const pc = a.predicate.value.localeCompare(b.predicate.value);
      return pc !== 0 ? pc : a.object.value.localeCompare(b.object.value);
    });
    for (const q of sortedQuads) {
      const pq = qnameFor(q.predicate.value);
      if (q.object.termType === 'NamedNode') {
        lines.push(`    <${pq} rdf:resource="${escapeXml(q.object.value)}"/>`);
      } else if (q.object.termType === 'BlankNode') {
        lines.push(`    <${pq} rdf:nodeID="${escapeXml(q.object.value)}"/>`);
      } else {
        let attr = '';
        if (q.object.language) {
          attr = ` xml:lang="${escapeXml(q.object.language)}"`;
        } else if (q.object.datatype?.value && q.object.datatype.value !== XSD_STRING) {
          attr = ` rdf:datatype="${escapeXml(q.object.datatype.value)}"`;
        }
        lines.push(`    <${pq}${attr}>${escapeXml(q.object.value)}</${pq}>`);
      }
    }
    lines.push('  </rdf:Description>');
  }

  lines.push('</rdf:RDF>');
  return lines.join('\n') + '\n';
}

/**
 * Lightweight isomorphic RDF/XML parser supporting standard `<rdf:RDF>` documents
 * (both `<rdf:Description>` and typed node elements like `<owl:Class rdf:about="...">`).
 */
export function parseRdfXmlToStore(xmlSource) {
  if (typeof xmlSource !== 'string' || !xmlSource.includes('<rdf:RDF')) {
    throw new SyntaxError('Invalid RDF/XML: missing <rdf:RDF> root element');
  }
  const store = new Store();
  const prefixes = { ...DEFAULT_PREFIXES };

  // Extract xmlns declarations from <rdf:RDF ...>
  const rootMatch = /<rdf:RDF\b([^>]*)>/s.exec(xmlSource);
  if (rootMatch) {
    const nsRx = /xmlns:([A-Za-z0-9_-]+)\s*=\s*"([^"]+)"/g;
    let m;
    while ((m = nsRx.exec(rootMatch[1]))) {
      prefixes[m[1]] = unescapeXml(m[2]);
    }
  }

  const expandQName = (qname) => {
    const colon = qname.indexOf(':');
    if (colon < 0) return qname;
    const p = qname.slice(0, colon);
    const l = qname.slice(colon + 1);
    const ns = prefixes[p];
    if (!ns) throw new SyntaxError(`Undeclared XML namespace prefix: ${p}`);
    return `${ns}${l}`;
  };

  // Strip XML declaration and outer <rdf:RDF ...> ... </rdf:RDF>
  const body = xmlSource
    .replace(/<\?xml[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^[\s\S]*?<rdf:RDF\b[^>]*>/, '')
    .replace(/<\/rdf:RDF>[\s\S]*$/, '');

  // Match top-level subject elements (<tagName attrs>inner</tagName> or <tagName attrs/>)
  const elemRx = /<([A-Za-z_][A-Za-z0-9_.:-]*)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/g;
  let m;
  while ((m = elemRx.exec(body))) {
    const tagName = m[1];
    const attrsStr = m[2] || '';
    const inner = m[3] || '';

    const aboutMatch = /rdf:about\s*=\s*"([^"]+)"/.exec(attrsStr);
    const nodeIdMatch = /rdf:nodeID\s*=\s*"([^"]+)"/.exec(attrsStr);
    const subj = aboutMatch
      ? namedNode(unescapeXml(aboutMatch[1]))
      : nodeIdMatch
        ? blankNode(unescapeXml(nodeIdMatch[1]))
        : blankNode(`xml_${Math.random().toString(36).slice(2, 9)}`);

    if (tagName !== 'rdf:Description') {
      store.addQuad(quad(subj, namedNode(RDF_TYPE), namedNode(expandQName(tagName))));
    }

    // Parse property child elements
    const propRx = /<([A-Za-z_][A-Za-z0-9_.:-]*)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/g;
    let pm;
    while ((pm = propRx.exec(inner))) {
      const pTag = pm[1];
      const pAttrs = pm[2] || '';
      const pBody = pm[3];
      const pred = namedNode(expandQName(pTag));

      const resMatch = /rdf:resource\s*=\s*"([^"]+)"/.exec(pAttrs);
      const pNodeIdMatch = /rdf:nodeID\s*=\s*"([^"]+)"/.exec(pAttrs);
      if (resMatch) {
        store.addQuad(quad(subj, pred, namedNode(unescapeXml(resMatch[1]))));
      } else if (pNodeIdMatch) {
        store.addQuad(quad(subj, pred, blankNode(unescapeXml(pNodeIdMatch[1]))));
      } else if (pBody !== undefined) {
        const dtMatch = /rdf:datatype\s*=\s*"([^"]+)"/.exec(pAttrs);
        const langMatch = /xml:lang\s*=\s*"([^"]+)"/.exec(pAttrs);
        const text = unescapeXml(pBody);
        if (langMatch) {
          store.addQuad(quad(subj, pred, literal(text, langMatch[1])));
        } else if (dtMatch) {
          store.addQuad(quad(subj, pred, literal(text, namedNode(unescapeXml(dtMatch[1])))));
        } else {
          store.addQuad(quad(subj, pred, literal(text)));
        }
      }
    }
  }

  return { store, prefixes };
}

/**
 * Parse any supported RDF format into `{ store, prefixes, headerComments }`.
 */
export function parseRdfFormat(input, format) {
  const fmt = normalizeFormat(format);
  const native = getNativeRdfConverter();
  if (native && typeof native.parseRdfQuads === 'function') {
    try {
      const inputStr = typeof input === 'string' ? input : JSON.stringify(input);
      const res = nativeQuadsToResult(native.parseRdfQuads(inputStr, fmt));
      if (res) return res;
    } catch {
      // Fall back seamlessly to isomorphic JS parser
    }
  }
  if (fmt === 'ttl') {
    const res = parseTurtleToModel(input);
    if (res.parseError) throw new SyntaxError(res.parseError.message);
    return res;
  }
  if (fmt === 'nt') {
    const parser = new Parser({ format: 'N-Triples' });
    const store = new Store();
    store.addQuads(parser.parse(String(input || '')));
    return { store, prefixes: { ...DEFAULT_PREFIXES }, headerComments: [] };
  }
  if (fmt === 'jsonld') {
    const res = parseJsonLdToStore(input);
    return { ...res, headerComments: [] };
  }
  if (fmt === 'owl') {
    const res = parseRdfXmlToStore(input);
    return { ...res, headerComments: [] };
  }
  throw new TypeError(`Unsupported RDF format: ${format}`);
}

/**
 * Serialize an N3.Store into any supported RDF format.
 */
export function serializeRdfFormat(store, format, { prefixes = DEFAULT_PREFIXES, headerComments = [] } = {}) {
  const fmt = normalizeFormat(format);
  if (fmt === 'ttl') return serializeTurtle(store, { prefixes, headerComments });
  if (fmt === 'nt') return serializeNTriples(store);
  if (fmt === 'jsonld') return serializeJsonLd(store, { prefixes });
  if (fmt === 'owl') return serializeRdfXml(store, { prefixes });
  throw new TypeError(`Unsupported RDF format: ${format}`);
}

/**
 * Convert directly between any two supported RDF formats (`.ttl`, `.nt`, `.jsonld`, `.owl`).
 */
export function convertRdfFormat(input, fromFormat, toFormat, opts = {}) {
  const fromFmt = normalizeFormat(fromFormat);
  const toFmt = normalizeFormat(toFormat);
  const native = getNativeRdfConverter();
  if (native && typeof native.convertRdfFormat === 'function' && !opts?.headerComments?.length) {
    try {
      const inputStr = typeof input === 'string' ? input : JSON.stringify(input);
      const out = native.convertRdfFormat(inputStr, fromFmt, toFmt, opts.prefixes ?? DEFAULT_PREFIXES);
      if (typeof out === 'string') return out;
    } catch {
      // Fall back seamlessly to isomorphic JS conversion
    }
  }
  const parsed = parseRdfFormat(input, fromFmt);
  const mergedPrefixes = opts.prefixes || parsed.prefixes || DEFAULT_PREFIXES;
  const headerComments = opts.headerComments || parsed.headerComments || [];
  return serializeRdfFormat(parsed.store, toFmt, {
    prefixes: mergedPrefixes,
    headerComments,
  });
}
