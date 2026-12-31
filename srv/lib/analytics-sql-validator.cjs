const { Parser } = require('node-sql-parser')

const MAX_LEN = 16384
// node-sql-parser is stateless: a single Parser instance is safe to share across calls.
const parser = new Parser()

let _nativeCache // undefined = unloaded, null = unavailable, object = loaded addon
let _nativeLoader = () => require('@sap-tutorials/cap-native')

function getNativeSqlValidator() {
  if (process.env.CAP_NATIVE_GUARDRAILS_BYPASS === 'true') return null
  if (_nativeCache !== undefined) return _nativeCache
  try {
    const mod = _nativeLoader()
    _nativeCache = mod && (
      typeof mod.validateAndRewriteSelectSql === 'function'
      || typeof mod.validateSelectSql === 'function'
    ) ? mod : null
  } catch {
    _nativeCache = null
  }
  return _nativeCache
}

function _setNativeSqlValidatorLoaderForTest(loader = null) {
  _nativeCache = undefined
  _nativeLoader = typeof loader === 'function'
    ? loader
    : () => require('@sap-tutorials/cap-native')
}

function _isNativeSqlValidatorActiveForTest() {
  return getNativeSqlValidator() !== null
}

function mapNativeSqlRejection(reason) {
  const msg = String(reason || '')
  if (/single SQL statement/i.test(msg)) {
    return new Error('Only a single statement is allowed')
  }
  if (/Only read-only SELECT|Data-modifying|SELECT \.\.\. INTO|Row-locking/i.test(msg)) {
    return new Error('Only SELECT statements are allowed')
  }
  if (/blocked schema/i.test(msg)) {
    return new Error('Schema-qualified tables are not in the analytics allowlist')
  }
  if (/not in the allowed tables list/i.test(msg)) {
    const m = msg.match(/Table '([^']+)'/)
    const tableName = m ? m[1] : ''
    if (tableName.includes('.')) {
      return new Error('Schema-qualified tables are not in the analytics allowlist')
    }
    return new Error(`Table '${tableName}' is not in the analytics allowlist`)
  }
  if (/SQL input is empty|contains no statements/i.test(msg)) {
    return new Error('SQL is empty or missing')
  }
  if (/not in the (?:allowed|analytics) functions?|disallowed function|function '[^']+' is not allowed/i.test(msg)) {
    const m = msg.match(/function\s+'([^']+)'/i)
    const fnName = m ? m[1] : ''
    return new Error(
      fnName
        ? `Function '${fnName}' is not in the analytics function allowlist`
        : `Function is not in the analytics function allowlist: ${msg}`
    )
  }
  if (/blocked register|reserved.*register|special register|session-context/i.test(msg)) {
    const m = msg.match(/(?:register|identifier)\s+'([^']+)'/i)
    const idName = m ? m[1] : ''
    return new Error(
      idName
        ? `Identifier '${idName}' is a reserved session-context name and not allowed as a bare column reference`
        : `Reserved session-context identifier is not allowed: ${msg}`
    )
  }
  if (/column\s+'([^']+)'\s+is not in the allowed columns list for table '([^']+)'/i.test(msg)) {
    const m = msg.match(/column\s+'([^']+)'\s+is not in the allowed columns list for table '([^']+)'/i)
    return new Error(`Column '${m[1]}' is not exposed on table '${m[2]}' in AnalyticsService`)
  }
  if (/column\s+'[^']+'\s+is not (?:allowed|exposed)|SELECT \* is not allowed/i.test(msg)) {
    return new Error(msg)
  }
  // [#MED-07] Fail closed on any native sqlparser rejection so dialect discrepancies
  // between sqlparser and node-sql-parser cannot bypass table or syntax checks.
  return new Error(`SQL parse error: ${msg}`)
}

