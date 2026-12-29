import crypto from 'crypto';
import type express from 'express';
import { monitorEventLoopDelay } from 'perf_hooks';
import { getAuthenticatedUser } from '../services/authService.ts';
import type { PersistenceStore } from '../services/persistenceService.ts';
import type { GatewayMetricsSnapshot } from '../services/apiGatewayCache.ts';
import type { NavDatabaseStatus } from '../services/navDatabaseService.ts';

const loopHistogram = monitorEventLoopDelay({ resolution: 20 });
loopHistogram.enable();

function timingSafeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Structured JSON access logger without PII, query strings, cookies, or tokens.
 * Logs route path only (never raw query params or authorization headers).
 */
export function requestObservabilityMiddleware(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  const incomingId = req.headers['x-request-id'];
  const requestId =
    typeof incomingId === 'string' && /^[A-Za-z0-9._-]{6,64}$/.test(incomingId)
      ? incomingId
      : crypto.randomUUID();
  res.setHeader('X-Request-Id', requestId);

  const startedNs = process.hrtime.bigint();
  res.on('finish', () => {
    // Skip ultra-noisy health probe logs when healthy in dev/prod
    if (req.path === '/health' && res.statusCode < 400) return;
    if (process.env.FINANCIA_ACCESS_LOG === 'false') return;
    const durationMs = Number(process.hrtime.bigint() - startedNs) / 1e6;
    const entry = {
      ts: new Date().toISOString(),
      level: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
      requestId,
      method: req.method,
      path: req.baseUrl ? `${req.baseUrl}${req.path}` : req.path,
      status: res.statusCode,
      durationMs: Number(durationMs.toFixed(2)),
    };
    process.stdout.write(`${JSON.stringify(entry)}\n`);
  });

  next();
}

export function getEventLoopLagSnapshot() {
  return {
    meanMs: Number((loopHistogram.mean / 1e6).toFixed(2)),
    p95Ms: Number((loopHistogram.percentile(95) / 1e6).toFixed(2)),
    maxMs: Number((loopHistogram.max / 1e6).toFixed(2)),
  };
}

export function createMetricsHandler(options: {
  store: PersistenceStore;
  getGatewayMetrics: () => GatewayMetricsSnapshot;
  getCasWorkerStats: () => { active: number; queued: number; idle: number; total: number };
  getNavDbStatus: () => NavDatabaseStatus | null;
}): express.RequestHandler {
  return (req, res) => {
    const configuredToken = String(process.env.METRICS_TOKEN || '').trim();
    const headerToken =
      typeof req.headers['x-metrics-token'] === 'string'
        ? req.headers['x-metrics-token'].trim()
        : '';
    const authHeader =
      typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : '';

    let authorized = false;
    if (configuredToken.length >= 16) {
      if (
        (headerToken && timingSafeEquals(headerToken, configuredToken)) ||
        (bearerToken && timingSafeEquals(bearerToken, configuredToken))
      ) {
        authorized = true;
      }
    }

    if (!authorized) {
      const user = getAuthenticatedUser(req, options.store);
      if (user?.role === 'admin') {
        authorized = true;
      }
    }

    if (!authorized) {
      res.status(401).json({ error: 'Metrics endpoint requires METRICS_TOKEN or admin session.' });
      return;
    }

    const mem = process.memoryUsage();
    const navStatus = options.getNavDbStatus();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      service: 'financia',
      uptimeSeconds: Math.floor(process.uptime()),
      nodeVersion: process.version,
      eventLoopLagMs: getEventLoopLagSnapshot(),
      memoryMb: {
        rss: Number((mem.rss / 1048576).toFixed(1)),
        heapUsed: Number((mem.heapUsed / 1048576).toFixed(1)),
        heapTotal: Number((mem.heapTotal / 1048576).toFixed(1)),
        external: Number((mem.external / 1048576).toFixed(1)),
      },
      gateway: options.getGatewayMetrics(),
      casWorkerPool: options.getCasWorkerStats(),
      navDatabase: navStatus
        ? {
            connected: navStatus.connected,
            mode: navStatus.mode,
            totalRows: navStatus.totalRows,
            distinctSchemes: navStatus.distinctSchemes,
            latestDate: navStatus.latestDate,
          }
        : null,
    });
  };
}
