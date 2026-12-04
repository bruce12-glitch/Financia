/**
 * Unified Catalog & Server Module Adapter
 *
 * Reconciles the split between `backend/catalog/*` (12-table market catalog,
 * AMFI/holdings sync, Finnhub proxy, /api/v1 & /api/db routes) and `server/*`
 * (SQLite screener AST compiler & data hygiene classifier) behind a single
 * clean barrel imported by `backend/app.ts`.
 */

export {
  FinanciaMutualFundDatabase,
  type HoldingRow,
  type HoldingsQueryParams,
  type HygieneWhitelistEntry,
  type TerminalCatalogStats,
  type TerminalSchemeRecord,
} from './catalog/database.ts';

export {
  DatasetSyncService,
  type AmfiSyncAudit,
} from './catalog/syncService.ts';

export { FinnhubService } from './catalog/finnhubService.ts';

export {
  createDatabaseRouter,
  createGlobalExchangeRouter,
  loadDefaultTerminalCatalogIfPresent,
  SQL_INSPECTOR_MAX_ROWS,
  validateReadOnlySelectSql,
} from './catalog/routes.ts';

export { createV1Router } from './catalog/v1Routes.ts';

export {
  compileScreenerQuery,
  ScreenerCompileError,
  type CompiledScreenerQuery,
} from '../server/sqlAstCompiler.ts';

export {
  runDataHygieneAudit,
  type HygieneStatus,
  type HygieneSummaryReport,
  type SchemeHygieneRecord,
} from '../server/dataHygieneEngine.ts';
