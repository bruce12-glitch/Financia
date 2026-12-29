import express from 'express';
import compression from 'compression';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import type { ViteDevServer } from 'vite';
import { createAuthRouter } from './routes/authRoutes.ts';
import { createStocksRouter } from './routes/stocksRoutes.ts';
import { createMarketsRouter } from './routes/marketsRoutes.ts';
import { createWorkspaceRouter } from './routes/workspaceRoutes.ts';
import { createAiRouter } from './routes/aiRoutes.ts';
import { createScreenerRouter } from './routes/screenerRoutes.ts';
import { createCasParserRouter } from './routes/casParserRoutes.ts';
import {
  apiErrorHandler,
  applyCorsHeaders,
  applySecurityHeaders,
  createRateLimiter,
  verifyMutationOrigin,
} from './middleware/securityMiddleware.ts';
import {
  createMetricsHandler,
  requestObservabilityMiddleware,
} from './middleware/observability.ts';
import { marketApiGateway } from './services/apiGatewayCache.ts';
import { casPdfWorkerPool } from './services/casPdfWorkerPool.ts';
import { securityAuditLog } from './services/auditLogService.ts';
import { financiaStore, type PersistenceStore } from './services/persistenceService.ts';
import { initNavDatabase, NavDatabaseService } from './services/navDatabaseService.ts';
import {
  createDatabaseRouter,
  createGlobalExchangeRouter,
  createV1Router,
  DatasetSyncService,
  FinanciaMutualFundDatabase,
  FinnhubService,
  loadDefaultTerminalCatalogIfPresent,
} from './catalogAdapter.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

let sharedMfDb: FinanciaMutualFundDatabase | null = null;
let sharedSyncService: DatasetSyncService | null = null;
let sharedFinnhubService: FinnhubService | null = null;
let sharedNavDb: NavDatabaseService | null = null;
let sharedViteInstance: ViteDevServer | null = null;

function getOrInitMfEngine(skipWarmup = false): {
  mfDb: FinanciaMutualFundDatabase;
  syncService: DatasetSyncService;
  finnhubService: FinnhubService;
} {
  if (!sharedMfDb) {
    sharedMfDb = new FinanciaMutualFundDatabase();
    if (sharedMfDb.isTerminalCatalogEmpty()) {
      try {
        const audit = loadDefaultTerminalCatalogIfPresent(sharedMfDb, ROOT_DIR);
        if (audit) {
          console.log(
            `[Financia DB] Loaded 14k AMFI Terminal catalog: ${audit.parsedCount} schemes (${audit.activeCount} active, ${audit.etfCount} ETFs) in ${audit.durationMs}ms`
          );
        }
      } catch (err) {
        console.warn('[Financia DB] Failed to preload AMFI catalog:', err instanceof Error ? err.message : err);
      }
    }
  }
  if (!sharedSyncService) {
    sharedSyncService = new DatasetSyncService(sharedMfDb);
    if (!skipWarmup) {
      sharedSyncService.warmupEmptyDatasets().catch((err: unknown) => {
        console.warn('[Financia DB] Background warmup error:', err instanceof Error ? err.message : err);
      });
    }
  }
  if (!sharedFinnhubService) {
    sharedFinnhubService = new FinnhubService();
  }
  return {
    mfDb: sharedMfDb,
    syncService: sharedSyncService,
    finnhubService: sharedFinnhubService,
  };
}

function resolveServerPort(): number {
  const portFlagIdx = process.argv.findIndex(
    (arg) => arg === '--port' || arg.startsWith('--port=')
  );
  if (portFlagIdx !== -1) {
    const raw = process.argv[portFlagIdx].includes('=')
      ? process.argv[portFlagIdx].split('=')[1]
      : process.argv[portFlagIdx + 1];
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
  }

  // Prefer DEFAULT_APP_PORT (3000) over Cloud Run's proxy PORT (8080 used by nginx)
  const envPort = Number(process.env.PORT);
  const nginxPort = Number(process.env.NGINX_PORT || 8080);
  if (Number.isInteger(envPort) && envPort > 0 && envPort !== nginxPort) {
    return envPort;
  }

  const defaultPort = Number(process.env.DEFAULT_APP_PORT || 3000);
  return Number.isInteger(defaultPort) && defaultPort > 0 ? defaultPort : 3000;
}