// Whitelisted HANA scalar/aggregate functions for analytics queries.
// Identifiers compared upper-case against AST function names. Any function
// not in this set causes validation to fail — closes the gap that previously
// let `os_command()` and friends slip through.
const ALLOWED_FUNCTIONS = new Set([
  // aggregates
  'COUNT', 'SUM', 'AVG', 'MIN', 'MAX',
  // date/time scalar
  'YEAR', 'MONTH', 'DAY', 'HOUR', 'MINUTE', 'SECOND',
  'ADD_DAYS', 'ADD_MONTHS', 'ADD_YEARS',
  'CURRENT_DATE', 'CURRENT_TIMESTAMP', 'NOW',
  // type conversion
  'TO_DATE', 'TO_VARCHAR', 'TO_CHAR', 'TO_NVARCHAR', 'TO_INTEGER', 'TO_BIGINT',
  'CAST',
  // null handling
  'COALESCE', 'NULLIF', 'IFNULL',
  // string scalar
  'UPPER', 'LOWER', 'TRIM', 'LENGTH', 'SUBSTRING', 'SUBSTR', 'CONCAT', 'REPLACE',
  // subquery boolean predicate (node-sql-parser emits EXISTS(...) as a function node)
  'EXISTS',
  // conditional (note: CASE/WHEN/THEN/ELSE/END are AST nodes, not function calls — handled separately)
])

// HANA reserved session-context and system pseudocolumns that node-sql-parser
// (MySQL dialect) parses as bare column_ref AST nodes rather than function
// calls. Without this denylist, `SELECT SYSTEM_USER FROM Users` slips past
// the function-allowlist walker below — see #906. Names stored upper-case
// and compared upper-case (HANA identifiers are case-insensitive). Sourcing:
// HANA SQL Reference (HANA Cloud QRC 2026-Q2), sections "Predefined Special
// Registers" and "Session Variables". Additions when SAP publishes new
// registers are one-line PRs against this set.
//
// NOTE: CURRENT_DATE / CURRENT_TIME / CURRENT_TIMESTAMP currently parse as
// `function` nodes (already gated by ALLOWED_FUNCTIONS above) — they are
// kept here defensively so a future parser-version bump that reclassifies
// them as column_ref doesn't silently re-open the gap.
const DENIED_BARE_IDENTIFIERS = new Set([
  'SYSTEM_USER', 'SESSION_USER', 'CURRENT_USER',
  'CURRENT_SCHEMA', 'CURRENT_CLIENT',
  'CURRENT_DATE', 'CURRENT_TIME', 'CURRENT_TIMESTAMP',
  'CURRENT_UTCDATE', 'CURRENT_UTCTIME', 'CURRENT_UTCTIMESTAMP',
  'CURRENT_CONNECTION', 'CURRENT_OBJECT_SCHEMA', 'CURRENT_SITE_ID',
  'CURRENT_MVCC_SNAPSHOT_TIMESTAMP',
  'CURRENT_TRANSACTION_ISOLATION_LEVEL',
  'CURRENT_UPDATE_STATEMENT_SEQUENCE',
  'SYSUUID',
])
const BLOCKED_REGISTERS = DENIED_BARE_IDENTIFIERS

function stripSqlQuotes(sql) {
  let out = ''
  let i = 0
  while (i < sql.length) {
    const ch = sql[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      const q = ch
      i++
      while (i < sql.length) {
        if (sql[i] === '\\' && q === "'") {
          throw new Error('Backslash escapes in SQL string literals are not allowed')
        }
        if (sql[i] === q) {
          if (sql[i + 1] === q) { i += 2; continue }
          i++
          break
        }
        i++
      }
      out += ' '
      continue
    }
    out += ch
    i++
  }
  return out
}

const FORBIDDEN_CLAUSE_TOKENS_RE =
  /\b(?:FOR\s+(?:UPDATE|SHARE|NO\s+KEY\s+UPDATE|KEY\s+SHARE)|LOCK\s+IN\s+SHARE\s+MODE|INTO\s+(?:OUTFILE|DUMPFILE))\b/i

