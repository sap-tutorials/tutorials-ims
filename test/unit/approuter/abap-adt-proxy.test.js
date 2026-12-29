// test/unit/approuter/abap-adt-proxy.test.js
//
// Guards the transparent SAP ADT proxy middleware in approuter/lib/abap-adt-proxy.js (#3644).

import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  createAbapAdtProxyHandler,
  isAbapAdtPath,
  resolveAbapMcpBaseUrl,
} = require('../../../approuter/lib/abap-adt-proxy.js');

function makeReq(method, url, headers = {}, body = '') {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = headers;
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
