'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { execFileSync } = require('node:child_process');
const express = require('express');

const app = require('../src/app');
const cfg = require('../src/config');
const { securityHeaders, createRateLimiter } = require('../src/middleware/security');

function dispatch(handler, { method = 'GET', url = '/', headers = {}, remoteAddress = '127.0.0.1' } = {}) {
  return new Promise((resolve, reject) => {
    const socket = new PassThrough();
    socket.remoteAddress = remoteAddress;
    const req = new http.IncomingMessage(socket);
    req.method = method;
    req.url = url;
    req.headers = Object.fromEntries(
      Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
    );
    req.push(null);

    const res = new http.ServerResponse(req);
    const out = new PassThrough();
    const chunks = [];
    out.on('data', (chunk) => chunks.push(chunk));
    res.assignSocket(out);

    let capturedHeaders = null;
    const origEnd = res.end.bind(res);
    res.end = (...args) => {
      capturedHeaders = res.getHeaders();
      return origEnd(...args);
    };
    res.on('finish', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const sepIdx = raw.indexOf('\r\n\r\n');
      const bodyText = sepIdx >= 0 ? raw.slice(sepIdx + 4) : raw;
      let json = null;
      try {
        json = bodyText ? JSON.parse(bodyText) : null;
      } catch {
        // Non-JSON response body
      }
      resolve({
        status: res.statusCode,
        headers: capturedHeaders || res.getHeaders(),
        bodyText,
        json,
      });
    });

    try {
      handler(req, res);
    } catch (err) {
      reject(err);
    }
  });
}

test('rateLimit config defaults to disabled (max = 0) and respects env overrides', () => {
  if (!process.env.RATE_LIMIT_MAX) {
    assert.equal(cfg.rateLimit.max, 0);
  }
  assert.equal(cfg.rateLimit.windowMs, 60000);

  const configPath = path.resolve(__dirname, '../src/config.js');
  const out = execFileSync(
    process.execPath,
    ['-e', 'const c = require(process.argv[1]); console.log(JSON.stringify(c.rateLimit));', configPath],
    {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, RATE_LIMIT_WINDOW_MS: '15000', RATE_LIMIT_MAX: '120' },
      encoding: 'utf8',
    }
  );
  assert.deepEqual(JSON.parse(out.trim()), { windowMs: 15000, max: 120 });
});

test('app sets standard defensive security headers and hides x-powered-by', async () => {
  const res = await dispatch(app, { url: '/does-not-exist' });
  assert.equal(res.status, 404);
  assert.equal(res.headers['x-powered-by'], undefined);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['x-frame-options'], 'DENY');
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.equal(
    res.headers['permissions-policy'],
    'camera=(), microphone=(), geolocation=()'
  );
  assert.ok(res.headers['x-request-id']);

  const forbidden = await dispatch(app, {
    url: '/does-not-exist',
    headers: { Origin: 'https://untrusted.example.invalid' },
  });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.json.code, 'ORIGIN_FORBIDDEN');
  assert.equal(forbidden.headers['x-content-type-options'], 'nosniff');
  assert.equal(forbidden.headers['x-frame-options'], 'DENY');
});

test('app with default rateLimit (max = 0) never throttles 120 concurrent requests from 127.0.0.1', async () => {
  const statuses = await Promise.all(
    Array.from({ length: 120 }, () =>
      dispatch(app, { url: '/does-not-exist', remoteAddress: '127.0.0.1' }).then((r) => r.status)
    )
  );
  assert.ok(statuses.every((s) => s === 404));
  assert.equal(statuses.includes(429), false);
});

test('rate limiter enforces max > 0, returns 429 with Retry-After, and resets after windowMs', async () => {
  let clock = 1_000_000;
  const testApp = express();
  testApp.use((req, _res, next) => {
    req.requestId = 'req-rate-test';
    next();
  });
  testApp.use(securityHeaders);
  testApp.use(
    createRateLimiter({
      windowMs: 10000,
      max: 3,
      keyGenerator: (req) => req.get('X-Test-Client') || req.ip,
      now: () => clock,
    })
  );
  testApp.get('/ping', (_req, res) => res.json({ ok: true }));

  for (let i = 1; i <= 3; i += 1) {
    const res = await dispatch(testApp, { url: '/ping', headers: { 'X-Test-Client': 'alice' } });
    assert.equal(res.status, 200);
    assert.equal(res.headers['x-ratelimit-limit'], '3');
    assert.equal(res.headers['x-ratelimit-remaining'], String(3 - i));
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.deepEqual(res.json, { ok: true });
  }

  // 4th request within the same window is rejected with 429.
  const blocked = await dispatch(testApp, { url: '/ping', headers: { 'X-Test-Client': 'alice' } });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers['x-ratelimit-remaining'], '0');
  assert.equal(blocked.headers['retry-after'], '10');
  assert.equal(blocked.json.code, 'RATE_LIMITED');
  assert.equal(blocked.json.request_id, 'req-rate-test');

  // A different client key still has its own independent quota.
  const other = await dispatch(testApp, { url: '/ping', headers: { 'X-Test-Client': 'bob' } });
  assert.equal(other.status, 200);
  assert.equal(other.headers['x-ratelimit-remaining'], '2');

  // Advancing past windowMs resets alice's window cleanly.
  clock += 10000;
  const recovered = await dispatch(testApp, { url: '/ping', headers: { 'X-Test-Client': 'alice' } });
  assert.equal(recovered.status, 200);
  assert.equal(recovered.headers['x-ratelimit-remaining'], '2');
});

test('rate limiter bounds tracked client keys by maxKeys', async () => {
  const clock = 5_000_000;
  const testApp = express();
  testApp.use(
    createRateLimiter({
      windowMs: 60000,
      max: 1,
      maxKeys: 3,
      keyGenerator: (req) => req.get('X-Test-Client'),
      now: () => clock,
    })
  );
  testApp.get('/ping', (_req, res) => res.json({ ok: true }));

  for (const id of ['c1', 'c2', 'c3', 'c4']) {
    const res = await dispatch(testApp, { url: '/ping', headers: { 'X-Test-Client': id } });
    assert.equal(res.status, 200);
  }

  // c1 was evicted when maxKeys=3 overflowed on c4, so c1 gets a fresh slot without throwing.
  const resC1 = await dispatch(testApp, { url: '/ping', headers: { 'X-Test-Client': 'c1' } });
  assert.equal(resC1.status, 200);
});