function assertNoIntoOrLocking(node) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) assertNoIntoOrLocking(item)
    return
  }
  if (node.type === 'select') {
    if (node.locking_read || node.for_update || node.lock_in_share_mode) {
      throw new Error('Only SELECT statements are allowed')
    }
    if (
      node.into &&
      (node.into.position !== null && node.into.position !== undefined ||
        node.into.type === 'into' ||
        node.into.expr !== undefined ||
        (node.into.keyword !== null && node.into.keyword !== undefined))
    ) {
      throw new Error('Only SELECT statements are allowed')
    }
    for (const cte of cteEntries(node)) {
      if (cte.body && cte.body.type && cte.body.type !== 'select') {
        throw new Error('Only SELECT statements are allowed')
      }
    }
  }
  for (const v of Object.values(node)) assertNoIntoOrLocking(v)
}

function normalizeColumnMap(mapLike) {
  if (!mapLike) return null
  const out = new Map()
  const entries = mapLike instanceof Map ? mapLike.entries() : Object.entries(mapLike)
  for (const [tbl, cols] of entries) {
    if (!tbl || !cols) continue
    const colSet = new Set()
    for (const c of cols) {
      if (typeof c === 'string' && c) colSet.add(c.toUpperCase())
    }
    if (colSet.size > 0) out.set(String(tbl).toUpperCase(), colSet)
  }
  return out.size > 0 ? out : null
}

