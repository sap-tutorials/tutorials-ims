// packages/ontology/rdf-model.js
// Isomorphic N3.Store-backed semantic model for OWL + SHACL ontologies (#3473).

import { Parser, Store, DataFactory } from 'n3';
import { NS, DEFAULT_PREFIXES, compactIri, expandIri } from './constants.js';

const { namedNode, literal, blankNode, quad } = DataFactory;

const RDF_TYPE        = `${NS.RDF}type`;
const RDF_FIRST       = `${NS.RDF}first`;
const RDF_REST        = `${NS.RDF}rest`;
const RDF_NIL         = `${NS.RDF}nil`;
const RDFS_LABEL      = `${NS.RDFS}label`;
const RDFS_COMMENT    = `${NS.RDFS}comment`;
const RDFS_CLASS      = `${NS.RDFS}Class`;
const RDFS_SUBCLASS   = `${NS.RDFS}subClassOf`;
const RDFS_SUBPROP    = `${NS.RDFS}subPropertyOf`;
const RDFS_DOMAIN     = `${NS.RDFS}domain`;
const RDFS_RANGE      = `${NS.RDFS}range`;
const OWL_ONTOLOGY    = `${NS.OWL}Ontology`;
const OWL_CLASS       = `${NS.OWL}Class`;
const OWL_OBJ_PROP    = `${NS.OWL}ObjectProperty`;
const OWL_DATA_PROP   = `${NS.OWL}DatatypeProperty`;
const OWL_ANN_PROP    = `${NS.OWL}AnnotationProperty`;
const OWL_SYM_PROP    = `${NS.OWL}SymmetricProperty`;
const OWL_TRANS_PROP  = `${NS.OWL}TransitiveProperty`;
const OWL_FUNC_PROP   = `${NS.OWL}FunctionalProperty`;
const OWL_INVERSE_OF  = `${NS.OWL}inverseOf`;
const OWL_EQUIV_CLASS = `${NS.OWL}equivalentClass`;
const OWL_DISJOINT    = `${NS.OWL}disjointWith`;
const OWL_UNION_OF    = `${NS.OWL}unionOf`;
const SH_NODE_SHAPE   = `${NS.SH}NodeShape`;
const SH_PROP_SHAPE   = `${NS.SH}PropertyShape`;
const SH_TARGET_CLASS = `${NS.SH}targetClass`;
const SH_PROPERTY     = `${NS.SH}property`;
const SH_PATH         = `${NS.SH}path`;
const SH_DATATYPE     = `${NS.SH}datatype`;
const SH_CLASS        = `${NS.SH}class`;
const SH_MIN_COUNT    = `${NS.SH}minCount`;
const SH_MAX_COUNT    = `${NS.SH}maxCount`;
const SH_PATTERN      = `${NS.SH}pattern`;
const SH_IN           = `${NS.SH}in`;
const SH_ORDER        = `${NS.SH}order`;
const SH_NAME         = `${NS.SH}name`;
const SH_DESCRIPTION  = `${NS.SH}description`;
const KG_IS_ABSTRACT  = `${NS.KG}isAbstract`;

/**
 * Extract leading `#` header comment lines (before any @prefix/PREFIX/triple).
 */
export function extractHeaderComments(turtleSource) {
  if (typeof turtleSource !== 'string') return [];
  const lines = turtleSource.replace(/\r\n/g, '\n').split('\n');
  const comments = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('#')) {
      comments.push(line);
    } else if (trimmed === '') {
      if (comments.length > 0) comments.push('');
    } else {
      break;
    }
  }
  while (comments.length > 0 && comments[comments.length - 1] === '') {
    comments.pop();
  }
  return comments;
}

/**
 * Extract ordered `@prefix` / `PREFIX` declarations from raw Turtle so we
 * preserve the author's prefix ordering deterministically.
 */
function extractDeclaredPrefixOrder(turtleSource) {
  const ordered = {};
  if (typeof turtleSource !== 'string') return ordered;
  const rx = /^(?:\s*@prefix|\s*PREFIX)\s+([A-Za-z0-9_-]*):\s*<([^>]+)>\s*\.?/gim;
  let m;
  while ((m = rx.exec(turtleSource))) {
    ordered[m[1]] = m[2];
  }
  return ordered;
}

/**
 * Parse a Turtle string into an N3.Store + ordered prefix map + leading comments.
 * Never throws on syntax errors; returns `{ store, prefixes, headerComments, parseError }`.
 */
export function parseTurtleToModel(turtleSource) {
  const source = typeof turtleSource === 'string' ? turtleSource : '';
  const headerComments = extractHeaderComments(source);
  const declaredPrefixes = extractDeclaredPrefixOrder(source);
  const store = new Store();

  let parsedPrefixes = {};
  let parseError = null;

  try {
    const parser = new Parser();
    const quads = parser.parse(source, null, (prefix, prefixNode) => {
      if (prefixNode && typeof prefixNode.value === 'string') {
        parsedPrefixes[prefix] = prefixNode.value;
      }
    });
    if (Array.isArray(quads)) {
      store.addQuads(quads);
    }
  } catch (err) {
    const lineMatch = /on line (\d+)/i.exec(err?.message || '');
    parseError = {
      message: err?.message || String(err),
      line: lineMatch ? Number(lineMatch[1]) : 1,
      column: 1,
    };
  }

  // Merge prefixes preserving declared order first, then any parsed extras.
  const prefixes = { ...declaredPrefixes };
  for (const [k, v] of Object.entries(parsedPrefixes)) {
    if (!(k in prefixes)) prefixes[k] = v;
  }
  if (Object.keys(prefixes).length === 0) {
    Object.assign(prefixes, DEFAULT_PREFIXES);
  }

  return { store, prefixes, headerComments, parseError };
}

