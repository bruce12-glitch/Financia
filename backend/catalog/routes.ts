import { Router } from 'express';
import {
  compileScreenerQuery,
  ScreenerCompileError,
} from '../../server/sqlAstCompiler.ts';
import { marketApiGateway } from '../services/apiGatewayCache.ts';
import { getAuthenticatedUser } from '../services/authService.ts';
import { securityAuditLog } from '../services/auditLogService.ts';
import { FinanciaMutualFundDatabase } from './database.ts';
import { FinnhubService } from './finnhubService.ts';
import { AmfiSyncAudit, DatasetSyncService } from './syncService.ts';

export const SQL_INSPECTOR_MAX_ROWS = 200;
const SQL_INSPECTOR_MAX_LENGTH = 2000;

const FORBIDDEN_SQL_KEYWORDS =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|ANALYZE|LOAD_EXTENSION)\b/i;

export interface SqlInspectorValidationResult {
  valid: boolean;
  sql?: string;
  error?: string;
}

export function validateReadOnlySelectSql(rawSql: unknown): SqlInspectorValidationResult {
  if (typeof rawSql !== 'string') {
    return { valid: false, error: 'SQL query must be a non-empty string.' };
  }
  const trimmed = rawSql.trim();
  if (!trimmed) {
    return { valid: false, error: 'SQL query cannot be empty.' };
  }
  if (trimmed.length > SQL_INSPECTOR_MAX_LENGTH) {
    return { valid: false, error: `SQL query exceeds maximum length of ${SQL_INSPECTOR_MAX_LENGTH} characters.` };
  }
  if (trimmed.includes(';')) {
    return { valid: false, error: 'Multi-statement queries and semicolons are prohibited.' };
  }
  if (trimmed.includes('--') || trimmed.includes('/*') || trimmed.includes('*/')) {
    return { valid: false, error: 'SQL comments are prohibited in the inspector.' };
  }
  if (!/^SELECT\b/i.test(trimmed)) {
    return { valid: false, error: 'Only single-statement read-only SELECT queries are permitted.' };
  }
  if (FORBIDDEN_SQL_KEYWORDS.test(trimmed)) {
    return { valid: false, error: 'Statement contains a forbidden SQL keyword.' };
  }
  return { valid: true, sql: trimmed };
}

function getAllowedAdminEmails(extraAdmins?: string[]): Set<string> {
  const fromEnv = String(process.env.FINANCIA_ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const fromOpt = (extraAdmins || []).map((e) => e.trim().toLowerCase()).filter(Boolean);
  return new Set([...fromEnv, ...fromOpt]);
}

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
  options: { autoWarmupHoldings?: boolean; adminEmails?: string[] } = {}
): Router {
  const router = Router();
  const autoWarmupHoldings = options.autoWarmupHoldings !== false;

  router.get('/terminal/stats', (_req, res) => {
    res.json(mfDb.getTerminalStats());
  });

  // Hardened Read-Only Admin SQL Inspector (auth + explicit admin allowlist + readonly handle + SELECT-only AST guard)
  router.post('/query', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const user = getAuthenticatedUser(req);
    if (!user) {
      securityAuditLog.record({
        event: 'db_inspector.denied',
        rawIp: req.ip,
        detail: 'Unauthenticated access attempt to /api/db/query',
        severity: 'warning',
      });
      res.status(401).json({ error: 'Authentication required for SQL inspector.' });
      return;
    }

    const adminEmails = getAllowedAdminEmails(options.adminEmails);
    if (!adminEmails.has(user.email.trim().toLowerCase())) {
      securityAuditLog.record({
        event: 'db_inspector.denied',
        userId: user.id,
        rawIp: req.ip,
        detail: 'Non-admin user denied access to /api/db/query',
        severity: 'warning',
      });
      res.status(403).json({ error: 'Admin or operator authorization required for SQL inspector.' });
      return;
    }

    const body = (req.body || {}) as { sql?: unknown };
    const validation = validateReadOnlySelectSql(body.sql);
    if (!validation.valid || !validation.sql) {
      securityAuditLog.record({
        event: 'db_inspector.denied',
        userId: user.id,
        rawIp: req.ip,
        detail: `Rejected SQL inspector statement: ${validation.error}`,
        severity: 'warning',
      });
      res.status(400).json({ error: validation.error || 'Invalid read-only SQL query.' });
      return;
    }

    const startMs = Date.now();
    try {
      const result = mfDb.executeReadOnlyInspectorQuery(validation.sql, SQL_INSPECTOR_MAX_ROWS);
      securityAuditLog.record({
        event: 'db_inspector.query',
        userId: user.id,
        rawIp: req.ip,
        detail: `Executed read-only SELECT returning ${result.rowCount} row(s)`,
        severity: 'info',
      });
      res.json({
        rows: result.rows,
        rowCount: result.rowCount,
        maxRows: SQL_INSPECTOR_MAX_ROWS,
        truncated: result.truncated,
        queryTimeMs: Date.now() - startMs,
      });
    } catch {
      // Strictly sanitize SQLite errors so zero schema/internal stack details leak
      res.status(400).json({ error: 'Unable to execute read-only SELECT statement.' });
    }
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