function validateSelect(sql, allowedTableNames, opts = {}) {
  if (!sql || !sql.trim()) {
    throw new Error('SQL is empty or missing')
  }
  if (sql.length > MAX_LEN) {
    throw new Error(`SQL length ${sql.length} exceeds maximum ${MAX_LEN}`)
  }
  // Deliberately strict: rejecting a literal '--' is safer than risking a missed comment injection.
  if (sql.includes('--') || sql.includes('/*')) {
    throw new Error('SQL comments are not allowed')
  }

  // Independent JS token guard (outside string literals / quoted identifiers)
  // for locking clauses (including Postgres/HANA FOR SHARE / FOR KEY SHARE that
  // MySQL-dialect node-sql-parser rejects as syntax error) and INTO OUTFILE/DUMPFILE.
  const strippedTokens = stripSqlQuotes(sql)
  if (FORBIDDEN_CLAUSE_TOKENS_RE.test(strippedTokens)) {
    throw new Error('Only SELECT statements are allowed')
  }

  // Native Rust sqlparser fast path:
  //   1. cap-native >= 0.2.0 (`validateAndRewriteSelectSql`): full single-pass
  //      validation + canonical rewrite (tables, columns, functions, blocked
  //      registers, limits), returning `canonicalSql` directly and skipping the
  //      redundant `node-sql-parser` second parse.
  //   2. cap-native 0.1.x (`validateSelectSql`): AST pre-check before the
  //      node-sql-parser walk below.
  const disallowedMap = normalizeColumnMap(opts?.disallowedColumnsByTable)
  const allowedMap = normalizeColumnMap(opts?.allowedColumnsByTable || opts?.allowedColumns)
  const native = getNativeSqlValidator()
  if (native) {
    const allowedTables = allowedTableNames && typeof allowedTableNames[Symbol.iterator] === 'function'
      ? [...allowedTableNames]
      : undefined
    if (typeof native.validateAndRewriteSelectSql === 'function') {
      const disallowedColumns = disallowedMap
        ? Object.fromEntries([...disallowedMap.entries()].map(([t, cols]) => [t, [...cols]]))
        : undefined
      // Only enforce per-table allowedColumns in Rust for tables that have excluded
      // columns (disallowedMap) — or all entries when no disallowedMap was passed —
      // so unrestricted tables continue to permit `SELECT *` and `COUNT(*)`.
      let allowedColumns
      if (allowedMap) {
        const entries = disallowedMap
          ? [...allowedMap.entries()].filter(([t]) => disallowedMap.has(t))
          : [...allowedMap.entries()]
        if (entries.length > 0) {
          allowedColumns = Object.fromEntries(entries.map(([t, cols]) => [t, [...cols]]))
        }
      }
      // Exclude scalar functions explicitly permitted in ALLOWED_FUNCTIONS (e.g.
      // CURRENT_DATE, CURRENT_TIMESTAMP) from blockedRegisters so sqlparser's
      // register guard doesn't shadow allowed functions while keeping SYSTEM_USER /
      // CURRENT_USER / SESSION_USER / SYSUUID blocked.
      const effectiveBlockedRegisters = [...BLOCKED_REGISTERS].filter((r) => !ALLOWED_FUNCTIONS.has(r))
      const nativeRes = native.validateAndRewriteSelectSql(sql, {
        allowedTables,
        allowedColumns,
        disallowedColumns,
        allowedFunctions: [...ALLOWED_FUNCTIONS],
        blockedRegisters: effectiveBlockedRegisters,
        maxLimit: opts?.maxLimit ?? 0,
        defaultLimit: opts?.defaultLimit,
        allowSubqueries: true,
      })
      if (!nativeRes.valid) {
        const mapped = mapNativeSqlRejection(nativeRes.reason)
        if (mapped) throw mapped
      }
      if (typeof nativeRes.canonicalSql === 'string' && nativeRes.canonicalSql.length > 0) {
        const selectedColumns = Array.isArray(nativeRes.selectedColumns)
          ? nativeRes.selectedColumns
          : []
        return { sql: nativeRes.canonicalSql, selectedColumns }
      }
    } else if (typeof native.validateSelectSql === 'function') {
      const nativeRes = native.validateSelectSql(sql, {
        allowedTables,
        maxLimit: 0,
        allowSubqueries: true,
      })
      if (!nativeRes.valid) {
        const mapped = mapNativeSqlRejection(nativeRes.reason)
        if (mapped) throw mapped
      }
    }
  }

  let ast
  try {
    ast = parser.astify(sql, { database: 'MySQL' })
  } catch (err) {
    if (/multiple|semicolon|EOF/i.test(err.message)) {
      throw new Error('Only a single statement is allowed')
    }
    throw new Error(`SQL parse error: ${err.message}`)
  }

  if (Array.isArray(ast)) {
    throw new Error('Only a single statement is allowed')
  }
  if (ast.type !== 'select') {
    throw new Error('Only SELECT statements are allowed')
  }

  // JS-side AST parity check (#3615): reject SELECT ... INTO, FOR UPDATE,
  // LOCK IN SHARE MODE, and non-SELECT CTE bodies even when native guardrails
  // are bypassed or unavailable.
  assertNoIntoOrLocking(ast)

  // #1233 (+ follow-up): validate every referenced table against the allowlist,
  // scope-aware. A CTE name is a LOCAL alias only within the scope where it is
  // in scope — NOT globally. Walking with a scope stack prevents a CTE named
  // after a forbidden table (anywhere, incl. nested subqueries) from masking a
  // real read of that table. See validateTableScopes.
  validateTableScopes(ast, allowedTableNames, new Set())

  // #3615: Enforce per-table column-projection guards (rejecting unprojected
  // sensitive columns and SELECT * / alias.* on tables whose projection omits
  // base columns).
  if (disallowedMap) {
    validateColumnProjections(ast, disallowedMap, allowedMap, new Set(), [], new Map())
  }

  // Function-call allowlist: traverse the entire AST and reject any function
  // not in ALLOWED_FUNCTIONS. Catches os_command, dbms_pipe.*, custom UDFs, etc.
  const calledFunctions = new Set()
  collectFunctions(ast, calledFunctions)
  for (const fn of calledFunctions) {
    if (!ALLOWED_FUNCTIONS.has(fn)) {
      throw new Error(`Function '${fn}' is not in the analytics function allowlist`)
    }
  }

  // Bare-identifier denylist: HANA session-context names like SYSTEM_USER
  // parse as column_ref nodes, not function calls, and would otherwise slip
  // past the function-allowlist path above. See #906.
  const bareIdentifiers = new Set()
  collectBareIdentifiers(ast, bareIdentifiers)
  for (const id of bareIdentifiers) {
    if (DENIED_BARE_IDENTIFIERS.has(id)) {
      throw new Error(`Identifier '${id}' is a reserved session-context name and not allowed as a bare column reference`)
    }
  }

  const isStar = Array.isArray(ast.columns) &&
    ast.columns.length === 1 &&
    ast.columns[0].expr &&
    ast.columns[0].expr.column === '*'
  const selectedColumns = (ast.columns === '*' || isStar || !Array.isArray(ast.columns))
    ? []
    : ast.columns.map(c => c.as || c.expr?.column).filter(Boolean)

  const reEmitted = parser.sqlify(ast, { database: 'Postgresql' })
  return { sql: reEmitted, selectedColumns }
}

