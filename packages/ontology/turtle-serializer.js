// packages/ontology/turtle-serializer.js
// Deterministic Subject-Block Turtle Serializer & N-Triples emitter (#3473).
//
// Invariants:
//   1. Preserves leading `#` header comments and author-ordered `@prefix` blocks.
//   2. Emits deterministic sections:
//        owl:Ontology → owl:Class (+ inline sh:PropertyShape sorted by sh:order/sh:path)
//        → owl:ObjectProperty → owl:DatatypeProperty → other subjects
//      sorted alphabetically by CURIE within each section.
//   3. Guarantees strict idempotence:
//        serializeTurtle(parse(serializeTurtle(store))) === serializeTurtle(store)

import { DataFactory } from 'n3';
import { NS, DEFAULT_PREFIXES, compactIri, validatePrefixesMap } from './constants.js';
import { readRdfList } from './rdf-model.js';

const { namedNode } = DataFactory;

const RDF_TYPE      = `${NS.RDF}type`;
const RDF_FIRST     = `${NS.RDF}first`;
const RDF_REST      = `${NS.RDF}rest`;
const RDF_NIL       = `${NS.RDF}nil`;
const XSD_STRING    = `${NS.XSD}string`;
const XSD_INTEGER   = `${NS.XSD}integer`;
const XSD_BOOLEAN   = `${NS.XSD}boolean`;
const XSD_DECIMAL   = `${NS.XSD}decimal`;
const OWL_ONTOLOGY  = `${NS.OWL}Ontology`;
const OWL_CLASS     = `${NS.OWL}Class`;
const RDFS_CLASS    = `${NS.RDFS}Class`;
const OWL_OBJ_PROP  = `${NS.OWL}ObjectProperty`;
const OWL_DATA_PROP = `${NS.OWL}DatatypeProperty`;
const SH_PROPERTY   = `${NS.SH}property`;
const SH_PATH       = `${NS.SH}path`;
const SH_ORDER      = `${NS.SH}order`;

const PREDICATE_ORDER = new Map([
  [RDF_TYPE, 0],
  [`${NS.RDFS}label`, 1],
  [`${NS.RDFS}comment`, 2],
  [`${NS.DCTERMS}title`, 3],
  [`${NS.DCTERMS}description`, 4],
  [`${NS.OWL}versionInfo`, 5],
  [`${NS.KG}isAbstract`, 6],
  [`${NS.RDFS}subClassOf`, 10],
  [`${NS.OWL}equivalentClass`, 11],
  [`${NS.OWL}disjointWith`, 12],
  [`${NS.RDFS}subPropertyOf`, 13],
  [`${NS.RDFS}domain`, 14],
  [`${NS.RDFS}range`, 15],
  [`${NS.OWL}inverseOf`, 16],
  [`${NS.SH}targetClass`, 20],
  [`${NS.SH}path`, 21],
  [`${NS.SH}name`, 22],
  [`${NS.SH}description`, 23],
  [`${NS.SH}datatype`, 24],
  [`${NS.SH}class`, 25],
  [`${NS.SH}minCount`, 26],
  [`${NS.SH}maxCount`, 27],
  [`${NS.SH}pattern`, 28],
  [`${NS.SH}in`, 29],
  [`${NS.SH}order`, 30],
  [SH_PROPERTY, 90],
]);

function escapeTurtleString(val) {
  return String(val)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
}

function isRdfListHead(store, term) {
  if (!term || term.termType !== 'BlankNode') return false;
  return store.getQuads(term, namedNode(RDF_FIRST), null, null).length > 0;
}

function collectReferencedBlankNodes(store) {
  const counts = new Map();
  for (const q of store.getQuads(null, null, null, null)) {
    if (q.object.termType === 'BlankNode') {
      counts.set(q.object.value, (counts.get(q.object.value) || 0) + 1);
    }
  }
  return counts;
}

function sortPredicates(predIris, prefixes) {
  return [...predIris].sort((a, b) => {
    const pa = PREDICATE_ORDER.has(a) ? PREDICATE_ORDER.get(a) : 50;
    const pb = PREDICATE_ORDER.has(b) ? PREDICATE_ORDER.get(b) : 50;
    if (pa !== pb) return pa - pb;
    return compactIri(a, prefixes).localeCompare(compactIri(b, prefixes));
  });
}

