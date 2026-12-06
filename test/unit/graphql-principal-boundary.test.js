import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

const require = createRequire(import.meta.url);
const cds = require('@sap/cds');
const express = require('express');
const { graphql, printSchema } = require('graphql');
const { generateSchema4 } = require('@cap-js/graphql/lib/schema');
const GraphQLAdapter = require('@cap-js/graphql/lib/GraphQLAdapter');
const { publicGraphQLServices } = require('../../srv/lib/graphql-public-services.cjs');

const privateQuery = '{ DeveloperService { Tutorials { nodes { ID author { verifiedPrincipals { nodes { origin roleGrants { nodes { role reason approvedBy } } } } } } } } }';
const ordinaryQuery = '{ DeveloperService { Tutorials { nodes { ID author { displayName } } } } }';
let model, service, server, baseUrl, reads = 0, lastQuery;
let blockInternalGraphQLAdapter, addedListeners = [];
const previousContext = cds.context;

beforeAll(async () => {
  model = cds.linked(await cds.load('srv/'));
  service = new cds.ApplicationService('DeveloperService', model);
  service.on('READ', 'Tutorials', req => {
    reads++;
    lastQuery = req.query;
    return [{ ID: randomUUID(), author: { ID: randomUUID(), displayName: 'Fixture author',
      verifiedPrincipals: [{ ID: randomUUID(), origin: 'sap.default',
        roleGrants: [{ ID: randomUUID(), role: 'Admin', reason: 'fixture-private-approval', approvedBy: randomUUID() }] }] } }];
  });
  // The real authorization handlers still run; only the database result is a fixture.
  await service.init();
  const before = new Map(['bootstrap', 'served'].map(event => [event, cds.listeners(event)]));
  ({ blockInternalGraphQLAdapter } = await import('../../srv/graphql-config.js'));
  for (const [event, existing] of before) {
    for (const listener of cds.listeners(event)) if (!existing.includes(listener)) addedListeners.push([event, listener]);
  }
  const app = express();
  app.use((req, _res, next) => {
    const user = new cds.User({ id: 'fixture-reader', roles: req.headers['x-fixture-role'] === 'api' ? { 'Tutorial.API': true } : {} });
    req.user = user;
    cds.context = { user };
    next();
  });
  blockInternalGraphQLAdapter(app);
  app.use('/graphql', GraphQLAdapter({ services: publicGraphQLServices({ DeveloperService: service }), graphiql: false }));
  server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});

afterAll(async () => {
  if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  for (const [event, listener] of addedListeners) cds.off(event, listener);
  cds.context = previousContext;
  await cds.emit('shutdown');
});

async function request(query, role = 'api', path = '/graphql') {
  const response = await fetch(baseUrl + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fixture-role': role }, body: JSON.stringify({ query }) });
  return { status: response.status, body: await response.json() };
}

describe('GraphQL principal registry boundary', () => {
  it('reproduces the unfiltered plugin disclosure for a non-admin API reader', async () => {
    const user = new cds.User({ id: 'fixture-reader', roles: { 'Tutorial.API': true } });
    cds.context = { user };
    const result = await graphql({ schema: generateSchema4({ DeveloperService: service }), source: privateQuery,
      contextValue: { req: { user, headers: {}, method: 'POST' }, res: { statusCode: 200 } } });
    expect(user.is('Admin')).toBe(false);
    expect(JSON.stringify(result)).toContain('fixture-private-approval');
    expect(JSON.stringify(lastQuery)).toContain('verifiedPrincipals');
  });

  it('rejects private navigation before dispatching an authenticated HTTP query', async () => {
    const before = reads;
    const response = await request(privateQuery);
    expect(response.status).toBe(200);
    expect(JSON.stringify(response.body)).not.toContain('fixture-private-approval');
    expect(response.body.errors[0].message).toContain('verifiedPrincipals');
    expect(reads).toBe(before);
  });

  it('rejects the same private navigation for a reader without API authority', async () => {
    const before = reads;
    const response = await request(privateQuery, 'guest');
    expect(response.status).toBe(200);
    expect(reads).toBe(before);
  });

  it('preserves original handlers and ordinary byline reads', async () => {
    const before = reads;
    const response = await request(ordinaryQuery);
    expect(response.status).toBe(200);
    expect(response.body.errors).toBeUndefined();
    expect(response.body.data.DeveloperService.Tutorials.nodes[0].author.displayName).toBe('Fixture author');
    expect(reads).toBe(before + 1);
  });

  it('preserves the underlying Tutorial.API authorization gate', async () => {
    const before = reads;
    const response = await request(ordinaryQuery, 'guest');
    expect(JSON.stringify(response.body)).not.toContain('Fixture author');
    expect(reads).toBe(before);
  });

  it.each(['/graphql/_plugin', '/graphql/_plugin/developer'])('blocks the unsanitized internal adapter at %s', async path => {
    const before = reads;
    const response = await request(privateQuery, 'api', path);
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: 'not_found' });
    expect(reads).toBe(before);
  });

  it('removes private output, filter and ordering types from every supported schema', () => {
    for (const names of [['KnowledgeGraphService', 'SearchService'], ['KnowledgeGraphService', 'SearchService', 'DeveloperService']]) {
      const services = Object.fromEntries(names.map(name => [name, new cds.ApplicationService(name, model)]));
      const schema = printSchema(generateSchema4(publicGraphQLServices(services)));
      for (const name of ['VerifiedPrincipals', 'PrincipalRoleGrants', 'PrincipalErasureDecisions', 'verifiedPrincipals', 'anonymizedAt']) expect(schema).not.toContain(name);
    }
    expect(model.definitions['com.sap.developers.ims.Users'].elements.verifiedPrincipals).toBeDefined();
    expect(model.definitions['AdminService.VerifiedPrincipals']).toBeDefined();
    expect(model.definitions['AdminService.PrincipalRoleGrants']).toBeDefined();
  });

  it.each([undefined, '/unexpected-graphql'])('fails closed for an unexpected internal mount %s', path => {
    const original = cds.env.protocols.graphql;
    try {
      cds.env.protocols.graphql = { ...original, path };
      expect(() => blockInternalGraphQLAdapter(express())).toThrow('Unexpected internal GraphQL mount');
    } finally {
      cds.env.protocols.graphql = original;
    }
  });

  it('removes projected registry aliases and aliased navigation', () => {
    const copy = JSON.parse(JSON.stringify(model));
    const alias = 'DeveloperService.BindingAlias';
    copy.definitions[alias] = { ...copy.definitions['com.sap.developers.ims.VerifiedPrincipals'],
      projection: { from: { ref: ['com.sap.developers.ims.VerifiedPrincipals'] } } };
    copy.definitions['com.sap.developers.ims.Users'].elements.bindingAlias = {
      type: 'cds.Association', cardinality: { max: '*' }, target: alias,
      on: [{ ref: ['bindingAlias', 'user'] }, '=', { ref: ['$self'] }],
    };
    const linked = cds.linked(copy);
    const original = { name: service.name, model: linked,
      entities: { ...Object.fromEntries(Object.entries(service.entities).map(([key, entity]) => [key, linked.definitions[entity.name]])), BindingAlias: linked.definitions[alias] },
      dispatch: (...args) => service.dispatch(...args) };
    const schema = printSchema(generateSchema4(publicGraphQLServices({ DeveloperService: original })));
    expect(schema).not.toContain('BindingAlias');
    expect(schema).not.toContain('bindingAlias');
    expect(original.entities.BindingAlias).toBeDefined();
  });
});