// #1233 follow-up: scope-aware table-allowlist validation.
//
// Walks the statement recursively carrying `inScope` — the set of CTE alias
// names visible AT THE CURRENT SCOPE (upper-cased). A referenced FROM table is
// allowed iff it is in the allowlist OR is an in-scope CTE alias. Because CTE
// visibility is tracked per scope (not globally), a CTE named after a forbidden
// table cannot mask a real read of that table in a sibling/outer/nested scope.
//
// Scope rules (SQL standard, verified against node-sql-parser MySQL dialect):
//   - The names declared in a scope's own `with` are visible to that scope's
//     FROM (and its set-op `_next` arms, since a WITH before a UNION applies to
//     the whole statement).
//   - A CTE BODY sees prior siblings; it sees its OWN name only if the CTE is
//     RECURSIVE (cte.recursive === true). For a non-recursive CTE, `FROM <own>`
//     inside its body is the REAL table and must be allowlisted.
//   - Subqueries / derived tables inherit the enclosing scope's visible names,
//     plus any CTEs they themselves declare.
// Fail-closed: anything not resolvable to an allowlisted table or an in-scope
// CTE alias throws.
function validateTableScopes(node, allowed, inScope) {
  if (!node || typeof node !== 'object') return

  // A `select` node introduces/extends CTE visibility for itself and its arms.
  if (node.type === 'select') {
    const siblings = cteEntries(node) // [{ name, recursive, body }]

    // 1) Validate each CTE body with the correct frame: prior siblings visible,
    //    own name visible only if recursive.
    for (let i = 0; i < siblings.length; i++) {
      const bodyScope = new Set(inScope)
      for (let j = 0; j < i; j++) bodyScope.add(siblings[j].name)
      if (siblings[i].recursive) bodyScope.add(siblings[i].name)
      validateTableScopes(siblings[i].body, allowed, bodyScope)
    }

    // 2) This scope (and its set-op arms) sees ALL its sibling CTE names.
    const selfScope = new Set(inScope)
    for (const s of siblings) selfScope.add(s.name)

    // 2a) Check this select's own FROM tables.
    if (Array.isArray(node.from)) {
      for (const f of node.from) {
        if (f.db) throw new Error('Schema-qualified tables are not in the analytics allowlist')
        if (f.table && typeof f.table === 'string') {
          assertTableAllowed(f.table, allowed, selfScope)
        }
        // Derived table (subquery in FROM): recurse with the current scope
        // frame. node-sql-parser exposes the subquery select either directly on
        // f.expr (type:'select') or wrapped as f.expr.ast (with tableList/
        // columnList/ast/parentheses). Unwrap both shapes.
        descendSelects(f, allowed, selfScope)
      }
    }

    // Expressions in every clause inherit this scope frame, including JOIN
    // conditions (above), ORDER BY and GROUP BY. Skip the scope-bearing
    // clauses already handled explicitly.
    for (const [key, value] of Object.entries(node)) {
      if (!['with', 'from', '_next'].includes(key)) descendSelects(value, allowed, selfScope)
    }

    // 2c) Set-operation arms (UNION/INTERSECT/EXCEPT) share this scope's CTEs.
    if (node._next && typeof node._next === 'object') {
      validateTableScopes(node._next, allowed, selfScope)
    }
    return
  }

  // Non-select node: descend looking for nested selects, preserving inScope.
  descendSelects(node, allowed, inScope)
}