/**
 * Cycle-safe RDF list reader (`rdf:first` / `rdf:rest`).
 */
export function readRdfList(store, headTerm) {
  const items = [];
  const visited = new Set();
  let current = headTerm;
  while (current && current.value !== RDF_NIL) {
    const key = `${current.termType}:${current.value}`;
    if (visited.has(key)) break;
    visited.add(key);
    const firstQuads = store.getQuads(current, namedNode(RDF_FIRST), null, null);
    if (firstQuads.length === 0) break;
    items.push(firstQuads[0].object);
    const restQuads = store.getQuads(current, namedNode(RDF_REST), null, null);
    if (restQuads.length === 0) break;
    current = restQuads[0].object;
  }
  return items;
}

/**
 * Resolve `rdfs:domain` or `rdfs:range` objects, expanding `owl:unionOf` blank nodes.
 */
function resolveClassExpressions(store, subjectNode, predicateIri) {
  const out = [];
  const seen = new Set();
  for (const q of store.getQuads(subjectNode, namedNode(predicateIri), null, null)) {
    const obj = q.object;
    if (obj.termType === 'NamedNode') {
      if (!seen.has(obj.value)) {
        seen.add(obj.value);
        out.push(obj.value);
      }
    } else if (obj.termType === 'BlankNode') {
      const unionQuads = store.getQuads(obj, namedNode(OWL_UNION_OF), null, null);
      for (const uq of unionQuads) {
        for (const member of readRdfList(store, uq.object)) {
          if (member.termType === 'NamedNode' && !seen.has(member.value)) {
            seen.add(member.value);
            out.push(member.value);
          }
        }
      }
    }
  }
  return out;
}

function getFirstLiteral(store, subjectNode, predicateIri) {
  const quads = store.getQuads(subjectNode, namedNode(predicateIri), null, null);
  if (quads.length === 0) return null;
  // Prefer English or untagged literal when multiple exist
  const preferred =
    quads.find((q) => q.object.language === 'en') ||
    quads.find((q) => !q.object.language) ||
    quads[0];
  return preferred.object.value;
}

function parseIntOrNull(val) {
  if (val == null) return null;
  const n = Number.parseInt(val, 10);
  return Number.isFinite(n) ? n : null;
}

function parsePropertyShape(store, shapeNode, prefixes) {
  const pathQuads = store.getQuads(shapeNode, namedNode(SH_PATH), null, null);
  const pathIri = pathQuads[0]?.object?.termType === 'NamedNode' ? pathQuads[0].object.value : null;
  if (!pathIri) return null;

  const dtQuads = store.getQuads(shapeNode, namedNode(SH_DATATYPE), null, null);
  const datatypeIri = dtQuads[0]?.object?.termType === 'NamedNode' ? dtQuads[0].object.value : null;

  const clsQuads = store.getQuads(shapeNode, namedNode(SH_CLASS), null, null);
  const classIri = clsQuads[0]?.object?.termType === 'NamedNode' ? clsQuads[0].object.value : null;

  const minCount = parseIntOrNull(getFirstLiteral(store, shapeNode, SH_MIN_COUNT));
  const maxCount = parseIntOrNull(getFirstLiteral(store, shapeNode, SH_MAX_COUNT));
  const order = parseIntOrNull(getFirstLiteral(store, shapeNode, SH_ORDER));
  const pattern = getFirstLiteral(store, shapeNode, SH_PATTERN);
  const name = getFirstLiteral(store, shapeNode, SH_NAME);
  const description = getFirstLiteral(store, shapeNode, SH_DESCRIPTION);

  const inQuads = store.getQuads(shapeNode, namedNode(SH_IN), null, null);
  const inValues = inQuads.length > 0
    ? readRdfList(store, inQuads[0].object).map((t) => t.value)
    : [];

  return {
    path: pathIri,
    pathCurie: compactIri(pathIri, prefixes),
    name,
    description,
    datatype: datatypeIri,
    datatypeCurie: datatypeIri ? compactIri(datatypeIri, prefixes) : null,
    classIri,
    classCurie: classIri ? compactIri(classIri, prefixes) : null,
    minCount,
    maxCount,
    pattern,
    inValues,
    order,
  };
}

/**
 * Extract all `sh:NodeShape` definitions and their `sh:PropertyShape` children.
 */
export function extractShaclShapes(store, prefixes = DEFAULT_PREFIXES) {
  const shapeIris = new Set();
  for (const q of store.getQuads(null, namedNode(RDF_TYPE), namedNode(SH_NODE_SHAPE), null)) {
    if (q.subject.termType === 'NamedNode') shapeIris.add(q.subject.value);
  }
  for (const q of store.getQuads(null, namedNode(SH_PROPERTY), null, null)) {
    if (q.subject.termType === 'NamedNode') shapeIris.add(q.subject.value);
  }

  const shapes = [];
  for (const iri of [...shapeIris].sort()) {
    const subj = namedNode(iri);
    const targetClasses = new Set();
    for (const tq of store.getQuads(subj, namedNode(SH_TARGET_CLASS), null, null)) {
      if (tq.object.termType === 'NamedNode') targetClasses.add(tq.object.value);
    }
    const types = new Set(
      store.getQuads(subj, namedNode(RDF_TYPE), null, null).map((q) => q.object.value)
    );
    if (types.has(OWL_CLASS) || types.has(RDFS_CLASS)) {
      targetClasses.add(iri);
    }

    const properties = [];
    for (const pq of store.getQuads(subj, namedNode(SH_PROPERTY), null, null)) {
      const parsed = parsePropertyShape(store, pq.object, prefixes);
      if (parsed) properties.push(parsed);
    }
    properties.sort((a, b) => {
      const oa = a.order ?? 9999;
      const ob = b.order ?? 9999;
      if (oa !== ob) return oa - ob;
      return a.pathCurie.localeCompare(b.pathCurie);
    });

    shapes.push({
      iri,
      curie: compactIri(iri, prefixes),
      targetClasses: [...targetClasses].sort(),
      properties,
    });
  }
  return shapes;
}

