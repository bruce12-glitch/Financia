import { Router } from 'express';
import {
  compileScreenerQuery,
  ScreenerCompileError,
} from '../../server/sqlAstCompiler.ts';
import { extractClientIp, sendCachedJson } from '../middleware/securityMiddleware.ts';
import { marketApiGateway } from '../services/apiGatewayCache.ts';
import { getAuthenticatedUser } from '../services/authService.ts';
import { securityAuditLog } from '../services/auditLogService.ts';
import type { PersistenceStore } from '../services/persistenceService.ts';
import { FinanciaMutualFundDatabase } from './database.ts';
import { FinnhubService } from './finnhubService.ts';
import { type AmfiSyncAudit, DatasetSyncService } from './syncService.ts';

export const SQL_INSPECTOR_MAX_ROWS = 200;
const SQL_INSPECTOR_MAX_LENGTH = 2000;

const FORBIDDEN_SQL_KEYWORDS =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|ANALYZE|LOAD_EXTENSION|RECURSIVE|RANDOMBLOB|ZEROBLOB)\b/i;

const FORBIDDEN_SQL_TABLES_OR_FUNCS =
  /\b(pragma_[a-z0-9_]+|sqlite_(?:master|schema|temp_master|temp_schema))\b/i;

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
  if (FORBIDDEN_SQL_KEYWORDS.test(trimmed) || FORBIDDEN_SQL_TABLES_OR_FUNCS.test(trimmed)) {
    return { valid: false, error: 'Statement contains a forbidden SQL keyword or system table.' };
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

function isCatalogAdmin(
  user: { email: string; role?: 'investor' | 'admin' },
  extraAdmins?: string[]
): boolean {
  if (user.role === 'admin') return true;
  return getAllowedAdminEmails(extraAdmins).has(user.email.trim().toLowerCase());
}

function parseBoundedInt(raw: unknown, defaultVal: number, min: number, max: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return defaultVal;
  return Math.max(min, Math.min(max, Math.floor(num)));
}

export function loadDefaultTerminalCatalogIfPresent(
  mfDb: FinanciaMutualFundDatabase,
  _rootDir: string
): AmfiSyncAudit | null {
  const start = Date.now();
  mfDb.seedFromScreenerUniverse();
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
  options: { autoWarmupHoldings?: boolean; adminEmails?: string[]; store?: PersistenceStore } = {}
): Router {
  const router = Router();
  const autoWarmupHoldings = options.autoWarmupHoldings !== false;

  router.get('/terminal/stats', async (req, res, next) => {
    try {
      const cached = await marketApiGateway.getOrFetch({
        key: 'amfi:terminal-stats',
        provider: 'sqlite-catalog',
        softTtlMs: 30_000,
        hardTtlMs: 300_000,
        fetcher: async () => mfDb.getTerminalStats(),
      });
      sendCachedJson(req, res, cached.data);
    } catch (err) {
      next(err);
    }
  });

  // Hardened Read-Only Admin SQL Inspector (auth + explicit admin allowlist + readonly handle + SELECT-only AST guard)
  router.post('/query', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const user = getAuthenticatedUser(req, options.store);
    if (!user) {
      securityAuditLog.record({
        event: 'db_inspector.denied',
        rawIp: extractClientIp(req),
        detail: 'Unauthenticated access attempt to /api/db/query',
        severity: 'warning',
      });
      res.status(401).json({ error: 'Authentication required for SQL inspector.' });
      return;
    }

    if (!isCatalogAdmin(user, options.adminEmails)) {
      securityAuditLog.record({
        event: 'db_inspector.denied',
        userId: user.id,
        rawIp: extractClientIp(req),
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
        rawIp: extractClientIp(req),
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
        rawIp: extractClientIp(req),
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

  // Data Hygiene Summary & Admin-Gated Whitelist Management
  router.get('/hygiene/summary', (req, res) => {
    try {
      const summary = mfDb.getHygieneSummary();
      const user = getAuthenticatedUser(req, options.store);
      const isAdmin = Boolean(user && isCatalogAdmin(user, options.adminEmails));
      const whitelisted = mfDb.listHygieneWhitelist().map((w) => ({
        scheme_code: w.scheme_code,
        reason: w.reason,
        added_by: isAdmin ? w.added_by : 'operator',
        created_at: w.created_at,
      }));
      res.json({
        ...summary,
        whitelisted,
      });
    } catch {
      res.status(500).json({ error: 'Unable to load catalog hygiene summary.' });
    }
  });

  router.get('/hygiene/whitelist', (req, res) => {
    const user = getAuthenticatedUser(req, options.store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to view hygiene whitelist.' });
      return;
    }
    if (!isCatalogAdmin(user, options.adminEmails)) {
      res.status(403).json({ error: 'Admin authorization required to view hygiene whitelist.' });
      return;
    }
    res.json({ whitelisted: mfDb.listHygieneWhitelist() });
  });

  router.put('/hygiene/whitelist/:schemeCode', (req, res) => {
    const user = getAuthenticatedUser(req, options.store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to manage hygiene whitelist.' });
      return;
    }
    if (!isCatalogAdmin(user, options.adminEmails)) {
      securityAuditLog.record({
        event: 'db_inspector.denied',
        userId: user.id,
        rawIp: extractClientIp(req),
        detail: 'Non-admin attempted PUT /api/db/hygiene/whitelist',
        severity: 'warning',
      });
      res.status(403).json({ error: 'Admin or operator authorization required to manage hygiene whitelist.' });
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
      marketApiGateway.invalidatePrefix('amfi:');
      securityAuditLog.record({
        event: 'hygiene.whitelist.update',
        userId: user.id,
        rawIp: extractClientIp(req),
        detail: `Whitelisted scheme ${schemeCode}: ${reason.slice(0, 80)}`,
      });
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
    const user = getAuthenticatedUser(req, options.store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to manage hygiene whitelist.' });
      return;
    }
    if (!isCatalogAdmin(user, options.adminEmails)) {
      securityAuditLog.record({
        event: 'db_inspector.denied',
        userId: user.id,
        rawIp: extractClientIp(req),
        detail: 'Non-admin attempted DELETE /api/db/hygiene/whitelist',
        severity: 'warning',
      });
      res.status(403).json({ error: 'Admin or operator authorization required to manage hygiene whitelist.' });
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
      marketApiGateway.invalidatePrefix('amfi:');
      securityAuditLog.record({
        event: 'hygiene.whitelist.delete',
        userId: user.id,
        rawIp: extractClientIp(req),
        detail: `Removed whitelist entry for scheme ${schemeCode}`,
      });
      res.json({
        ok: true,
        hygiene: mfDb.getSchemeHygiene(schemeCode),
        summary: mfDb.getHygieneSummary(),
      });
    } catch {
      res.status(500).json({ error: 'Unable to remove hygiene whitelist entry.' });
    }
  });

  router.get('/gateway/metrics', (req, res) => {
    const user = getAuthenticatedUser(req, options.store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to inspect gateway telemetry.' });
      return;
    }
    res.json({
      gateway: marketApiGateway.getMetrics(),
      catalog: mfDb.getTerminalStats(),
      lastSync: syncService.getLastAudit(),
    });
  });

  router.post('/sync/amfi', async (req, res) => {
    const user = getAuthenticatedUser(req, options.store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to sync AMFI catalog.' });
      return;
    }
    if (!isCatalogAdmin(user, options.adminEmails)) {
      res.status(403).json({ error: 'Admin authorization required to trigger catalog sync.' });
      return;
    }
    try {
      const audit = await syncService.syncAmfiNavAll();
      marketApiGateway.invalidatePrefix('amfi:');
      securityAuditLog.record({
        event: 'catalog.sync',
        userId: user.id,
        rawIp: extractClientIp(req),
        detail: `Synchronized AMFI catalog (${audit.parsedCount} schemes)`,
      });
      res.json({ audit, catalog: mfDb.getTerminalStats(), hygiene: mfDb.getHygieneSummary() });
    } catch {
      res.status(502).json({ error: 'Failed to synchronize AMFI catalog.' });
    }
  });

  router.post('/sync/holdings', async (req, res) => {
    const user = getAuthenticatedUser(req, options.store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to sync portfolio holdings.' });
      return;
    }
    if (!isCatalogAdmin(user, options.adminEmails)) {
      res.status(403).json({ error: 'Admin authorization required to trigger holdings sync.' });
      return;
    }
    try {
      const [holdingsRows, detailsRows] = await Promise.all([
        syncService.syncPortfolioHoldings(),
        syncService.syncSchemeDetails().catch(() => 0),
      ]);
      marketApiGateway.invalidatePrefix('amfi:');
      securityAuditLog.record({
        event: 'catalog.sync',
        userId: user.id,
        rawIp: extractClientIp(req),
        detail: `Synchronized portfolio holdings (${holdingsRows} rows, ${detailsRows} scheme details)`,
      });
      res.json({
        holdingsRows,
        detailsRows,
        filters: mfDb.getHoldingsFilters(),
      });
    } catch {
      res.status(502).json({
        error: 'Failed to synchronize portfolio holdings from upstream feed.',
      });
    }
  });

  router.get('/holdings/filters', async (_req, res) => {
    try {
      if (autoWarmupHoldings && mfDb.isPortfolioHoldingsEmpty()) {
        await syncService.ensureHoldingsReady();
      }
      res.json(mfDb.getHoldingsFilters());
    } catch {
      res.status(500).json({
        error: 'Failed to load holdings filters.',
      });
    }
  });

  router.get('/holdings', async (req, res) => {
    try {
      if (autoWarmupHoldings && mfDb.isPortfolioHoldingsEmpty()) {
        await syncService.ensureHoldingsReady();
      }
      const limit = parseBoundedInt(req.query.limit, 60, 1, 500);
      const offset = parseBoundedInt(req.query.offset, 0, 0, 100_000);
      const result = mfDb.queryHoldings({
        fundCode: typeof req.query.fundCode === 'string' ? req.query.fundCode : undefined,
        category: typeof req.query.category === 'string' ? req.query.category : undefined,
        monthEnd: typeof req.query.monthEnd === 'string' ? req.query.monthEnd : undefined,
        assetGroup: typeof req.query.assetGroup === 'string' ? req.query.assetGroup : undefined,
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
        aggregated: req.query.aggregated !== 'false',
        limit,
        offset,
      });
      res.json(result);
    } catch {
      res.status(500).json({
        error: 'Failed to query portfolio holdings.',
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
    } catch {
      res.status(502).json({
        error: 'Unable to load global exchange dossier.',
      });
    }
  });

  return router;
}