// Find nested `select` nodes anywhere under `node` and validate them with the
// given scope frame. Does not itself resolve tables — that happens when a
// `select` node is reached by validateTableScopes.
function descendSelects(node, allowed, inScope) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const n of node) descendSelects(n, allowed, inScope)
    return
  }
  if (node.type === 'select') {
    validateTableScopes(node, allowed, inScope)
    return
  }
  for (const v of Object.values(node)) descendSelects(v, allowed, inScope)
}

// Extract CTE entries from a select node's WITH clause.
// Returns [{ name (upper-cased), recursive (bool), body (select node) }].
function cteEntries(node) {
  if (!node.with) return []
  const withArr = Array.isArray(node.with) ? node.with : [node.with]
  const out = []
  for (const cte of withArr) {
    const rawName = typeof cte?.name === 'string' ? cte.name : cte?.name?.value
    if (!rawName || typeof rawName !== 'string') continue
    const body = cte?.stmt?.ast || cte?.stmt
    out.push({ name: rawName.toUpperCase(), recursive: cte?.recursive === true, body })
  }
  return out
}

function assertTableAllowed(table, allowed, inScope) {
  const upper = table.toUpperCase()
  if (inScope.has(upper)) return // in-scope CTE alias — not a physical table
  if (allowed.has(table) || allowed.has(upper)) return
  throw new Error(`Table '${table}' is not in the analytics allowlist`)
}

function collectFunctions(node, out) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { node.forEach(n => collectFunctions(n, out)); return }
  // node-sql-parser surfaces function calls as { type: 'function', name: { name: [{ value }] }, ... }
  // or { type: 'aggr_func', name: 'COUNT', ... } for aggregates.
  if (node.type === 'function' && node.name) {
    const fnName = Array.isArray(node.name?.name)
      ? node.name.name.map(n => n.value).join('.').toUpperCase()
      : (typeof node.name === 'string' ? node.name : '').toUpperCase()
    if (fnName) out.add(fnName)
  }
  if (node.type === 'aggr_func' && typeof node.name === 'string') {
    out.add(node.name.toUpperCase())
  }
  for (const v of Object.values(node)) collectFunctions(v, out)
}

function collectBareIdentifiers(node, out) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { node.forEach(n => collectBareIdentifiers(n, out)); return }
  if (node.type === 'column_ref' && (!node.table || node.table === '')) {
    const raw = typeof node.column === 'string'
      ? node.column
      : (node.column?.expr?.value ?? null)
    if (raw && typeof raw === 'string' && raw !== '*') {
      out.add(raw.toUpperCase())
    }
  }
  // [#MED-07] MySQL-mode node-sql-parser parses "COL" as double_quote_string, while
  // Postgresql sqlify re-emits "COL" (an ANSI/HANA identifier). Treat it as an identifier.
  if (node.type === 'double_quote_string' && typeof node.value === 'string' && node.value !== '*') {
    out.add(node.value.toUpperCase())
  }
  for (const v of Object.values(node)) collectBareIdentifiers(v, out)
}

function extractDerivedOutputColumns(selectNode) {
  const ast = selectNode?.ast || selectNode
  if (!ast || ast.type !== 'select' || !Array.isArray(ast.columns)) return null
  const cols = new Set()
  for (const col of ast.columns) {
    if (!col || typeof col !== 'object') return null
    if (col.expr?.type === 'column_ref' && col.expr.column === '*') return null
    const alias = typeof col.as === 'string' ? col.as : col.as?.value
    if (alias && typeof alias === 'string') {
      cols.add(alias.toUpperCase())
      continue
    }
    const rawCol = col.expr?.type === 'column_ref'
      ? (typeof col.expr.column === 'string' ? col.expr.column : col.expr.column?.expr?.value)
      : (col.expr?.type === 'double_quote_string' ? col.expr.value : null)
    if (rawCol && typeof rawCol === 'string' && rawCol !== '*') {
      cols.add(rawCol.toUpperCase())
    }
  }
  return cols
}

