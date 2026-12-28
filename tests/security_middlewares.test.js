import test from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter, resetRateLimits } from '../src/middlewares/rateLimiter.js';
import { csrfProtection, generateCsrfToken } from '../src/middlewares/csrf.js';

function mockRes() {
  const headers = {};
  return {
    statusCode: 200,
    body: null,
    headers,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

test('RateLimiter: isolates stores per limiter and ignores spoofed x-test-suite header in production', () => {
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  resetRateLimits();

  try {
    const limiterA = createRateLimiter({ windowMs: 60_000, max: 2 });
    const limiterB = createRateLimiter({ windowMs: 60_000, max: 2 });

    const reqSpoof = {
      headers: { 'x-test-suite': 'tatudin' },
      socket: { remoteAddress: '10.0.0.1' }
    };

    let nextCount = 0;
    limiterA(reqSpoof, mockRes(), () => { nextCount++; });
    limiterA(reqSpoof, mockRes(), () => { nextCount++; });
    const blockedRes = mockRes();
    limiterA(reqSpoof, blockedRes, () => { nextCount++; });

    assert.equal(nextCount, 2);
    assert.equal(blockedRes.statusCode, 429);

    // Limiter B must have its own isolated store for the same IP
    const okResB = mockRes();
    limiterB(reqSpoof, okResB, () => { nextCount++; });
    assert.equal(nextCount, 3);
    assert.equal(okResB.statusCode, 200);
  } finally {
    process.env.NODE_ENV = prevEnv;
    resetRateLimits();
  }
});

test('CSRF: rejects cross-site requests even with application/json and protects /api/debug', () => {
  const prevEnv = process.env.NODE_ENV;
  const prevSkip = process.env.TEST_SKIP_CSRF;
  process.env.NODE_ENV = 'production';
  delete process.env.TEST_SKIP_CSRF;

  try {
    const middleware = csrfProtection();

    // Cross-site POST to /api/debug/info must be rejected
    const crossSiteRes = mockRes();
    let passed = false;
    middleware({
      method: 'POST',
      path: '/api/debug/init-db',
      headers: {
        'sec-fetch-site': 'cross-site',
        'content-type': 'application/json'
      }
    }, crossSiteRes, () => { passed = true; });

    assert.equal(passed, false);
    assert.equal(crossSiteRes.statusCode, 403);

    // Valid CSRF token + cookie passes
    const token = generateCsrfToken();
    const validRes = mockRes();
    let validPassed = false;
    middleware({
      method: 'POST',
      path: '/api/appointments',
      headers: {
        'x-csrf-token': token,
        cookie: `tatudin_csrf=${token}`
      }
    }, validRes, () => { validPassed = true; });

    assert.equal(validPassed, true);
  } finally {
    process.env.NODE_ENV = prevEnv;
    if (prevSkip !== undefined) process.env.TEST_SKIP_CSRF = prevSkip;
  }
});