/**
 * Extract all `owl:DatatypeProperty` declarations.
 */
export function extractDatatypeProperties(store, prefixes = DEFAULT_PREFIXES) {
  const iris = new Set();
  for (const q of store.getQuads(null, namedNode(RDF_TYPE), namedNode(OWL_DATA_PROP), null)) {
    if (q.subject.termType === 'NamedNode') iris.add(q.subject.value);
  }
  const out = [];
  for (const iri of [...iris].sort()) {
    const subj = namedNode(iri);
    const types = new Set(
      store.getQuads(subj, namedNode(RDF_TYPE), null, null).map((q) => q.object.value)
    );
    const domains = resolveClassExpressions(store, subj, RDFS_DOMAIN);
    const ranges = resolveClassExpressions(store, subj, RDFS_RANGE);
    const superProperties = store
      .getQuads(subj, namedNode(RDFS_SUBPROP), null, null)
      .filter((q) => q.object.termType === 'NamedNode')
      .map((q) => q.object.value)
      .sort();

    out.push({
      iri,
      curie: compactIri(iri, prefixes),
      label: getFirstLiteral(store, subj, RDFS_LABEL) || compactIri(iri, prefixes),
      comment: getFirstLiteral(store, subj, RDFS_COMMENT) || '',
      domains,
      ranges,
      superProperties,
      isFunctional: types.has(OWL_FUNC_PROP),
    });
  }
  return out;
}

/**
 * Extract all `owl:ObjectProperty` declarations.
 */
export function extractObjectProperties(store, prefixes = DEFAULT_PREFIXES) {
  const iris = new Set();
  for (const q of store.getQuads(null, namedNode(RDF_TYPE), namedNode(OWL_OBJ_PROP), null)) {
    if (q.subject.termType === 'NamedNode') iris.add(q.subject.value);
  }
  const out = [];
  for (const iri of [...iris].sort()) {
    const subj = namedNode(iri);
    const types = new Set(
      store.getQuads(subj, namedNode(RDF_TYPE), null, null).map((q) => q.object.value)
    );
    const domains = resolveClassExpressions(store, subj, RDFS_DOMAIN);
    const ranges = resolveClassExpressions(store, subj, RDFS_RANGE);
    const superProperties = store
      .getQuads(subj, namedNode(RDFS_SUBPROP), null, null)
      .filter((q) => q.object.termType === 'NamedNode')
      .map((q) => q.object.value)
      .sort();
    const invQuads = store.getQuads(subj, namedNode(OWL_INVERSE_OF), null, null);
    const inverseOf = invQuads[0]?.object?.termType === 'NamedNode' ? invQuads[0].object.value : null;

    out.push({
      iri,
      curie: compactIri(iri, prefixes),
      label: getFirstLiteral(store, subj, RDFS_LABEL) || compactIri(iri, prefixes),
      comment: getFirstLiteral(store, subj, RDFS_COMMENT) || '',
      domains,
      ranges,
      superProperties,
      inverseOf,
      isSymmetric: types.has(OWL_SYM_PROP),
      isTransitive: types.has(OWL_TRANS_PROP),
      isFunctional: types.has(OWL_FUNC_PROP),
    });
  }
  return out;
}

/**
 * Extract all `owl:Class` / `rdfs:Class` declarations along with their
 * datatype properties and attached SHACL property shapes.
 */
