import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createServer } from 'node:http';
import { buildNgdsPayload, formatNgdsDate } from '../../srv/lib/ngds-client.js';

// The payload MUST reproduce the legacy Java IMS MessageModel wire shape so the
// NGDS receiver can match incoming events against IMS reference data. Field
// names/keys are the Java @SerializedName values; ground truth is
// com.sap.developers.ims NGDSSenderServiceImpl.java + model/ngds/*.java.
describe('ngds-client', () => {
  describe('formatNgdsDate', () => {
    it('formats to the zone-less millisecond legacy pattern', () => {
      expect(formatNgdsDate('2026-04-28T10:30:00Z')).toBe('2026-04-28T10:30:00.000');
    });
    it('returns undefined for falsy/invalid input', () => {
      expect(formatNgdsDate(null)).toBeUndefined();
      expect(formatNgdsDate('not-a-date')).toBeUndefined();
    });
  });

  describe('buildNgdsPayload', () => {
    it('produces the legacy MessageModel shape for a completed tutorial', () => {
      const payload = buildNgdsPayload({
        userId: 'S0012345678',
        adobeId: 'visitor-abc',
        tracking: 'sub-123',
        eventDate: formatNgdsDate('2026-04-28T10:30:00Z'),
        imsId: 42,
        imsName: 'Build a CAP App',
        taskType: 'TUTORIAL',
        completed: true,
        contentLanguage: 'en',
        siteLanguage: 'en',
      });

      // context
      expect(payload.context).toEqual({ adobe_id: 'visitor-abc', user_id: 'S0012345678' });
      // trackingInfo
      expect(payload.trackingInfo.tracking).toBe('sub-123');
      expect(payload.trackingInfo.url).toBe('https://developers.sap.com');
      expect(payload.trackingInfo.eventDate).toBe('2026-04-28T10:30:00.000');
      // imsData — IMSID is a STRING; InquiryType is the title-case display name
      expect(payload.imsData.IMSID).toBe('42');
      expect(payload.imsData.IMSName).toBe('Build a CAP App');
      expect(payload.imsData.InquiryType).toBe('Tutorial');
      expect(payload.imsData.CommunityID).toBeUndefined();
      // interactionData — constants + COMP/START-derived IA_REASON
      expect(payload.interactionData.IA_TYPE).toBe('YY_DEV_WEB_IA');
      expect(payload.interactionData.COMM_MEDIUM).toBe('WEB');
      expect(payload.interactionData.SYSTEM_ID).toBe('Developers');
      expect(payload.interactionData.IA_REASON).toBe('COMP_DEV_TUTORIAL');
      expect(payload.interactionData.SiteLanguage).toBe('en');
      expect(payload.interactionData.ContentLanguage).toBe('en');
      // envelope
      expect(payload.isSmcServiceEnabled).toBe(false);
    });

    it('sets imsData.CommunityID for missions (the mission match key)', () => {
      const payload = buildNgdsPayload({
        userId: 'S001',
        imsId: 777,
        imsName: 'Learn RAP',
        taskType: 'MISSION',
        communityId: 'comm-mission-9',
        completed: true,
      });
      expect(payload.imsData.CommunityID).toBe('comm-mission-9');
      expect(payload.imsData.InquiryType).toBe('Mission');
      expect(payload.interactionData.IA_REASON).toBe('COMP_DEV_MISSION');
    });

    it('uses START in IA_REASON for a not-yet-completed record', () => {
      const payload = buildNgdsPayload({
        userId: 'S001', imsId: 5, taskType: 'GROUP', completed: false,
      });
      expect(payload.interactionData.IA_REASON).toBe('START_DEV_GROUP');
      expect(payload.imsData.InquiryType).toBe('Group');
    });

    it('omits absent optional fields (Gson null-omission parity)', () => {
      const payload = buildNgdsPayload({
        userId: 'S001', imsId: 1, taskType: 'TUTORIAL', completed: true,
      });
      expect(payload.context.adobe_id).toBeUndefined();
      expect(payload.trackingInfo.tracking).toBeUndefined();
      expect(payload.imsData.IMSName).toBeUndefined();
      expect(payload.interactionData.INTEREST_ITEM).toBeUndefined();
    });
  });
});

// ---------------------------------------------------------------------------
// postPayload — OAuth client_credentials (Basic client auth → JWT → Bearer)
// ---------------------------------------------------------------------------

// Fake configuration returned by the public configuration-only SDK list API.
// This mirrors the normalized SDK Destination shape for the
// BasicAuthentication `ngds-destination`: credentials are top-level
// username/password (NOT under a `destinationConfiguration` wrapper — that
// property only exists on the raw destination-service REST response, never on
// the normalized SDK Destination object). Regressing to a
// `destinationConfiguration`-shaped mock is what let the prod bug through.
const FAKE_DEST = {
  name: 'ngds-destination',
  url: 'https://api2.services.sap.com',
  authentication: 'BasicAuthentication',
  username: 'ims-user',
  password: 'ims-secret',
};

