// packages/ontology/sparql-guard.js
// AST-level SPARQL 1.1 guard for anonymous public Ontology Studio queries,
// plus AST-exact admin UPDATE / target-graph inspection (#3473).
//
// Public endpoint enforces:
//   1. Read-only query forms ONLY: SELECT, ASK, CONSTRUCT (rejects UPDATE, DESCRIBE,
//      LOAD, CLEAR, DROP, CREATE, MOVE, COPY, ADD).
//   2. Walks the ENTIRE parsed AST (variables, WHERE, GROUP BY, HAVING, ORDER BY,
//      VALUES, subqueries, EXISTS/NOT EXISTS expressions) to reject SERVICE federation
//      and GRAPH ?var wildcards or GRAPH <iri> clauses outside [tboxGraphIri, aboxGraphIri].
//   3. Rejects user-supplied FROM / FROM NAMED targeting graphs outside [tboxGraphIri, aboxGraphIri],
//      and injects explicit FROM <tboxGraphIri> + FROM <aboxGraphIri>.
//   4. Enforces LIMIT <= 100 on root and nested subqueries, and caps OFFSET <= 10,000.

import { createRequire } from 'node:module';
import sparqljs from 'sparqljs';
import { IRI_RE } from './constants.js';

const { Parser: SparqlParser, Generator: SparqlGenerator } = sparqljs;
const _require = createRequire(import.meta.url);

let _nativeCache; // undefined = unloaded, null = unavailable, object = loaded addon
let _nativeLoader = () => _require('@sap-tutorials/cap-native');

function getNativeSparqlGuard() {
  if (process.env.CAP_NATIVE_GUARDRAILS_BYPASS === 'true') return null;
  if (_nativeCache !== undefined) return _nativeCache;
  try {
    const mod = _nativeLoader();
    _nativeCache = mod && (
      typeof mod.validateAndRewriteReadonlySparql === 'function'
      || typeof mod.validateReadonlySparql === 'function'
    ) ? mod : null;
  } catch {
    _nativeCache = null;
  }
  return _nativeCache;
}

export function _setNativeSparqlGuardLoaderForTest(loader = null) {
  _nativeCache = undefined;
  _nativeLoader = typeof loader === 'function'
    ? loader
    : () => _require('@sap-tutorials/cap-native');
}

export function _isNativeSparqlGuardActiveForTest() {
  return getNativeSparqlGuard() !== null;
}

const ALLOWED_QUERY_TYPES = new Set(['SELECT', 'ASK', 'CONSTRUCT']);
const UNBOUNDED_PATH_TYPES = new Set(['*', '+', 'ZeroOrMorePath', 'OneOrMorePath']);
export const MAX_PUBLIC_SPARQL_LIMIT = 100;
export const MAX_PUBLIC_SPARQL_OFFSET = 10_000;
export const MAX_PUBLIC_SPARQL_CHARS = 16_000;
export const MAX_PUBLIC_TRIPLE_PATTERNS = 30;

export class SparqlGuardError extends Error {
  constructor(message, code = 'SPARQL_GUARD_REJECTED') {
    super(message);
    this.name = 'SparqlGuardError';
    this.code = code;
  }
}

function validateFromClause(fromObj, allowedGraphs) {
  const checkList = (arr) => {
    for (const item of arr || []) {
      const iri = typeof item === 'string' ? item : item?.value;
      if (!iri || !allowedGraphs.has(iri)) {
        throw new SparqlGuardError(
          `FROM graph <${iri || ''}> is outside this workspace's allowed scope.`,
          'SPARQL_FROM_OUT_OF_SCOPE'
        );
      }
    }
  };
  checkList(fromObj.default);
  checkList(fromObj.named);
}

/**
 * Recursively walk the ENTIRE sparqljs AST (root query, SELECT expressions,
 * WHERE patterns, GROUP BY, HAVING, ORDER BY, VALUES, EXISTS/NOT EXISTS, and
 * nested subqueries), checking every node for disallowed SERVICE federation,
 * GRAPH ?var wildcards, unauthorized named-graph IRIs, or uncapped limits/offsets.
 */