function formatLiteral(term, prefixes) {
  const escaped = escapeTurtleString(term.value);
  if (term.language) {
    return `"${escaped}"@${term.language}`;
  }
  const dt = term.datatype?.value;
  if (!dt || dt === XSD_STRING) {
    return `"${escaped}"`;
  }
  if (dt === XSD_INTEGER && /^-?\d+$/.test(term.value)) {
    return term.value;
  }
  if (dt === XSD_BOOLEAN && (term.value === 'true' || term.value === 'false')) {
    return term.value;
  }
  if (dt === XSD_DECIMAL && /^-?\d+\.\d+$/.test(term.value)) {
    return term.value;
  }
  return `"${escaped}"^^${compactIri(dt, prefixes)}`;
}

function formatTerm(store, term, prefixes, inlineBlanks, indent, visitedBlanks) {
  if (term.termType === 'NamedNode') {
    return compactIri(term.value, prefixes);
  }
  if (term.termType === 'Literal') {
    return formatLiteral(term, prefixes);
  }
  if (term.termType === 'BlankNode') {
    if (visitedBlanks.has(term.value)) {
      return `_:${term.value}`;
    }
    if (isRdfListHead(store, term)) {
      const items = readRdfList(store, term);
      const rendered = items.map((it) =>
        formatTerm(store, it, prefixes, inlineBlanks, indent, visitedBlanks)
      );
      return `( ${rendered.join(' ')} )`;
    }
    if (inlineBlanks.has(term.value)) {
      const nextVisited = new Set(visitedBlanks);
      nextVisited.add(term.value);
      return formatBlankNodeInline(store, term, prefixes, inlineBlanks, indent, nextVisited);
    }
    return `_:${term.value}`;
  }
  return String(term.value);
}

function formatBlankNodeInline(store, bnTerm, prefixes, inlineBlanks, indent, visitedBlanks) {
  const quads = store.getQuads(bnTerm, null, null, null);
  if (quads.length === 0) return '[]';

  const byPred = new Map();
  for (const q of quads) {
    const p = q.predicate.value;
    if (!byPred.has(p)) byPred.set(p, []);
    byPred.get(p).push(q.object);
  }

  const preds = sortPredicates(byPred.keys(), prefixes);
  const parts = [];
  for (const p of preds) {
    const pStr = p === RDF_TYPE ? 'a' : compactIri(p, prefixes);
    const objs = byPred
      .get(p)
      .map((o) => formatTerm(store, o, prefixes, inlineBlanks, indent + '  ', visitedBlanks))
      .sort();
    parts.push(`${pStr} ${objs.join(', ')}`);
  }

  // Keep short blank nodes single-line; wrap longer SHACL PropertyShapes neatly
  const singleLine = `[ ${parts.join(' ; ')} ]`;
  if (singleLine.length <= 96) return singleLine;

  const innerIndent = indent + '    ';
  return `[\n${innerIndent}${parts.join(` ;\n${innerIndent}`)}\n${indent}  ]`;
}

function shaclPropSortKey(store, term, prefixes) {
  if (term.termType !== 'BlankNode') return `9999:${term.value}`;
  const orderQ = store.getQuads(term, namedNode(SH_ORDER), null, null)[0];
  const orderNum = orderQ ? Number.parseInt(orderQ.object.value, 10) : 9999;
  const orderPad = String(Number.isFinite(orderNum) ? orderNum : 9999).padStart(4, '0');
  const pathQ = store.getQuads(term, namedNode(SH_PATH), null, null)[0];
  const pathStr = pathQ ? compactIri(pathQ.object.value, prefixes) : '';
  return `${orderPad}:${pathStr}`;
}

function classifySubjectSection(store, subjectTerm) {
  const types = new Set(
    store.getQuads(subjectTerm, namedNode(RDF_TYPE), null, null).map((q) => q.object.value)
  );
  if (types.has(OWL_ONTOLOGY)) return 0;
  if (types.has(OWL_CLASS) || types.has(RDFS_CLASS)) return 1;
  if (types.has(OWL_OBJ_PROP)) return 2;
  if (types.has(OWL_DATA_PROP)) return 3;
  return 4;
}

