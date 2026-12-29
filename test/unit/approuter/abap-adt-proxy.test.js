// test/unit/approuter/abap-adt-proxy.test.js
//
// Guards the transparent SAP ADT proxy middleware in approuter/lib/abap-adt-proxy.js (#3644).

import { describe, it, expect, vi } from 'vitest';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  createAbapAdtProxyHandler,
  createAbapAdtReentranceHandler,
  isAbapAdtPath,
  isAbapAdtReentrancePath,
  isAbapAdtVirtualHostPath,
  buildVirtualHostPayload,
  resolveAbapMcpBaseUrl,
  resolveCapSrvBaseUrl,
} = require('../../../approuter/lib/abap-adt-proxy.js');

function makeReq(method, url, headers = {}, body = '', session = undefined) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = headers;
  if (session !== undefined) req.session = session;
  req.resume = vi.fn();
  queueMicrotask(() => {
    if (body) req.emit('data', Buffer.from(body, 'utf8'));
    req.emit('end');
  });
  return req;
}

function makeRes() {
  const state = { status: null, headers: {}, body: Buffer.alloc(0), headersSent: false };
  return {
    state,
    get headersSent() { return state.headersSent; },
    writeHead(status, headers) {
      state.status = status;
      state.headers = headers;
      state.headersSent = true;
    },
    end(buf) {
      if (buf) state.body = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf));
    },
  };
}

describe('approuter/lib/abap-adt-proxy.js (#3644)', () => {
  it('matches only /sap/bc/adt/* and /sap/public/bc/icf/logoff paths', () => {
    expect(isAbapAdtPath('/sap/bc/adt/discovery')).toBe(true);
    expect(isAbapAdtPath('/sap/bc/adt/core/http/sessions?_=123')).toBe(true);
    expect(isAbapAdtPath('/sap/public/bc/icf/logoff?_=1')).toBe(true);
    expect(isAbapAdtPath('/sap/public/bc/icf/virtualhost')).toBe(true);
    expect(isAbapAdtVirtualHostPath('/sap/public/bc/icf/virtualhost?_=1')).toBe(true);
    expect(isAbapAdtVirtualHostPath('/sap/public/bc/icf/logoff')).toBe(false);
    expect(isAbapAdtPath('/tutorials/abap-cloud/')).toBe(false);
    expect(isAbapAdtPath('/mcp/abap')).toBe(false);
    expect(isAbapAdtPath('/sap/bc/other')).toBe(false);
  });

  it('resolves srv-mcp-abap-api URL from VCAP destinations env var', () => {
    const url = resolveAbapMcpBaseUrl({
      destinations: JSON.stringify([
        { name: 'srv-api', url: 'https://srv.example/' },
        { name: 'srv-mcp-abap-api', url: 'https://abap.example/' },
      ]),
    });
    expect(url).toBe('https://abap.example');
  });

  it('calls next() for non-ADT requests without invoking fetch', async () => {
    const fetchMock = vi.fn();
    const handler = createAbapAdtProxyHandler({
      fetch: fetchMock,
      getBaseUrl: () => 'https://abap.example',
    });
    const next = vi.fn();
    await handler(makeReq('GET', '/tutorials/index.html'), makeRes(), next);
    expect(next).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('preserves multi-value Set-Cookie, x-csrf-token, and 302 Location without following redirects', async () => {
    const hdrs = new Headers({
      'content-type': 'application/vnd.sap.adt.core.http.session.v3+xml; charset=utf-8',
      'x-csrf-token': 'ADT_CSRF_123',
    });
    hdrs.append('set-cookie', 'SAP_SESSIONID_PLG_100=PLG_ABC; Path=/; HttpOnly; SameSite=Lax');
    hdrs.append('set-cookie', 'sap-usercontext=sap-client=100; Path=/');

    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      headers: hdrs,
      arrayBuffer: async () => Buffer.from('<http:session/>'),
    });

    const handler = createAbapAdtProxyHandler({
      fetch: fetchMock,
      getBaseUrl: () => 'https://abap.example',
    });
    const res = makeRes();
    await handler(
      makeReq('GET', '/sap/bc/adt/core/http/sessions?_=1', {
        mysapsso2: 'PLG_RT_1',
        host: 'developers.sap.com',
      }),
      res,
      vi.fn(),
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    const [targetUrl, init] = fetchMock.mock.calls[0];
    expect(targetUrl).toBe('https://abap.example/sap/bc/adt/core/http/sessions?_=1');
    expect(init.redirect).toBe('manual');
    expect(init.headers.mysapsso2).toBe('PLG_RT_1');
    expect(init.headers.host).toBeUndefined();

    expect(res.state.status).toBe(200);
    expect(res.state.headers['x-csrf-token']).toBe('ADT_CSRF_123');
    expect(res.state.headers['set-cookie']).toEqual([
      'SAP_SESSIONID_PLG_100=PLG_ABC; Path=/; HttpOnly; SameSite=Lax',
      'sap-usercontext=sap-client=100; Path=/',
    ]);
    expect(res.state.body.toString('utf8')).toBe('<http:session/>');
  });

  it('forwards PUT source bodies with Cookie & x-csrf-token and enforces body limit', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      headers: new Headers({ etag: '"2"', 'x-csrf-token': 'TOK' }),
      arrayBuffer: async () => Buffer.alloc(0),
    });

    const handler = createAbapAdtProxyHandler({
      fetch: fetchMock,
      getBaseUrl: () => 'https://abap.example',
      maxBodyBytes: 64,
    });

    const resOk = makeRes();
    await handler(
      makeReq(
        'PUT',
        '/sap/bc/adt/oo/classes/zcl_demo_hello/source/main?lockHandle=L1',
        { cookie: 'SAP_SESSIONID_PLG_100=PLG_ABC', 'x-csrf-token': 'TOK' },
        'CLASS zcl_demo_hello DEFINITION.',
      ),
      resOk,
      vi.fn(),
    );
    expect(resOk.state.status).toBe(200);
    expect(resOk.state.headers.etag).toBe('"2"');
    expect(fetchMock.mock.calls[0][1].body.toString('utf8')).toBe('CLASS zcl_demo_hello DEFINITION.');

    const resTooBig = makeRes();
    await handler(
      makeReq('PUT', '/sap/bc/adt/oo/classes/zcl_demo_hello/source/main', {}, 'x'.repeat(100)),
      resTooBig,
      vi.fn(),
    );
    expect(resTooBig.state.status).toBe(413);
  });

  it('returns 502 when upstream fetch rejects', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const handler = createAbapAdtProxyHandler({
        fetch: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
        getBaseUrl: () => 'https://abap.example',
      });
      const res = makeRes();
      await handler(makeReq('GET', '/sap/bc/adt/discovery'), res, vi.fn());
      expect(res.state.status).toBe(502);
    } finally {
      errSpy.mockRestore();
    }
  });
});