function walkAstNode(node, allowedGraphs, cap, isRoot = false, state = { tripleCount: 0 }) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walkAstNode(item, allowedGraphs, cap, false, state);
    return;
  }

  if (node.type === 'service') {
    throw new SparqlGuardError(
      'SPARQL SERVICE federation is not permitted on the public endpoint.',
      'SPARQL_SERVICE_FORBIDDEN'
    );
  }

  if (node.type === 'path') {
    if (UNBOUNDED_PATH_TYPES.has(node.pathType)) {
      throw new SparqlGuardError(
        `Unbounded transitive property path operator '${node.pathType}' is not permitted on the public endpoint.`,
        'SPARQL_UNBOUNDED_PATH_FORBIDDEN'
      );
    }
    if ((node.pathType === '/' || node.pathType === '|') && Array.isArray(node.items) && node.items.length > 1) {
      state.tripleCount += node.items.length - 1;
      if (state.tripleCount > MAX_PUBLIC_TRIPLE_PATTERNS) {
        throw new SparqlGuardError(
          `SPARQL query exceeds maximum of ${MAX_PUBLIC_TRIPLE_PATTERNS} triple patterns on the public endpoint.`,
          'SPARQL_TOO_MANY_TRIPLE_PATTERNS'
        );
      }
    }
  }

  if (node.type === 'bgp' && Array.isArray(node.triples)) {
    state.tripleCount += node.triples.length;
    if (state.tripleCount > MAX_PUBLIC_TRIPLE_PATTERNS) {
      throw new SparqlGuardError(
        `SPARQL query exceeds maximum of ${MAX_PUBLIC_TRIPLE_PATTERNS} triple patterns on the public endpoint.`,
        'SPARQL_TOO_MANY_TRIPLE_PATTERNS'
      );
    }
  }

  if (node.type === 'graph') {
    const name = node.name;
    if (!name || name.termType === 'Variable') {
      throw new SparqlGuardError(
        'Wildcard GRAPH ?var queries are not permitted on the public endpoint.',
        'SPARQL_GRAPH_WILDCARD_FORBIDDEN'
      );
    }
    if (name.termType !== 'NamedNode' || !allowedGraphs.has(name.value)) {
      throw new SparqlGuardError(
        `Named graph <${name.value}> is outside this workspace's allowed scope.`,
        'SPARQL_GRAPH_OUT_OF_SCOPE'
      );
    }
  }

  if (node.type === 'query') {
    if (!ALLOWED_QUERY_TYPES.has(node.queryType)) {
      throw new SparqlGuardError(
        `SPARQL ${String(node.queryType)} queries are not permitted on the public endpoint (allowed: SELECT, ASK, CONSTRUCT).`,
        'SPARQL_QUERY_TYPE_FORBIDDEN'
      );
    }
    if (node.from) {
      validateFromClause(node.from, allowedGraphs);
    }
    if (node.offset !== undefined && Number(node.offset) > MAX_PUBLIC_SPARQL_OFFSET) {
      throw new SparqlGuardError(
        `OFFSET exceeds maximum allowed value of ${MAX_PUBLIC_SPARQL_OFFSET}.`,
        'SPARQL_OFFSET_TOO_LARGE'
      );
    }
    // Cap nested subqueries even when they omit LIMIT
    if (!isRoot && node.queryType !== 'ASK') {
      const subLim = node.limit !== undefined ? Number(node.limit) : null;
      if (subLim === null || !Number.isFinite(subLim) || subLim > cap || subLim < 0) {
        node.limit = cap;
      }
    }
  }

  for (const key of Object.keys(node)) {
    if (key === 'termType' || key === 'value' || key === 'prefixes' || key === 'base') continue;
    const val = node[key];
    if (val && typeof val === 'object') {
      walkAstNode(val, allowedGraphs, cap, false, state);
    }
  }
}