export interface BackendAppOptions {
  store?: PersistenceStore;
  navDb?: NavDatabaseService;
  mfDb?: FinanciaMutualFundDatabase;
  adminEmails?: string[];
  skipVite?: boolean;
}

export async function createBackendApp(
  httpServer?: http.Server,
  options: BackendAppOptions = {}
): Promise<express.Express> {
  const store = options.store ?? financiaStore;
  securityAuditLog.setPersistentSink(store);
  const navDb =
    options.navDb ??
    (() => {
      if (!sharedNavDb) {
        sharedNavDb = initNavDatabase({ cwd: ROOT_DIR, autoDiscoverMaster: true });
      }
      return sharedNavDb;
    })();
  const engine = options.mfDb
    ? {
        mfDb: options.mfDb,
        syncService: new DatasetSyncService(options.mfDb),
        finnhubService: new FinnhubService(),
      }
    : getOrInitMfEngine(Boolean(options.skipVite));

  navDb.setSchemeCatalogLookup({
    resolveSchemeCodeByIsinOrName: (key) => {
      const match = engine.mfDb.getExactTerminalFund(key) ?? engine.mfDb.findSchemeByIsinOrName(key, null);
      const num = match ? Number(match.scheme_code) : NaN;
      return Number.isInteger(num) && num > 0 ? num : null;
    },
    searchSchemeCodes: (query, limit) => {
      const matches = engine.mfDb.searchTerminalFunds({ q: query, limit });
      return matches
        .map((m) => Number(m.scheme_code))
        .filter((n) => Number.isInteger(n) && n > 0);
    },
  });

  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(compression({ threshold: 1024 }));
  app.use(applySecurityHeaders);
  app.use(express.json({ limit: '2.5mb' }));

  const authRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: 40,
    keyPrefix: 'auth',
    onLimitExceeded: (_req, ip) => {
      securityAuditLog.record({
        event: 'security.rate_limited',
        rawIp: ip,
        detail: 'Authentication rate limit threshold exceeded',
        severity: 'warning',
      });
    },
  });

  const apiRateLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 450,
    keyPrefix: 'api',
  });

  const aiRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: 25,
    keyPrefix: 'ai',
    onLimitExceeded: (_req, ip) => {
      securityAuditLog.record({
        event: 'security.rate_limited',
        rawIp: ip,
        detail: 'AI endpoint rate limit threshold exceeded',
        severity: 'warning',
      });
    },
  });

  app.use('/api', requestObservabilityMiddleware);
  app.use('/api', applyCorsHeaders);
  app.use('/api', apiRateLimiter);
  app.use('/api', verifyMutationOrigin);
  app.get(
    '/api/metrics',
    createMetricsHandler({
      store,
      getGatewayMetrics: () => marketApiGateway.getMetrics(),
      getCasWorkerStats: () => casPdfWorkerPool.getStats(),
      getNavDbStatus: () => (navDb ? navDb.getStatus() : null),
    })
  );
  app.use('/api/auth/login', authRateLimiter);
  app.use('/api/auth/register', authRateLimiter);
  app.use('/api/auth/oauth', authRateLimiter);
  app.use('/api/auth/change-password', authRateLimiter);
  app.use('/api/auth/logout-all', authRateLimiter);
  app.use('/api/auth/account', authRateLimiter);
  app.use('/api/ai', aiRateLimiter);

  // 1. Mount Modular Backend API Routes + Integrated SQLite 14k DB + /api/v1 + Finnhub Proxy
  app.use('/api/auth', createAuthRouter(store));
  app.use(
    '/api/db',
    createDatabaseRouter(engine.mfDb, engine.syncService, ROOT_DIR, {
      autoWarmupHoldings: !options.skipVite && process.env.NODE_ENV !== 'production',
      adminEmails: options.adminEmails,
      store,
    })
  );
  app.use('/api/v1', createV1Router(engine.mfDb, navDb, { store, adminEmails: options.adminEmails }));
  app.use('/api/global', createGlobalExchangeRouter(engine.finnhubService));
  app.use('/api/portfolio/cas', createCasParserRouter(engine.mfDb, store));
  app.use('/api', createScreenerRouter({ store, adminEmails: options.adminEmails }));
  app.use('/api', createStocksRouter(navDb, engine.mfDb));
  app.use('/api', createMarketsRouter());
  app.use('/api', createWorkspaceRouter(store));
  app.use('/api', createAiRouter(store));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });
  app.use('/api', apiErrorHandler);

  if (options.skipVite) {
    return app;
  }

  // 2. Mount Vite Middlewares in Dev or Static dist/ in Production
  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(ROOT_DIR, 'dist');
    app.use(
      '/assets',
      express.static(path.join(distPath, 'assets'), {
        maxAge: '1y',
        immutable: true,
      })
    );
    app.use(
      express.static(distPath, {
        setHeaders(res, filePath) {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    let viteInstance: ViteDevServer | null = null;
        const vitePromise = import('vite').then(({ createServer: createViteServer }) =>
      createViteServer({
        root: ROOT_DIR,
        server: {
          middlewareMode: true,
          hmr:
            process.env.DISABLE_HMR === 'true'
              ? false
              : httpServer
                ? { server: httpServer }
                : false,
        },
        appType: 'spa',
      })
    ).then((server) => {
      viteInstance = server;
      sharedViteInstance = server;
      return server;
    });

    app.use(async (req, res, next) => {
      try {
        if (
          req.method === 'GET' &&
          (req.path === '/frontend' ||
            req.path === '/frontend/' ||
            req.path === '/terminal' ||
            req.path === '/terminal/')
        ) {
          req.url = '/';
        }
        const vite = viteInstance ?? (await vitePromise);
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  }

  return app;
}

export async function startBackendServer(): Promise<void> {
  const port = resolveServerPort();
  const app = express();
  app.disable('x-powered-by');
  const httpServer = http.createServer(app);

  let readyApp: express.Express | null = null;
  const appPromise = createBackendApp(httpServer).then((configured) => {
    readyApp = configured;
    return configured;
  });
  appPromise.catch(() => {
    // Handled via await appPromise below so startup errors fail deterministically
  });

  app.get('/api/health', (_req, res, next) => {
    if (readyApp) {
      next();
      return;
    }
    res.json({ status: 'ok', service: 'financia' });
  });

  app.use(async (req, res, next) => {
    try {
      const target = readyApp ?? (await appPromise);
      target(req, res, next);
    } catch (err) {
      next(err);
    }
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, '0.0.0.0', () => {
      console.log(`Financia backend server listening on http://localhost:${port}`);
      resolve();
    });
  });

  await appPromise;

  let shuttingDown = false;
  const gracefulShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Financia] Received ${signal} — checkpointing SQLite WAL and closing handles...`);
    try {
      financiaStore.checkpointWal('RESTART');
      financiaStore.close();
    } catch (err) {
      console.warn('[Financia] Workspace DB shutdown warning:', err instanceof Error ? err.message : err);
    }
    try {
      sharedMfDb?.checkpointWal('RESTART');
      sharedMfDb?.close();
    } catch {
      // ignore
    }
    try {
      sharedNavDb?.close();
    } catch {
      // ignore
    }
    if (sharedViteInstance) {
      sharedViteInstance.close().catch(() => {
        // ignore
      });
    }
    void casPdfWorkerPool.shutdown().finally(() => {
      httpServer.close(() => {
        process.exit(0);
      });
    });
    setTimeout(() => process.exit(0), 2500).unref();
  };

  process.once('SIGINT', () => gracefulShutdown('SIGINT'));
  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
}

