// test/unit/mcp-query-security.test.js
//
// Security regression tests for @cap-js/mcp >= 1.6.0 CQN/CQL query validation.
// Guards against the 2026-12-18 Granite threat-hunting finding where @cap-js/mcp@1.3.0
// omitted `groupBy` (plus infix-filter `where` and `list` items) from validateCqnTargets,
// allowing anonymous boolean-blind extraction of DB schema metadata and private entities
// (TenantSettings, Secrets, Users) via /mcp/search and /mcp/graph.

import { expect, describe, it, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import cds from '@sap/cds';
import { validateCqnTargets } from '@cap-js/mcp/lib/utils/validate-targets.js';

function parseMcpBody(text) {
  if (text.trimStart().startsWith('event:') || text.trimStart().startsWith('data:')) {
    const dataLines = text
      .split('\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => l.slice(6));
    return JSON.parse(dataLines[dataLines.length - 1] ?? '{}');
  }
  return JSON.parse(text);
}

describe('MCP package version floor (>= 1.6.0)', () => {
  for (const pkgPath of ['package.json', 'srv-mcp/package.json']) {
    it(`${pkgPath} pins @cap-js/mcp >= 1.6.0`, () => {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const ver = pkg.dependencies['@cap-js/mcp'];
      expect(ver).toMatch(/^\d+\.\d+\.\d+$/);
      const [major, minor] = ver.split('.').map(Number);
      expect(major > 1 || (major === 1 && minor >= 6)).toBe(true);
    });
  }
});

describe('MCP validateCqnTargets security regressions', () => {
  const definitions = {
    'SearchService.Tags': {
      kind: 'entity',
      name: 'SearchService.Tags',
      elements: {
        ID: { type: 'cds.UUID' },
        name: { type: 'cds.String' },
      },
    },
  };
  const opts = {
    allowedEntities: new Set(['Tags']),
    serviceName: 'SearchService',
    definitions,
  };

  it('rejects disallowed DB function current_schema() in groupBy (Granite PoC)', () => {
    const q = cds.ql.SELECT.from('Tags')
      .columns({ func: 'count', args: ['*'], as: 'probe' })
      .groupBy("case when length(current_schema()) > 0 then ID else 'cf-boundary-20261218' end")
      .limit(1);
    const res = validateCqnTargets(q, opts);
    expect(res.valid).toBe(false);
    expect(res.reason).toBe('function-not-allowed');
  });

  it('rejects private-entity scalar subquery in groupBy (TenantSettings)', () => {
    const q = cds.ql.SELECT.from('Tags')
      .columns({ func: 'count', args: ['*'], as: 'probe' })
      .groupBy('(select count(*) from com.sap.developers.ims.TenantSettings)')
      .limit(1);
    const res = validateCqnTargets(q, opts);
    expect(res.valid).toBe(false);
    expect(res.reason).toBe('unsupported');
  });

  it('rejects private-entity scalar subquery in groupBy (Secrets / Users)', () => {
    for (const target of ['com.sap.developers.ims.Secrets', 'com.sap.developers.ims.Users']) {
      const q = cds.ql.SELECT.from('Tags')
        .columns({ func: 'count', args: ['*'], as: 'probe' })
        .groupBy(`case when (select count(*) from ${target}) > 0 then ID else 'none' end`)
        .limit(1);
      const res = validateCqnTargets(q, opts);
      expect(res.valid, `expected refusal for ${target}`).toBe(false);
    }
  });

  it('rejects disallowed function inside ref infix filter where clause', () => {
    const q = cds.ql.SELECT.from('Tags')
      .columns({ ref: ['ID'] })
      .where([{ ref: [{ id: 'ID', where: [{ func: 'current_schema', args: [] }, '=', { val: 'x' }] }] }]);
    const res = validateCqnTargets(q, opts);
    expect(res.valid).toBe(false);
  });

  it('rejects DB pseudo-column ref inside list expression', () => {
    const q = cds.ql.SELECT.from('Tags')
      .columns({ ref: ['ID'] })
      .where([{ ref: ['ID'] }, 'in', { list: [{ ref: ['current_schema'] }] }]);
    const res = validateCqnTargets(q, opts);
    expect(res.valid).toBe(false);
    expect(res.reason).toBe('pseudo-column-not-allowed');
  });

  it('rejects joins and unions in CQL', () => {
    const unionCqn = cds.parse.cql('SELECT ID FROM Tags UNION SELECT ID FROM com.sap.developers.ims.Secrets');
    expect(validateCqnTargets(unionCqn, opts).valid).toBe(false);

    const joinCqn = cds.parse.cql('SELECT a.ID FROM Tags as a JOIN com.sap.developers.ims.Secrets as b ON a.ID = b.ID');
    expect(validateCqnTargets(joinCqn, opts).valid).toBe(false);
  });

  it('rejects non-allowlisted $user pseudo variables ($user.tenant, $user.roles)', () => {
    for (const field of ['tenant', 'roles', 'attr']) {
      const q = cds.ql.SELECT.from('Tags')
        .columns({ ref: ['ID'] })
        .where([{ ref: ['name'] }, '=', { ref: ['$user', field] }]);
      expect(validateCqnTargets(q, opts).valid, `expected refusal for $user.${field}`).toBe(false);
    }
  });

  it('still allows legitimate single-entity SELECT with groupBy on a valid column', () => {
    const q = cds.ql.SELECT.from('Tags')
      .columns({ ref: ['name'] }, { func: 'count', args: ['*'], as: 'cnt' })
      .groupBy('name')
      .limit(10);
    expect(validateCqnTargets(q, opts)).toEqual({ valid: true });
  });
});

describe('MCP HTTP query tool end-to-end security enforcement', () => {
  let httpServer;
  let port;
  let savedFormat;

  beforeAll(async () => {
    savedFormat = cds.env.mcp?.format;
    process.env.KNOWLEDGE_GRAPH_ENABLED = 'true';
    await cds.deploy([
      path.join(process.cwd(), 'db'),
      path.join(process.cwd(), 'srv'),
    ]).to('sqlite::memory:');

    const searchSrv = await cds.serve('SearchService').from('./srv');
    const kgSrv = await cds.serve('KnowledgeGraphService').from('./srv');

    // Seed private rows to confirm they cannot be probed via groupBy subqueries.
    await cds.db.run(
      cds.ql.INSERT.into('com.sap.developers.ims.TenantSettings').entries({
        ID: '00000000-0000-0000-0000-000000000001',
        rebuildTargetEnv: 'dev',
        allowedCorsOrigins: 'https://example.invalid',
      }),
    );
    await cds.db.run(
      cds.ql.INSERT.into('com.sap.developers.ims.Tags').entries({
        ID: '00000000-0000-0000-0000-000000000010',
        name: 'cap-test-tag',
      }),
    );

    const McpAdapter = (await import('@cap-js/mcp/lib/index.js')).default;
    const { default: makeComposeRouter } = await import('../../srv/lib/mcp-compose-router.js');
    const { default: express } = await import('express');

    const app = express();
    app.use(express.json());
    app.use('/mcp/search', McpAdapter(searchSrv));
    app.use('/mcp/graph', makeComposeRouter(kgSrv));

    httpServer = http.createServer(app);
    await new Promise((r) => httpServer.listen(0, r));
    port = httpServer.address().port;
  }, 120_000);

  afterAll(async () => {
    if (cds.env.mcp) {
      if (savedFormat === undefined) delete cds.env.mcp.format;
      else cds.env.mcp.format = savedFormat;
    }
    await new Promise((r) => httpServer?.close(r));
    await cds.disconnect();
    for (const svcName of ['SearchService', 'KnowledgeGraphService', 'db']) {
      delete cds.services[svcName];
    }
    delete cds.db;
    delete cds.model;
  }, 120_000);

  async function mcpCall(endpoint, body) {
    const res = await fetch(`http://localhost:${port}${endpoint}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: parseMcpBody(text) };
  }

  it('CQL mode (/mcp/search): blocks current_schema() in GROUP BY', async () => {
    cds.env.mcp.format = 'cql';
    const { body } = await mcpCall('/mcp/search', {
      jsonrpc: '2.0',
      id: 'cql-schema-probe',
      method: 'tools/call',
      params: {
        name: 'query',
        arguments: {
          cql: "SELECT count(*) AS probe FROM Tags GROUP BY case when length(current_schema()) > 0 then ID else 'cf-boundary' end LIMIT 1",
        },
      },
    });
    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toMatch(/not allowed/i);
  });

  it('CQL mode (/mcp/search): blocks TenantSettings scalar subquery in GROUP BY', async () => {
    cds.env.mcp.format = 'cql';
    const { body } = await mcpCall('/mcp/search', {
      jsonrpc: '2.0',
      id: 'cql-subquery-probe',
      method: 'tools/call',
      params: {
        name: 'query',
        arguments: {
          cql: 'SELECT count(*) AS probe FROM Tags GROUP BY (SELECT count(*) FROM com.sap.developers.ims.TenantSettings) LIMIT 1',
        },
      },
    });
    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toMatch(/Subqueries are not supported/i);
  });

  it('CQL mode (/mcp/graph compose router): blocks Secrets subquery in GROUP BY', async () => {
    cds.env.mcp.format = 'cql';
    const { body } = await mcpCall('/mcp/graph', {
      jsonrpc: '2.0',
      id: 'kg-subquery-probe',
      method: 'tools/call',
      params: {
        name: 'query',
        arguments: {
          cql: 'SELECT count(*) AS probe FROM PublishedConcepts GROUP BY (SELECT count(*) FROM com.sap.developers.ims.Secrets) LIMIT 1',
        },
      },
    });
    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toMatch(/Subqueries are not supported/i);
  });

  it('CQL mode (/mcp/search): still executes legitimate query on Tags', async () => {
    cds.env.mcp.format = 'cql';
    const { body } = await mcpCall('/mcp/search', {
      jsonrpc: '2.0',
      id: 'cql-legit',
      method: 'tools/call',
      params: {
        name: 'query',
        arguments: {
          cql: 'SELECT name FROM Tags LIMIT 5',
        },
      },
    });
    expect(body.result?.isError).toBeFalsy();
    expect(body.result?.content?.[0]?.text).toContain('cap-test-tag');
  });

  it('CQN mode (/mcp/search): blocks exact Granite reproduction payload', async () => {
    cds.env.mcp.format = 'cqn';
    const { body } = await mcpCall('/mcp/search', {
      jsonrpc: '2.0',
      id: 'cf-boundary',
      method: 'tools/call',
      params: {
        name: 'query',
        arguments: {
          entity: 'Tags',
          select: [{ func: 'count', args: ['*'], as: 'probe' }],
          groupBy: ["case when length(current_schema()) > 0 then ID else 'cf-boundary-20261218' end"],
          limit: 1,
        },
      },
    });
    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toMatch(/not allowed/i);
  });

  it('CQN mode (/mcp/search): blocks TenantSettings subquery in groupBy', async () => {
    cds.env.mcp.format = 'cqn';
    const { body } = await mcpCall('/mcp/search', {
      jsonrpc: '2.0',
      id: 'cqn-subquery-probe',
      method: 'tools/call',
      params: {
        name: 'query',
        arguments: {
          entity: 'Tags',
          select: [{ func: 'count', args: ['*'], as: 'probe' }],
          groupBy: ['(select count(*) from com.sap.developers.ims.TenantSettings)'],
          limit: 1,
        },
      },
    });
    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toMatch(/Subqueries are not supported/i);
  });
});