export function extractClasses(store, prefixes = DEFAULT_PREFIXES, { defaultNamespace = NS.KG } = {}) {
  const classIris = new Set();
  for (const t of [OWL_CLASS, RDFS_CLASS]) {
    for (const q of store.getQuads(null, namedNode(RDF_TYPE), namedNode(t), null)) {
      if (q.subject.termType === 'NamedNode') classIris.add(q.subject.value);
    }
  }

  const shapes = extractShaclShapes(store, prefixes);
  const shaclByClass = new Map();
  for (const shape of shapes) {
    for (const target of shape.targetClasses) {
      if (!shaclByClass.has(target)) shaclByClass.set(target, []);
      shaclByClass.get(target).push(...shape.properties);
    }
  }

  const dtProps = extractDatatypeProperties(store, prefixes);
  const dtByClass = new Map();
  for (const p of dtProps) {
    for (const d of p.domains) {
      if (!dtByClass.has(d)) dtByClass.set(d, []);
      dtByClass.get(d).push(p);
    }
  }

  const classes = [];
  for (const iri of [...classIris].sort()) {
    const subj = namedNode(iri);
    const types = new Set(
      store.getQuads(subj, namedNode(RDF_TYPE), null, null).map((q) => q.object.value)
    );
    const superClasses = store
      .getQuads(subj, namedNode(RDFS_SUBCLASS), null, null)
      .filter((q) => q.object.termType === 'NamedNode')
      .map((q) => q.object.value)
      .sort();
    const equivalentClasses = store
      .getQuads(subj, namedNode(OWL_EQUIV_CLASS), null, null)
      .filter((q) => q.object.termType === 'NamedNode')
      .map((q) => q.object.value)
      .sort();
    const disjointClasses = store
      .getQuads(subj, namedNode(OWL_DISJOINT), null, null)
      .filter((q) => q.object.termType === 'NamedNode')
      .map((q) => q.object.value)
      .sort();

    const abstractVal = getFirstLiteral(store, subj, KG_IS_ABSTRACT);
    const isAbstract = abstractVal === 'true' || abstractVal === '1';

    // Merge SHACL property shapes + domain-matched datatype properties
    const rawShacl = shaclByClass.get(iri) || [];
    const seenPaths = new Set();
    const mergedProps = [];
    for (const sp of rawShacl) {
      if (seenPaths.has(sp.path)) continue;
      seenPaths.add(sp.path);
      const dtDef = dtProps.find((d) => d.iri === sp.path);
      mergedProps.push({
        ...sp,
        label: sp.name || dtDef?.label || sp.pathCurie,
        comment: sp.description || dtDef?.comment || '',
        datatype: sp.datatype || dtDef?.ranges?.[0] || null,
        datatypeCurie: sp.datatypeCurie || (dtDef?.ranges?.[0] ? compactIri(dtDef.ranges[0], prefixes) : null),
      });
    }
    for (const dp of dtByClass.get(iri) || []) {
      if (seenPaths.has(dp.iri)) continue;
      seenPaths.add(dp.iri);
      mergedProps.push({
        path: dp.iri,
        pathCurie: dp.curie,
        label: dp.label,
        comment: dp.comment,
        datatype: dp.ranges[0] || null,
        datatypeCurie: dp.ranges[0] ? compactIri(dp.ranges[0], prefixes) : null,
        classIri: null,
        classCurie: null,
        minCount: null,
        maxCount: dp.isFunctional ? 1 : null,
        pattern: null,
        inValues: [],
        order: null,
      });
    }

    classes.push({
      iri,
      curie: compactIri(iri, prefixes),
      label: getFirstLiteral(store, subj, RDFS_LABEL) || compactIri(iri, prefixes),
      comment: getFirstLiteral(store, subj, RDFS_COMMENT) || '',
      isAbstract,
      isNodeShape: types.has(SH_NODE_SHAPE) || rawShacl.length > 0,
      isExternal: Boolean(defaultNamespace && !iri.startsWith(defaultNamespace)),
      superClasses,
      equivalentClasses,
      disjointClasses,
      shaclProperties: rawShacl,
      properties: mergedProps,
    });
  }

  return classes;
}

/**
 * Cycle-safe BFS over `rdfs:subClassOf*` returning `{ own, inherited }` properties
 * for a given class IRI. Own properties shadow inherited ones on the same `path`.
 */
export function getInheritedProperties(store, classIri, prefixes = DEFAULT_PREFIXES) {
  const classes = extractClasses(store, prefixes);
  const byIri = new Map(classes.map((c) => [c.iri, c]));
  const target = byIri.get(classIri);
  if (!target) return { own: [], inherited: [] };

  const own = target.properties;
  const seenPaths = new Set(own.map((p) => p.path));
  const inherited = [];

  const visited = new Set([classIri]);
  const queue = [...target.superClasses];

  while (queue.length > 0) {
    const ancestorIri = queue.shift();
    if (visited.has(ancestorIri)) continue;
    visited.add(ancestorIri);

    const ancestor = byIri.get(ancestorIri);
    if (!ancestor) continue;

    for (const prop of ancestor.properties) {
      if (seenPaths.has(prop.path)) continue;
      seenPaths.add(prop.path);
      inherited.push({
        ...prop,
        inheritedFrom: ancestor.iri,
        inheritedFromCurie: ancestor.curie,
      });
    }
    for (const parent of ancestor.superClasses) {
      if (!visited.has(parent)) queue.push(parent);
    }
  }

  return { own, inherited };
}

/**
 * Remove a blank node and any nested blank nodes reachable from it (cycle-safe).
 */
function removeBlankSubtree(store, node, visited = new Set()) {
  if (!node || node.termType !== 'BlankNode') return;
  if (visited.has(node.value)) return;
  visited.add(node.value);
  const outQuads = store.getQuads(node, null, null, null);
  for (const q of outQuads) {
    store.removeQuad(q);
    if (q.object.termType === 'BlankNode') {
      removeBlankSubtree(store, q.object, visited);
    }
  }
}

/**
 * Build an RDF list (`rdf:first`/`rdf:rest`/`rdf:nil`) inside `store` and return its head node.
 */
function writeRdfList(store, terms) {
  if (!terms || terms.length === 0) return namedNode(RDF_NIL);
  let head = namedNode(RDF_NIL);
  for (let i = terms.length - 1; i >= 0; i--) {
    const node = blankNode(`list_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`);
    store.addQuad(quad(node, namedNode(RDF_FIRST), terms[i]));
    store.addQuad(quad(node, namedNode(RDF_REST), head));
    head = node;
  }
  return head;
}

/**
 * Replace a single-valued literal annotation on `subjectNode`.
 */
