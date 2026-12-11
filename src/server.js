'use strict';

const http = require('node:http');
const crypto = require('node:crypto');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);
const CODE_ATTEMPTS = 12;
const SWEEP_INTERVAL_MS = 30_000;
const RATE_WINDOW_MS = 60_000;

const DEFAULTS = {
  sessionTtlMs: 10 * 60 * 1000,
  maxBodyBytes: 64 * 1024,
  maxSessions: 5000,
  rateLimitPerMinute: 240,
  trustedProxyHops: 0,
};

function integerFromEnv(env, name, fallback) {
  if (env[name] === undefined || env[name] === '') return fallback;
  const value = Number(env[name]);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer, got "${env[name]}"`);
  }
  return value;
}

function configFromEnv(env) {
  return {
    sessionTtlMs: integerFromEnv(env, 'SESSION_TTL_MS', DEFAULTS.sessionTtlMs),
    maxBodyBytes: integerFromEnv(env, 'MAX_BODY_BYTES', DEFAULTS.maxBodyBytes),
    maxSessions: integerFromEnv(env, 'MAX_SESSIONS', DEFAULTS.maxSessions),
    rateLimitPerMinute: integerFromEnv(env, 'RATE_LIMIT_PER_MINUTE', DEFAULTS.rateLimitPerMinute),
    trustedProxyHops: integerFromEnv(env, 'TRUSTED_PROXY_HOPS', DEFAULTS.trustedProxyHops),
  };
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function clientAddress(req, trustedProxyHops) {
  const peer = req.socket.remoteAddress || 'unknown';
  if (trustedProxyHops === 0) return peer;
  const forwarded = (req.headers['x-forwarded-for'] || '')
    .split(',')
    .map(address => address.trim())
    .filter(Boolean);
  return forwarded.at(-trustedProxyHops) || peer;
}

function send(res, status, body) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function readJson(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(httpError(413, 'body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(httpError(400, 'invalid json'));
      }
    });
    req.on('error', reject);
  });
}

function createServer(options = {}) {
  const config = { ...DEFAULTS, ...options };
  const sessions = new Map();
  const requestsByClient = new Map();

  function newCode() {
    for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt++) {
      const code = Array.from(
        crypto.randomBytes(CODE_LENGTH),
        byte => CODE_ALPHABET[byte % CODE_ALPHABET.length],
      ).join('');
      if (!sessions.has(code)) return code;
    }
    return null;
  }

  function dropExpiredSessions() {
    const cutoff = Date.now() - config.sessionTtlMs;
    for (const [code, session] of sessions) {
      if (session.createdAt < cutoff) sessions.delete(code);
    }
  }

  function isRateLimited(client) {
    const count = (requestsByClient.get(client) || 0) + 1;
    requestsByClient.set(client, count);
    return count > config.rateLimitPerMinute;
  }

  async function publishOffer(req, res) {
    if (sessions.size >= config.maxSessions) return send(res, 503, { error: 'at capacity' });
    const { offer } = await readJson(req, config.maxBodyBytes);
    if (typeof offer !== 'string' || !offer) return send(res, 400, { error: 'offer required' });
    const code = newCode();
    if (!code) return send(res, 503, { error: 'at capacity' });
    sessions.set(code, { offer, answer: null, createdAt: Date.now() });
    return send(res, 201, { code, expiresInMs: config.sessionTtlMs });
  }

  async function publishAnswer(req, res, session) {
    const { answer } = await readJson(req, config.maxBodyBytes);
    if (typeof answer !== 'string' || !answer) return send(res, 400, { error: 'answer required' });
    session.answer = answer;
    return send(res, 204);
  }

  function collectAnswer(res, code, session) {
    if (!session.answer) return send(res, 204);
    sessions.delete(code);
    return send(res, 200, { answer: session.answer });
  }

  async function route(req, res) {
    const { pathname } = new URL(req.url, 'http://localhost');
    const [resource, code, action, ...rest] = pathname.split('/').filter(Boolean);

    if (req.method === 'GET' && resource === 'health') {
      return send(res, 200, { ok: true, sessions: sessions.size });
    }
    if (req.method === 'POST' && resource === 'session' && !code) return publishOffer(req, res);
    if (resource !== 'session' || !CODE_PATTERN.test(code || '') || rest.length) {
      return send(res, 404, { error: 'not found' });
    }

    const session = sessions.get(code);
    if (!session) return send(res, 404, { error: 'no such session' });

    if (req.method === 'GET' && !action) return send(res, 200, { offer: session.offer });
    if (req.method === 'POST' && action === 'answer') return publishAnswer(req, res, session);
    if (req.method === 'GET' && action === 'answer') return collectAnswer(res, code, session);
    return send(res, 405, { error: 'method not allowed' });
  }

  const sweepTimer = setInterval(dropExpiredSessions, SWEEP_INTERVAL_MS).unref();
  const rateTimer = setInterval(() => requestsByClient.clear(), RATE_WINDOW_MS).unref();

  const server = http.createServer(async (req, res) => {
    if (isRateLimited(clientAddress(req, config.trustedProxyHops))) {
      return send(res, 429, { error: 'slow down' });
    }
    try {
      return await route(req, res);
    } catch (err) {
      return send(res, err.status || 500, { error: err.message || 'error' });
    }
  });
  server.on('close', () => {
    clearInterval(sweepTimer);
    clearInterval(rateTimer);
  });
  return server;
}

if (require.main === module) {
  const port = integerFromEnv(process.env, 'PORT', 8787);
  const config = configFromEnv(process.env);
  createServer(config).listen(port, () => console.log(`rendezvous listening on :${port}`));
}

module.exports = { configFromEnv, createServer };
