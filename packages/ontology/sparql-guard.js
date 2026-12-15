// packages/ontology/sparql-guard.js
// AST-level SPARQL 1.1 guard for anonymous public Ontology Studio queries (#3473).
//
// Enforces:
//   1. Read-only query forms ONLY: SELECT, ASK, CONSTRUCT (rejects UPDATE, DESCRIBE,
//      LOAD, CLEAR, DROP, CREATE, MOVE, COPY, ADD).
//   2. Rejects SERVICE federation blocks everywhere in the AST.
//   3. Rejects GRAPH ?var wildcards and GRAPH <iri> clauses outside the workspace's
//      allowed graphs [tboxGraphIri, aboxGraphIri].
//   4. Rejects user-supplied FROM / FROM NAMED targeting graphs outside the workspace's
//      allowed graphs, and injects explicit FROM <tboxGraphIri> + FROM <aboxGraphIri>.
//   5. Enforces LIMIT <= 100 (clamps if > 100, injects LIMIT 100 if omitted on SELECT/CONSTRUCT).

import sparqljs from 'sparqljs';
import { IRI_RE } from './constants.js';

const { Parser: SparqlParser, Generator: SparqlGenerator } = sparqljs;

const ALLOWED_QUERY_TYPES = new Set(['SELECT', 'ASK', 'CONSTRUCT']);
export const MAX_PUBLIC_SPARQL_LIMIT = 100;
export const MAX_PUBLIC_SPARQL_CHARS = 16_000;

export class SparqlGuardError extends Error {
  constructor(message, code = 'SPARQL_GUARD_REJECTED') {
    super(message);
    this.name = 'SparqlGuardError';
    this.code = code;
  }
}

/**
 * Recursively walk a sparqljs AST node, checking every pattern for disallowed
 * SERVICE federation, GRAPH ?var wildcards, or unauthorized named-graph IRIs.
 */
function walkAstPatterns(node, allowedGraphs) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walkAstPatterns(item, allowedGraphs);
    return;
  }

  if (node.type === 'service') {
    throw new SparqlGuardError(
      'SPARQL SERVICE federation is not permitted on the public endpoint.',
      'SPARQL_SERVICE_FORBIDDEN'
    );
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

  // Recurse into nested subqueries (e.g. `{ SELECT ... }` inside WHERE)
  if (node.type === 'query') {
    if (!ALLOWED_QUERY_TYPES.has(node.queryType)) {
      throw new SparqlGuardError(
        `Subquery type ${String(node.queryType)} is not permitted.`,
        'SPARQL_QUERY_TYPE_FORBIDDEN'
      );
    }
    if (node.from) {
      validateFromClause(node.from, allowedGraphs);
    }
    if (node.limit !== undefined && node.limit > MAX_PUBLIC_SPARQL_LIMIT) {
      node.limit = MAX_PUBLIC_SPARQL_LIMIT;
    }
  }

  for (const key of Object.keys(node)) {
    if (key === 'termType' || key === 'value') continue;
    const val = node[key];
    if (val && typeof val === 'object') {
      walkAstPatterns(val, allowedGraphs);
    }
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
 * Parse, validate, and rewrite a public SPARQL query string.
 *
 * @param {object} opts
 * @param {string} opts.query          — Raw SPARQL query text
 * @param {string} opts.tboxGraphIri   — Workspace TBox named graph IRI
 * @param {string} [opts.aboxGraphIri] — Workspace ABox named graph IRI
 * @param {number} [opts.maxLimit=100] — Maximum allowed LIMIT
 * @returns {{ safeQuery: string, queryType: string, limitApplied: number | null, originalLimit: number | null }}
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

  if (!ALLOWED_QUERY_TYPES.has(parsed.queryType)) {
    throw new SparqlGuardError(
      `SPARQL ${parsed.queryType} queries are not permitted on the public endpoint (allowed: SELECT, ASK, CONSTRUCT).`,
      'SPARQL_QUERY_TYPE_FORBIDDEN'
    );
  }

  if (parsed.from) {
    validateFromClause(parsed.from, allowedGraphs);
  }

  walkAstPatterns(parsed.where, allowedGraphs);

  // Inject explicit dataset scope so queries execute strictly over this workspace's
  // TBox + ABox named graphs (never leaking other tenant/internal graphs).
  const defaultGraphs = [...allowedGraphs].map((iri) => ({ termType: 'NamedNode', value: iri }));
  parsed.from = {
    default: defaultGraphs,
    named: defaultGraphs,
  };

  const cap = Math.min(Math.max(1, Number(maxLimit) || MAX_PUBLIC_SPARQL_LIMIT), MAX_PUBLIC_SPARQL_LIMIT);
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