/**
 * Parse, validate, and rewrite a public SPARQL query string.
 */
export function guardPublicSparql({
  query,
  tboxGraphIri,
  aboxGraphIri = null,
  maxLimit = MAX_PUBLIC_SPARQL_LIMIT,
} = {}) {
  if (typeof query !== 'string' || !query.trim()) {
    throw new SparqlGuardError('SPARQL query must be a non-empty string.', 'SPARQL_EMPTY');
  }
  if (query.length > MAX_PUBLIC_SPARQL_CHARS) {
    throw new SparqlGuardError(
      `SPARQL query exceeds maximum length of ${MAX_PUBLIC_SPARQL_CHARS} characters.`,
      'SPARQL_TOO_LONG'
    );
  }
  if (!tboxGraphIri || !IRI_RE.test(tboxGraphIri)) {
    throw new SparqlGuardError('Valid tboxGraphIri is required.', 'SPARQL_INVALID_WORKSPACE_GRAPH');
  }
  if (aboxGraphIri && !IRI_RE.test(aboxGraphIri)) {
    throw new SparqlGuardError('Invalid aboxGraphIri.', 'SPARQL_INVALID_WORKSPACE_GRAPH');
  }

  const allowedGraphs = new Set([tboxGraphIri]);
  if (aboxGraphIri) allowedGraphs.add(aboxGraphIri);

  const cap = Math.min(Math.max(1, Number(maxLimit) || MAX_PUBLIC_SPARQL_LIMIT), MAX_PUBLIC_SPARQL_LIMIT);

  const mapNativeSparqlRejection = (nativeRes) => {
    const reason = String(nativeRes?.reason || '').replace(
      /outside the allowed graphs scope/i,
      "outside this workspace's allowed scope"
    );
    if (typeof nativeRes?.errorCode === 'string' && nativeRes.errorCode.startsWith('SPARQL_')) {
      return new SparqlGuardError(reason || nativeRes.errorCode, nativeRes.errorCode);
    }
    if (nativeRes?.hasServiceClause || /\bSERVICE\b/i.test(reason)) {
      return new SparqlGuardError(
        'SPARQL SERVICE federation is not permitted on the public endpoint.',
        'SPARQL_SERVICE_FORBIDDEN'
      );
    }
    if (nativeRes?.queryKind && !ALLOWED_QUERY_TYPES.has(nativeRes.queryKind)) {
      return new SparqlGuardError(
        `SPARQL ${String(nativeRes.queryKind)} queries are not permitted on the public endpoint (allowed: SELECT, ASK, CONSTRUCT).`,
        'SPARQL_QUERY_TYPE_FORBIDDEN'
      );
    }
    if (/update statements are not allowed|mutation/i.test(reason)) {
      return new SparqlGuardError(
        'SPARQL UPDATE / mutation operations are not permitted on the public endpoint.',
        'SPARQL_UPDATE_FORBIDDEN'
      );
    }
    if (/unbounded.*path|ZeroOrMore|OneOrMore/i.test(reason)) {
      return new SparqlGuardError(
        reason || 'Unbounded transitive property path operator is not permitted on the public endpoint.',
        'SPARQL_UNBOUNDED_PATH_FORBIDDEN'
      );
    }
    if (/triple pattern/i.test(reason)) {
      return new SparqlGuardError(
        reason || `SPARQL query exceeds maximum of ${MAX_PUBLIC_TRIPLE_PATTERNS} triple patterns on the public endpoint.`,
        'SPARQL_TOO_MANY_TRIPLE_PATTERNS'
      );
    }
    if (/\bOFFSET\b/i.test(reason)) {
      return new SparqlGuardError(
        reason || `OFFSET exceeds maximum allowed value of ${MAX_PUBLIC_SPARQL_OFFSET}.`,
        'SPARQL_OFFSET_TOO_LARGE'
      );
    }
    if (/\bFROM\b.*graph|\bFROM\b.*scope/i.test(reason)) {
      const normalized = reason.replace(/outside the allowed graphs scope/i, "outside this workspace's allowed scope");
      return new SparqlGuardError(normalized, 'SPARQL_FROM_OUT_OF_SCOPE');
    }
    if (/wildcard.*GRAPH|GRAPH\s+\?/i.test(reason)) {
      return new SparqlGuardError(
        'Wildcard GRAPH ?var queries are not permitted on the public endpoint.',
        'SPARQL_GRAPH_WILDCARD_FORBIDDEN'
      );
    }
    if (/named graph|GRAPH.*scope|graph.*not allowed/i.test(reason)) {
      const normalized = reason.replace(/outside the allowed graphs scope/i, "outside this workspace's allowed scope");
      return new SparqlGuardError(normalized, 'SPARQL_GRAPH_OUT_OF_SCOPE');
    }
    return new SparqlGuardError(
      `SPARQL syntax error: ${reason || 'Invalid SPARQL query'}`,
      'SPARQL_SYNTAX_ERROR'
    );
  };

  // Native Rust spargebra fast path:
  //   1. cap-native >= 0.1.9 (`validateAndRewriteReadonlySparql`): single-pass
  //      validation + FROM injection + LIMIT clamping, returning `rewrittenSparql`
  //      directly and skipping the redundant `sparqljs` second parse (queries with
  //      nested SELECT subqueries still run sparqljs to guarantee inner-SELECT LIMIT
  //      injection parity).
  //   2. cap-native 0.1.8 (`validateReadonlySparql`): fast AST pre-filter before
  //      sparqljs AST walking + FROM rewriting.
  const native = getNativeSparqlGuard();
  if (native) {
    if (typeof native.validateAndRewriteReadonlySparql === 'function') {
      const defaultFromGraphs = aboxGraphIri ? [tboxGraphIri, aboxGraphIri] : [tboxGraphIri];
      const nativeRes = native.validateAndRewriteReadonlySparql(query, {
        allowedGraphs: [...allowedGraphs],
        defaultFromGraphs,
        allowServiceFederation: false,
        allowAsk: true,
        allowConstruct: true,
        allowDescribe: false,
        maxLimit: cap,
        maxOffset: MAX_PUBLIC_SPARQL_OFFSET,
        maxTriplePatterns: MAX_PUBLIC_TRIPLE_PATTERNS,
        allowUnboundedPaths: false,
      });
      if (!nativeRes.valid) {
        throw mapNativeSparqlRejection(nativeRes);
      }
      const hasNestedSelect = /\bSELECT\b[\s\S]*\bSELECT\b/i.test(query);
      if (!hasNestedSelect && typeof nativeRes.rewrittenSparql === 'string' && nativeRes.rewrittenSparql.length > 0) {
        const queryType = nativeRes.queryKind || nativeRes.queryType || 'SELECT';
        const originalLimit = nativeRes.originalLimit !== undefined ? nativeRes.originalLimit : null;
        const limitApplied = queryType === 'ASK'
          ? null
          : (nativeRes.appliedLimit ?? nativeRes.limitApplied ?? cap);
        return {
          safeQuery: nativeRes.rewrittenSparql,
          queryType,
          limitApplied,
          originalLimit,
        };
      }
    } else if (typeof native.validateReadonlySparql === 'function') {
      // NOTE: maxLimit is intentionally omitted here because guardPublicSparql CLAMPS
      // excessive LIMIT > maxLimit down to maxLimit rather than rejecting it.
      const nativeRes = native.validateReadonlySparql(query, {
        allowServiceFederation: false,
        allowAsk: true,
        allowConstruct: true,
        allowDescribe: false,
      });
      if (!nativeRes.valid) {
        throw mapNativeSparqlRejection(nativeRes);
      }
    }
  }

  let parsed;
  try {
    const parser = new SparqlParser();
    parsed = parser.parse(query);
  } catch (err) {
    throw new SparqlGuardError(
      `SPARQL syntax error: ${err?.message || String(err)}`,
      'SPARQL_SYNTAX_ERROR'
    );
  }

  if (!parsed || parsed.type !== 'query') {
    throw new SparqlGuardError(
      'SPARQL UPDATE / mutation operations are not permitted on the public endpoint.',
      'SPARQL_UPDATE_FORBIDDEN'
    );
  }

  // Walk the ENTIRE parsed AST (variables, WHERE, GROUP BY, HAVING, ORDER BY, VALUES, subqueries).
  walkAstNode(parsed, allowedGraphs, cap, true);

  // Inject explicit dataset scope so queries execute strictly over this workspace's
  // TBox + ABox named graphs.
  const defaultGraphs = [...allowedGraphs].map((iri) => ({ termType: 'NamedNode', value: iri }));
  parsed.from = {
    default: defaultGraphs,
    named: defaultGraphs,
  };

  const originalLimit = parsed.limit !== undefined ? Number(parsed.limit) : null;
  let limitApplied = null;
  if (parsed.queryType !== 'ASK') {
    if (originalLimit === null || !Number.isFinite(originalLimit) || originalLimit > cap || originalLimit < 0) {
      parsed.limit = cap;
      limitApplied = cap;
    } else {
      limitApplied = originalLimit;
    }
  }

  const generator = new SparqlGenerator();
  const safeQuery = generator.stringify(parsed);

  return {
    safeQuery,
    queryType: parsed.queryType,
    limitApplied,
    originalLimit,
  };
}

