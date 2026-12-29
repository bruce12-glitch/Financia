import crypto from 'crypto';
import type express from 'express';

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix?: string;
  onLimitExceeded?: (req: express.Request, ip: string) => void;
}

interface Bucket {
  timestamps: number[];
}

/**
 * Masks the trailing octet / segments of an IP address before storing in audit logs.
 */
export function anonymizeClientIp(rawIp: string | undefined): string {
  if (!rawIp) return 'unknown';
  const cleaned = rawIp.replace(/^::ffff:/, '').trim();
  if (cleaned.includes('.')) {
    const parts = cleaned.split('.');
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.0`;
  }
  if (cleaned.includes(':')) {
    const segs = cleaned.split(':').filter(Boolean);
    return segs.length > 0 ? `${segs.slice(0, 3).join(':')}::` : 'ipv6-local';
  }
  return 'masked';
}

export function extractClientIp(req: express.Request): string {
  return req.ip || req.socket?.remoteAddress || '127.0.0.1';
}

export const PUBLIC_DAILY_CACHE_CONTROL =
  'public, max-age=60, s-maxage=300, stale-while-revalidate=86400';

/**
 * Sends JSON with weak ETag + Cache-Control for CDN/browser edge offloading (304 on match).
 */
export function sendCachedJson(
  req: express.Request,
  res: express.Response,
  payload: unknown,
  cacheControl: string = PUBLIC_DAILY_CACHE_CONTROL,
  etagSource?: unknown
): void {
  const body = JSON.stringify(payload);
  const hashInput = etagSource !== undefined ? JSON.stringify(etagSource) : body;
  const etag = `W/"${crypto.createHash('sha256').update(hashInput).digest('hex').slice(0, 16)}"`;
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('ETag', etag);
  if (req.headers['if-none-match'] === etag) {
    res.status(304).end();
    return;
  }
  res.type('application/json').send(body);
}

export function buildContentSecurityPolicy(env: NodeJS.ProcessEnv = process.env): string {
  const connectSources = ["'self'", 'https:', 'wss:'];
  const nodeEnv = String(env.NODE_ENV || 'development').trim().toLowerCase();
  if (nodeEnv !== 'production') {
    connectSources.push('http://localhost:*', 'http://127.0.0.1:*', 'ws://localhost:*', 'ws://127.0.0.1:*');
  }
  const dbApiUrl = typeof env.VITE_FINANCIA_DB_API_URL === 'string' ? env.VITE_FINANCIA_DB_API_URL.trim() : '';
  if (dbApiUrl) {
    try {
      const parsed = new URL(dbApiUrl);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !connectSources.includes(parsed.origin)) {
        connectSources.push(parsed.origin);
      }
    } catch {
      // Ignore invalid VITE_FINANCIA_DB_API_URL
    }
  }
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob:",
    `connect-src ${connectSources.join(' ')}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
  ].join('; ');
}

/**
 * Applies hardened FinTech HTTP security headers while preserving iframe preview compatibility.
 */
export function applySecurityHeaders(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  const requestId =
    typeof req.headers['x-request-id'] === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(req.headers['x-request-id'])
      ? req.headers['x-request-id']
      : crypto.randomUUID();

  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Content-Security-Policy', buildContentSecurityPolicy());

  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  if (isHttps) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  // Prevent intermediate caching of authenticated or sensitive API responses
  if (
    req.path.startsWith('/api/auth') ||
    req.path.startsWith('/api/alerts') ||
    req.path.startsWith('/api/watchlist') ||
    req.path.startsWith('/api/inquiries') ||
    req.path.startsWith('/api/holding-notes') ||
    req.path.startsWith('/api/chart-layouts') ||
    req.path.startsWith('/api/screener-presets') ||
    req.path.startsWith('/api/portfolio-ledger') ||
    req.path.startsWith('/api/portfolio/cas') ||
    req.path.startsWith('/api/v1/portfolio/xray') ||
    req.path.startsWith('/api/db/hygiene/whitelist') ||
    req.path.startsWith('/api/db/query') ||
    req.path.startsWith('/api/security')
  ) {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');
  }

  next();
}

const MAX_RATE_LIMIT_BUCKETS = 10_000;

/**
 * In-memory sliding-window rate limiter per client IP.
 */
