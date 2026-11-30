'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { readConfig, createRedirectHandler } = require('../redirects');

function request(url, method = 'GET', config = readConfig({})) {
  const result = { headers: {}, next: false };
  const res = {
    setHeader(name, value) { result.headers[name.toLowerCase()] = value; },
    end(body) { result.body = body; result.status = this.statusCode; }
  };
  createRedirectHandler(config)({ url, method }, res, () => { result.next = true; });
  return result;
}

test('preserves existing signature URLs, badge order, encoding, and query bytes', () => {
  for (const variant of ['showcaseBadges', 'showcaseBadgesGroups', 'showcaseSingleBadge']) {
    const path = '/' + variant + '/thomas_jung/8/2/9%2F10?png=true&lang=de&x=a+b';
    const res = request(path);
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, 'https://developers.sap.com/community' + path);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['set-cookie'], undefined);
  }
});

test('translates pages, SPA history URLs, and supported Khoros endpoints', () => {
  const mappings = [
    ['/', '/community-profile-ui/'],
    ['/profile', '/community-profile-ui/'],
    ['/profile/13911?lang=de', '/community-profile-ui/13911?lang=de'],
    ['/profile/thomas%2Ejung/', '/community-profile-ui/thomas%2Ejung/'],
    ['/showcaseBadges', '/community-profile-ui/'],
    ['/showcaseBadgesGroups/', '/community-profile-ui/'],
    ['/activity/', '/community-profile-ui/'],
    ['/activity/13911?gif=true', '/community/activity/13911?gif=true'],
    ['/khoros/tags', '/community/tags'],
    ['/tags/', '/community/tags'],
    ['/khoros/boards/', '/community/khoros/boards/'],
    ['/khoros/devtoberfestMembers', '/community/khoros/devtoberfestMembers'],
    ['/khoros/messagePosters/board/conversation', '/community/khoros/messagePosters/board/conversation'],
    ['/selfie/', '/devtoberfest/selfie/'],
    ['/devtoberfest', '/devtoberfest/gameboard/'],
    ['/devtoberfestContest/thomas_jung?png=true', '/devtoberfest/gameboard/?png=true'],
    ['/favicon.ico', '/favicon.ico']
  ];
  for (const endpoint of ['user', 'members', 'board', 'topics', 'thread', 'events', 'event', 'eventRegs', 'eventRegsRaw']) {
    mappings.push(['/khoros/' + endpoint + '/123', '/community/khoros/' + endpoint + '/123']);
  }
  for (const [from, to] of mappings) {
    const res = request(from);
    assert.equal(res.status, 302, from);
    assert.equal(res.headers.location, 'https://developers.sap.com' + to, from);
  }
});

test('redirects cannot be pointed off-site by request paths, host-like values, or query parameters', () => {
  for (const url of ['//evil.example/path', 'https://evil.example/', '/profile/x\r\nLocation: https://evil.example', '/profile/\\evil', '/profile/x#fragment']) {
    assert.equal(request(url).status, 400, url);
  }
  const res = request('/showcaseBadges/%2F%2Fevil.example?next=https://evil.example');
  assert.equal(new URL(res.headers.location).origin, 'https://developers.sap.com');
});

test('unknown paths and obsolete static assets do not masquerade as working replacements', () => {
  for (const url of ['/missing', '/images/devtoberfest/old-promo.png', '/khoros/unknown/123', '/profile/../../admin']) {
    const res = request(url);
    assert.equal(res.status, 404);
    assert.equal(res.headers.location, undefined);
  }
  const res = request('/devtoberfest/profile/13911');
  assert.equal(res.status, 410);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(JSON.parse(res.body).error, 'LEGACY_CONTEST_RETIRED');
});

test('POST uploads retain their method and multipart body; read endpoints reject writes', () => {
  assert.equal(request('/upload_selfie', 'POST').status, 307);
  const permanent = request('/upload_selfie?frame=Thomas', 'POST', readConfig({ REDIRECT_STATUS: '301' }));
  assert.equal(permanent.status, 308);
  assert.equal(permanent.headers.location, 'https://developers.sap.com/community/upload_selfie?frame=Thomas');
  assert.equal(request('/upload_selfie').status, 405);
  const write = request('/khoros/user/13911', 'DELETE');
  assert.equal(write.status, 405);
  assert.equal(write.headers.allow, 'GET, HEAD');
});

test('HEAD and health probes have no body or redirect, while permanent redirects have bounded caching', () => {
  const head = request('/activity/13911', 'HEAD');
  assert.equal(head.status, 302);
  assert.equal(head.body, undefined);
  const health = request('/healthz', 'HEAD');
  assert.equal(health.status, 200);
  assert.equal(health.body, undefined);
  assert.equal(health.headers.location, undefined);
  assert.equal(request('/healthz').body, 'ok\n');
  assert.equal(request('/healthz', 'POST').status, 405);
  assert.equal(request('/activity/13911', 'GET', readConfig({ REDIRECT_STATUS: '308' })).headers['cache-control'], 'public, max-age=300');
});

test('startup rejects invalid destinations and status codes', () => {
  for (const origin of ['http://developers.sap.com', 'https://user:pass@example.com', 'https://example.com/path', 'https://example.com?x=1', 'https://example.com/#hash']) {
    assert.throws(() => readConfig({ REDIRECT_ORIGIN: origin }));
  }
  for (const status of ['200', '303', 'garbage']) assert.throws(() => readConfig({ REDIRECT_STATUS: status }));
  assert.equal(readConfig({ REDIRECT_ORIGIN: 'https://developers.sap.com/' }).origin, 'https://developers.sap.com');
});

test('FLP fragment bridge retains tool intent and query parameters without arbitrary destinations', () => {
  const script = readFileSync(require.resolve('../public/flp-redirect.js'), 'utf8');
  for (const [hash, path] of [['#selfie-ui', '/selfie/'], ['#tags-ui?view=all', '/khoros/tags'], ['#https://evil.example', '/profile/']]) {
    let replacement;
    runInNewContext(script, { window: { location: { hash, search: '?lang=de', replace(value) { replacement = value; } } } });
    assert.equal(replacement, path + '?lang=de');
  }
  assert.equal(request('/flp/').next, true);
});