function setLiteral(store, subjectNode, predicateIri, value, datatypeIri = null) {
  for (const q of store.getQuads(subjectNode, namedNode(predicateIri), null, null)) {
    store.removeQuad(q);
  }
  if (value !== undefined && value !== null && value !== '') {
    const lit = datatypeIri
      ? literal(String(value), namedNode(datatypeIri))
      : literal(String(value));
    store.addQuad(quad(subjectNode, namedNode(predicateIri), lit));
  }
}

/**
 * Toggle an `rdf:type` characteristic flag (`owl:SymmetricProperty`,
 * `owl:TransitiveProperty`, `owl:FunctionalProperty`) on `subjectNode`.
 * Supports truthy values for backwards-compatible `CREATE_OBJECT_PROPERTY` callers
 * while explicitly clearing when `enabled === false`.
 */
function setRdfTypeFlag(store, subjectNode, typeIri, enabled) {
  if (enabled === false) {
    for (const q of store.getQuads(subjectNode, namedNode(RDF_TYPE), namedNode(typeIri), null)) {
      store.removeQuad(q);
    }
  } else if (enabled) {
    store.addQuad(quad(subjectNode, namedNode(RDF_TYPE), namedNode(typeIri)));
  }
}

const INTEGER_DATATYPES = new Set([
  `${NS.XSD}integer`,
  `${NS.XSD}int`,
  `${NS.XSD}long`,
  `${NS.XSD}short`,
  `${NS.XSD}nonNegativeInteger`,
  `${NS.XSD}positiveInteger`,
]);

const DECIMAL_DATATYPES = new Set([
  `${NS.XSD}decimal`,
  `${NS.XSD}float`,
  `${NS.XSD}double`,
]);

/**
 * Create an RDF literal for a `sh:in` list member, preserving typed XSD
 * literals (integers, decimals, booleans, URIs) when matching `datatypeIri`.
 */
function createShaclInLiteral(rawValue, datatypeIri) {
  const str = String(rawValue);
  if (datatypeIri && INTEGER_DATATYPES.has(datatypeIri) && /^-?\d+$/.test(str)) {
    return literal(str, namedNode(datatypeIri));
  }
  if (datatypeIri && DECIMAL_DATATYPES.has(datatypeIri) && /^-?\d+(?:\.\d+)?$/.test(str)) {
    return literal(str, namedNode(datatypeIri));
  }
  if (datatypeIri === `${NS.XSD}boolean` && (str === 'true' || str === 'false')) {
    return literal(str, namedNode(datatypeIri));
  }
  if (datatypeIri === `${NS.XSD}anyURI`) {
    return literal(str, namedNode(datatypeIri));
  }
  return literal(str);
}

/**
 * Write `rdfs:domain` or `rdfs:range` — uses a single IRI when length === 1,
 * or an `owl:Class` + `owl:unionOf` blank node when length > 1.
 */