export function createRateLimiter(options: RateLimitOptions): express.RequestHandler {
  const buckets = new Map<string, Bucket>();
  const prefix = options.keyPrefix || 'api';

  // Periodic cleanup to keep memory bounded
  const sweep = setInterval(() => {
    const cutoff = Date.now() - options.windowMs;
    for (const [key, bucket] of buckets.entries()) {
      const fresh = bucket.timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) buckets.delete(key);
      else bucket.timestamps = fresh;
    }
  }, Math.max(30_000, options.windowMs));
  sweep.unref?.();

  return (req, res, next) => {
    const ip = extractClientIp(req);
    const key = `${prefix}:${ip}`;
    const now = Date.now();
    const cutoff = now - options.windowMs;

    const bucket = buckets.get(key) || { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);

    if (bucket.timestamps.length >= options.maxRequests) {
      const oldest = bucket.timestamps[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
      res.setHeader('X-RateLimit-Remaining', '0');
      options.onLimitExceeded?.(req, ip);
      res.status(429).json({
        error: 'Too many requests. Please wait a moment before retrying.',
        retryAfterSeconds: retryAfterSec,
      });
      return;
    }

    if (!buckets.has(key) && buckets.size >= MAX_RATE_LIMIT_BUCKETS) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey) buckets.delete(oldestKey);
    }
    bucket.timestamps.push(now);
    buckets.set(key, bucket);

    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, options.maxRequests - bucket.timestamps.length)));
    next();
  };
}

const DEV_CORS_ORIGINS = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
] as const;

function normalizeOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).origin.toLowerCase();
  } catch {
    return null;
  }
}

export function getAllowedCorsOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const allowed = new Set<string>();
  const rawList = typeof env.ALLOWED_CORS_ORIGINS === 'string' ? env.ALLOWED_CORS_ORIGINS : '';
  for (const item of rawList.split(',')) {
    const normalized = normalizeOrigin(item);
    if (normalized) allowed.add(normalized);
  }
  const nodeEnv = String(env.NODE_ENV || 'development').trim().toLowerCase();
  if (nodeEnv !== 'production') {
    for (const devOrigin of DEV_CORS_ORIGINS) {
      allowed.add(devOrigin);
    }
  }
  return allowed;
}

export function applyCorsHeaders(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  const rawOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  const normalized = rawOrigin ? normalizeOrigin(rawOrigin) : null;
  if (normalized && getAllowedCorsOrigins().has(normalized)) {
    res.setHeader('Access-Control-Allow-Origin', rawOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, Idempotency-Key, X-Requested-With'
    );
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  }

  if (req.method.toUpperCase() === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  next();
}

/**
 * Verifies Origin / Referer vs Host match on cookie-authenticated state-changing API requests (CSRF defense).
 * Requests carrying an explicit Authorization Bearer token pass without cookie CSRF risk.
 */
export function verifyMutationOrigin(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  // Bearer token auth is immune to cross-site cookie CSRF
  const hasBearer = typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ');
  const hasSessionCookie = typeof req.headers.cookie === 'string' && req.headers.cookie.includes('financia_session=');

  if (!hasSessionCookie || hasBearer) {
    next();
    return;
  }

  const candidateOrigin = req.headers.origin || req.headers.referer;
  if (!candidateOrigin) {
    res.status(403).json({
      error: 'Missing Origin/Referer header on cookie-authenticated state-changing request.',
    });
    return;
  }

  try {
    const parsedUrl = new URL(candidateOrigin);
    const originHost = parsedUrl.host.toLowerCase();
    const rawHost =
      typeof req.get === 'function' ? req.get('host') : req.headers.host;
    const expectedHost = String(rawHost || '')
      .split(',')[0]
      .trim()
      .toLowerCase();

    if (expectedHost && originHost === expectedHost) {
      next();
      return;
    }

    const explicitOrigin = typeof req.headers.origin === 'string' ? normalizeOrigin(req.headers.origin) : null;
    if (explicitOrigin && getAllowedCorsOrigins().has(explicitOrigin)) {
      next();
      return;
    }
  } catch {
    // Malformed origin/referer rejected below
  }

  res.status(403).json({ error: 'Cross-origin state-changing request blocked by security policy.' });
}

/**
 * Centralized sanitized API error handler that never leaks internal stack traces.
 */
export function apiErrorHandler(
  err: unknown,
  _req: express.Request,
  res: express.Response,
  _next: express.NextFunction
): void {
  const status =
    typeof err === 'object' && err !== null && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
      ? (err as { status: number }).status
      : 500;
  const safeStatus = status >= 400 && status < 600 ? status : 500;
  const message =
    safeStatus === 413
      ? 'Request payload exceeds maximum allowed size.'
      : safeStatus === 400
        ? 'Malformed JSON request body.'
        : 'An unexpected server error occurred.';
  res.status(safeStatus).json({ error: message });
}
