// test/load/config.js
// Central config for all k6 scenarios. Threshold values live here only —
// never hardcode ms values in scenario files.

import { Rate } from 'k6/metrics';

// Custom metric shared across scenarios. Registered here at module-init so
// the `ws_session_errors` threshold below always resolves — even in
// non-ws scenarios, where it simply records no samples and passes. The
// ws scenario imports this and adds a sample per handshake. Do NOT rely on
// k6 to auto-create this: there is no built-in `ws_session_errors` metric.
const wsSessionErrors = new Rate('ws_session_errors');

const DEFAULT_BASE_URL =
  'https://tutorial-system-dev-tutorials-approuter.cfapps.eu10-005.hana.ondemand.com';

// __ENV is k6's env-var namespace. Empty string counts as unset.
function envOr(name, fallback) {
  const v = __ENV[name];
  return v && v.length > 0 ? v : fallback;
}

function envInt(name, fallback) {
  const v = __ENV[name];
  if (!v || v.length === 0) return fallback;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}

const BASE_URL = envOr('LOAD_BASE_URL', DEFAULT_BASE_URL);
// If LOAD_SRV_URL not set, derive from BASE_URL by inserting `-tutorials-srv`
// in place of `-tutorials-approuter`. AppRouter and srv are separate CF apps
// in DEV; /build/* is served by srv.
const SRV_URL = envOr(
  'LOAD_SRV_URL',
  BASE_URL.replace('-tutorials-approuter', '-tutorials-srv'),
);
const SUMMARY_PATH = envOr('LOAD_SUMMARY_PATH', 'k6-summary.json');
const MODE = envOr('LOAD_MODE', 'cold');
// Optional HMAC secret matching BTP Credential Store `AGENT_HMAC_SECRET` on the
// target env. When set, k6 signs requests into CAP's `trusted` rate-limit tier
// (20x anon budget) so single-IP CI runners measure throughput instead of
// tripping anonymous scraper caps (srv/lib/rate-limit/agent-identity.js).
const AGENT_HMAC_SECRET = envOr('LOAD_AGENT_HMAC_SECRET', '');
const AGENT_KEY_ID = envOr('LOAD_AGENT_KEY_ID', 'k6-load-test');

// Threshold table. Keys map to `endpoint` tag values stamped on requests
// by lib/http.js. k6 evaluates these at the end of the run and exits
// non-zero if any is violated.
const THRESHOLDS = {
  // Global smoke ceiling.
  'http_req_failed{scenario:smoke}': ['rate<0.01'],

  // Baseline scenario (Task 3).
  // Calibrated for GitHub-hosted ubuntu-latest runners (US Azure → BTP eu10-005
  // Frankfurt, ~130–155 ms base RTT; measured in runs #49303334699 / #49306064334).
  'http_req_duration{endpoint:build-catalog}': ['p(95)<750'],
  'http_req_duration{endpoint:build-navigator}': ['p(95)<500'],
  'http_req_duration{endpoint:tutorial}': ['p(95)<300'],
  'http_req_duration{endpoint:advocates-list}': ['p(95)<350'],
  'http_req_duration{endpoint:advocates-photo}': ['p(95)<300'],
  'http_req_failed{endpoint:build-catalog}': ['rate<0.01'],
  'http_req_failed{endpoint:build-navigator}': ['rate<0.01'],
  'http_req_failed{endpoint:tutorial}': ['rate<0.01'],
  'http_req_failed{endpoint:advocates-list}': ['rate<0.005'],
  'http_req_failed{endpoint:advocates-photo}': ['rate<0.005'],

  // Ramp scenario is 2× baseline (softer; see spec section 3).
  'http_req_duration{scenario:ramp,endpoint:tutorial}': ['p(95)<600'],
  'http_req_duration{scenario:ramp,endpoint:build-catalog}': ['p(95)<1500'],

  // Tutorial-serve scenario (cache modes).
  // NB: k6's `scenario` system tag is the scenario KEY (`tutorialServe`),
  // not the custom `tags.scenario` value. Filter on the key.
  // Hot ceiling includes ~135–155 ms US→EU runner RTT floor.
  'http_req_duration{scenario:tutorialServe,mode:hot}': ['p(95)<250'],
  'http_req_duration{scenario:tutorialServe,mode:cold}': ['p(95)<500'],

  // WebSocket handshake. Same key-vs-tag rule: scenario key is `wsHandshake`.
  'ws_connecting{scenario:wsHandshake}': ['p(95)<1000'],
  'ws_session_errors{scenario:wsHandshake}': ['rate<0.02'],
};

function tagsFor(endpoint) {
  return { endpoint };
}

export {
  BASE_URL,
  SRV_URL,
  SUMMARY_PATH,
  MODE,
  AGENT_HMAC_SECRET,
  AGENT_KEY_ID,
  THRESHOLDS,
  wsSessionErrors,
  envInt,
  tagsFor,
};