function serializeSubjectBlock(store, subjectTerm, prefixes, inlineBlanks) {
  const quads = store.getQuads(subjectTerm, null, null, null);
  if (quads.length === 0) return '';

  const byPred = new Map();
  for (const q of quads) {
    const p = q.predicate.value;
    if (!byPred.has(p)) byPred.set(p, []);
    byPred.get(p).push(q.object);
  }

  const preds = sortPredicates(byPred.keys(), prefixes);
  const subjStr = subjectTerm.termType === 'NamedNode'
    ? compactIri(subjectTerm.value, prefixes)
    : `_:${subjectTerm.value}`;

  const lines = [];
  for (let i = 0; i < preds.length; i++) {
    const p = preds[i];
    const pStr = p === RDF_TYPE ? 'a' : compactIri(p, prefixes);
    const rawObjs = byPred.get(p);

    let renderedObjs;
    if (p === SH_PROPERTY) {
      const sorted = [...rawObjs].sort((a, b) =>
        shaclPropSortKey(store, a, prefixes).localeCompare(shaclPropSortKey(store, b, prefixes))
      );
      renderedObjs = sorted.map((o) =>
        formatTerm(store, o, prefixes, inlineBlanks, '  ', new Set())
      );
    } else {
      renderedObjs = rawObjs
        .map((o) => formatTerm(store, o, prefixes, inlineBlanks, '  ', new Set()))
        .sort();
    }

    const terminator = i === preds.length - 1 ? ' .' : ' ;';
    if (p === SH_PROPERTY && renderedObjs.length > 1) {
      lines.push(`  ${pStr} ${renderedObjs.join(',\n    ')}${terminator}`);
    } else {
      lines.push(`  ${pStr} ${renderedObjs.join(', ')}${terminator}`);
    }
  }

  return `${subjStr}\n${lines.join('\n')}`;
}

/**
 * Detect blank nodes participating in a cycle (e.g. `_:a :p _:b . _:b :q _:a .`)
 * so they are never marked inline-only (which would otherwise drop the entire
 * cyclic component because no non-blank root references them).
 */
function findCyclicBlankNodes(store) {
  const bnAdj = new Map();
  for (const q of store.getQuads(null, null, null, null)) {
    if (q.subject.termType === 'BlankNode' && q.object.termType === 'BlankNode') {
      if (!bnAdj.has(q.subject.value)) bnAdj.set(q.subject.value, []);
      bnAdj.get(q.subject.value).push(q.object.value);
    }
  }
  const cyclic = new Set();
  const state = new Map(); // 0/undefined=unvisited, 1=visiting, 2=done
  const path = [];
  function dfs(u) {
    state.set(u, 1);
    path.push(u);
    for (const v of bnAdj.get(u) || []) {
      const st = state.get(v) || 0;
      if (st === 1) {
        const idx = path.indexOf(v);
        for (let i = idx; i < path.length; i++) cyclic.add(path[i]);
      } else if (st === 0) {
        dfs(v);
      }
    }
    path.pop();
    state.set(u, 2);
  }
  for (const u of bnAdj.keys()) {
    if (!state.has(u)) dfs(u);
  }
  return cyclic;
}

/**
 * Serialize an N3.Store into deterministic, human-friendly Turtle preserving
 * leading `#` header comments and ordered `@prefix` declarations.
 */
