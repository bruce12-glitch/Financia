import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

export type NavDatabaseMode = 'external' | 'dev-seeded' | 'unconfigured';

export interface NavDatabaseConfig {
  mode: NavDatabaseMode;
  dbPath: string | null;
  sqlSeedPath: string | null;
  shouldSeedFromSql: boolean;
}

export interface NavSchemeCatalogLookup {
  resolveSchemeCodeByIsinOrName?: (key: string) => number | null;
  searchSchemeCodes?: (query: string, limit: number) => number[];
}

export interface NavDatabaseInitOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  sqlSeedPath?: string;
  autoDiscoverMaster?: boolean;
  schemeCatalogLookup?: NavSchemeCatalogLookup;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
}

export interface NavMasterRow {
  scheme_code: number;
  date: string;
  nav: number;
  scheme_name: string;
  isin: string | null;
  source: string;
}

export interface NavMasterSchemeSummary {
  scheme_code: number;
  scheme_name: string;
  isin: string | null;
  source: string;
  latest_date: string;
  latest_nav: number;
  earliest_date: string;
  observation_count: number;
}

export interface NavMasterSchemeDetail extends NavMasterSchemeSummary {
  previous_date: string | null;
  previous_nav: number | null;
  day_change: number | null;
  day_change_pct: number | null;
  inception_nav: number;
  total_return_pct: number | null;
  cagr_1y_pct: number | null;
  max_drawdown_pct: number | null;
  annualized_volatility_pct: number | null;
}

export interface NavMasterHistoryPoint {
  nav_date: string;
  nav: number;
  day_change_pct: number | null;
}

export interface NavMasterHistoryResult {
  scheme_code: number;
  scheme_name: string;
  isin: string | null;
  source: string;
  total: number;
  page: number;
  page_size: number;
  has_more: boolean;
  data: NavMasterHistoryPoint[];
}

export interface NavDatabaseStatus {
  connected: boolean;
  mode: NavDatabaseMode;
  dbPath: string | null;
  seededFromSql: boolean;
  totalRows: number;
  distinctSchemes: number;
  earliestDate: string | null;
  latestDate: string | null;
  sources: string[];
}

const DEFAULT_DEV_DB_FILENAME = 'amfi_nav_dev.db';
const DEFAULT_SQL_CANDIDATES = [
  'amfi_nav_dev.sql',
];