function setDomainOrRange(store, subjectNode, predicateIri, targetIris) {
  for (const q of store.getQuads(subjectNode, namedNode(predicateIri), null, null)) {
    store.removeQuad(q);
    if (q.object.termType === 'BlankNode') {
      removeBlankSubtree(store, q.object);
    }
  }
  const clean = (targetIris || []).filter(Boolean);
  if (clean.length === 1) {
    store.addQuad(quad(subjectNode, namedNode(predicateIri), namedNode(clean[0])));
  } else if (clean.length > 1) {
    const unionBn = blankNode(`union_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
    const listHead = writeRdfList(store, clean.map((i) => namedNode(i)));
    store.addQuad(quad(unionBn, namedNode(RDF_TYPE), namedNode(OWL_CLASS)));
    store.addQuad(quad(unionBn, namedNode(OWL_UNION_OF), listHead));
    store.addQuad(quad(subjectNode, namedNode(predicateIri), unionBn));
  }
}

/**
 * Apply a high-level semantic edit command directly to an N3.Store.
 * Used by both Canvas direct manipulation (PR 3) and UI5 Inspector (PR 4).
 */
export function applySemanticCommand(store, prefixes = DEFAULT_PREFIXES, command = {}) {
  const type = command?.type;
  if (!type) throw new TypeError('command.type is required');

  const resolve = (v) => expandIri(v, prefixes);

  switch (type) {
    case 'CREATE_CLASS': {
      const iri = resolve(command.iri);
      if (!iri) throw new TypeError('CREATE_CLASS requires iri');
      const subj = namedNode(iri);
      store.addQuad(quad(subj, namedNode(RDF_TYPE), namedNode(OWL_CLASS)));
      if (command.isNodeShape !== false) {
        store.addQuad(quad(subj, namedNode(RDF_TYPE), namedNode(SH_NODE_SHAPE)));
      }
      if (command.label) setLiteral(store, subj, RDFS_LABEL, command.label);
      if (command.comment) setLiteral(store, subj, RDFS_COMMENT, command.comment);
      if (command.isAbstract) {
        setLiteral(store, subj, KG_IS_ABSTRACT, 'true', `${NS.XSD}boolean`);
      }
      if (command.superClassIri) {
        store.addQuad(quad(subj, namedNode(RDFS_SUBCLASS), namedNode(resolve(command.superClassIri))));
      }
      return { store, prefixes, mutated: true };
    }

    case 'DELETE_CLASS': {
      const iri = resolve(command.iri);
      if (!iri) throw new TypeError('DELETE_CLASS requires iri');
      const subj = namedNode(iri);
      for (const pq of store.getQuads(subj, namedNode(SH_PROPERTY), null, null)) {
        if (pq.object.termType === 'BlankNode') removeBlankSubtree(store, pq.object);
      }
      for (const q of store.getQuads(subj, null, null, null)) store.removeQuad(q);
      for (const q of store.getQuads(null, null, subj, null)) store.removeQuad(q);
      return { store, prefixes, mutated: true };
    }

    case 'ADD_SUBCLASS': {
      const cls = resolve(command.classIri);
      const sup = resolve(command.superClassIri);
      if (!cls || !sup) throw new TypeError('ADD_SUBCLASS requires classIri and superClassIri');
      store.addQuad(quad(namedNode(cls), namedNode(RDFS_SUBCLASS), namedNode(sup)));
      return { store, prefixes, mutated: true };
    }

    case 'REMOVE_SUBCLASS': {
      const cls = resolve(command.classIri);
      const sup = resolve(command.superClassIri);
      if (!cls || !sup) throw new TypeError('REMOVE_SUBCLASS requires classIri and superClassIri');
      for (const q of store.getQuads(namedNode(cls), namedNode(RDFS_SUBCLASS), namedNode(sup), null)) {
        store.removeQuad(q);
      }
      return { store, prefixes, mutated: true };
    }

    case 'ADD_EQUIVALENT_CLASS': {
      const cls = resolve(command.classIri);
      const eq = resolve(command.equivalentClassIri);
      if (!cls || !eq) {
        throw new TypeError('ADD_EQUIVALENT_CLASS requires classIri and equivalentClassIri');
      }
      const clsNode = namedNode(cls);
      const eqNode = namedNode(eq);
      const predNode = namedNode(OWL_EQUIV_CLASS);
      const alreadyExists =
        store.getQuads(clsNode, predNode, eqNode, null).length > 0 ||
        store.getQuads(eqNode, predNode, clsNode, null).length > 0;
      if (alreadyExists) {
        return { store, prefixes, mutated: false };
      }
      store.addQuad(quad(clsNode, predNode, eqNode));
      return { store, prefixes, mutated: true };
    }

    case 'REMOVE_EQUIVALENT_CLASS': {
      const cls = resolve(command.classIri);
      const eq = resolve(command.equivalentClassIri);
      if (!cls || !eq) {
        throw new TypeError('REMOVE_EQUIVALENT_CLASS requires classIri and equivalentClassIri');
      }
      const clsNode = namedNode(cls);
      const eqNode = namedNode(eq);
      const predNode = namedNode(OWL_EQUIV_CLASS);
      let removed = false;
      for (const q of store.getQuads(clsNode, predNode, eqNode, null)) {
        store.removeQuad(q);
        removed = true;
      }
      for (const q of store.getQuads(eqNode, predNode, clsNode, null)) {
        store.removeQuad(q);
        removed = true;
      }
      return { store, prefixes, mutated: removed };
    }

    case 'ADD_DISJOINT_CLASS': {
      const cls = resolve(command.classIri);
      const dj = resolve(command.disjointClassIri);
      if (!cls || !dj) {
        throw new TypeError('ADD_DISJOINT_CLASS requires classIri and disjointClassIri');
      }
      const clsNode = namedNode(cls);
      const djNode = namedNode(dj);
      const predNode = namedNode(OWL_DISJOINT);
      const alreadyExists =
        store.getQuads(clsNode, predNode, djNode, null).length > 0 ||
        store.getQuads(djNode, predNode, clsNode, null).length > 0;
      if (alreadyExists) {
        return { store, prefixes, mutated: false };
      }
      store.addQuad(quad(clsNode, predNode, djNode));
      return { store, prefixes, mutated: true };
    }

    case 'REMOVE_DISJOINT_CLASS': {
      const cls = resolve(command.classIri);
      const dj = resolve(command.disjointClassIri);
      if (!cls || !dj) {
        throw new TypeError('REMOVE_DISJOINT_CLASS requires classIri and disjointClassIri');
      }
      const clsNode = namedNode(cls);
      const djNode = namedNode(dj);
      const predNode = namedNode(OWL_DISJOINT);
      let removed = false;
      for (const q of store.getQuads(clsNode, predNode, djNode, null)) {
        store.removeQuad(q);
        removed = true;
      }
      for (const q of store.getQuads(djNode, predNode, clsNode, null)) {
        store.removeQuad(q);
        removed = true;
      }
      return { store, prefixes, mutated: removed };
    }

    case 'CREATE_OBJECT_PROPERTY':
    case 'UPSERT_OBJECT_PROPERTY': {
      const iri = resolve(command.iri);
      if (!iri) throw new TypeError(`${type} requires iri`);
      const subj = namedNode(iri);
      const isUpsert = type === 'UPSERT_OBJECT_PROPERTY';
      store.addQuad(quad(subj, namedNode(RDF_TYPE), namedNode(OWL_OBJ_PROP)));
      setRdfTypeFlag(store, subj, OWL_SYM_PROP, command.isSymmetric);
      setRdfTypeFlag(store, subj, OWL_TRANS_PROP, command.isTransitive);
      setRdfTypeFlag(store, subj, OWL_FUNC_PROP, command.isFunctional);
      if (isUpsert) {
        if (command.label !== undefined) setLiteral(store, subj, RDFS_LABEL, command.label);
      } else if (command.label) {
        setLiteral(store, subj, RDFS_LABEL, command.label);
      }
      if (command.comment !== undefined) setLiteral(store, subj, RDFS_COMMENT, command.comment);
      if (command.domainIris !== undefined) {
        setDomainOrRange(store, subj, RDFS_DOMAIN, (command.domainIris || []).map(resolve));
      }
      if (command.rangeIris !== undefined) {
        setDomainOrRange(store, subj, RDFS_RANGE, (command.rangeIris || []).map(resolve));
      }
      if (command.superPropertyIris !== undefined) {
        for (const q of store.getQuads(subj, namedNode(RDFS_SUBPROP), null, null)) {
          store.removeQuad(q);
        }
        for (const rawSup of command.superPropertyIris || []) {
          const sup = resolve(rawSup);
          if (sup) store.addQuad(quad(subj, namedNode(RDFS_SUBPROP), namedNode(sup)));
        }
      } else if (command.superPropertyIri !== undefined) {
        if (!command.superPropertyIri) {
          for (const q of store.getQuads(subj, namedNode(RDFS_SUBPROP), null, null)) {
            store.removeQuad(q);
          }
        } else {
          // Additive for single superPropertyIri so multi-parent hierarchies are never wiped
          store.addQuad(quad(subj, namedNode(RDFS_SUBPROP), namedNode(resolve(command.superPropertyIri))));
        }
      }
      if (command.inverseOfIri !== undefined) {
        if (isUpsert || !command.inverseOfIri) {
          for (const q of store.getQuads(subj, namedNode(OWL_INVERSE_OF), null, null)) {
            store.removeQuad(q);
          }
        }
        if (command.inverseOfIri) {
          store.addQuad(quad(subj, namedNode(OWL_INVERSE_OF), namedNode(resolve(command.inverseOfIri))));
        }
      }
      return { store, prefixes, mutated: true };
    }

    case 'DELETE_OBJECT_PROPERTY':
    case 'DELETE_DATATYPE_PROPERTY': {
      const iri = resolve(command.iri);
      if (!iri) throw new TypeError(`${type} requires iri`);
      const subj = namedNode(iri);
      for (const q of store.getQuads(subj, null, null, null)) {
        store.removeQuad(q);
        if (q.object.termType === 'BlankNode') removeBlankSubtree(store, q.object);
      }
      // Clean up incoming property references (owl:inverseOf, rdfs:subPropertyOf)
      for (const predIri of [OWL_INVERSE_OF, RDFS_SUBPROP]) {
        for (const q of store.getQuads(null, namedNode(predIri), subj, null)) {
          store.removeQuad(q);
        }
      }
      // Optionally remove all sh:PropertyShape blank nodes referencing this property across classes
      if (command.removeShapes) {
        const shapeNodes = store
          .getQuads(null, namedNode(SH_PATH), subj, null)
          .map((q) => q.subject);
        for (const shapeNode of shapeNodes) {
          for (const ownerQuad of store.getQuads(null, namedNode(SH_PROPERTY), shapeNode, null)) {
            store.removeQuad(ownerQuad);
          }
          if (shapeNode.termType === 'BlankNode') {
            removeBlankSubtree(store, shapeNode);
          } else {
            for (const q of store.getQuads(shapeNode, null, null, null)) store.removeQuad(q);
          }
        }
      }
      return { store, prefixes, mutated: true };
    }

    case 'UPSERT_DATATYPE_PROPERTY': {
      const iri = resolve(command.iri);
      if (!iri) throw new TypeError('UPSERT_DATATYPE_PROPERTY requires iri');
      const subj = namedNode(iri);
      store.addQuad(quad(subj, namedNode(RDF_TYPE), namedNode(OWL_DATA_PROP)));
      setRdfTypeFlag(store, subj, OWL_FUNC_PROP, command.isFunctional);
      if (command.label !== undefined) setLiteral(store, subj, RDFS_LABEL, command.label);
      if (command.comment !== undefined) setLiteral(store, subj, RDFS_COMMENT, command.comment);
      if (command.domainIris !== undefined) {
        setDomainOrRange(store, subj, RDFS_DOMAIN, (command.domainIris || []).map(resolve));
      }
      if (command.rangeIri !== undefined) {
        setDomainOrRange(store, subj, RDFS_RANGE, command.rangeIri ? [resolve(command.rangeIri)] : []);
      }
      if (command.superPropertyIris !== undefined) {
        for (const q of store.getQuads(subj, namedNode(RDFS_SUBPROP), null, null)) {
          store.removeQuad(q);
        }
        for (const rawSup of command.superPropertyIris || []) {
          const sup = resolve(rawSup);
          if (sup) store.addQuad(quad(subj, namedNode(RDFS_SUBPROP), namedNode(sup)));
        }
      } else if (command.superPropertyIri !== undefined) {
        if (!command.superPropertyIri) {
          for (const q of store.getQuads(subj, namedNode(RDFS_SUBPROP), null, null)) {
            store.removeQuad(q);
          }
        } else {
          store.addQuad(quad(subj, namedNode(RDFS_SUBPROP), namedNode(resolve(command.superPropertyIri))));
        }
      }
      return { store, prefixes, mutated: true };
    }

    case 'UPDATE_SHACL_CONSTRAINT': {
      const classIri = resolve(command.classIri);
      const pathIri = resolve(command.pathIri);
      if (!classIri || !pathIri) {
        throw new TypeError('UPDATE_SHACL_CONSTRAINT requires classIri and pathIri');
      }
      const clsNode = namedNode(classIri);
      // Locate existing sh:property blank node for this path
      let existingShape = null;
      for (const pq of store.getQuads(clsNode, namedNode(SH_PROPERTY), null, null)) {
        const pathMatch = store.getQuads(pq.object, namedNode(SH_PATH), namedNode(pathIri), null);
        if (pathMatch.length > 0) {
          existingShape = pq.object;
          break;
        }
      }
      if (command.remove) {
        if (existingShape) {
          for (const q of store.getQuads(clsNode, namedNode(SH_PROPERTY), existingShape, null)) {
            store.removeQuad(q);
          }
          removeBlankSubtree(store, existingShape);
        }
        return { store, prefixes, mutated: true };
      }

      store.addQuad(quad(clsNode, namedNode(RDF_TYPE), namedNode(SH_NODE_SHAPE)));
      if (!existingShape) {
        existingShape = blankNode(`prop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
        store.addQuad(quad(clsNode, namedNode(SH_PROPERTY), existingShape));
        store.addQuad(quad(existingShape, namedNode(RDF_TYPE), namedNode(SH_PROP_SHAPE)));
        store.addQuad(quad(existingShape, namedNode(SH_PATH), namedNode(pathIri)));
      }

      if (command.datatypeIri !== undefined) {
        for (const q of store.getQuads(existingShape, namedNode(SH_DATATYPE), null, null)) store.removeQuad(q);
        if (command.datatypeIri) {
          store.addQuad(quad(existingShape, namedNode(SH_DATATYPE), namedNode(resolve(command.datatypeIri))));
        }
      }
      if (command.classRangeIri !== undefined) {
        for (const q of store.getQuads(existingShape, namedNode(SH_CLASS), null, null)) store.removeQuad(q);
        if (command.classRangeIri) {
          store.addQuad(quad(existingShape, namedNode(SH_CLASS), namedNode(resolve(command.classRangeIri))));
        }
      }
      if (command.minCount !== undefined) {
        setLiteral(store, existingShape, SH_MIN_COUNT, command.minCount, `${NS.XSD}integer`);
      }
      if (command.maxCount !== undefined) {
        setLiteral(store, existingShape, SH_MAX_COUNT, command.maxCount, `${NS.XSD}integer`);
      }
      if (command.order !== undefined) {
        setLiteral(store, existingShape, SH_ORDER, command.order, `${NS.XSD}integer`);
      }
      if (command.pattern !== undefined) {
        setLiteral(store, existingShape, SH_PATTERN, command.pattern);
      }
      if (command.name !== undefined) {
        setLiteral(store, existingShape, SH_NAME, command.name);
      }
      if (command.description !== undefined) {
        setLiteral(store, existingShape, SH_DESCRIPTION, command.description);
      }
      if (command.inValues !== undefined) {
        for (const q of store.getQuads(existingShape, namedNode(SH_IN), null, null)) {
          store.removeQuad(q);
          if (q.object.termType === 'BlankNode') removeBlankSubtree(store, q.object);
        }
        if (Array.isArray(command.inValues) && command.inValues.length > 0) {
          const dtQuad = store.getQuads(existingShape, namedNode(SH_DATATYPE), null, null)[0];
          const effectiveDt = dtQuad?.object?.termType === 'NamedNode' ? dtQuad.object.value : null;
          const head = writeRdfList(
            store,
            command.inValues.map((v) => createShaclInLiteral(v, effectiveDt))
          );
          store.addQuad(quad(existingShape, namedNode(SH_IN), head));
        }
      }
      return { store, prefixes, mutated: true };
    }

    case 'UPDATE_ANNOTATIONS': {
      const iri = resolve(command.iri);
      if (!iri) throw new TypeError('UPDATE_ANNOTATIONS requires iri');
      const subj = namedNode(iri);
      if (command.label !== undefined) setLiteral(store, subj, RDFS_LABEL, command.label);
      if (command.comment !== undefined) setLiteral(store, subj, RDFS_COMMENT, command.comment);
      if (command.isAbstract !== undefined) {
        setLiteral(
          store,
          subj,
          KG_IS_ABSTRACT,
          command.isAbstract ? 'true' : null,
          `${NS.XSD}boolean`
        );
      }
      return { store, prefixes, mutated: true };
    }

    default:
      throw new TypeError(`Unknown semantic command type: ${String(type)}`);
  }
}

