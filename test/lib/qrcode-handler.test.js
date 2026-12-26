import { describe, it, expect } from 'vitest';
import cds from '@sap/cds';
import { qrcodeHandler } from '../../srv/lib/qrcode-handler.js';

describe('qrcode-handler', () => {

  function mockReq(query, user = { id: 'u1' }) {
    return { query, user };
  }

  function mockRes() {
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      status(code) { res.statusCode = code; return res; },
      setHeader(key, val) { res.headers[key] = val; },
      send(data) { res.body = data; },
      json(data) { res.body = data; }
    };
    return res;
  }

  it('returns 401 when unauthenticated (#3611)', async () => {
    const res = mockRes();
    await qrcodeHandler(mockReq({ imsId: '123', type: 'TUTORIAL', eventId: '38' }, null), res);
    expect(res.statusCode).toBe(401);
    expect(res.body.error).toMatch(/authentication required/i);
  });

  it('returns 401 when caller is anonymous (#3611)', async () => {
    const res = mockRes();
    await qrcodeHandler(mockReq({ imsId: '123', type: 'TUTORIAL', eventId: '38' }, { id: 'anonymous', _is_anonymous: true }), res);
    expect(res.statusCode).toBe(401);
  });

  it('returns 400 when required params are missing', async () => {
    const res = mockRes();
    await qrcodeHandler(mockReq({}), res);
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('Missing required parameters');
  });

  it('returns 400 when imsId is missing', async () => {
    const res = mockRes();
    await qrcodeHandler(mockReq({ type: 'TUTORIAL', eventId: '38' }), res);
    expect(res.statusCode).toBe(400);
  });

  it('generates a PNG image with private, no-store Cache-Control (#3611)', async () => {
    const res = mockRes();
    await qrcodeHandler(mockReq({ imsId: '123', type: 'TUTORIAL', eventId: '38', recordId: '456' }), res);
    expect(res.statusCode).toBe(200);
    expect(res.headers['Content-Type']).toBe('image/png');
    expect(res.headers['Cache-Control']).toBe('private, no-store');
    expect(Buffer.isBuffer(res.body)).toBe(true);
    expect(res.body.slice(0, 4).toString('hex')).toBe('89504e47');
  });

  it('resolves user from cds.context.user when req.user is unset (#3611)', async () => {
    const res = mockRes();
    await cds.EventContext.prototype; // ensure cds loaded
    const prevCtx = cds.context;
    try {
      cds.context = { user: { id: 'jwt-user-1' } };
      await qrcodeHandler({ query: { imsId: '1', type: 'CHECKPOINT', eventId: '5' } }, res);
      expect(res.statusCode).toBe(200);
      expect(res.headers['Cache-Control']).toBe('private, no-store');
      expect(Buffer.isBuffer(res.body)).toBe(true);
    } finally {
      cds.context = prevCtx;
    }
  });

  it('generates QR without recordId (defaults to 0)', async () => {
    const res = mockRes();
    await qrcodeHandler(mockReq({ imsId: '1', type: 'CHECKPOINT', eventId: '5' }), res);
    expect(res.statusCode).toBe(200);
    expect(Buffer.isBuffer(res.body)).toBe(true);
  });
});