function ymdIntToIsoDate(ymd: number): string {
  const s = String(ymd).padStart(8, '0');
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

function isoDateToYmdInt(isoDate: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate.trim());
  if (!m) return null;
  const val = Number(`${m[1]}${m[2]}${m[3]}`);
  return Number.isInteger(val) && val >= 19000101 && val <= 21001231 ? val : null;
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function findExistingSqlSeedPath(cwd: string, explicitSeedPath?: string): string | null {
  if (explicitSeedPath) {
    const resolved = path.resolve(cwd, explicitSeedPath);
    if (fs.existsSync(resolved)) return resolved;
    return null;
  }

  for (const relativeCandidate of DEFAULT_SQL_CANDIDATES) {
    const resolved = path.resolve(cwd, relativeCandidate);
    if (fs.existsSync(resolved)) return resolved;
  }
  return null;
}

/**
 * Resolves the SQLite database connection strategy:
 * 1. If `DATABASE_PATH` is set, connect directly to that existing SQLite `.db` file.
 * 2. Otherwise, in development (`NODE_ENV !== 'production'`), create `./amfi_nav_dev.db`
 *    on startup and execute `amfi_nav_dev.sql` to populate `nav_master`.
 * 3. In production without `DATABASE_PATH`, connect to `./amfi_nav_dev.db` only if it
 *    already exists; otherwise remain cleanly unconfigured without overwriting data.
 */
export function resolveNavDatabaseConfig(options: {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  sqlSeedPath?: string;
  autoDiscoverMaster?: boolean;
} = {}): NavDatabaseConfig {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const rawDbPath = typeof env.DATABASE_PATH === 'string' ? env.DATABASE_PATH.trim() : '';

  if (rawDbPath.length > 0) {
    return {
      mode: 'external',
      dbPath: path.resolve(cwd, rawDbPath),
      sqlSeedPath: null,
      shouldSeedFromSql: false,
    };
  }

  const nodeEnv = String(env.NODE_ENV || 'development').trim().toLowerCase();
  if (options.autoDiscoverMaster === true || nodeEnv === 'production') {
    for (const rel of [
      'backend/data/amfi_nav_master_v2.db',
      'amfi_nav_master_v2.db',
      'backend/data/amfi_nav_master.db',
      'amfi_nav_master.db',
    ]) {
      const masterPath = path.resolve(cwd, rel);
      if (fs.existsSync(masterPath)) {
        return {
          mode: 'external',
          dbPath: masterPath,
          sqlSeedPath: null,
          shouldSeedFromSql: false,
        };
      }
    }
  }

  const devDbPath = path.resolve(cwd, DEFAULT_DEV_DB_FILENAME);

  if (nodeEnv !== 'production') {
    return {
      mode: 'dev-seeded',
      dbPath: devDbPath,
      sqlSeedPath: findExistingSqlSeedPath(cwd, options.sqlSeedPath),
      shouldSeedFromSql: true,
    };
  }

  if (fs.existsSync(devDbPath)) {
    return {
      mode: 'external',
      dbPath: devDbPath,
      sqlSeedPath: null,
      shouldSeedFromSql: false,
    };
  }

  return {
    mode: 'unconfigured',
    dbPath: null,
    sqlSeedPath: null,
    shouldSeedFromSql: false,
  };
}

export function computeNavMetricsFromSeries(
  chronologicalRows: Array<{ date: string; nav: number }>
): {
  previousDate: string | null;
  previousNav: number | null;
  dayChange: number | null;
  dayChangePct: number | null;
  inceptionNav: number;
  totalReturnPct: number | null;
  cagr1yPct: number | null;
  maxDrawdownPct: number | null;
  annualizedVolatilityPct: number | null;
} {
  if (chronologicalRows.length === 0) {
    return {
      previousDate: null,
      previousNav: null,
      dayChange: null,
      dayChangePct: null,
      inceptionNav: 0,
      totalReturnPct: null,
      cagr1yPct: null,
      maxDrawdownPct: null,
      annualizedVolatilityPct: null,
    };
  }

  const first = chronologicalRows[0];
  const latest = chronologicalRows[chronologicalRows.length - 1];
  const previous = chronologicalRows.length >= 2 ? chronologicalRows[chronologicalRows.length - 2] : null;

  const dayChange =
    previous && Number.isFinite(previous.nav)
      ? roundTo(latest.nav - previous.nav, 4)
      : null;
  const dayChangePct =
    previous && previous.nav > 0
      ? roundTo(((latest.nav - previous.nav) / previous.nav) * 100, 4)
      : null;

  const totalReturnPct =
    first.nav > 0
      ? roundTo(((latest.nav - first.nav) / first.nav) * 100, 2)
      : null;

  // Compute 1Y annualized CAGR only when real observation window spans >= 300 calendar days
  let cagr1yPct: number | null = null;
  const firstMs = Date.parse(`${first.date}T00:00:00Z`);
  const latestMs = Date.parse(`${latest.date}T00:00:00Z`);
  if (Number.isFinite(firstMs) && Number.isFinite(latestMs) && latestMs > firstMs && first.nav > 0) {
    const calendarDays = (latestMs - firstMs) / (1000 * 60 * 60 * 24);
    if (calendarDays >= 300) {
      const years = calendarDays / 365.25;
      const ratio = latest.nav / first.nav;
      if (ratio > 0) {
        cagr1yPct = roundTo((Math.pow(ratio, 1 / years) - 1) * 100, 2);
      }
    }
  }

  // Max peak-to-trough drawdown across real NAV series
  let peak = chronologicalRows[0].nav;
  let maxDrawdown = 0;
  for (const row of chronologicalRows) {
    if (row.nav > peak) peak = row.nav;
    if (peak > 0) {
      const dd = ((row.nav - peak) / peak) * 100;
      if (dd < maxDrawdown) maxDrawdown = dd;
    }
  }
  const maxDrawdownPct = chronologicalRows.length >= 2 ? roundTo(maxDrawdown, 2) : null;

  // Annualized daily return volatility (sqrt(252) * sample stdev) when >= 10 daily returns exist
  let annualizedVolatilityPct: number | null = null;
  const dailyReturns: number[] = [];
  for (let i = 1; i < chronologicalRows.length; i += 1) {
    const prevNav = chronologicalRows[i - 1].nav;
    const currNav = chronologicalRows[i].nav;
    if (prevNav > 0 && Number.isFinite(currNav)) {
      dailyReturns.push((currNav - prevNav) / prevNav);
    }
  }
  if (dailyReturns.length >= 10) {
    const mean = dailyReturns.reduce((acc, r) => acc + r, 0) / dailyReturns.length;
    const variance =
      dailyReturns.reduce((acc, r) => acc + (r - mean) ** 2, 0) / (dailyReturns.length - 1);
    annualizedVolatilityPct = roundTo(Math.sqrt(variance) * Math.sqrt(252) * 100, 2);
  }

  return {
    previousDate: previous ? previous.date : null,
    previousNav: previous ? previous.nav : null,
    dayChange,
    dayChangePct,
    inceptionNav: first.nav,
    totalReturnPct,
    cagr1yPct,
    maxDrawdownPct,
    annualizedVolatilityPct,
  };
}

const LARGE_DB_ROW_THRESHOLD = 1_000_000;
const MAX_SCHEME_HISTORY_META_CACHE = 1000;

interface CachedSchemeHistoryMeta {
  scheme_code: number;
  scheme_name: string;
  isin: string | null;
  source: string;
  totalRows: number;
}

export class NavDatabaseService {
  private db: Database.Database | null = null;
  private readonly config: NavDatabaseConfig;
  private seededFromSql = false;
  private cachedStatus: NavDatabaseStatus | null = null;
  private largeDbFlag: boolean | null = null;
  private schemaModeCache: 'normalized' | 'legacy' | 'none' | null = null;
  private schemeCatalogLookup: NavSchemeCatalogLookup | null = null;
  private readonly historyMetaCache = new Map<number, CachedSchemeHistoryMeta>();

  constructor(options: NavDatabaseInitOptions = {}) {
    const logger = options.logger ?? console;
    this.schemeCatalogLookup = options.schemeCatalogLookup ?? null;
    this.config = resolveNavDatabaseConfig(options);

    if (this.config.mode === 'unconfigured' || !this.config.dbPath) {
      logger.warn(
        '[navDatabase] DATABASE_PATH is not set in production and no local amfi_nav_dev.db was found.'
      );
      return;
    }

    if (this.config.mode === 'external') {
      if (!fs.existsSync(this.config.dbPath)) {
        throw new Error(
          `DATABASE_PATH points to a SQLite database file that does not exist: ${this.config.dbPath}`
        );
      }
      this.db = new Database(this.config.dbPath, { readonly: true, fileMustExist: true });
      this.db.pragma('mmap_size = 536870912');
      this.db.pragma('cache_size = -65536');
      this.db.pragma('temp_store = MEMORY');
      const status = this.getStatus();
      logger.info(
        `[navDatabase] Connected directly to existing SQLite DB at ${this.config.dbPath} (${status.totalRows} rows across ${status.distinctSchemes} schemes).`
      );
      return;
    }

    // Development mode: create ./amfi_nav_dev.db on startup and execute amfi_nav_dev.sql if nav_master is missing or empty
    const parentDir = path.dirname(this.config.dbPath);
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true });
    }

    this.db = new Database(this.config.dbPath);
    const hasTable = this.hasNavMasterTable();
    const existingCount = hasTable ? this.countNavMasterRows() : 0;

    if (!hasTable || existingCount === 0) {
      if (!this.config.sqlSeedPath || !fs.existsSync(this.config.sqlSeedPath)) {
        throw new Error(
          `Cannot seed development SQLite DB (${this.config.dbPath}): amfi_nav_dev.sql not found.`
        );
      }
      const sqlScript = fs.readFileSync(this.config.sqlSeedPath, 'utf-8');
      if (hasTable && existingCount === 0) {
        this.db.exec('DROP TABLE IF EXISTS nav_master;');
      }
      this.db.exec(sqlScript);
      this.schemaModeCache = null;
      this.seededFromSql = true;
      const status = this.getStatus();
      logger.info(
        `[navDatabase] Initialized dev SQLite DB at ${this.config.dbPath} from ${path.basename(
          this.config.sqlSeedPath
        )} (${status.totalRows} rows across ${status.distinctSchemes} schemes).`
      );
    } else {
      const status = this.getStatus();
      logger.info(
        `[navDatabase] Reusing existing dev SQLite DB at ${this.config.dbPath} (${status.totalRows} rows across ${status.distinctSchemes} schemes).`
      );
    }
  }

  private getSchemaMode(): 'normalized' | 'legacy' | 'none' {
    if (this.schemaModeCache !== null) return this.schemaModeCache;
    if (!this.db) return 'none';
    const tables = new Set(
      (
        this.db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('schemes', 'nav_daily', 'nav_master')")
          .all() as Array<{ name: string }>
      ).map((r) => r.name)
    );
    if (tables.has('schemes') && tables.has('nav_daily')) {
      this.schemaModeCache = 'normalized';
      return 'normalized';
    }
    if (tables.has('nav_master')) {
      this.schemaModeCache = 'legacy';
      return 'legacy';
    }
    return 'none';
  }

  private hasNavMasterTable(): boolean {
    return this.getSchemaMode() !== 'none';
  }

  private countNavMasterRows(): number {
    if (!this.db) return 0;
    if (this.getSchemaMode() === 'normalized') {
      const row = this.db.prepare('SELECT COALESCE(SUM(obs_count), 0) as cnt FROM schemes').get() as
        | { cnt: number }
        | undefined;
      return row?.cnt ?? 0;
    }
    if (this.getSchemaMode() !== 'legacy') return 0;
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM nav_master').get() as
      | { cnt: number }
      | undefined;
    return row?.cnt ?? 0;
  }

  public setSchemeCatalogLookup(lookup: NavSchemeCatalogLookup | null): void {
    this.schemeCatalogLookup = lookup;
  }

  private isLargeDb(): boolean {
    if (this.getSchemaMode() === 'normalized') return false;
    if (this.largeDbFlag !== null) return this.largeDbFlag;
    if (!this.db || this.getSchemaMode() !== 'legacy') return false;
    const row = this.db.prepare('SELECT MAX(rowid) AS maxRowId FROM nav_master').get() as
      | { maxRowId: number | null }
      | undefined;
    this.largeDbFlag = (row?.maxRowId ?? 0) > LARGE_DB_ROW_THRESHOLD;
    return this.largeDbFlag;
  }

  private hydrateSchemeSummariesByCodes(schemeCodes: number[]): NavMasterSchemeSummary[] {
    if (!this.db || schemeCodes.length === 0) return [];
    if (this.getSchemaMode() === 'normalized') {
      const stmt = this.db.prepare(
        `SELECT scheme_code, scheme_name, isin, "source" AS source,
                latest_date, latest_nav, earliest_date, obs_count AS observation_count
         FROM schemes
         WHERE scheme_code = ?`
      );
      const out: NavMasterSchemeSummary[] = [];
      for (const code of schemeCodes) {
        const row = stmt.get(code) as NavMasterSchemeSummary | undefined;
        if (row) out.push(row);
      }
      return out;
    }
    const latestStmt = this.db.prepare(
      `SELECT scheme_code, scheme_name, isin, "source" AS source, date AS latest_date, nav AS latest_nav
       FROM nav_master
       WHERE scheme_code = ?
       ORDER BY date DESC
       LIMIT 1`
    );
    const aggStmt = this.db.prepare(
      `SELECT MIN(date) AS earliest_date, COUNT(*) AS observation_count
       FROM nav_master
       WHERE scheme_code = ?`
    );

    const summaries: NavMasterSchemeSummary[] = [];
    for (const code of schemeCodes) {
      const latest = latestStmt.get(code) as
        | {
            scheme_code: number;
            scheme_name: string;
            isin: string | null;
            source: string;
            latest_date: string;
            latest_nav: number;
          }
        | undefined;
      if (!latest) continue;
      const agg = aggStmt.get(code) as
        | { earliest_date: string; observation_count: number }
        | undefined;
      summaries.push({
        scheme_code: latest.scheme_code,
        scheme_name: latest.scheme_name,
        isin: latest.isin,
        source: latest.source,
        latest_date: latest.latest_date,
        latest_nav: latest.latest_nav,
        earliest_date: agg?.earliest_date ?? latest.latest_date,
        observation_count: agg?.observation_count ?? 1,
      });
    }
    return summaries;
  }

  public isConnected(): boolean {
    return this.db !== null && this.hasNavMasterTable();
  }

  public getStatus(): NavDatabaseStatus {
    if (!this.db || !this.hasNavMasterTable()) {
      return {
        connected: false,
        mode: this.config.mode,
        dbPath: this.config.dbPath,
        seededFromSql: this.seededFromSql,
        totalRows: 0,
        distinctSchemes: 0,
        earliestDate: null,
        latestDate: null,
        sources: [],
      };
    }

    if (this.cachedStatus) {
      return this.cachedStatus;
    }

    if (this.getSchemaMode() === 'normalized') {
      const stats = this.db
        .prepare(
          `SELECT
            COUNT(*) AS distinctSchemes,
            COALESCE(SUM(obs_count), 0) AS totalRows,
            MIN(earliest_date) AS earliestDate,
            MAX(latest_date) AS latestDate
           FROM schemes`
        )
        .get() as {
        distinctSchemes: number;
        totalRows: number;
        earliestDate: string | null;
        latestDate: string | null;
      };
      const sourceRows = this.db
        .prepare('SELECT DISTINCT "source" AS source FROM schemes WHERE "source" IS NOT NULL ORDER BY "source"')
        .all() as Array<{ source: string }>;
      this.cachedStatus = {
        connected: true,
        mode: this.config.mode,
        dbPath: this.config.dbPath,
        seededFromSql: this.seededFromSql,
        totalRows: stats?.totalRows ?? 0,
        distinctSchemes: stats?.distinctSchemes ?? 0,
        earliestDate: stats?.earliestDate ?? null,
        latestDate: stats?.latestDate ?? null,
        sources: sourceRows.map((r) => r.source),
      };
      return this.cachedStatus;
    }

    if (this.isLargeDb()) {
      const rowInfo = this.db.prepare('SELECT MAX(rowid) AS maxRowId FROM nav_master').get() as
        | { maxRowId: number | null }
        | undefined;
      const minDateRow = this.db
        .prepare('SELECT date FROM nav_master ORDER BY date ASC LIMIT 1')
        .get() as { date?: string } | undefined;
      const maxDateRow = this.db
        .prepare('SELECT date, "source" AS source FROM nav_master ORDER BY date DESC LIMIT 1')
        .get() as { date?: string; source?: string } | undefined;
      const firstSourceRow = this.db
        .prepare('SELECT "source" AS source FROM nav_master WHERE rowid = 1')
        .get() as { source?: string } | undefined;
      const sources = Array.from(
        new Set(
          [firstSourceRow?.source, maxDateRow?.source].filter(
            (s): s is string => typeof s === 'string' && s.length > 0
          )
        )
      ).sort();

      // shortcut: omit COUNT(DISTINCT scheme_code) & full-table SELECT DISTINCT source on >1M rows to keep health <500ms
      this.cachedStatus = {
        connected: true,
        mode: this.config.mode,
        dbPath: this.config.dbPath,
        seededFromSql: this.seededFromSql,
        totalRows: rowInfo?.maxRowId ?? 0,
        distinctSchemes: 0,
        earliestDate: minDateRow?.date ?? null,
        latestDate: maxDateRow?.date ?? null,
        sources,
      };
      return this.cachedStatus;
    }

    const stats = this.db
      .prepare(
        `SELECT
          COUNT(*) AS totalRows,
          COUNT(DISTINCT scheme_code) AS distinctSchemes,
          MIN(date) AS earliestDate,
          MAX(date) AS latestDate
         FROM nav_master`
      )
      .get() as {
      totalRows: number;
      distinctSchemes: number;
      earliestDate: string | null;
      latestDate: string | null;
    };

    const sourceRows = this.db
      .prepare('SELECT DISTINCT "source" AS source FROM nav_master WHERE "source" IS NOT NULL ORDER BY "source"')
      .all() as Array<{ source: string }>;

    this.cachedStatus = {
      connected: true,
      mode: this.config.mode,
      dbPath: this.config.dbPath,
      seededFromSql: this.seededFromSql,
      totalRows: stats?.totalRows ?? 0,
      distinctSchemes: stats?.distinctSchemes ?? 0,
      earliestDate: stats?.earliestDate ?? null,
      latestDate: stats?.latestDate ?? null,
      sources: sourceRows.map((r) => r.source),
    };
    return this.cachedStatus;
  }

  public listSchemes(limit = 50, offset = 0): NavMasterSchemeSummary[] {
    if (!this.db || !this.hasNavMasterTable()) return [];
    const safeLimit = Number.isFinite(limit) ? Math.min(250, Math.max(1, Math.floor(limit))) : 50;
    const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;

    if (this.getSchemaMode() === 'normalized') {
      return this.db
        .prepare(
          `SELECT scheme_code, scheme_name, isin, "source" AS source,
                  latest_date, latest_nav, earliest_date, obs_count AS observation_count
           FROM schemes
           ORDER BY scheme_code ASC
           LIMIT ? OFFSET ?`
        )
        .all(safeLimit, safeOffset) as NavMasterSchemeSummary[];
    }

    const codeRows = this.db
      .prepare(
        `SELECT DISTINCT scheme_code
         FROM nav_master
         ORDER BY scheme_code ASC
         LIMIT ? OFFSET ?`
      )
      .all(safeLimit, safeOffset) as Array<{ scheme_code: number }>;

    return this.hydrateSchemeSummariesByCodes(codeRows.map((r) => r.scheme_code));
  }

  public searchSchemes(query: string, limit = 25): NavMasterSchemeSummary[] {
    if (!this.db || !this.hasNavMasterTable()) return [];
    const trimmed = query.trim();
    if (!trimmed) {
      return this.listSchemes(limit, 0);
    }

    const safeLimit = Number.isFinite(limit) ? Math.min(100, Math.max(1, Math.floor(limit))) : 25;

    if (this.getSchemaMode() === 'normalized') {
      const escaped = trimmed.toLowerCase().replace(/[\\%_]/g, (ch) => `\\${ch}`);
      const likePattern = `%${escaped}%`;
      const numericCode = /^\d+$/.test(trimmed) ? Number(trimmed) : -1;
      return this.db
        .prepare(
          `SELECT scheme_code, scheme_name, isin, "source" AS source,
                  latest_date, latest_nav, earliest_date, obs_count AS observation_count
           FROM schemes
           WHERE scheme_code = ?
              OR LOWER(scheme_name) LIKE ? ESCAPE '\\'
              OR LOWER(COALESCE(isin, '')) LIKE ? ESCAPE '\\'
           ORDER BY
             CASE WHEN scheme_code = ? THEN 0 ELSE 1 END,
             scheme_code ASC
           LIMIT ?`
        )
        .all(numericCode, likePattern, likePattern, numericCode, safeLimit) as NavMasterSchemeSummary[];
    }

    if (this.isLargeDb()) {
      if (/^\d+$/.test(trimmed)) {
        return this.hydrateSchemeSummariesByCodes([Number(trimmed)]);
      }
      const mappedCodes = this.schemeCatalogLookup?.searchSchemeCodes?.(trimmed, safeLimit) ?? [];
      if (mappedCodes.length > 0) {
        return this.hydrateSchemeSummariesByCodes(mappedCodes.slice(0, safeLimit));
      }
      return [];
    }

    const escaped = trimmed.toLowerCase().replace(/[\\%_]/g, (ch) => `\\${ch}`);
    const likePattern = `%${escaped}%`;
    const numericCode = /^\d+$/.test(trimmed) ? Number(trimmed) : -1;

    const rows = this.db
      .prepare(
        `WITH matched_codes AS (
           SELECT DISTINCT scheme_code
           FROM nav_master
           WHERE scheme_code = ?
              OR LOWER(scheme_name) LIKE ? ESCAPE '\\'
              OR LOWER(COALESCE(isin, '')) LIKE ? ESCAPE '\\'
         ),
         agg AS (
           SELECT
             n.scheme_code,
             MIN(n.date) AS earliest_date,
             MAX(n.date) AS latest_date,
             COUNT(*) AS observation_count
           FROM nav_master n
           JOIN matched_codes m ON m.scheme_code = n.scheme_code
           GROUP BY n.scheme_code
         )
         SELECT
           n.scheme_code,
           n.scheme_name,
           n.isin,
           n."source" AS source,
           a.latest_date,
           n.nav AS latest_nav,
           a.earliest_date,
           a.observation_count
         FROM agg a
         JOIN nav_master n
           ON n.scheme_code = a.scheme_code AND n.date = a.latest_date
         GROUP BY n.scheme_code
         ORDER BY
           CASE WHEN n.scheme_code = ? THEN 0 ELSE 1 END,
           n.scheme_code ASC
         LIMIT ?`
      )
      .all(numericCode, likePattern, likePattern, numericCode, safeLimit) as NavMasterSchemeSummary[];

    return rows;
  }

  private resolveSchemeCode(codeOrIsin: string): number | null {
    if (!this.db || !this.hasNavMasterTable()) return null;
    const key = codeOrIsin.trim();
    if (!key) return null;

    if (this.getSchemaMode() === 'normalized') {
      if (/^\d+$/.test(key)) {
        const code = Number(key);
        const exists = this.db
          .prepare('SELECT scheme_code FROM schemes WHERE scheme_code = ? LIMIT 1')
          .get(code) as { scheme_code?: number } | undefined;
        return exists?.scheme_code ?? null;
      }
      const byIsin = this.db
        .prepare('SELECT scheme_code FROM schemes WHERE isin = UPPER(?) LIMIT 1')
        .get(key) as { scheme_code?: number } | undefined;
      if (byIsin?.scheme_code !== undefined) return byIsin.scheme_code;

      const mappedCode = this.schemeCatalogLookup?.resolveSchemeCodeByIsinOrName?.(key) ?? null;
      if (mappedCode !== null) {
        const exists = this.db
          .prepare('SELECT scheme_code FROM schemes WHERE scheme_code = ? LIMIT 1')
          .get(mappedCode) as { scheme_code?: number } | undefined;
        if (exists?.scheme_code !== undefined) return exists.scheme_code;
      }
      return null;
    }

    if (/^\d+$/.test(key)) {
      const code = Number(key);
      const exists = this.db
        .prepare('SELECT scheme_code FROM nav_master WHERE scheme_code = ? LIMIT 1')
        .get(code) as { scheme_code?: number } | undefined;
      return exists?.scheme_code ?? null;
    }

    const mappedCode = this.schemeCatalogLookup?.resolveSchemeCodeByIsinOrName?.(key) ?? null;
    if (mappedCode !== null) {
      const exists = this.db
        .prepare('SELECT scheme_code FROM nav_master WHERE scheme_code = ? LIMIT 1')
        .get(mappedCode) as { scheme_code?: number } | undefined;
      if (exists?.scheme_code !== undefined) return exists.scheme_code;
    }

    if (this.isLargeDb()) {
      return null;
    }

    const byIsin = this.db
      .prepare('SELECT scheme_code FROM nav_master WHERE UPPER(isin) = UPPER(?) LIMIT 1')
      .get(key) as { scheme_code?: number } | undefined;
    return byIsin?.scheme_code ?? null;
  }

  public getSchemeDetail(codeOrIsin: string): NavMasterSchemeDetail | null {
    if (!this.db || !this.hasNavMasterTable()) return null;
    const schemeCode = this.resolveSchemeCode(codeOrIsin);
    if (schemeCode === null) return null;

    let rows: NavMasterRow[];
    if (this.getSchemaMode() === 'normalized') {
      const meta = this.db
        .prepare('SELECT scheme_code, scheme_name, isin, "source" AS source FROM schemes WHERE scheme_code = ?')
        .get(schemeCode) as
        | { scheme_code: number; scheme_name: string; isin: string | null; source: string }
        | undefined;
      if (!meta) return null;
      const pts = this.db
        .prepare('SELECT date_ymd, nav FROM nav_daily WHERE scheme_code = ? ORDER BY date_ymd ASC')
        .all(schemeCode) as Array<{ date_ymd: number; nav: number }>;
      rows = pts.map((p) => ({
        scheme_code: meta.scheme_code,
        date: ymdIntToIsoDate(p.date_ymd),
        nav: p.nav,
        scheme_name: meta.scheme_name,
        isin: meta.isin,
        source: meta.source,
      }));
    } else {
      rows = this.db
        .prepare(
          `SELECT scheme_code, date, nav, scheme_name, isin, "source" AS source
           FROM nav_master
           WHERE scheme_code = ?
           ORDER BY date ASC`
        )
        .all(schemeCode) as NavMasterRow[];
    }

    if (rows.length === 0) return null;

    const latest = rows[rows.length - 1];
    const earliest = rows[0];
    const metrics = computeNavMetricsFromSeries(rows);

    return {
      scheme_code: latest.scheme_code,
      scheme_name: latest.scheme_name,
      isin: latest.isin,
      source: latest.source,
      latest_date: latest.date,
      latest_nav: latest.nav,
      earliest_date: earliest.date,
      observation_count: rows.length,
      previous_date: metrics.previousDate,
      previous_nav: metrics.previousNav,
      day_change: metrics.dayChange,
      day_change_pct: metrics.dayChangePct,
      inception_nav: metrics.inceptionNav,
      total_return_pct: metrics.totalReturnPct,
      cagr_1y_pct: metrics.cagr1yPct,
      max_drawdown_pct: metrics.maxDrawdownPct,
      annualized_volatility_pct: metrics.annualizedVolatilityPct,
    };
  }

  private getSchemeHistoryMeta(schemeCode: number): CachedSchemeHistoryMeta | null {
    if (!this.db) return null;
    const cached = this.historyMetaCache.get(schemeCode);
    if (cached) {
      this.historyMetaCache.delete(schemeCode);
      this.historyMetaCache.set(schemeCode, cached);
      return cached;
    }
    if (this.getSchemaMode() === 'normalized') {
      const row = this.db
        .prepare(
          'SELECT scheme_code, scheme_name, isin, "source" AS source, obs_count AS totalRows FROM schemes WHERE scheme_code = ?'
        )
        .get(schemeCode) as CachedSchemeHistoryMeta | undefined;
      if (!row) return null;
      if (this.historyMetaCache.size >= MAX_SCHEME_HISTORY_META_CACHE) {
        const oldest = this.historyMetaCache.keys().next().value;
        if (oldest !== undefined) this.historyMetaCache.delete(oldest);
      }
      this.historyMetaCache.set(schemeCode, row);
      return row;
    }
    const latest = this.db
      .prepare(
        `SELECT scheme_code, scheme_name, isin, "source" AS source
         FROM nav_master
         WHERE scheme_code = ?
         ORDER BY date DESC
         LIMIT 1`
      )
      .get(schemeCode) as
      | { scheme_code: number; scheme_name: string; isin: string | null; source: string }
      | undefined;
    if (!latest) return null;
    const countRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM nav_master WHERE scheme_code = ?')
      .get(schemeCode) as { cnt: number } | undefined;
    const meta: CachedSchemeHistoryMeta = {
      scheme_code: latest.scheme_code,
      scheme_name: latest.scheme_name,
      isin: latest.isin,
      source: latest.source,
      totalRows: countRow?.cnt ?? 0,
    };
    if (this.historyMetaCache.size >= MAX_SCHEME_HISTORY_META_CACHE) {
      const oldest = this.historyMetaCache.keys().next().value;
      if (oldest !== undefined) this.historyMetaCache.delete(oldest);
    }
    this.historyMetaCache.set(schemeCode, meta);
    return meta;
  }

  public getSchemeHistory(
    codeOrIsin: string,
    options: {
      startDate?: string;
      endDate?: string;
      page?: number;
      pageSize?: number;
    } = {}
  ): NavMasterHistoryResult | null {
    if (!this.db || !this.hasNavMasterTable()) return null;
    const schemeCode = this.resolveSchemeCode(codeOrIsin);
    if (schemeCode === null) return null;

    const rawPage = Number(options.page ?? 1);
    const rawPageSize = Number(options.pageSize ?? 30);
    const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
    const pageSize = Number.isFinite(rawPageSize)
      ? Math.min(2000, Math.max(1, Math.floor(rawPageSize)))
      : 30;
    const startIdx = (page - 1) * pageSize;

    const meta = this.getSchemeHistoryMeta(schemeCode);
    if (!meta) return null;

    if (this.getSchemaMode() === 'normalized') {
      const whereParts = ['scheme_code = ?'];
      const whereParams: Array<number> = [schemeCode];
      const startYmd = options.startDate ? isoDateToYmdInt(options.startDate) : null;
      const endYmd = options.endDate ? isoDateToYmdInt(options.endDate) : null;
      if (startYmd !== null) {
        whereParts.push('date_ymd >= ?');
        whereParams.push(startYmd);
      }
      if (endYmd !== null) {
        whereParts.push('date_ymd <= ?');
        whereParams.push(endYmd);
      }
      const whereSql = whereParts.join(' AND ');
      const total =
        startYmd !== null || endYmd !== null
          ? ((
              this.db
                .prepare(`SELECT COUNT(*) AS cnt FROM nav_daily WHERE ${whereSql}`)
                .get(...whereParams) as { cnt: number } | undefined
            )?.cnt ?? 0)
          : meta.totalRows;

      if (total === 0) {
        return {
          scheme_code: meta.scheme_code,
          scheme_name: meta.scheme_name,
          isin: meta.isin,
          source: meta.source,
          total: 0,
          page,
          page_size: pageSize,
          has_more: false,
          data: [],
        };
      }

      const rowsDesc = this.db
        .prepare(
          `SELECT date_ymd, nav
           FROM nav_daily
           WHERE ${whereSql}
           ORDER BY date_ymd DESC
           LIMIT ? OFFSET ?`
        )
        .all(...whereParams, pageSize + 1, startIdx) as Array<{ date_ymd: number; nav: number }>;

      const pageRows = rowsDesc.slice(0, pageSize);
      const data: NavMasterHistoryPoint[] = pageRows.map((row, idx) => {
        const prev = rowsDesc[idx + 1] ?? null;
        const dayChangePct =
          prev && prev.nav > 0 ? roundTo(((row.nav - prev.nav) / prev.nav) * 100, 4) : null;
        return {
          nav_date: ymdIntToIsoDate(row.date_ymd),
          nav: row.nav,
          day_change_pct: dayChangePct,
        };
      });

      return {
        scheme_code: meta.scheme_code,
        scheme_name: meta.scheme_name,
        isin: meta.isin,
        source: meta.source,
        total,
        page,
        page_size: pageSize,
        has_more: startIdx + pageSize < total,
        data,
      };
    }

    const whereParts = ['scheme_code = ?'];
    const whereParams: Array<number | string> = [schemeCode];
    if (options.startDate) {
      whereParts.push('date >= ?');
      whereParams.push(options.startDate);
    }
    if (options.endDate) {
      whereParts.push('date <= ?');
      whereParams.push(options.endDate);
    }
    const whereSql = whereParts.join(' AND ');

    const total =
      options.startDate || options.endDate
        ? ((
            this.db
              .prepare(`SELECT COUNT(*) AS cnt FROM nav_master WHERE ${whereSql}`)
              .get(...whereParams) as { cnt: number } | undefined
          )?.cnt ?? 0)
        : meta.totalRows;

    if (total === 0) {
      return {
        scheme_code: meta.scheme_code,
        scheme_name: meta.scheme_name,
        isin: meta.isin,
        source: meta.source,
        total: 0,
        page,
        page_size: pageSize,
        has_more: false,
        data: [],
      };
    }

    // Fetch one extra lookback row so day_change_pct is exact on the oldest item in the page
    const rowsDesc = this.db
      .prepare(
        `SELECT date, nav
         FROM nav_master
         WHERE ${whereSql}
         ORDER BY date DESC
         LIMIT ? OFFSET ?`
      )
      .all(...whereParams, pageSize + 1, startIdx) as Array<{ date: string; nav: number }>;

    const pageRows = rowsDesc.slice(0, pageSize);
    const data: NavMasterHistoryPoint[] = pageRows.map((row, idx) => {
      const prev = rowsDesc[idx + 1] ?? null;
      const dayChangePct =
        prev && prev.nav > 0 ? roundTo(((row.nav - prev.nav) / prev.nav) * 100, 4) : null;
      return {
        nav_date: row.date,
        nav: row.nav,
        day_change_pct: dayChangePct,
      };
    });

    return {
      scheme_code: meta.scheme_code,
      scheme_name: meta.scheme_name,
      isin: meta.isin,
      source: meta.source,
      total,
      page,
      page_size: pageSize,
      has_more: startIdx + pageSize < total,
      data,
    };
  }

  public close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
    this.cachedStatus = null;
    this.largeDbFlag = null;
    this.schemaModeCache = null;
    this.historyMetaCache.clear();
  }
}

let sharedNavDatabase: NavDatabaseService | null = null;

export function initNavDatabase(options?: NavDatabaseInitOptions): NavDatabaseService {
  if (!sharedNavDatabase) {
    sharedNavDatabase = new NavDatabaseService(options);
  }
  return sharedNavDatabase;
}

export function getNavDatabase(): NavDatabaseService | null {
  return sharedNavDatabase;
}

export function closeNavDatabase(): void {
  if (sharedNavDatabase) {
    sharedNavDatabase.close();
    sharedNavDatabase = null;
  }
}