/**
 * Compute summary statistics for an N3.Store.
 */
export function computeModelStats(store) {
  const classes = new Set();
  for (const t of [OWL_CLASS, RDFS_CLASS]) {
    for (const q of store.getQuads(null, namedNode(RDF_TYPE), namedNode(t), null)) {
      if (q.subject.termType === 'NamedNode') classes.add(q.subject.value);
    }
  }
  const objProps = new Set();
  for (const q of store.getQuads(null, namedNode(RDF_TYPE), namedNode(OWL_OBJ_PROP), null)) {
    if (q.subject.termType === 'NamedNode') objProps.add(q.subject.value);
  }
  const dataProps = new Set();
  for (const q of store.getQuads(null, namedNode(RDF_TYPE), namedNode(OWL_DATA_PROP), null)) {
    if (q.subject.termType === 'NamedNode') dataProps.add(q.subject.value);
  }
  const annProps = new Set();
  for (const q of store.getQuads(null, namedNode(RDF_TYPE), namedNode(OWL_ANN_PROP), null)) {
    if (q.subject.termType === 'NamedNode') annProps.add(q.subject.value);
  }
  return {
    classCount: classes.size,
    objectPropertyCount: objProps.size,
    datatypePropertyCount: dataProps.size,
    propertyCount: objProps.size + dataProps.size + annProps.size,
    tripleCount: store.size,
  };
}
