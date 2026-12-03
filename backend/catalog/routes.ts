import { Router } from 'express';
import {
  compileScreenerQuery,
  ScreenerCompileError,
} from '../../server/sqlAstCompiler.ts';
import { marketApiGateway } from '../services/apiGatewayCache.ts';
import { getAuthenticatedUser } from '../services/authService.ts';
import { FinanciaMutualFundDatabase } from './database.ts';
import { FinnhubService } from './finnhubService.ts';
import { AmfiSyncAudit, DatasetSyncService } from './syncService.ts';

export function loadDefaultTerminalCatalogIfPresent(
  mfDb: FinanciaMutualFundDatabase,
  _rootDir: string
): AmfiSyncAudit | null {
  const start = Date.now();
  mfDb.seedFromScreenerUniverse();
  mfDb.runHygieneAudit();
  const stats = mfDb.getTerminalStats();
  return {
    status: 'synced',
    parsedCount: stats.totalSchemes,
    activeCount: stats.activeSchemes,
    etfCount: stats.etfCount,
    durationMs: Date.now() - start,
    syncedAtUtc: new Date().toISOString(),
    source: 'default-screener-seed',
  };
}

export function createDatabaseRouter(
  mfDb: FinanciaMutualFundDatabase,
  syncService: DatasetSyncService,
  _rootDir: string,
  options: { autoWarmupHoldings?: boolean } = {}
): Router {
  const router = Router();
  const autoWarmupHoldings = options.autoWarmupHoldings !== false;

  router.get('/terminal/stats', (_req, res) => {
    res.json(mfDb.getTerminalStats());
  });

  // Composable AST Screener Query (strictly parameterized SQLite compilation)
  router.post('/terminal/screener/query', (req, res) => {
    const startMs = Date.now();
    try {
      const body = (req.body || {}) as {
        ast?: unknown;
        includeStale?: boolean;
        sortBy?: unknown;
        sortDir?: unknown;
        limit?: unknown;
        offset?: unknown;
        searchText?: unknown;
      };

      const compiled = compileScreenerQuery({
        ast: body.ast,
        includeStale: body.includeStale === true,
        sortBy: body.sortBy,
        sortDir: body.sortDir,
        limit: body.limit,
        offset: body.offset,
        searchText: body.searchText,
      });

      const result = mfDb.queryScreenerCatalog(compiled);
      res.json({
        items: result.items,
        totalCount: result.totalCount,
        appliedHygieneFilter: result.appliedHygieneFilter,
        queryTimeMs: Date.now() - startMs,
      });
    } catch (err) {
      if (err instanceof ScreenerCompileError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      // Never leak raw SQLite errors or internal schema details
      res.status(500).json({ error: 'Unable to execute screener query.' });
    }
  });

  // Data Hygiene Summary & Manual Whitelist Management
  router.get('/hygiene/summary', (_req, res) => {
    try {
      res.json(mfDb.getHygieneSummary());
    } catch {
      res.status(500).json({ error: 'Unable to load catalog hygiene summary.' });
    }
  });

  router.put('/hygiene/whitelist/:schemeCode', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to manage hygiene whitelist.' });
      return;
    }

    const schemeCode = String(req.params.schemeCode || '').trim();
    if (!/^[A-Za-z0-9._-]{2,32}$/.test(schemeCode)) {
      res.status(400).json({ error: 'Invalid schemeCode parameter.' });
      return;
    }

    const body = (req.body || {}) as { reason?: unknown };
    const reason =
      typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 200)
        : 'Manually whitelisted by analyst';

    try {
      const entry = mfDb.upsertHygieneWhitelist(schemeCode, reason, user.email || user.id);
      mfDb.runHygieneAudit();
      marketApiGateway.invalidatePrefix('amfi:');
      res.json({
        entry,
        hygiene: mfDb.getSchemeHygiene(schemeCode),
        summary: mfDb.getHygieneSummary(),
      });
    } catch {
      res.status(500).json({ error: 'Unable to update hygiene whitelist.' });
    }
  });

  router.delete('/hygiene/whitelist/:schemeCode', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to manage hygiene whitelist.' });
      return;
    }

    const schemeCode = String(req.params.schemeCode || '').trim();
    if (!/^[A-Za-z0-9._-]{2,32}$/.test(schemeCode)) {
      res.status(400).json({ error: 'Invalid schemeCode parameter.' });
      return;
    }

    try {
      const removed = mfDb.deleteHygieneWhitelist(schemeCode);
      if (!removed) {
        res.status(404).json({ error: 'Whitelist entry not found.' });
        return;
      }
      mfDb.runHygieneAudit();
      marketApiGateway.invalidatePrefix('amfi:');
      res.json({
        ok: true,
        hygiene: mfDb.getSchemeHygiene(schemeCode),
        summary: mfDb.getHygieneSummary(),
      });
    } catch {
      res.status(500).json({ error: 'Unable to remove hygiene whitelist entry.' });
    }
  });

  router.get('/gateway/metrics', (_req, res) => {
    res.json({
      gateway: marketApiGateway.getMetrics(),
      catalog: mfDb.getTerminalStats(),
      lastSync: syncService.getLastAudit(),
    });
  });

  router.post('/sync/amfi', async (_req, res) => {
    const audit = await syncService.syncAmfiNavAll();
    res.json({ audit, catalog: mfDb.getTerminalStats(), hygiene: mfDb.getHygieneSummary() });
  });

  router.post('/sync/holdings', async (_req, res) => {
    try {
      const [holdingsRows, detailsRows] = await Promise.all([
        syncService.syncPortfolioHoldings(),
        syncService.syncSchemeDetails().catch(() => 0),
      ]);
      res.json({
        holdingsRows,
        detailsRows,
        filters: mfDb.getHoldingsFilters(),
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to synchronize portfolio holdings',
      });
    }
  });

  router.get('/holdings/filters', async (_req, res) => {
    try {
      if (autoWarmupHoldings && mfDb.isPortfolioHoldingsEmpty()) {
        await syncService.ensureHoldingsReady();
      }
      res.json(mfDb.getHoldingsFilters());
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load holdings filters',
      });
    }
  });

  router.get('/holdings', async (req, res) => {
    try {
      if (autoWarmupHoldings && mfDb.isPortfolioHoldingsEmpty()) {
        await syncService.ensureHoldingsReady();
      }
      const result = mfDb.queryHoldings({
        fundCode: typeof req.query.fundCode === 'string' ? req.query.fundCode : undefined,
        category: typeof req.query.category === 'string' ? req.query.category : undefined,
        monthEnd: typeof req.query.monthEnd === 'string' ? req.query.monthEnd : undefined,
        assetGroup: typeof req.query.assetGroup === 'string' ? req.query.assetGroup : undefined,
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
        aggregated: req.query.aggregated !== 'false',
        limit: Number(req.query.limit) || 60,
        offset: Number(req.query.offset) || 0,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to query portfolio holdings',
      });
    }
  });

  return router;
}

export function createGlobalExchangeRouter(finnhubService: FinnhubService): Router {
  const router = Router();

  router.get('/dossier/:symbol', async (req, res) => {
    const symbol = String(req.params.symbol || '').trim();
    if (!/^[A-Za-z0-9.^-]{1,16}$/.test(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol.' });
      return;
    }
    try {
      const dossier = await finnhubService.getGlobalDossier(symbol);
      res.json(dossier);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to load global exchange dossier.',
      });
    }
  });

  return router;
}