describe('approuter/lib/abap-adt-proxy.js signed identity forwarding (#3664)', () => {
  it('matches only /sap/bc/adt/core/http/reentranceticket in isAbapAdtReentrancePath', () => {
    expect(isAbapAdtReentrancePath('/sap/bc/adt/core/http/reentranceticket')).toBe(true);
    expect(isAbapAdtReentrancePath('/sap/bc/adt/core/http/reentranceticket?format=json')).toBe(true);
    expect(isAbapAdtPath('/sap/bc/adt/core/http/reentranceticket')).toBe(true);
    expect(isAbapAdtReentrancePath('/sap/bc/adt/core/http/sessions')).toBe(false);
    expect(isAbapAdtReentrancePath('/sap/bc/adt/core/http/reentranceticket/extra')).toBe(false);
    expect(isAbapAdtReentrancePath('/tutorials/abap-cloud/')).toBe(false);
  });

  it('resolves srv-api URL from VCAP destinations or CAP_BASE_URL fallback', () => {
    expect(
      resolveCapSrvBaseUrl({
        destinations: JSON.stringify([
          { name: 'srv-api', url: 'https://srv.example///' },
          { name: 'srv-mcp-abap-api', url: 'https://abap.example/' },
        ]),
      }),
    ).toBe('https://srv.example');
    expect(resolveCapSrvBaseUrl({ CAP_BASE_URL: 'https://cap-fallback.example/' })).toBe(
      'https://cap-fallback.example',
    );
    expect(resolveCapSrvBaseUrl({})).toBeNull();
  });

  it('excludeReentrance: true delegates /sap/bc/adt/core/http/reentranceticket to next()', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      headers: new Headers(),
      arrayBuffer: async () => Buffer.alloc(0),
    });
    const handler = createAbapAdtProxyHandler({
      fetch: fetchMock,
      getBaseUrl: () => 'https://abap.example',
      excludeReentrance: true,
    });

    const nextReentrance = vi.fn();
    await handler(
      makeReq('GET', '/sap/bc/adt/core/http/reentranceticket?sap-client=100'),
      makeRes(),
      nextReentrance,
    );
    expect(nextReentrance).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();

    const nextOther = vi.fn();
    const resOther = makeRes();
    await handler(makeReq('GET', '/sap/bc/adt/discovery'), resOther, nextOther);
    expect(nextOther).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(resOther.state.status).toBe(200);
  });

  it('strips untrusted client-supplied x-abap-user-* and x-abap-auth-* headers on proxy handler', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      headers: new Headers(),
      arrayBuffer: async () => Buffer.alloc(0),
    });
    const handler = createAbapAdtProxyHandler({
      fetch: fetchMock,
      getBaseUrl: () => 'https://abap.example',
    });

    await handler(
      makeReq('GET', '/sap/bc/adt/discovery', {
        'x-abap-user-id': 'spoofed-user',
        'x-abap-user-ts': '9999999999',
        'x-abap-user-sig': 'deadbeef',
        'x-abap-auth-ts': '9999999999',
        'x-abap-auth-sig': 'cafebabe',
        'X-Abap-User-Extra': 'evil',
        'x-csrf-token': 'fetch',
      }),
      makeRes(),
      vi.fn(),
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    const forwardedHeaders = fetchMock.mock.calls[0][1].headers;
    expect(forwardedHeaders['x-abap-user-id']).toBeUndefined();
    expect(forwardedHeaders['x-abap-user-ts']).toBeUndefined();
    expect(forwardedHeaders['x-abap-user-sig']).toBeUndefined();
    expect(forwardedHeaders['x-abap-auth-ts']).toBeUndefined();
    expect(forwardedHeaders['x-abap-auth-sig']).toBeUndefined();
    expect(forwardedHeaders['x-abap-user-extra']).toBeUndefined();
    expect(forwardedHeaders['x-csrf-token']).toBe('fetch');
  });

  it('strips untrusted client-supplied x-abap-user-* and x-abap-auth-* headers on reentrance handler', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 302,
      headers: new Headers({ location: 'http://127.0.0.1:4567/cb?ticket=1' }),
      arrayBuffer: async () => Buffer.alloc(0),
    });
    const handler = createAbapAdtReentranceHandler({
      fetch: fetchMock,
      getBaseUrl: () => 'https://abap.example',
      getCapBaseUrl: () => 'https://srv.example',
      getApiKey: () => 'super-secret-hmac-key',
    });

    const res = makeRes();
    await handler(
      makeReq('GET', '/sap/bc/adt/core/http/reentranceticket', {
        'x-abap-user-id': 'spoofed-user',
        'x-abap-user-ts': '123',
        'x-abap-user-sig': 'bad-sig',
        'x-abap-auth-ts': '123',
        'x-abap-auth-sig': 'bad-auth-sig',
        accept: 'application/json',
      }),
      res,
      vi.fn(),
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    const [targetUrl, init] = fetchMock.mock.calls[0];
    expect(targetUrl).toBe('https://abap.example/sap/bc/adt/core/http/reentranceticket');
    expect(init.headers['x-abap-user-id']).toBeUndefined();
    expect(init.headers['x-abap-user-ts']).toBeUndefined();
    expect(init.headers['x-abap-user-sig']).toBeUndefined();
    expect(init.headers['x-abap-auth-ts']).toBeUndefined();
    expect(init.headers['x-abap-auth-sig']).toBeUndefined();
    expect(init.headers.accept).toBe('application/json');
    expect(res.state.status).toBe(302);
  });

  it('resolves dbUserId from CAP for authenticated user and forwards valid HMAC-SHA256 headers', async () => {
    const apiKey = 'test-abap-workspace-hmac-secret';
    const fixedNowMs = 1_750_000_123_456;
    const expectedTs = String(Math.floor(fixedNowMs / 1000));
    const dbUserId = 'usr-uuid-42';
    const expectedSig = crypto
      .createHmac('sha256', apiKey)
      .update(`${dbUserId}:${expectedTs}`)
      .digest('hex');

    const upstreamHdrs = new Headers({
      location: 'http://127.0.0.1:54321/callback?ticket=PLG_RT_99',
    });
    upstreamHdrs.append('set-cookie', 'SAP_SESSIONID_PLG_100=PLG_PERSIST; Path=/; HttpOnly');
    upstreamHdrs.append('set-cookie', 'sap-usercontext=sap-client=100; Path=/');

    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url === 'https://srv.example/api/getAbapWorkspaceIdentity()') {
        return {
          status: 200,
          json: async () => ({ dbUserId, enabled: true }),
        };
      }
      return {
        status: 302,
        headers: upstreamHdrs,
        arrayBuffer: async () => Buffer.from('redirecting'),
      };
    });

    const handler = createAbapAdtReentranceHandler({
      fetch: fetchMock,
      getBaseUrl: () => 'https://abap.example',
      getCapBaseUrl: () => 'https://srv.example',
      getApiKey: () => apiKey,
      now: () => fixedNowMs,
    });

    const res = makeRes();
    await handler(
      makeReq(
        'GET',
        '/sap/bc/adt/core/http/reentranceticket?format=json',
        {
          'x-abap-user-id': 'spoofed-client-id',
          'x-abap-user-sig': 'spoofed-sig',
        },
        '',
        { user: { token: { accessToken: 'jwt-access-token-abc' } } },
      ),
      res,
      vi.fn(),
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [capUrl, capInit] = fetchMock.mock.calls[0];
    expect(capUrl).toBe('https://srv.example/api/getAbapWorkspaceIdentity()');
    expect(capInit.method).toBe('GET');
    expect(capInit.headers.Authorization).toBe('Bearer jwt-access-token-abc');

    const [abapUrl, abapInit] = fetchMock.mock.calls[1];
    expect(abapUrl).toBe('https://abap.example/sap/bc/adt/core/http/reentranceticket?format=json');
    expect(abapInit.redirect).toBe('manual');
    expect(abapInit.headers['x-abap-user-id']).toBe(dbUserId);
    expect(abapInit.headers['x-abap-user-ts']).toBe(expectedTs);
    expect(abapInit.headers['x-abap-user-sig']).toBe(expectedSig);

    expect(res.state.status).toBe(302);
    expect(res.state.headers.location).toBe('http://127.0.0.1:54321/callback?ticket=PLG_RT_99');
    expect(res.state.headers['set-cookie']).toEqual([
      'SAP_SESSIONID_PLG_100=PLG_PERSIST; Path=/; HttpOnly',
      'sap-usercontext=sap-client=100; Path=/',
    ]);
  });

  it('forwards unauthenticated requests without x-abap-user-* headers (ephemeral fallback)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      headers: new Headers({ 'content-type': 'text/plain' }),
      arrayBuffer: async () => Buffer.from('EPHEMERAL_TICKET'),
    });

    const handler = createAbapAdtReentranceHandler({
      fetch: fetchMock,
      getBaseUrl: () => 'https://abap.example',
      getCapBaseUrl: () => 'https://srv.example',
      getApiKey: () => 'secret-key',
    });

    const res = makeRes();
    await handler(
      makeReq('GET', '/sap/bc/adt/core/http/reentranceticket', {}, '', {}),
      res,
      vi.fn(),
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    const [abapUrl, abapInit] = fetchMock.mock.calls[0];
    expect(abapUrl).toBe('https://abap.example/sap/bc/adt/core/http/reentranceticket');
    expect(abapInit.headers['x-abap-user-id']).toBeUndefined();
    expect(abapInit.headers['x-abap-user-ts']).toBeUndefined();
    expect(abapInit.headers['x-abap-user-sig']).toBeUndefined();
    expect(res.state.status).toBe(200);
    expect(res.state.body.toString('utf8')).toBe('EPHEMERAL_TICKET');
  });

  it('fails open to unsigned ephemeral logon on CAP 500 or network error', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const fetch500 = vi.fn().mockImplementation(async (url) => {
        if (url.includes('/api/getAbapWorkspaceIdentity()')) {
          return { status: 500, json: async () => ({ error: 'Internal Server Error' }) };
        }
        return {
          status: 200,
          headers: new Headers(),
          arrayBuffer: async () => Buffer.from('EPHEMERAL_AFTER_500'),
        };
      });

      const handler500 = createAbapAdtReentranceHandler({
        fetch: fetch500,
        getBaseUrl: () => 'https://abap.example',
        getCapBaseUrl: () => 'https://srv.example',
        getApiKey: () => 'secret-key',
      });

      const res500 = makeRes();
      await handler500(
        makeReq(
          'GET',
          '/sap/bc/adt/core/http/reentranceticket',
          { 'x-abap-user-id': 'spoofed' },
          '',
          { user: { token: { accessToken: 'jwt-1' } } },
        ),
        res500,
        vi.fn(),
      );

      expect(fetch500).toHaveBeenCalledTimes(2);
      const abapHeaders500 = fetch500.mock.calls[1][1].headers;
      expect(abapHeaders500['x-abap-user-id']).toBeUndefined();
      expect(abapHeaders500['x-abap-user-ts']).toBeUndefined();
      expect(abapHeaders500['x-abap-user-sig']).toBeUndefined();
      expect(res500.state.status).toBe(200);
      expect(res500.state.body.toString('utf8')).toBe('EPHEMERAL_AFTER_500');

      const fetchReject = vi.fn().mockImplementation(async (url) => {
        if (url.includes('/api/getAbapWorkspaceIdentity()')) {
          throw new Error('CAP timeout');
        }
        return {
          status: 200,
          headers: new Headers(),
          arrayBuffer: async () => Buffer.from('EPHEMERAL_AFTER_ERR'),
        };
      });

      const handlerErr = createAbapAdtReentranceHandler({
        fetch: fetchReject,
        getBaseUrl: () => 'https://abap.example',
        getCapBaseUrl: () => 'https://srv.example',
        getApiKey: () => 'secret-key',
      });

      const resErr = makeRes();
      await handlerErr(
        makeReq(
          'GET',
          '/sap/bc/adt/core/http/reentranceticket',
          {},
          '',
          { user: { token: { accessToken: 'jwt-2' } } },
        ),
        resErr,
        vi.fn(),
      );

      expect(fetchReject).toHaveBeenCalledTimes(2);
      expect(fetchReject.mock.calls[1][1].headers['x-abap-user-id']).toBeUndefined();
      expect(resErr.state.status).toBe(200);
      expect(resErr.state.body.toString('utf8')).toBe('EPHEMERAL_AFTER_ERR');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('calls next() for non-reentrance paths in reentrance handler and skips CAP when API key is unset or disabled', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      headers: new Headers(),
      arrayBuffer: async () => Buffer.from('OK'),
    });

    const handlerNoKey = createAbapAdtReentranceHandler({
      fetch: fetchMock,
      getBaseUrl: () => 'https://abap.example',
      getCapBaseUrl: () => 'https://srv.example',
      getApiKey: () => '',
    });

    const nextNonReentrance = vi.fn();
    await handlerNoKey(makeReq('GET', '/sap/bc/adt/discovery'), makeRes(), nextNonReentrance);
    expect(nextNonReentrance).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();

    const resNoKey = makeRes();
    await handlerNoKey(
      makeReq(
        'GET',
        '/sap/bc/adt/core/http/reentranceticket',
        {},
        '',
        { user: { token: { accessToken: 'jwt-3' } } },
      ),
      resNoKey,
      vi.fn(),
    );
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toBe('https://abap.example/sap/bc/adt/core/http/reentranceticket');
    expect(fetchMock.mock.calls[0][1].headers['x-abap-user-id']).toBeUndefined();

    const fetchDisabled = vi.fn().mockImplementation(async (url) => {
      if (url.includes('/api/getAbapWorkspaceIdentity()')) {
        return { status: 200, json: async () => ({ dbUserId: 'usr-disabled', enabled: false }) };
      }
      return { status: 200, headers: new Headers(), arrayBuffer: async () => Buffer.from('OK') };
    });
    const handlerDisabled = createAbapAdtReentranceHandler({
      fetch: fetchDisabled,
      getBaseUrl: () => 'https://abap.example',
      getCapBaseUrl: () => 'https://srv.example',
      getApiKey: () => 'secret-key',
    });
    await handlerDisabled(
      makeReq(
        'GET',
        '/sap/bc/adt/core/http/reentranceticket',
        {},
        '',
        { user: { token: { accessToken: 'jwt-4' } } },
      ),
      makeRes(),
      vi.fn(),
    );
    expect(fetchDisabled).toHaveBeenCalledTimes(2);
    expect(fetchDisabled.mock.calls[1][1].headers['x-abap-user-id']).toBeUndefined();
  });

  it('serves GET /sap/public/bc/icf/virtualhost with split UI (portal) and API (direct MCP) URLs (#3663)', async () => {
    const fetchMock = vi.fn();
    const handler = createAbapAdtProxyHandler({
      fetch: fetchMock,
      getBaseUrl: () => 'https://tutorial-system-prod-abap-cloud-mcp.cfapps.eu10-005.hana.ondemand.com/',
    });

    const res = makeRes();
    await handler(
      makeReq('GET', '/sap/public/bc/icf/virtualhost', {
        host: 'developers.sap.com',
      }),
      res,
      vi.fn(),
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.state.status).toBe(200);
    expect(res.state.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(res.state.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(res.state.body.toString('utf8'))).toEqual({
      relatedUrls: {
        ui: 'https://developers.sap.com',
        api: 'https://tutorial-system-prod-abap-cloud-mcp.cfapps.eu10-005.hana.ondemand.com',
      },
    });
  });

  it('virtualhost falls back to {} for non-https upstreams or invalid Host headers (#3663)', () => {
    expect(
      buildVirtualHostPayload({ headers: { host: 'developers.sap.com' } }, 'http://127.0.0.1:2236'),
    ).toEqual({});
    expect(
      buildVirtualHostPayload(
        { headers: { host: 'evil.example/path' } },
        'https://abap.example',
      ),
    ).toEqual({});
    expect(
      buildVirtualHostPayload(
        { headers: { 'x-forwarded-host': 'developers.sap.com, edge.internal' } },
        'https://abap.example/',
      ),
    ).toEqual({
      relatedUrls: {
        ui: 'https://developers.sap.com',
        api: 'https://abap.example',
      },
    });
  });

  it('resolves ABAP_WORKSPACE_API_KEY via approuter credstore-secret by default (#3664)', async () => {
    const credstore = require('../../../approuter/lib/credstore-secret.js');
    const prevEnv = process.env.ABAP_WORKSPACE_API_KEY;
    delete process.env.ABAP_WORKSPACE_API_KEY;
    credstore._resetForTests();
    credstore._primeForTests('ABAP_WORKSPACE_API_KEY', 'cred-aaa');

    try {
      const fetchMock = vi.fn().mockImplementation(async (url) => {
        if (url.includes('/api/getAbapWorkspaceIdentity()')) {
          return { status: 200, json: async () => ({ dbUserId: 'usr-cred-1', enabled: true }) };
        }
        return {
          status: 200,
          headers: new Headers(),
          arrayBuffer: async () => Buffer.from('PLG_RT_CRED'),
        };
      });

      const fixedNowMs = 1_750_000_000_000;
      const handler = createAbapAdtReentranceHandler({
        fetch: fetchMock,
        getBaseUrl: () => 'https://abap.example',
        getCapBaseUrl: () => 'https://srv.example',
        now: () => fixedNowMs,
      });

      const res = makeRes();
      await handler(
        makeReq(
          'GET',
          '/sap/bc/adt/core/http/reentranceticket',
          {},
          '',
          { user: { token: { accessToken: 'jwt-cred' } } },
        ),
        res,
        vi.fn(),
      );

      expect(res.state.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const upstreamHeaders = fetchMock.mock.calls[1][1].headers;
      const expectedTs = String(Math.floor(fixedNowMs / 1000));
      const expectedSig = crypto
        .createHmac('sha256', 'cred-aaa')
        .update(`usr-cred-1:${expectedTs}`)
        .digest('hex');
      expect(upstreamHeaders['x-abap-user-id']).toBe('usr-cred-1');
      expect(upstreamHeaders['x-abap-user-ts']).toBe(expectedTs);
      expect(upstreamHeaders['x-abap-user-sig']).toBe(expectedSig);
    } finally {
      credstore._resetForTests();
      if (prevEnv !== undefined) process.env.ABAP_WORKSPACE_API_KEY = prevEnv;
    }
  });
});
