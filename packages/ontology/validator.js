// packages/ontology/validator.js
// Static OWL + SHACL validator with Tarjan SCC cycle detection (#3473).
//
// Diagnostics contract:
//   { valid: boolean, errors: Diagnostic[], warnings: Diagnostic[], infos: Diagnostic[] }
//   Diagnostic: { code, severity, subjectIri, predicateIri, message, line, column, quickFix }

import { DataFactory } from 'n3';
import { NS, DEFAULT_PREFIXES, KNOWN_DATATYPES, compactIri } from './constants.js';
import { parseTurtleToModel, extractClasses, extractObjectProperties, extractDatatypeProperties, extractShaclShapes } from './rdf-model.js';

const { namedNode } = DataFactory;

const RDFS_SUBCLASS = `${NS.RDFS}subClassOf`;
const RDFS_SUBPROP  = `${NS.RDFS}subPropertyOf`;
const RDFS_LABEL    = `${NS.RDFS}label`;
const RDFS_DOMAIN   = `${NS.RDFS}domain`;
const RDFS_RANGE    = `${NS.RDFS}range`;
const OWL_DISJOINT  = `${NS.OWL}disjointWith`;
const SH_PROPERTY   = `${NS.SH}property`;
const SH_PATH       = `${NS.SH}path`;
const SH_DATATYPE   = `${NS.SH}datatype`;
const SH_MIN_COUNT  = `${NS.SH}minCount`;
const SH_MAX_COUNT  = `${NS.SH}maxCount`;

/**
 * Tarjan's Strongly Connected Components algorithm.
 * Returns every cycle (SCC of size > 1, or a self-loop edge `u -> u`).
 */
function findCyclesTarjan(adjacency) {
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const cycles = [];

  function strongConnect(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);

    const neighbors = adjacency.get(v) || [];
    for (const w of neighbors) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);

      if (scc.length > 1) {
        cycles.push(scc.sort());
      } else if (scc.length === 1 && (adjacency.get(v) || []).includes(v)) {
        cycles.push([v]);
      }
    }
  }

  for (const v of [...adjacency.keys()].sort()) {
    if (!indices.has(v)) strongConnect(v);
  }

  return cycles;
}

/**
 * Build an approximate `{ subjectIri -> { line, column } }` lookup from raw Turtle
 * so Monaco markers point directly at the offending subject block.
 */
function indexSubjectLines(turtleSource, prefixes) {
  const lineMap = new Map();
  if (typeof turtleSource !== 'string' || !turtleSource) return lineMap;
  const lines = turtleSource.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || /^@?prefix\b/i.test(trimmed)) continue;
    // Subject at column 0 (non-indented line)
    if (!/^\s/.test(line)) {
      const token = trimmed.split(/\s+/)[0];
      if (!token) continue;
      if (token.startsWith('<') && token.endsWith('>')) {
        const iri = token.slice(1, -1);
        if (!lineMap.has(iri)) lineMap.set(iri, { line: i + 1, column: 1 });
      } else if (token.includes(':')) {
        const idx = token.indexOf(':');
        const p = token.slice(0, idx);
        const l = token.slice(idx + 1);
        const ns = prefixes?.[p];
        if (ns) {
          const iri = `${ns}${l}`;
          if (!lineMap.has(iri)) lineMap.set(iri, { line: i + 1, column: 1 });
        }
      }
    }
  }
  return lineMap;
}

/**
 * Validate an N3.Store (and optional raw Turtle source for line numbers and syntax checks).
 */
