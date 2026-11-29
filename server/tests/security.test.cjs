'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { securityHeaders, createRateLimiter } = require('../src/middleware/security');

function loadConfigWithEnv(envPatch = {}) {
  const configPath = path.resolve(__dirname, '../src/config.js');
  const savedEnv = {};
  for (const [k, v] of Object.entries(envPatch)) {
    savedEnv[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const origLoad = Module._load;
  delete require.cache[configPath];
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'dotenv') return { config: () => ({}) };
    return origLoad.call(this, request, parent, isMain);
  };
  try {
    return require(configPath);
  } finally {
    Module._load = origLoad;
    delete require.cache[configPath];
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function runMiddlewares(middlewares, { headers = {}, ip = '127.0.0.1', requestId = 'req-test' } = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const req = {
    ip,
    requestId,
    headers: lower,
    socket: { remoteAddress: ip },
    get(name) {
      return lower[String(name).toLowerCase()];
    },
  };
  const resHeaders = {};
  let statusCode = 200;
  let body = null;
  let finished = false;
  const res = {
    setHeader(name, value) {
      resHeaders[String(name).toLowerCase()] = String(value);
    },
    status(code) {
      statusCode = code;
      return res;
    },
    json(payload) {
      body = payload;
      finished = true;
      return res;
    },
  };

  let idx = 0;
  function next(err) {
    if (err) throw err;
    if (finished || idx >= middlewares.length) return;
    const fn = middlewares[idx++];
    fn(req, res, next);
  }
  next();
  return { status: statusCode, headers: resHeaders, json: body, finished };
}

test('rateLimit config defaults to disabled (max = 0) and respects env overrides', () => {
  const defaults = loadConfigWithEnv({ RATE_LIMIT_MAX: undefined, RATE_LIMIT_WINDOW_MS: undefined });
  assert.deepEqual(defaults.rateLimit, { windowMs: 60000, max: 0 });

  const custom = loadConfigWithEnv({ RATE_LIMIT_WINDOW_MS: '15000', RATE_LIMIT_MAX: '120' });
  assert.deepEqual(custom.rateLimit, { windowMs: 15000, max: 120 });
});

test('securityHeaders sets standard defensive headers and app wires security middleware', () => {
  const res = runMiddlewares([securityHeaders, (_req, r) => r.status(200).json({ ok: true })]);
  assert.equal(res.status, 200);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['x-frame-options'], 'DENY');
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.equal(res.headers['permissions-policy'], 'camera=(), microphone=(), geolocation=()');

  const appSrc = fs.readFileSync(path.resolve(__dirname, '../src/app.js'), 'utf8');
  assert.match(appSrc, /app\.disable\('x-powered-by'\)/);
  assert.match(appSrc, /app\.use\(securityHeaders\)/);
  assert.match(appSrc, /app\.use\(createRateLimiter\(cfg\.rateLimit\)\)/);
});

test('default rateLimiter (max = 0) never throttles 120 bursts from 127.0.0.1', () => {
  const limiter = createRateLimiter({ windowMs: 60000, max: 0 });
  const statuses = Array.from({ length: 120 }, () =>
    runMiddlewares([securityHeaders, limiter, (_req, r) => r.status(200).json({ ok: true })], {
      ip: '127.0.0.1',
    }).status
  );
  assert.ok(statuses.every((s) => s === 200));
  assert.equal(statuses.includes(429), false);
});

test('rate limiter enforces max > 0, returns 429 with Retry-After, and resets after windowMs', () => {
  let clock = 1_000_000;
  const limiter = createRateLimiter({
    windowMs: 10000,
    max: 3,
    keyGenerator: (req) => req.get('X-Test-Client') || req.ip,
    now: () => clock,
  });
  const chain = [securityHeaders, limiter, (_req, r) => r.status(200).json({ ok: true })];

  for (let i = 1; i <= 3; i += 1) {
    const res = runMiddlewares(chain, { headers: { 'X-Test-Client': 'alice' }, requestId: 'req-rate-test' });
    assert.equal(res.status, 200);
    assert.equal(res.headers['x-ratelimit-limit'], '3');
    assert.equal(res.headers['x-ratelimit-remaining'], String(3 - i));
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.deepEqual(res.json, { ok: true });
  }

  const blocked = runMiddlewares(chain, { headers: { 'X-Test-Client': 'alice' }, requestId: 'req-rate-test' });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers['x-ratelimit-remaining'], '0');
  assert.equal(blocked.headers['retry-after'], '10');
  assert.equal(blocked.json.code, 'RATE_LIMITED');
  assert.equal(blocked.json.request_id, 'req-rate-test');

  const other = runMiddlewares(chain, { headers: { 'X-Test-Client': 'bob' } });
  assert.equal(other.status, 200);
  assert.equal(other.headers['x-ratelimit-remaining'], '2');

  clock += 10000;
  const recovered = runMiddlewares(chain, { headers: { 'X-Test-Client': 'alice' } });
  assert.equal(recovered.status, 200);
  assert.equal(recovered.headers['x-ratelimit-remaining'], '2');
});

test('rate limiter bounds tracked client keys by maxKeys', () => {
  const clock = 5_000_000;
  const limiter = createRateLimiter({
    windowMs: 60000,
    max: 1,
    maxKeys: 3,
    keyGenerator: (req) => req.get('X-Test-Client'),
    now: () => clock,
  });
  const chain = [limiter, (_req, r) => r.status(200).json({ ok: true })];

  for (const id of ['c1', 'c2', 'c3', 'c4']) {
    const res = runMiddlewares(chain, { headers: { 'X-Test-Client': id } });
    assert.equal(res.status, 200);
  }

  const resC1 = runMiddlewares(chain, { headers: { 'X-Test-Client': 'c1' } });
  assert.equal(resC1.status, 200);
});