// Build a minimal fetch Response stub.
function makeResponse(status, body = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  };
}

const TOKEN_RESPONSE = { access_token: 'jwt-abc', expires_in: 3600 };

const getAllDestinationsSpy = vi.fn();
const getDestinationSpy = vi.fn(() => {
  throw new Error('NGDS must not trigger automatic OAuth token acquisition');
});
vi.mock('@sap-cloud-sdk/connectivity', () => ({
  getAllDestinationsFromDestinationService: (...a) => getAllDestinationsSpy(...a),
  getDestination: (...a) => getDestinationSpy(...a),
}));

describe('postPayload', () => {
  let postPayload;

  beforeEach(async () => {
    // Reset module to clear the in-module token cache between tests.
    vi.resetModules();
    vi.stubGlobal('fetch', vi.fn());
    vi.stubEnv('destinations', '');
    getAllDestinationsSpy.mockReset();
    getAllDestinationsSpy.mockResolvedValue([FAKE_DEST]);
    ({ postPayload } = await import('../../srv/lib/ngds-client.js'));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('Basic-auths username/password to the auth-service, then POSTs with Bearer', async () => {
    fetch
      .mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE))  // token fetch
      .mockResolvedValueOnce(makeResponse(200));                  // payload POST

    await postPayload({ context: {}, imsData: {} });

    // Token fetch: default auth-service URL on the destination host + Basic auth
    // built from username/password (matches the working manual curl).
    const [tokenUrl, tokenOpts] = fetch.mock.calls[0];
    expect(tokenUrl).toBe(
      'https://api2.services.sap.com/auth-service/oauth/token?grant_type=client_credentials'
    );
    expect(tokenOpts.headers.Authorization).toBe(
      `Basic ${Buffer.from('ims-user:ims-secret').toString('base64')}`
    );

    // Payload POST must use Authorization: Bearer on the NGDS path
    const [postUrl, postOpts] = fetch.mock.calls[1];
    expect(postUrl).toBe('https://api2.services.sap.com/ngds/developers/ims');
    expect(postOpts.headers.Authorization).toBe('Bearer jwt-abc');
    expect(postOpts.method).toBe('POST');
    expect(JSON.parse(postOpts.body)).toEqual({ context: {}, imsData: {} });
  });

  it('reads creds from originalProperties when top-level fields are absent', async () => {
    getAllDestinationsSpy.mockResolvedValue([{
      name: 'ngds-destination',
      url: 'https://api2.services.sap.com',
      originalProperties: { User: 'ims-user', Password: 'ims-secret' },
    }]);
    fetch
      .mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE))
      .mockResolvedValueOnce(makeResponse(200));

    await postPayload({});

    const [, tokenOpts] = fetch.mock.calls[0];
    expect(tokenOpts.headers.Authorization).toBe(
      `Basic ${Buffer.from('ims-user:ims-secret').toString('base64')}`
    );
  });

  it('uses OAuth configuration without automatic token acquisition and requests one token', async () => {
    getAllDestinationsSpy.mockResolvedValue([{
      name: 'ngds-destination',
      url: 'https://ngds.example.com',
      authentication: 'OAuth2ClientCredentials',
      clientId: 'oauth-id',
      clientSecret: 'oauth-secret',
      tokenServiceUrl: 'https://token.example.com/oauth/token',
    }]);
    fetch
      .mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE))
      .mockResolvedValueOnce(makeResponse(200));

    await postPayload({});

    expect(getAllDestinationsSpy).toHaveBeenCalledWith({ useCache: true });
    expect(getDestinationSpy).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(2); // one token request + one payload
    const [tokenUrl, tokenOpts] = fetch.mock.calls[0];
    expect(tokenUrl).toBe('https://token.example.com/oauth/token?grant_type=client_credentials');
    expect(tokenOpts.headers.Authorization).toBe(
      `Basic ${Buffer.from('oauth-id:oauth-secret').toString('base64')}`
    );
  });

  it('uses only configuration endpoints with the real SDK before one NGDS token request', async () => {
    const sdk = await vi.importActual('@sap-cloud-sdk/connectivity');
    const requests = [];
    const serviceToken = [
      Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url'),
      Buffer.from(JSON.stringify({
        zid: 'ngds-config-unit-test', iss: 'https://unit-test.example.com',
        ext_attr: { zdn: 'ngds-config-unit-test' },
      })).toString('base64url'),
      'test-signature',
    ].join('.');
    const server = createServer((req, res) => {
      requests.push(`${req.method} ${req.url}`);
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'POST' && req.url === '/oauth/token') {
        res.end(JSON.stringify({ access_token: serviceToken, expires_in: 3600 }));
      } else if (req.url === '/destination-configuration/v1/instanceDestinations') {
        res.end('[]');
      } else if (req.url === '/destination-configuration/v1/subaccountDestinations') {
        res.end(JSON.stringify([{
          Name: 'ngds-destination', Type: 'HTTP', ProxyType: 'Internet',
          Authentication: 'OAuth2ClientCredentials', URL: 'https://ngds.example.com',
          clientId: 'oauth-id', clientSecret: 'oauth-secret',
          tokenServiceURL: 'https://token.example.com/oauth/token',
        }]));
      } else {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: 'Unexpected token-acquiring destination endpoint' }));
      }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const serviceUrl = `http://127.0.0.1:${server.address().port}`;
      vi.stubEnv('VCAP_SERVICES', JSON.stringify({
        destination: [{
          name: 'unit-destination', label: 'destination', tags: ['destination'],
          credentials: {
            clientid: 'destination-id', clientsecret: 'destination-secret',
            url: serviceUrl, uri: serviceUrl,
          },
        }],
      }));
      for (const name of ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']) {
        vi.stubEnv(name, '');
      }
      getAllDestinationsSpy.mockImplementation(sdk.getAllDestinationsFromDestinationService);
      fetch.mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE))
        .mockResolvedValueOnce(makeResponse(200));

      await postPayload({});

      expect(requests).toHaveLength(3);
      expect(requests).toContain('POST /oauth/token'); // BTP service token only
      expect(requests).toContain('GET /destination-configuration/v1/instanceDestinations');
      expect(requests).toContain('GET /destination-configuration/v1/subaccountDestinations');
      expect(getDestinationSpy).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledTimes(2); // one NGDS token + one payload
      expect(fetch.mock.calls[0][0]).toBe(
        'https://token.example.com/oauth/token?grant_type=client_credentials'
      );
      expect(fetch.mock.calls[0][1].headers.Authorization).toBe(
        `Basic ${Buffer.from('oauth-id:oauth-secret').toString('base64')}`
      );
      expect(fetch.mock.calls[1][1].headers.Authorization).toBe('Bearer jwt-abc');
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  });

  it('caches the token — second postPayload call does NOT re-fetch the token', async () => {
    fetch
      .mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE))  // first token fetch
      .mockResolvedValue(makeResponse(200));                      // all subsequent POSTs

    await postPayload({ context: {} });
    await postPayload({ context: {} });

    // fetch called 3 times: 1 token + 2 payload POSTs (no second token fetch)
    expect(fetch).toHaveBeenCalledTimes(3);
    const calls = fetch.mock.calls;
    expect(calls[0][0]).toContain('/auth-service/oauth/token'); // first call = token
    expect(calls[1][0]).toContain('/ngds/');    // second = payload
    expect(calls[2][0]).toContain('/ngds/');    // third = payload (cached token reused)
  });

  it('selects the named destination and keeps instance-before-subaccount precedence', async () => {
    getAllDestinationsSpy.mockResolvedValue([
      { ...FAKE_DEST, name: 'unrelated-destination', password: 'unrelated-secret' },
      { ...FAKE_DEST, password: 'instance-secret' },
      { ...FAKE_DEST, password: 'subaccount-secret' },
    ]);
    fetch.mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE))
      .mockResolvedValueOnce(makeResponse(200));

    await postPayload({});

    expect(fetch.mock.calls[0][1].headers.Authorization).toBe(
      `Basic ${Buffer.from('ims-user:instance-secret').toString('base64')}`
    );
  });

  it.each([
    {
      name: 'ngds-destination', url: 'https://override.example.com',
      clientId: 'override-id', clientSecret: 'override-secret',
      tokenServiceUrl: 'https://override.example.com/oauth/token',
    },
    {
      Name: 'ngds-destination', URL: 'https://override.example.com',
      clientId: 'override-id', clientSecret: 'override-secret',
      tokenServiceURL: 'https://override.example.com/oauth/token',
    },
  ])('uses normalized or cockpit-style environment configuration before BTP: %j', async destination => {
    vi.stubEnv('destinations', JSON.stringify([destination]));
    fetch.mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE))
      .mockResolvedValueOnce(makeResponse(200));

    await postPayload({});

    expect(getAllDestinationsSpy).not.toHaveBeenCalled();
    expect(getDestinationSpy).not.toHaveBeenCalled();
    expect(fetch.mock.calls[0][0]).toBe(
      'https://override.example.com/oauth/token?grant_type=client_credentials'
    );
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe(
      `Basic ${Buffer.from('override-id:override-secret').toString('base64')}`
    );
    expect(fetch.mock.calls[1][0]).toBe('https://override.example.com/ngds/developers/ims');
  });

  it('uses the BTP configuration when environment destinations have no matching name', async () => {
    vi.stubEnv('destinations', JSON.stringify([{ ...FAKE_DEST, name: 'other-destination' }]));
    fetch.mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE))
      .mockResolvedValueOnce(makeResponse(200));

    await postPayload({});

    expect(getAllDestinationsSpy).toHaveBeenCalledWith({ useCache: true });
    expect(fetch.mock.calls[1][0]).toBe('https://api2.services.sap.com/ngds/developers/ims');
  });

  it.each(['[{"clientSecret":"do-not-log-this"', '{"clientSecret":"do-not-log-this"}'])(
    'rejects malformed environment configuration without exposing secrets', async configuration => {
      vi.stubEnv('destinations', configuration);

      const error = await postPayload({}).catch(err => err);

      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe("Invalid 'destinations' environment configuration for NGDS");
      expect(error.cause).toBeUndefined();
      expect(getAllDestinationsSpy).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    }
  );

  it('propagates configuration lookup failure without acquiring a token', async () => {
    getAllDestinationsSpy.mockRejectedValue(new Error('destination service unavailable'));

    await expect(postPayload({})).rejects.toThrow('destination service unavailable');

    expect(getDestinationSpy).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not POST a payload when the direct OAuth token request returns 401', async () => {
    fetch.mockResolvedValueOnce(makeResponse(401, { error: 'invalid_client' }));

    await expect(postPayload({})).rejects.toThrow('NGDS token fetch HTTP 401');

    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('on 401, invalidates cache, refreshes token, and retries once', async () => {
    fetch
      .mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE))              // initial token fetch
      .mockResolvedValueOnce(makeResponse(401))                              // first POST → 401
      .mockResolvedValueOnce(makeResponse(200, { ...TOKEN_RESPONSE, access_token: 'jwt-fresh' })) // re-fetch token
      .mockResolvedValueOnce(makeResponse(200));                             // retry POST → success

    await postPayload({ context: {} });

    expect(fetch).toHaveBeenCalledTimes(4);
    // Retry POST must use the fresh token
    const retryOpts = fetch.mock.calls[3][1];
    expect(retryOpts.headers.Authorization).toBe('Bearer jwt-fresh');
  });

  it('throws with the HTTP status when NGDS returns non-200 after retry', async () => {
    fetch
      .mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE))
      .mockResolvedValueOnce(makeResponse(500, { message: 'internal error' }));

    await expect(postPayload({})).rejects.toThrow('NGDS POST HTTP 500');
  });

  it('throws immediately on 401 if the refreshed token also yields 401', async () => {
    fetch
      .mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE))
      .mockResolvedValueOnce(makeResponse(401))
      .mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE))
      .mockResolvedValueOnce(makeResponse(401));

    await expect(postPayload({})).rejects.toThrow('NGDS POST HTTP 401');
  });

  it('throws when destination is not found', async () => {
    getAllDestinationsSpy.mockResolvedValue([]);
    await expect(postPayload({})).rejects.toThrow("Destination 'ngds-destination' not found");
  });

  it('throws when destination has a URL but no resolvable credentials', async () => {
    getAllDestinationsSpy.mockResolvedValue([{
      name: 'ngds-destination', url: 'https://api2.services.sap.com',
    }]); // no client credentials
    await expect(postPayload({})).rejects.toThrow('missing token credentials');
  });

  it('honors an explicit tokenServiceUrl override and appends grant_type', async () => {
    getAllDestinationsSpy.mockResolvedValue([{
      ...FAKE_DEST,
      tokenServiceUrl: 'https://token.example.com/oauth/token',
    }]);
    fetch
      .mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE))
      .mockResolvedValueOnce(makeResponse(200));

    await postPayload({});

    const [tokenUrl] = fetch.mock.calls[0];
    expect(tokenUrl).toBe('https://token.example.com/oauth/token?grant_type=client_credentials');
  });

  it('does NOT double-append grant_type when the token URL already has it', async () => {
    getAllDestinationsSpy.mockResolvedValue([{
      ...FAKE_DEST,
      tokenServiceUrl: 'https://token.example.com/oauth/token?grant_type=client_credentials',
    }]);
    fetch
      .mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE))
      .mockResolvedValueOnce(makeResponse(200));

    await postPayload({});

    const [tokenUrl] = fetch.mock.calls[0];
    expect((tokenUrl.match(/grant_type/g) ?? []).length).toBe(1);
  });
});