/**
 * AST-exact inspection for Admin SPARQL statements (handles `#` comments,
 * single-line `PREFIX ... INSERT ...`, and prefixed target graph IRIs).
 *
 * Returns `{ isUpdate, queryType, targetGraphs: Set<string>, touchesGraph(iri) }`.
 */
export function inspectAdminSparql(query) {
  const targetGraphs = new Set();
  let touchesAllGraphs = false;

  const collectGraphs = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const it of node) collectGraphs(it);
      return;
    }
    if (node.type === 'graph' && node.name?.termType === 'NamedNode') {
      targetGraphs.add(node.name.value);
    }
    if (node.graph) {
      if (node.graph.type === 'graph' && node.graph.name?.value) {
        targetGraphs.add(node.graph.name.value);
      } else if (node.graph.termType === 'NamedNode') {
        targetGraphs.add(node.graph.value);
      } else if (node.graph.all || node.graph.named) {
        touchesAllGraphs = true;
      }
    }
    if (node.destination?.name?.value) targetGraphs.add(node.destination.name.value);
    if (node.into?.name?.value) targetGraphs.add(node.into.name.value);
    for (const k of Object.keys(node)) {
      if (k === 'termType' || k === 'value' || k === 'prefixes') continue;
      if (node[k] && typeof node[k] === 'object') collectGraphs(node[k]);
    }
  };

  try {
    const parser = new SparqlParser();
    const parsed = parser.parse(String(query || ''));
    const isUpdate = parsed?.type === 'update';
    if (isUpdate) {
      collectGraphs(parsed.updates);
    }
    return {
      isUpdate,
      queryType: isUpdate ? 'UPDATE' : (parsed?.queryType || 'SELECT'),
      targetGraphs,
      touchesGraph: (iri) => Boolean(isUpdate && (touchesAllGraphs || targetGraphs.has(iri))),
    };
  } catch {
    // Fallback for vendor-specific SPARQL extensions sparqljs cannot parse:
    // strip `#` comments and inspect first keyword after BASE/PREFIX prologues.
    const stripped = String(query || '').replace(/#[^\n]*/g, ' ');
    const isUpdate = /\b(INSERT|DELETE|CLEAR|DROP|CREATE|LOAD|COPY|MOVE|ADD|WITH)\b/i.test(stripped);
    return {
      isUpdate,
      queryType: isUpdate ? 'UPDATE' : 'SELECT',
      targetGraphs,
      touchesGraph: (iri) => Boolean(isUpdate && stripped.includes(iri)),
    };
  }
}
