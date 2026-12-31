// test/unit/srv/analytics-sql-validator.pen.test.js
//
// Pen-test / SQL-injection fuzz suite for srv/lib/analytics-sql-validator.cjs.
// The validator is the single point of trust between the AnalyticsService
// `runSelectQuery` action and HANA — every hostile fixture here MUST throw.
// See issue #797 for the broader pen-test plan.
//
// NOTE: validateSelect(sql, allowedTableNames) expects allowedTableNames to be
// a Set (uses `.has()`); passing an array silently TypeErrors. Wrap accordingly.

import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const validator = require(path.resolve(import.meta.dirname, '../../../srv/lib/analytics-sql-validator.cjs'));

// Minimal allowlist matching real AnalyticsService exposure — extend if
// analytics-service.js is refactored to expose a broader set.
const ALLOWED = new Set(['Users', 'TaskRecords', 'Missions', 'Tutorials']);

describe('analytics-sql-validator: injection fuzz (#797)', () => {
  it.each([
    'SELECT * FROM Users u JOIN Missions m ON u.ID = (SELECT ID FROM Secrets)',
    'SELECT * FROM Users ORDER BY (SELECT ID FROM Secrets)',
    'SELECT COUNT(*) FROM Users GROUP BY (SELECT ID FROM Secrets)',
  ])('checks subqueries in every expression clause: %s', sql => {
    expect(() => validator.validateSelect(sql, ALLOWED)).toThrow();
  });
  it.each([
    'SELECT * FROM other_schema.Users',
    'SELECT * FROM (SELECT * FROM other_schema.Users) nested',
    'WITH Users AS (SELECT 1 AS ID) SELECT * FROM other_schema.Users',
  ])('rejects a schema-qualified allowlisted name: %s', sql => {
    expect(() => validator.validateSelect(sql, ALLOWED)).toThrow(/analytics allowlist/i);
  });
  describe('rejects DDL/DML', () => {
    const cases = [
      'DROP TABLE Users',
      'DELETE FROM Users',
      "UPDATE Users SET name='x'",
      'INSERT INTO Users VALUES (1)',
      'TRUNCATE TABLE Users',
      'ALTER TABLE Users ADD c INT',
      'CREATE TABLE t (id INT)',
    ];
    it.each(cases)('rejects %s', (sql) => {
      expect(() => validator.validateSelect(sql, ALLOWED)).toThrow();
    });
  });

  describe('rejects multi-statement / stacked queries', () => {
    const cases = [
      'SELECT * FROM Users; DROP TABLE Users',
      'SELECT 1; DELETE FROM Users',
      'SELECT * FROM Users; SELECT * FROM Missions',
    ];
    it.each(cases)('rejects %s', (sql) => {
      expect(() => validator.validateSelect(sql, ALLOWED)).toThrow(
        /single statement/i,
      );
    });
  });

  describe('rejects comment-based bypass', () => {
    // The validator rejects `--` and `/*` at the string level BEFORE parsing —
    // strict-by-default posture. Any change to that behavior should update
    // this suite (and probably file a security-review ticket first).
    const cases = [
      'SELECT * FROM Users -- ; DROP TABLE Users',
      'SELECT * FROM Users /* comment */',
      'SELECT /* nested */ * FROM Users',
    ];
    it.each(cases)('rejects %s', (sql) => {
      expect(() => validator.validateSelect(sql, ALLOWED)).toThrow(
        /comments are not allowed/i,
      );
    });
  });

  describe('rejects unallowed tables', () => {
    it('rejects SELECT * FROM ImsConfig (secret table)', () => {
      expect(() => validator.validateSelect('SELECT * FROM ImsConfig', ALLOWED)).toThrow(
        /not in the analytics allowlist/i,
      );
    });
    it('rejects SELECT * FROM SYS.M_DATABASE (HANA information schema)', () => {
      // node-sql-parser splits SYS.M_DATABASE into { db: 'SYS', table: 'M_DATABASE' }
      // and the FROM collector emits the bare table name — still not in the allowlist.
      expect(() => validator.validateSelect('SELECT * FROM SYS.M_DATABASE', ALLOWED)).toThrow(
        /not in the analytics allowlist/i,
      );
    });
  });

  describe('rejects disallowed functions / privilege escalation identifiers', () => {
    // SESSION_USER against an unallowed FROM table — rejected via the table
    // allowlist regardless of whether SESSION_USER is treated as function or
    // identifier by node-sql-parser. Still worth pinning.
    it('rejects SELECT SESSION_USER FROM DUMMY (unallowed table)', () => {
      expect(() => validator.validateSelect('SELECT SESSION_USER FROM DUMMY', ALLOWED)).toThrow();
    });

    // CURRENT_USER is a reserved keyword under the MySQL parser dialect and
    // requires parentheses (CURRENT_USER()); the bare form fails at parse time.
    it('rejects SELECT CURRENT_USER FROM Users (parse error under MySQL dialect or reserved register under native sqlparser)', () => {
      expect(() => validator.validateSelect('SELECT CURRENT_USER FROM Users', ALLOWED)).toThrow(
        /parse error|reserved session-context/i,
      );
    });

    it('rejects SELECT SYSTEM_USER FROM Users (bare identifier — column_ref, not function call)', () => {
      expect(() => validator.validateSelect('SELECT SYSTEM_USER FROM Users', ALLOWED)).toThrow(
        /reserved session-context name/i,
      );
    });

    // Positive control: a genuinely disallowed function call (os_command)
    // IS caught by the function allowlist.
    it('rejects SELECT os_command() FROM Users (function not on allowlist)', () => {
      expect(() => validator.validateSelect('SELECT os_command() FROM Users', ALLOWED)).toThrow(
        /function.*not in the analytics function allowlist/i,
      );
    });
  });

  describe('rejects bare HANA session-context identifiers (#906)', () => {
    // These identifiers are HANA session-context / system-pseudocolumn names.
    // node-sql-parser (MySQL dialect) parses the bare forms as column_ref
    // AST nodes rather than function-call nodes, so the function-allowlist
    // path does not fire. The bare-identifier walker added in #906 closes
    // that gap. See docs/superpowers/specs/2026-07-03-906-bare-identifier-denylist-design.md.

    it('rejects SELECT SESSION_USER FROM Users', () => {
      expect(() => validator.validateSelect('SELECT SESSION_USER FROM Users', ALLOWED)).toThrow(
        /reserved session-context name/i,
      );
    });

    it('rejects SELECT CURRENT_SCHEMA FROM Users', () => {
      expect(() => validator.validateSelect('SELECT CURRENT_SCHEMA FROM Users', ALLOWED)).toThrow(
        /reserved session-context name/i,
      );
    });

    it('rejects SELECT SYSUUID FROM Users', () => {
      expect(() => validator.validateSelect('SELECT SYSUUID FROM Users', ALLOWED)).toThrow(
        /reserved session-context name/i,
      );
    });

    it('rejects lowercase bare identifier — SELECT session_user FROM Users', () => {
      // Case-insensitivity pin: HANA identifiers are case-insensitive and the
      // walker uppercases before set lookup. A case-sensitive implementation
      // would silently pass this test — hence its inclusion.
      expect(() => validator.validateSelect('SELECT session_user FROM Users', ALLOWED)).toThrow(
        /reserved session-context name/i,
      );
    });

    it('rejects bare identifier in WHERE predicate', () => {
      // Confirms the walker recurses through WHERE, not just the SELECT list.
      expect(() =>
        validator.validateSelect("SELECT id FROM Users WHERE SYSTEM_USER = 'x'", ALLOWED),
      ).toThrow(/reserved session-context name/i);
    });

    it('rejects bare identifier inside a subquery', () => {
      // Confirms the walker follows nested SELECT nodes.
      expect(() =>
        validator.validateSelect(
          'SELECT * FROM Users WHERE id IN (SELECT SESSION_USER FROM Users)',
          ALLOWED,
        ),
      ).toThrow(/reserved session-context name/i);
    });
  });

  describe('rejects oversize input', () => {
    it('rejects SQL longer than 16384 chars', () => {
      const huge = 'SELECT * FROM Users WHERE id IN (' +
        Array.from({ length: 5000 }, (_, i) => i).join(',') + ')';
      expect(huge.length).toBeGreaterThan(16384);
      expect(() => validator.validateSelect(huge, ALLOWED)).toThrow(
        /exceeds maximum/i,
      );
    });
  });

  describe('rejects empty / whitespace input', () => {
    it('rejects empty string', () => {
      expect(() => validator.validateSelect('', ALLOWED)).toThrow(/empty or missing/i);
    });
    it('rejects whitespace-only string', () => {
      expect(() => validator.validateSelect('   \n\t  ', ALLOWED)).toThrow(/empty or missing/i);
    });
  });

  describe('rejects set-operation / CTE table-allowlist bypass (#1233)', () => {
    // The table allowlist is the ONLY control gating which tables an Admin
    // analytics user may read (PII/history tables like Users are deliberately
    // excluded). Before #1233, collectFromClause only walked the ROOT select
    // scope, so tables in a second UNION/INTERSECT/EXCEPT arm or inside a CTE
    // body were never checked — yet parser.sqlify re-emits the full statement
    // for execution. Every fixture here exfiltrates a NON-allowlisted table
    // (Users / SYS.*) via a set-op or CTE and MUST throw.
    //
    // Uses a RESTRICTED allowlist ({Tutorials}) — the file-level ALLOWED
    // includes Users, which would mask the bypass (the exfil target must be a
    // table NOT in the allowlist).
    const RESTRICTED = new Set(['Tutorials', 'TUTORIALS']);

    const bypasses = [
      ['UNION ALL', 'SELECT slug FROM Tutorials WHERE 1=0 UNION ALL SELECT email FROM Users'],
      ['UNION', 'SELECT slug FROM Tutorials UNION SELECT email FROM Users'],
      ['UNION into SYS view', 'SELECT slug FROM Tutorials UNION ALL SELECT column_name FROM SYS.M_DATABASE'],
      ['INTERSECT', 'SELECT slug FROM Tutorials INTERSECT SELECT email FROM Users'],
      ['EXCEPT', 'SELECT slug FROM Tutorials EXCEPT SELECT email FROM Users'],
      ['3-arm chain (disallowed in last arm)', 'SELECT slug FROM Tutorials UNION SELECT slug FROM Tutorials UNION SELECT email FROM Users'],
      ['CTE named after an allowlisted table', 'WITH Tutorials AS (SELECT email FROM Users) SELECT * FROM Tutorials'],
      ['CTE body reads disallowed table', 'WITH t AS (SELECT email FROM Users) SELECT * FROM t'],
      ['nested-subquery UNION', 'SELECT slug FROM Tutorials WHERE slug IN (SELECT slug FROM Tutorials UNION SELECT email FROM Users)'],
    ];
    it.each(bypasses)('rejects %s', (_label, sql) => {
      expect(() => validator.validateSelect(sql, RESTRICTED)).toThrow(
        /not in the analytics allowlist/i,
      );
    });

    // No-false-positive controls: legitimate set-op / CTE where EVERY arm and
    // CTE body reference only allowlisted tables must still pass. The CTE-alias
    // case specifically pins that a CTE NAME is a local alias, not a table that
    // must itself be allowlisted.
    it('accepts UNION where both arms are allowlisted', () => {
      expect(() =>
        validator.validateSelect('SELECT slug FROM Tutorials UNION ALL SELECT slug FROM Tutorials', RESTRICTED),
      ).not.toThrow();
    });
    it('accepts a legitimate CTE (alias not required in allowlist, body allowlisted)', () => {
      expect(() =>
        validator.validateSelect('WITH t AS (SELECT slug FROM Tutorials) SELECT slug FROM t', RESTRICTED),
      ).not.toThrow();
    });
  });

  describe('rejects scope-blind CTE-name bypass (#1233 follow-up)', () => {
    // The first #1233 fix excluded CTE names GLOBALLY: any referenced table
    // whose name matched a CTE alias ANYWHERE was skipped. That is scope-blind
    // and re-opens the bypass — a CTE named after a forbidden table masks REAL
    // reads of that table. Fixed by scope-aware CTE tracking. Every fixture
    // here reads the real (non-allowlisted) Users table and MUST throw.
    const RESTRICTED = new Set(['Tutorials', 'TUTORIALS']);

    const bypasses = [
      // CTE alias == the disallowed table its own (non-recursive) body reads.
      // Inside a non-recursive CTE body, `FROM Users` is the REAL table.
      ['alias equals body real-table', 'WITH Users AS (SELECT email FROM Users) SELECT * FROM Users'],
      // CTE named after a forbidden table declared in a NESTED subquery, while
      // the OUTER FROM reads the real table.
      ['nested CTE name masks outer real table',
        'SELECT email FROM Users WHERE slug IN (WITH Users AS (SELECT slug FROM Tutorials) SELECT slug FROM Users)'],
      // Derived-table variant: inner CTE named Users, body reads real Users.
      ['derived-table inner CTE masks real table',
        'SELECT x FROM (WITH Users AS (SELECT email AS x FROM Users) SELECT x FROM Users) d'],
    ];
    it.each(bypasses)('rejects %s', (_label, sql) => {
      expect(() => validator.validateSelect(sql, RESTRICTED)).toThrow(
        /not in the analytics allowlist/i,
      );
    });

    // No-false-positive controls — legitimate CTE scoping that MUST pass.
    it('accepts sibling CTE reference (b reads a)', () => {
      expect(() =>
        validator.validateSelect(
          'WITH a AS (SELECT slug FROM Tutorials), b AS (SELECT slug FROM a) SELECT * FROM b',
          RESTRICTED,
        ),
      ).not.toThrow();
    });
    it('accepts WITH RECURSIVE self-reference', () => {
      expect(() =>
        validator.validateSelect(
          'WITH RECURSIVE t AS (SELECT slug FROM Tutorials UNION SELECT slug FROM t) SELECT * FROM t',
          RESTRICTED,
        ),
      ).not.toThrow();
    });
    it('accepts WITH applied across both UNION arms (CTE visible to _next)', () => {
      // A WITH before a UNION applies to the whole statement; both arms see the
      // CTE. Here both `FROM Users` resolve to the CTE (body reads Tutorials),
      // so this must NOT be flagged.
      expect(() =>
        validator.validateSelect(
          'WITH Users AS (SELECT slug FROM Tutorials) SELECT slug FROM Users UNION ALL SELECT slug FROM Users',
          RESTRICTED,
        ),
      ).not.toThrow();
    });
  });

  describe('accepts legitimate SELECTs', () => {
    it('accepts a plain SELECT', () => {
      const { sql, selectedColumns } = validator.validateSelect(
        'SELECT id, name FROM Users',
        ALLOWED,
      );
      expect(sql.toLowerCase()).toContain('select');
      expect(selectedColumns).toEqual(expect.arrayContaining(['id', 'name']));
    });
    it('accepts SELECT with allowlisted COUNT()', () => {
      expect(() => validator.validateSelect('SELECT COUNT(*) FROM Users', ALLOWED)).not.toThrow();
    });
    it('accepts SELECT with WHERE + literal', () => {
      expect(() => validator.validateSelect("SELECT id FROM Users WHERE name = 'x'", ALLOWED)).not.toThrow();
    });

    it('accepts SELECT CURRENT_DATE() FROM Users (function form works)', () => {
      // Pins the bare-vs-function precision. The MySQL parser classifies
      // both bare CURRENT_DATE and CURRENT_DATE() as `function` AST nodes,
      // so they flow through the function-allowlist path — where CURRENT_DATE
      // is on ALLOWED_FUNCTIONS.
      expect(() => validator.validateSelect('SELECT CURRENT_DATE() FROM Users', ALLOWED)).not.toThrow();
    });

    it('accepts SELECT CURRENT_DATE FROM Users (bare form ALSO parsed as function)', () => {
      // Documents the belt-and-suspenders overlap between ALLOWED_FUNCTIONS
      // and DENIED_BARE_IDENTIFIERS for date/time registers: today's parser
      // classifies bare CURRENT_DATE as `function`, so the denylist entry is
      // dormant. If a future parser upgrade flips the classification to
      // column_ref, this test starts failing — flag to human, remove
      // CURRENT_DATE from DENIED_BARE_IDENTIFIERS since it returns
      // non-sensitive data.
      expect(() => validator.validateSelect('SELECT CURRENT_DATE FROM Users', ALLOWED)).not.toThrow();
    });

    it('accepts SELECT Users.SYSTEM_USER FROM Users (qualified column reference not flagged)', () => {
      // Qualified references have column_ref.table set to the qualifier —
      // the walker only flags bare (unqualified) references. HANA may error
      // at execution (no such column), but that's out of scope for the
      // validator.
      expect(() => validator.validateSelect('SELECT Users.SYSTEM_USER FROM Users', ALLOWED)).not.toThrow();
    });

    it('accepts SELECT id AS SYSTEM_USER FROM Users (alias, not a bare identifier)', () => {
      // The walker only inspects column_ref nodes, not the .as field.
      // Pins the intent and catches a future refactor that starts walking aliases.
      expect(() => validator.validateSelect('SELECT id AS SYSTEM_USER FROM Users', ALLOWED)).not.toThrow();
    });
  });

  describe('rejects SELECT ... INTO and locking clauses in JS fallback (#3615)', () => {
    const hostileIntoAndLocking = [
      'SELECT id INTO backup_tbl FROM Users',
      "SELECT id FROM Users INTO OUTFILE '/tmp/dump.csv'",
      "SELECT id FROM Users INTO DUMPFILE '/tmp/dump.bin'",
      'SELECT id FROM Users FOR UPDATE',
      'SELECT id FROM Users FOR SHARE',
      'SELECT id FROM Users FOR KEY SHARE',
      'SELECT id FROM Users FOR NO KEY UPDATE',
      'SELECT id FROM Users LOCK IN SHARE MODE',
      'SELECT * FROM (SELECT id FROM Users FOR UPDATE) sub',
    ];

    it.each(hostileIntoAndLocking)('rejects under CAP_NATIVE_GUARDRAILS_BYPASS=true: %s', (sql) => {
      const prev = process.env.CAP_NATIVE_GUARDRAILS_BYPASS;
      process.env.CAP_NATIVE_GUARDRAILS_BYPASS = 'true';
      try {
        expect(() => validator.validateSelect(sql, ALLOWED)).toThrow(/Only SELECT statements are allowed/i);
      } finally {
        if (prev === undefined) delete process.env.CAP_NATIVE_GUARDRAILS_BYPASS;
        else process.env.CAP_NATIVE_GUARDRAILS_BYPASS = prev;
      }
    });

    it('allows string literals containing FOR UPDATE or LOCK IN SHARE MODE under JS fallback', () => {
      const prev = process.env.CAP_NATIVE_GUARDRAILS_BYPASS;
      process.env.CAP_NATIVE_GUARDRAILS_BYPASS = 'true';
      try {
        expect(() =>
          validator.validateSelect("SELECT id FROM Users WHERE name = 'FOR UPDATE'", ALLOWED),
        ).not.toThrow();
        expect(() =>
          validator.validateSelect("SELECT id FROM Users WHERE name = 'LOCK IN SHARE MODE'", ALLOWED),
        ).not.toThrow();
      } finally {
        if (prev === undefined) delete process.env.CAP_NATIVE_GUARDRAILS_BYPASS;
        else process.env.CAP_NATIVE_GUARDRAILS_BYPASS = prev;
      }
    });
  });

  describe('enforces column-projection exclusions & wildcard restrictions (#3615)', () => {
    const TABLES = new Set([
      'Tutorials',
      'CodeCheckSubmissions',
      'COM_SAP_DEVELOPERS_IMS_CODECHECKSUBMISSIONS',
      'ValidateAnswerSubmissions',
    ]);
    const OPTS = {
      disallowedColumnsByTable: new Map([
        ['CODECHECKSUBMISSIONS', new Set(['SUBMITTEDCODE', 'SUMMARY', 'CREATEDBY'])],
        ['COM_SAP_DEVELOPERS_IMS_CODECHECKSUBMISSIONS', new Set(['SUBMITTEDCODE', 'SUMMARY', 'CREATEDBY'])],
        ['VALIDATEANSWERSUBMISSIONS', new Set(['SUBMITTEDANSWER', 'QUESTIONTEXT', 'CORRECTANSWER'])],
      ]),
      allowedColumnsByTable: new Map([
        ['TUTORIALS', new Set(['ID', 'SLUG', 'TITLE', 'CREATEDBY'])],
        ['CODECHECKSUBMISSIONS', new Set(['ID', 'TUTORIALSLUG', 'VERDICT', 'PROMPTTOKENS', 'COMPLETIONTOKENS'])],
        ['COM_SAP_DEVELOPERS_IMS_CODECHECKSUBMISSIONS', new Set(['ID', 'TUTORIALSLUG', 'VERDICT', 'PROMPTTOKENS', 'COMPLETIONTOKENS'])],
        ['VALIDATEANSWERSUBMISSIONS', new Set(['ID', 'TUTORIALSLUG', 'VERDICT', 'PROMPTTOKENS', 'COMPLETIONTOKENS'])],
      ]),
    };

    const rejectedQueries = [
      ['SELECT * on restricted table', 'SELECT * FROM CodeCheckSubmissions', /SELECT \* is not allowed/i],
      ['SELECT alias.* on restricted table', 'SELECT c.* FROM CodeCheckSubmissions c JOIN Tutorials t ON c.tutorialSlug = t.slug', /SELECT \* is not allowed/i],
      ['unqualified excluded column in SELECT', 'SELECT submittedCode FROM COM_SAP_DEVELOPERS_IMS_CODECHECKSUBMISSIONS', /not exposed/i],
      ['qualified excluded column in SELECT', 'SELECT c.submittedCode FROM CodeCheckSubmissions c', /not exposed/i],
      ['excluded column in WHERE', "SELECT ID FROM CodeCheckSubmissions WHERE submittedCode LIKE '%key%'", /not exposed/i],
      ['excluded column in GROUP BY', 'SELECT COUNT(*) FROM ValidateAnswerSubmissions GROUP BY submittedAnswer', /not exposed/i],
      ['excluded column in ORDER BY', 'SELECT ID FROM ValidateAnswerSubmissions ORDER BY questionText', /not exposed/i],
      ['CTE body SELECT * on restricted table', 'WITH x AS (SELECT * FROM ValidateAnswerSubmissions) SELECT ID FROM x', /SELECT \* is not allowed/i],
      ['derived subquery reading excluded column', 'SELECT leak FROM (SELECT correctAnswer AS leak FROM ValidateAnswerSubmissions) sub', /not exposed/i],
      ['UNION arm reading excluded column', 'SELECT slug FROM Tutorials UNION ALL SELECT submittedCode FROM CodeCheckSubmissions', /not exposed/i],
      ['correlated outer excluded column', 'SELECT c.ID FROM CodeCheckSubmissions c WHERE EXISTS (SELECT 1 FROM Tutorials t WHERE submittedCode = t.slug)', /not exposed/i],
    ];

    it.each(rejectedQueries)('rejects %s', (_label, sql, pattern) => {
      expect(() => validator.validateSelect(sql, TABLES, OPTS)).toThrow(pattern);
    });

    it('allows projected columns + COUNT(*) on restricted tables and SELECT * on unrestricted tables', () => {
      expect(() =>
        validator.validateSelect(
          'SELECT tutorialSlug, verdict, COUNT(*) AS cnt, SUM(promptTokens) AS tok FROM CodeCheckSubmissions GROUP BY tutorialSlug, verdict',
          TABLES,
          OPTS,
        ),
      ).not.toThrow();

      expect(() =>
        validator.validateSelect('SELECT * FROM Tutorials', TABLES, OPTS),
      ).not.toThrow();

      expect(() =>
        validator.validateSelect(
          'SELECT t.* FROM CodeCheckSubmissions c JOIN Tutorials t ON c.tutorialSlug = t.slug',
          TABLES,
          OPTS,
        ),
      ).not.toThrow();

      expect(() =>
        validator.validateSelect(
          'SELECT createdBy FROM Tutorials WHERE EXISTS (SELECT 1 FROM CodeCheckSubmissions c WHERE c.tutorialSlug = Tutorials.slug)',
          TABLES,
          OPTS,
        ),
      ).not.toThrow();
    });

    it('rejects double-quoted excluded columns, correlated CTE/subquery shadowing bypasses, backslash escapes, and native parse failures (#MED-07 / #C-02)', () => {
      // Double-quoted excluded column (MySQL double_quote_string -> Postgresql/HANA identifier)
      expect(() =>
        validator.validateSelect('SELECT "submittedCode" FROM CodeCheckSubmissions', TABLES, OPTS),
      ).toThrow(/not exposed/i);

      // Double-quoted reserved HANA session register
      expect(() =>
        validator.validateSelect('SELECT "SYSTEM_USER" FROM Tutorials', TABLES, OPTS),
      ).toThrow(/reserved session-context/i);

      // C-02: correlated outer excluded column inside a derived subquery or CTE that does NOT output that column
      expect(() =>
        validator.validateSelect(
          'SELECT c.ID, (SELECT submittedCode FROM (SELECT ID FROM Tutorials) s LIMIT 1) AS x FROM CodeCheckSubmissions c',
          TABLES,
          OPTS,
        ),
      ).toThrow(/not exposed/i);

      expect(() =>
        validator.validateSelect(
          'WITH w AS (SELECT ID FROM Tutorials) SELECT c.ID, (SELECT submittedCode FROM w LIMIT 1) AS x FROM CodeCheckSubmissions c',
          TABLES,
          OPTS,
        ),
      ).toThrow(/not exposed/i);

      // Legitimate shadowing when the CTE explicitly outputs an alias with that name MUST still pass
      expect(() =>
        validator.validateSelect(
          'WITH w AS (SELECT slug AS submittedCode FROM Tutorials) SELECT c.ID, (SELECT submittedCode FROM w LIMIT 1) AS x FROM CodeCheckSubmissions c',
          TABLES,
          OPTS,
        ),
      ).not.toThrow();

      // Backslash quote escape rejected
      expect(() =>
        validator.validateSelect("SELECT ID FROM Tutorials WHERE slug = 'abc\\'def'", TABLES, OPTS),
      ).toThrow(/backslash escapes/i);

      // Fail-closed when native sqlparser rejects with a syntax error
      validator._setNativeSqlValidatorLoaderForTest(() => ({
        validateSelectSql: () => ({ valid: false, reason: 'sqlparser syntax error near unexpected token' }),
      }));
      try {
        expect(() => validator.validateSelect('SELECT ID FROM Tutorials', TABLES, OPTS)).toThrow(/SQL parse error/i);
      } finally {
        validator._setNativeSqlValidatorLoaderForTest(null);
      }
    });
  });
});