export function validateOntology({ store, prefixes = DEFAULT_PREFIXES, turtleSource = null, defaultNamespace = NS.KG } = {}) {
  const errors = [];
  const warnings = [];
  const infos = [];

  let activeStore = store;
  let activePrefixes = prefixes;

  // If raw Turtle was supplied without a pre-parsed store, parse it first so
  // syntax / undeclared-prefix errors are surfaced cleanly as Diagnostics.
  if (!activeStore && typeof turtleSource === 'string') {
    const parsed = parseTurtleToModel(turtleSource);
    activeStore = parsed.store;
    activePrefixes = parsed.prefixes;
    if (parsed.parseError) {
      const isPrefixErr = /undefined prefix|unknown prefix/i.test(parsed.parseError.message);
      errors.push({
        code: isPrefixErr ? 'RDF_UNDECLARED_PREFIX' : 'RDF_SYNTAX_ERROR',
        severity: 'error',
        subjectIri: null,
        predicateIri: null,
        message: parsed.parseError.message,
        line: parsed.parseError.line || 1,
        column: parsed.parseError.column || 1,
        quickFix: isPrefixErr ? 'Add the missing @prefix declaration at the top of the file.' : null,
      });
      return { valid: false, errors, warnings, infos };
    }
  }

  if (!activeStore) {
    return { valid: true, errors, warnings, infos };
  }

  const lineIndex = indexSubjectLines(turtleSource, activePrefixes);
  const loc = (iri) => lineIndex.get(iri) || { line: 1, column: 1 };
  const pushDiag = (diag) => {
    if (diag.severity === 'error') errors.push(diag);
    else if (diag.severity === 'warning') warnings.push(diag);
    else infos.push(diag);
  };

  const classes = extractClasses(activeStore, activePrefixes, { defaultNamespace });
  const objProps = extractObjectProperties(activeStore, activePrefixes);
  const dataProps = extractDatatypeProperties(activeStore, activePrefixes);
  const declaredClassIris = new Set(classes.map((c) => c.iri));

  // 1) OWL_SUBCLASS_CYCLE (Tarjan SCC over rdfs:subClassOf)
  const subClassAdj = new Map();
  for (const q of activeStore.getQuads(null, namedNode(RDFS_SUBCLASS), null, null)) {
    if (q.subject.termType === 'NamedNode' && q.object.termType === 'NamedNode') {
      if (!subClassAdj.has(q.subject.value)) subClassAdj.set(q.subject.value, []);
      subClassAdj.get(q.subject.value).push(q.object.value);
    }
  }
  for (const cycle of findCyclesTarjan(subClassAdj)) {
    const labelList = cycle.map((i) => compactIri(i, activePrefixes)).join(' → ');
    const pos = loc(cycle[0]);
    pushDiag({
      code: 'OWL_SUBCLASS_CYCLE',
      severity: 'error',
      subjectIri: cycle[0],
      predicateIri: RDFS_SUBCLASS,
      message: `Cyclic rdfs:subClassOf hierarchy detected: ${labelList}`,
      line: pos.line,
      column: pos.column,
      quickFix: `Remove one rdfs:subClassOf edge to break the cycle (${labelList}).`,
    });
  }

  // 2) OWL_SUBPROP_CYCLE (Tarjan SCC over rdfs:subPropertyOf)
  const subPropAdj = new Map();
  for (const q of activeStore.getQuads(null, namedNode(RDFS_SUBPROP), null, null)) {
    if (q.subject.termType === 'NamedNode' && q.object.termType === 'NamedNode') {
      if (!subPropAdj.has(q.subject.value)) subPropAdj.set(q.subject.value, []);
      subPropAdj.get(q.subject.value).push(q.object.value);
    }
  }
  for (const cycle of findCyclesTarjan(subPropAdj)) {
    const labelList = cycle.map((i) => compactIri(i, activePrefixes)).join(' → ');
    const pos = loc(cycle[0]);
    pushDiag({
      code: 'OWL_SUBPROP_CYCLE',
      severity: 'error',
      subjectIri: cycle[0],
      predicateIri: RDFS_SUBPROP,
      message: `Cyclic rdfs:subPropertyOf hierarchy detected: ${labelList}`,
      line: pos.line,
      column: pos.column,
      quickFix: `Remove one rdfs:subPropertyOf edge to break the cycle (${labelList}).`,
    });
  }

  // 3) OWL_DISJOINT_VIOLATION
  // Collect symmetric disjoint pairs (A disjointWith B).
  const disjointPairs = new Map();
  const addDisjoint = (a, b) => {
    if (!disjointPairs.has(a)) disjointPairs.set(a, new Set());
    disjointPairs.get(a).add(b);
  };
  for (const q of activeStore.getQuads(null, namedNode(OWL_DISJOINT), null, null)) {
    if (q.subject.termType === 'NamedNode' && q.object.termType === 'NamedNode') {
      addDisjoint(q.subject.value, q.object.value);
      addDisjoint(q.object.value, q.subject.value);
    }
  }
  const getAllAncestors = (start) => {
    const seen = new Set([start]);
    const queue = [start];
    while (queue.length > 0) {
      const curr = queue.shift();
      for (const sup of subClassAdj.get(curr) || []) {
        if (!seen.has(sup)) {
          seen.add(sup);
          queue.push(sup);
        }
      }
    }
    return seen;
  };
  for (const cls of classes) {
    const ancestors = getAllAncestors(cls.iri);
    const reported = new Set();
    for (const a of ancestors) {
      for (const d of disjointPairs.get(a) || []) {
        if (ancestors.has(d)) {
          const pairKey = [a, d].sort().join('|');
          if (reported.has(pairKey)) continue;
          reported.add(pairKey);
          const pos = loc(cls.iri);
          pushDiag({
            code: 'OWL_DISJOINT_VIOLATION',
            severity: 'error',
            subjectIri: cls.iri,
            predicateIri: OWL_DISJOINT,
            message: `${cls.curie} inherits from mutually disjoint classes ${compactIri(a, activePrefixes)} and ${compactIri(d, activePrefixes)}`,
            line: pos.line,
            column: pos.column,
            quickFix: `Remove the conflicting rdfs:subClassOf or owl:disjointWith axiom on ${cls.curie}.`,
          });
        }
      }
    }
  }

  // 4) OWL_DANGLING_DOMAIN_RANGE (local-namespace IRIs not declared as classes/datatypes)
  const checkDomainOrRange = (prop, predicateIri, iris, allowDatatype) => {
    for (const targetIri of iris) {
      if (allowDatatype && KNOWN_DATATYPES.has(targetIri)) continue;
      if (declaredClassIris.has(targetIri)) continue;
      if (defaultNamespace && !targetIri.startsWith(defaultNamespace)) continue; // external IRI is allowed
      const pos = loc(prop.iri);
      pushDiag({
        code: 'OWL_DANGLING_DOMAIN_RANGE',
        severity: 'warning',
        subjectIri: prop.iri,
        predicateIri,
        message: `${prop.curie} references undeclared class ${compactIri(targetIri, activePrefixes)} in ${compactIri(predicateIri, activePrefixes)}`,
        line: pos.line,
        column: pos.column,
        quickFix: `Declare ${compactIri(targetIri, activePrefixes)} a owl:Class.`,
      });
    }
  };
  for (const p of objProps) {
    checkDomainOrRange(p, RDFS_DOMAIN, p.domains, false);
    checkDomainOrRange(p, RDFS_RANGE, p.ranges, false);
  }
  for (const p of dataProps) {
    checkDomainOrRange(p, RDFS_DOMAIN, p.domains, false);
    checkDomainOrRange(p, RDFS_RANGE, p.ranges, true);
  }

  // 5) SHACL_INVALID_CARDINALITY & SHACL_INVALID_DATATYPE
  for (const pq of activeStore.getQuads(null, namedNode(SH_PROPERTY), null, null)) {
    const ownerIri = pq.subject.termType === 'NamedNode' ? pq.subject.value : null;
    const shapeNode = pq.object;
    const pathQ = activeStore.getQuads(shapeNode, namedNode(SH_PATH), null, null)[0];
    const pathIri = pathQ?.object?.value || null;
    const pos = loc(ownerIri);

    const minQ = activeStore.getQuads(shapeNode, namedNode(SH_MIN_COUNT), null, null)[0];
    const maxQ = activeStore.getQuads(shapeNode, namedNode(SH_MAX_COUNT), null, null)[0];
    const minVal = minQ ? Number(minQ.object.value) : null;
    const maxVal = maxQ ? Number(maxQ.object.value) : null;

    if (minQ && (!Number.isInteger(minVal) || minVal < 0)) {
      pushDiag({
        code: 'SHACL_INVALID_CARDINALITY',
        severity: 'error',
        subjectIri: ownerIri,
        predicateIri: SH_MIN_COUNT,
        message: `Invalid sh:minCount "${minQ.object.value}" on ${compactIri(pathIri || '', activePrefixes)} (must be integer >= 0)`,
        line: pos.line,
        column: pos.column,
        quickFix: 'Set sh:minCount to 0 or a positive integer.',
      });
    }
    if (maxQ && (!Number.isInteger(maxVal) || maxVal < 0)) {
      pushDiag({
        code: 'SHACL_INVALID_CARDINALITY',
        severity: 'error',
        subjectIri: ownerIri,
        predicateIri: SH_MAX_COUNT,
        message: `Invalid sh:maxCount "${maxQ.object.value}" on ${compactIri(pathIri || '', activePrefixes)} (must be integer >= 0)`,
        line: pos.line,
        column: pos.column,
        quickFix: 'Set sh:maxCount to a non-negative integer.',
      });
    }
    if (minVal !== null && maxVal !== null && Number.isInteger(minVal) && Number.isInteger(maxVal) && maxVal < minVal) {
      pushDiag({
        code: 'SHACL_INVALID_CARDINALITY',
        severity: 'error',
        subjectIri: ownerIri,
        predicateIri: SH_MAX_COUNT,
        message: `sh:maxCount (${maxVal}) cannot be less than sh:minCount (${minVal}) on ${compactIri(pathIri || '', activePrefixes)}`,
        line: pos.line,
        column: pos.column,
        quickFix: `Increase sh:maxCount to at least ${minVal} or lower sh:minCount.`,
      });
    }

    const dtQ = activeStore.getQuads(shapeNode, namedNode(SH_DATATYPE), null, null)[0];
    if (dtQ) {
      if (dtQ.object.termType !== 'NamedNode' || !KNOWN_DATATYPES.has(dtQ.object.value)) {
        pushDiag({
          code: 'SHACL_INVALID_DATATYPE',
          severity: 'error',
          subjectIri: ownerIri,
          predicateIri: SH_DATATYPE,
          message: `Unsupported or unknown sh:datatype "${dtQ.object.value}" on ${compactIri(pathIri || '', activePrefixes)}`,
          line: pos.line,
          column: pos.column,
          quickFix: 'Use a standard XSD datatype such as xsd:string, xsd:integer, xsd:boolean, or xsd:dateTime.',
        });
      }
    }
  }

  // 6) OWL_MISSING_LABEL (info)
  const checkMissingLabel = (item) => {
    const hasLabel = activeStore.getQuads(namedNode(item.iri), namedNode(RDFS_LABEL), null, null).length > 0;
    if (!hasLabel) {
      const pos = loc(item.iri);
      pushDiag({
        code: 'OWL_MISSING_LABEL',
        severity: 'info',
        subjectIri: item.iri,
        predicateIri: RDFS_LABEL,
        message: `${item.curie} is missing an rdfs:label annotation`,
        line: pos.line,
        column: pos.column,
        quickFix: `Add rdfs:label "${item.curie.split(':').pop()}" to ${item.curie}.`,
      });
    }
  };
  for (const c of classes) checkMissingLabel(c);
  for (const p of objProps) checkMissingLabel(p);
  for (const p of dataProps) checkMissingLabel(p);

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    infos,
  };
}