export function serializeTurtle(store, { prefixes = DEFAULT_PREFIXES, headerComments = [] } = {}) {
  const safePrefixes = validatePrefixesMap(prefixes || DEFAULT_PREFIXES);
  const out = [];

  if (Array.isArray(headerComments) && headerComments.length > 0) {
    out.push(headerComments.join('\n'));
    out.push('');
  }

  const prefixEntries = Object.entries(safePrefixes);
  if (prefixEntries.length > 0) {
    const maxLen = Math.max(...prefixEntries.map(([k]) => k.length));
    for (const [k, ns] of prefixEntries) {
      const pad = ' '.repeat(Math.max(1, maxLen - k.length + 1));
      out.push(`@prefix ${k}:${pad}<${ns}> .`);
    }
    out.push('');
  }

  // Blank nodes referenced once (and NOT part of a blank-node cycle) are inlined.
  const bnRefCounts = collectReferencedBlankNodes(store);
  const cyclicBlanks = findCyclicBlankNodes(store);
  const inlineBlanks = new Set();
  for (const [bnId, count] of bnRefCounts.entries()) {
    if (count === 1 && !cyclicBlanks.has(bnId)) inlineBlanks.add(bnId);
  }
  // Mark non-cyclic RDF list nodes as inlined so they never emit as top-level subjects.
  for (const q of store.getQuads(null, namedNode(RDF_FIRST), null, null)) {
    if (q.subject.termType === 'BlankNode' && !cyclicBlanks.has(q.subject.value)) {
      inlineBlanks.add(q.subject.value);
    }
  }
  for (const q of store.getQuads(null, namedNode(RDF_REST), null, null)) {
    if (q.subject.termType === 'BlankNode' && !cyclicBlanks.has(q.subject.value)) {
      inlineBlanks.add(q.subject.value);
    }
  }

  // Collect top-level subjects
  const subjectMap = new Map();
  for (const q of store.getQuads(null, null, null, null)) {
    if (q.subject.termType === 'BlankNode' && inlineBlanks.has(q.subject.value)) {
      continue;
    }
    const key = `${q.subject.termType}:${q.subject.value}`;
    if (!subjectMap.has(key)) subjectMap.set(key, q.subject);
  }

  const subjects = [...subjectMap.values()].sort((a, b) => {
    const sa = classifySubjectSection(store, a);
    const sb = classifySubjectSection(store, b);
    if (sa !== sb) return sa - sb;
    const ca = a.termType === 'NamedNode' ? compactIri(a.value, safePrefixes) : `_:${a.value}`;
    const cb = b.termType === 'NamedNode' ? compactIri(b.value, safePrefixes) : `_:${b.value}`;
    return ca.localeCompare(cb);
  });

  const blocks = [];
  for (const subj of subjects) {
    const block = serializeSubjectBlock(store, subj, safePrefixes, inlineBlanks);
    if (block) blocks.push(block);
  }

  if (blocks.length > 0) {
    out.push(blocks.join('\n\n'));
  }

  return out.join('\n').replace(/\n+$/, '\n');
}

/**
 * Serialize an N3.Store into deterministic N-Triples (one triple per line)
 * suitable for HANA KGE `KG_GRAPH_INSERT` batches.
 *
 * When `skolemBaseIri` is supplied (recommended for batched HANA KGE inserts),
 * blank nodes are deterministically skolemized into `<skolemBaseIri#_bn_<n>>`
 * IRIs so SHACL `sh:property` blank-node subtrees never fragment across
 * `KG_GRAPH_INSERT` batch boundaries.
 */
export function serializeNTriples(store, { skolemBaseIri = null } = {}) {
  const bnIdMap = new Map();
  let bnSeq = 0;
  const mapBn = (id) => {
    if (!bnIdMap.has(id)) {
      bnIdMap.set(id, ++bnSeq);
    }
    const seq = bnIdMap.get(id);
    if (skolemBaseIri) {
      return `<${skolemBaseIri}#_bn_${seq}>`;
    }
    return `_:b${seq}`;
  };

  const formatNtTerm = (term) => {
    if (term.termType === 'NamedNode') return `<${term.value}>`;
    if (term.termType === 'BlankNode') return mapBn(term.value);
    if (term.termType === 'Literal') {
      const escaped = escapeTurtleString(term.value);
      if (term.language) return `"${escaped}"@${term.language}`;
      if (term.datatype?.value && term.datatype.value !== XSD_STRING) {
        return `"${escaped}"^^<${term.datatype.value}>`;
      }
      return `"${escaped}"`;
    }
    return `<${term.value}>`;
  };

  const lines = [];
  for (const q of store.getQuads(null, null, null, null)) {
    lines.push(`${formatNtTerm(q.subject)} ${formatNtTerm(q.predicate)} ${formatNtTerm(q.object)} .`);
  }
  lines.sort();
  return lines.join('\n');
}
