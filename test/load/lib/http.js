// test/load/lib/http.js
// Tagged HTTP GET. Every request in every scenario should go through this
// so that thresholds keyed on {endpoint:...} in config.js actually match.

import http from 'k6/http';
import crypto from 'k6/crypto';
import { AGENT_HMAC_SECRET, AGENT_KEY_ID, tagsFor } from '../config.js';
import { buildAgentHeaders } from './hmac.js';

function signSha256Hex(secret, message) {
  return crypto.hmac('sha256', secret, message, 'hex');
}

export function withAgentHeaders(url, method, extraParams = {}) {
  const hmacHeaders = buildAgentHeaders(
    url,
    method || 'GET',
    AGENT_KEY_ID,
    AGENT_HMAC_SECRET,
    signSha256Hex,
  );
  if (!hmacHeaders) return extraParams;
  // NOTE: k6 0.51.0's bundled Babel transpiler does not support object spread
  // in object literals ({...x}), so merge with Object.assign instead.
  const headers = Object.assign({}, extraParams.headers || {}, hmacHeaders);
  return Object.assign({}, extraParams, { headers: headers });
}

export function getTagged(url, endpointLabel, extraParams = {}) {
  const tags = Object.assign({}, tagsFor(endpointLabel), extraParams.tags || {});
  const params = withAgentHeaders(
    url,
    'GET',
    Object.assign({}, extraParams, { tags: tags }),
  );
  return http.get(url, params);
}
