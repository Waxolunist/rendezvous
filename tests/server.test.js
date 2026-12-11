'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { configFromEnv, createServer } = require('../src/server.js');

async function start(t, options) {
  const server = createServer(options).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return (path, { body, forwardedFor, method = body ? 'POST' : 'GET' } = {}) =>
    fetch(base + path, {
      method,
      headers: forwardedFor ? { 'x-forwarded-for': forwardedFor } : {},
      body: body && JSON.stringify(body),
    });
}

async function publishOffer(request) {
  const response = await request('/session', { body: { offer: 'an offer' } });
  assert.equal(response.status, 201);
  return (await response.json()).code;
}

test('carries an offer and its answer across, then forgets the session', async t => {
  const request = await start(t);
  const code = await publishOffer(request);
  assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);

  const offer = await request(`/session/${code}`);
  assert.deepEqual(await offer.json(), { offer: 'an offer' });
  assert.equal((await request(`/session/${code}/answer`)).status, 204);

  const posted = await request(`/session/${code}/answer`, { body: { answer: 'an answer' } });
  assert.equal(posted.status, 204);

  const answer = await request(`/session/${code}/answer`);
  assert.deepEqual(await answer.json(), { answer: 'an answer' });
  assert.equal((await request(`/session/${code}/answer`)).status, 404);
});

test('rejects unknown codes, bad bodies and wrong methods', async t => {
  const request = await start(t, { maxBodyBytes: 100 });
  const code = await publishOffer(request);
  assert.equal((await request('/session/AAAAAA')).status, 404);
  assert.equal((await request('/session/nope')).status, 404);
  assert.equal((await request('/session', { body: { offer: 7 } })).status, 400);
  assert.equal((await request(`/session/${code}`, { method: 'DELETE' })).status, 405);
});

test('refuses new sessions at capacity', async t => {
  const request = await start(t, { maxSessions: 1 });
  await publishOffer(request);
  assert.equal((await request('/session', { body: { offer: 'another' } })).status, 503);
});

test('limits each client behind the proxy on its own', async t => {
  const request = await start(t, { rateLimitPerMinute: 2, trustedProxyHops: 1 });
  const statuses = [];
  for (const forwardedFor of ['203.0.113.1', '203.0.113.1', '203.0.113.1', '203.0.113.2']) {
    statuses.push((await request('/health', { forwardedFor })).status);
  }
  assert.deepEqual(statuses, [200, 200, 429, 200]);
});

test('counts the address the proxy added, not the ones a client sent', async t => {
  const request = await start(t, { rateLimitPerMinute: 1, trustedProxyHops: 1 });
  assert.equal((await request('/health', { forwardedFor: '198.51.100.1, 203.0.113.1' })).status, 200);
  assert.equal((await request('/health', { forwardedFor: '198.51.100.2, 203.0.113.1' })).status, 429);
});

test('ignores X-Forwarded-For unless a proxy is trusted', async t => {
  const request = await start(t, { rateLimitPerMinute: 1 });
  assert.equal((await request('/health', { forwardedFor: '203.0.113.1' })).status, 200);
  assert.equal((await request('/health', { forwardedFor: '203.0.113.2' })).status, 429);
});

test('the default limit leaves room for several hosts polling from one address', async t => {
  const request = await start(t);
  const pollsPerMinute = 60_000 / 1500;
  for (let poll = 0; poll < 3 * pollsPerMinute; poll++) {
    assert.equal((await request('/health')).status, 200);
  }
});

test('reads its configuration from the environment', () => {
  const config = configFromEnv({ RATE_LIMIT_PER_MINUTE: '10', TRUSTED_PROXY_HOPS: '1' });
  assert.equal(config.rateLimitPerMinute, 10);
  assert.equal(config.trustedProxyHops, 1);
  assert.equal(config.sessionTtlMs, 600_000);
  assert.throws(() => configFromEnv({ TRUSTED_PROXY_HOPS: 'yes' }), /TRUSTED_PROXY_HOPS/);
});