function validateColumnProjections(node, disallowedMap, allowedMap, inScope, outerSources, outerAliases, cteColsMap = new Map()) {
  if (!node || typeof node !== 'object') return

  if (node.type === 'select') {
    const siblings = cteEntries(node)
    const localCteCols = new Map(cteColsMap)
    for (let i = 0; i < siblings.length; i++) {
      const bodyScope = new Set(inScope)
      for (let j = 0; j < i; j++) bodyScope.add(siblings[j].name)
      if (siblings[i].recursive) bodyScope.add(siblings[i].name)
      validateColumnProjections(siblings[i].body, disallowedMap, allowedMap, bodyScope, outerSources, outerAliases, localCteCols)
      localCteCols.set(siblings[i].name, extractDerivedOutputColumns(siblings[i].body))
    }

    const selfScope = new Set(inScope)
    for (const s of siblings) selfScope.add(s.name)

    const ownSources = []
    const visibleAliases = new Map(outerAliases)
    const fromArr = Array.isArray(node.from) ? node.from : []

    for (const f of fromArr) {
      if (f && f.table && typeof f.table === 'string') {
        const tUpper = f.table.toUpperCase()
        const aliasUpper = (typeof f.as === 'string' && f.as ? f.as : f.table).toUpperCase()
        if (selfScope.has(tUpper)) {
          const entry = {
            rawName: f.table,
            aliasUpper,
            bareTableUpper: tUpper,
            isRestricted: false,
            isCteOrSubquery: true,
            disallowed: null,
            allowed: localCteCols.get(tUpper) || null,
          }
          ownSources.push(entry)
          visibleAliases.set(aliasUpper, entry)
          if (!f.as) visibleAliases.set(tUpper, entry)
        } else {
          const disallowed = disallowedMap.get(tUpper) || null
          const allowed = allowedMap ? (allowedMap.get(tUpper) || null) : null
          const entry = {
            rawName: f.table,
            aliasUpper,
            bareTableUpper: tUpper,
            isRestricted: Boolean(disallowed && disallowed.size > 0),
            isCteOrSubquery: false,
            disallowed,
            allowed,
          }
          ownSources.push(entry)
          visibleAliases.set(aliasUpper, entry)
          if (!f.as) visibleAliases.set(tUpper, entry)
        }
      } else if (f) {
        const aliasUpper = typeof f.as === 'string' && f.as ? f.as.toUpperCase() : null
        const entry = {
          rawName: f.as || '<subquery>',
          aliasUpper,
          bareTableUpper: null,
          isRestricted: false,
          isCteOrSubquery: true,
          disallowed: null,
          allowed: extractDerivedOutputColumns(f.expr),
        }
        ownSources.push(entry)
        if (aliasUpper) visibleAliases.set(aliasUpper, entry)
      }
    }

    if (node.columns === '*') {
      const restricted = ownSources.find(s => s.isRestricted)
      if (restricted) {
        throw new Error(`SELECT * is not allowed on table '${restricted.rawName}' because excluded columns are not exposed in AnalyticsService`)
      }
    } else if (Array.isArray(node.columns)) {
      for (const col of node.columns) {
        if (col?.expr?.type === 'column_ref' && col.expr.column === '*') {
          if (!col.expr.table) {
            const restricted = ownSources.find(s => s.isRestricted)
            if (restricted) {
              throw new Error(`SELECT * is not allowed on table '${restricted.rawName}' because excluded columns are not exposed in AnalyticsService`)
            }
          } else {
            const qUpper = String(col.expr.table).toUpperCase()
            const target = visibleAliases.get(qUpper) || ownSources.find(s => s.bareTableUpper === qUpper)
            if (target?.isRestricted) {
              throw new Error(`SELECT * is not allowed on table '${target.rawName}' because excluded columns are not exposed in AnalyticsService`)
            }
          }
        }
      }
    }

    const selectAliases = new Set()
    if (Array.isArray(node.columns)) {
      for (const col of node.columns) {
        const asName = typeof col?.as === 'string' ? col.as : col?.as?.value
        if (asName) selectAliases.add(asName.toUpperCase())
      }
    }

    const combinedSources = [...ownSources, ...outerSources]

    const checkExpr = (expr, inOrderBy) => {
      if (!expr || typeof expr !== 'object') return
      if (Array.isArray(expr)) {
        for (const item of expr) checkExpr(item, inOrderBy)
        return
      }
      if (expr.type === 'select') {
        validateColumnProjections(expr, disallowedMap, allowedMap, selfScope, combinedSources, visibleAliases, localCteCols)
        return
      }
      const isDoubleQuotedId = expr.type === 'double_quote_string' && typeof expr.value === 'string'
      if (expr.type === 'column_ref' || isDoubleQuotedId) {
        const rawCol = isDoubleQuotedId
          ? expr.value
          : (typeof expr.column === 'string'
              ? expr.column
              : (expr.column?.expr?.value ?? null))
        if (rawCol && typeof rawCol === 'string' && rawCol !== '*') {
          const colUpper = rawCol.toUpperCase()
          if (!isDoubleQuotedId && expr.table && expr.table !== '') {
            const qUpper = String(expr.table).toUpperCase()
            const target =
              visibleAliases.get(qUpper) ||
              ownSources.find(s => s.bareTableUpper === qUpper) ||
              outerSources.find(s => s.bareTableUpper === qUpper)
            if (target?.isRestricted && target.disallowed.has(colUpper)) {
              throw new Error(`Column '${rawCol}' is not exposed on table '${target.rawName}' in AnalyticsService`)
            }
          } else if (!(inOrderBy && selectAliases.has(colUpper))) {
            const ownHit = ownSources.find(s => s.isRestricted && s.disallowed.has(colUpper))
            if (ownHit) {
              throw new Error(`Column '${rawCol}' is not exposed on table '${ownHit.rawName}' in AnalyticsService`)
            }
            const shadowedByOwn = ownSources.some(
              s => s.allowed && s.allowed.has(colUpper)
            )
            if (!shadowedByOwn) {
              const outerHit = outerSources.find(s => s.isRestricted && s.disallowed.has(colUpper))
              if (outerHit) {
                throw new Error(`Column '${rawCol}' is not exposed on table '${outerHit.rawName}' in AnalyticsService`)
              }
            }
          }
        }
      }
      for (const v of Object.values(expr)) checkExpr(v, inOrderBy)
    }

    for (const f of fromArr) {
      if (!f || typeof f !== 'object') continue
      for (const [fk, fv] of Object.entries(f)) {
        if (fk === 'table' || fk === 'as' || fk === 'db') continue
        checkExpr(fv, false)
      }
    }

    for (const [key, value] of Object.entries(node)) {
      if (!['with', 'from', '_next'].includes(key)) {
        checkExpr(value, key === 'orderby')
      }
    }

    if (node._next && typeof node._next === 'object') {
      validateColumnProjections(node._next, disallowedMap, allowedMap, selfScope, outerSources, outerAliases, localCteCols)
    }
    return
  }

  if (Array.isArray(node)) {
    for (const item of node) {
      validateColumnProjections(item, disallowedMap, allowedMap, inScope, outerSources, outerAliases, cteColsMap)
    }
    return
  }
  for (const v of Object.values(node)) {
    validateColumnProjections(v, disallowedMap, allowedMap, inScope, outerSources, outerAliases, cteColsMap)
  }
}

module.exports = {
  validateSelect,
  _setNativeSqlValidatorLoaderForTest,
  _isNativeSqlValidatorActiveForTest,
}
