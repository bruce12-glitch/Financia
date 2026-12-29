import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { SCREENER_FUNDS } from '../../frontend/utils/screenerEngine.ts';
import {
  runDataHygieneAudit,
  type HygieneStatus,
  type HygieneSummaryReport,
  type SchemeHygieneRecord,
} from '../../server/dataHygieneEngine.ts';
import type { CompiledScreenerQuery } from '../../server/sqlAstCompiler.ts';
import { parseBoolFlag, parseCsvRows, parseNullableFloat } from './csvParser.ts';
import {
  computeRiskMetricsFromNav,
  computeTrailingReturns,
  type NavSeriesPoint,
} from '../services/terminalAnalyticsService.ts';

export interface HoldingsQueryParams {
  fundCode?: string;
  category?: string;
  monthEnd?: string;
  assetGroup?: string;
  q?: string;
  aggregated?: boolean;
  limit?: number;
  offset?: number;
}

export interface TerminalSchemeRecord {
  scheme_code: string;
  isin: string | null;
  isin2: string | null;
  scheme_name: string;
  amc: string;
  instrument_type: string;
  asset_class: string;
  sub_category: string;
  plan_type: string;
  option_type: string;
  nav: number;
  nav_date: string;
  is_active: number;
  fund_aum_cr: number | null;
  ter_direct: number | null;
  ter_regular: number | null;
  riskometer: string | null;
  benchmark: string | null;
  fund_managers: string | null;
  exit_load: string | null;
  inception_date: string | null;
  cagr_1y?: number | null;
  cagr_3y?: number | null;
  cagr_5y?: number | null;
  benchmark_3y?: number | null;
  sharpe?: number | null;
  max_drawdown?: number | null;
  hygiene_status?: HygieneStatus;
  hygiene_reason?: string | null;
  latest_nav_date?: string | null;
  business_days_stale?: number;
  sebi_2026_category?: string | null;
  lifecycle_maturity_year?: number | null;
}

export interface SchemeLiquidityStressRow {
  scheme_code: string;
  disclosure_month: string;
  days_liq_25_normal: number;
  days_liq_50_normal: number;
  days_liq_25_stressed: number;
  days_liq_50_stressed: number;
  top20_impact_cost_bps: number;
  top10_investor_pct: number;
  portfolio_pe: number | null;
  benchmark_pe: number | null;
  updated_at: string;
}

export interface PortfolioXrayBatchHolding {
  isin: string | null;
  securityName: string;
  sector: string | null;
  assetClass: string | null;
  weightPct: number;
  monthEnd: string | null;
}

export interface PortfolioXrayBatchResult {
  schemesByCode: Record<string, TerminalSchemeRecord>;
  holdingsByCode: Record<string, PortfolioXrayBatchHolding[]>;
  stressByCode: Record<string, SchemeLiquidityStressRow>;
}

export interface HygieneWhitelistEntry {
  scheme_code: string;
  reason: string;
  added_by: string;
  created_at: string;
}

export interface TerminalCatalogStats {
  totalSchemes: number;
  activeSchemes: number;
  etfCount: number;
  indexFundCount: number;
  fofCount: number;
  mutualFundCount: number;
  amcCount: number;
  latestNavDate: string | null;
}

export interface HoldingRow {
  scheme_code: string;
  rank: number;
  name: string;
  isin: string | null;
  sector: string;
  asset_group: string;
  weight_pct: number;
}

export interface CategoryPeerCohort {
  subCategory: string;
  cohortSize: number;
  terValues: number[];
  cagr1yValues: number[];
  cagr3yValues: number[];
  cagr5yValues: number[];
  sharpeValues: number[];
  drawdownValues: number[];
  peers: TerminalSchemeRecord[];
}

export function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export class FinanciaMutualFundDatabase {
  private readonly db: Database.Database;
  private readonly dbPath: string;

  constructor(dbPath?: string) {
    const targetPath = dbPath ?? path.resolve(process.cwd(), 'data', 'financia_terminal_catalog.sqlite');
    this.dbPath = targetPath;
    if (targetPath !== ':memory:') {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    }
    this.db = new Database(targetPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.db.pragma('busy_timeout = 5000');
    this.initSchema();
  }

  public getDbPath(): string {
    return this.dbPath;
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS terminal_schemes (
        scheme_code TEXT PRIMARY KEY,
        isin TEXT,
        isin2 TEXT,
        scheme_name TEXT NOT NULL,
        amc TEXT NOT NULL,
        instrument_type TEXT NOT NULL DEFAULT 'Mutual Fund',
        asset_class TEXT NOT NULL DEFAULT 'Equity',
        sub_category TEXT NOT NULL DEFAULT 'Flexi Cap',
        plan_type TEXT NOT NULL DEFAULT 'Direct',
        option_type TEXT NOT NULL DEFAULT 'Growth',
        nav REAL NOT NULL DEFAULT 0,
        nav_date TEXT NOT NULL DEFAULT '',
        is_active INTEGER NOT NULL DEFAULT 1,
        fund_aum_cr REAL,
        ter_direct REAL,
        ter_regular REAL,
        riskometer TEXT,
        benchmark TEXT,
        fund_managers TEXT,
        exit_load TEXT,
        inception_date TEXT,
        cagr_1y REAL,
        cagr_3y REAL,
        cagr_5y REAL,
        benchmark_3y REAL,
        sharpe REAL,
        max_drawdown REAL
      );

      CREATE INDEX IF NOT EXISTS idx_terminal_schemes_name ON terminal_schemes(scheme_name);
      CREATE INDEX IF NOT EXISTS idx_terminal_schemes_type ON terminal_schemes(instrument_type);
      CREATE INDEX IF NOT EXISTS idx_terminal_schemes_cat ON terminal_schemes(sub_category);
      CREATE INDEX IF NOT EXISTS idx_terminal_schemes_amc ON terminal_schemes(amc);

      CREATE VIRTUAL TABLE IF NOT EXISTS terminal_schemes_fts USING fts5(
        scheme_code,
        scheme_name,
        amc,
        sub_category,
        isin,
        tokenize='unicode61 remove_diacritics 2'
      );

      CREATE TABLE IF NOT EXISTS scheme_hygiene_status (
        scheme_code TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK(status IN ('verified_live', 'stale_nav', 'quarantined')),
        reason TEXT NOT NULL,
        latest_nav_date TEXT,
        business_days_stale INTEGER NOT NULL DEFAULT 0,
        checked_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_scheme_hygiene_status ON scheme_hygiene_status(status);

      CREATE TABLE IF NOT EXISTS scheme_hygiene_whitelist (
        scheme_code TEXT PRIMARY KEY,
        reason TEXT NOT NULL,
        added_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS data_quality_issues (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        issue_type TEXT NOT NULL,
        severity TEXT NOT NULL,
        affected_count INTEGER NOT NULL DEFAULT 0,
        summary TEXT NOT NULL,
        detected_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_data_quality_issues_detected ON data_quality_issues(detected_at);

      CREATE TABLE IF NOT EXISTS scheme_holdings (
        scheme_code TEXT NOT NULL,
        rank INTEGER NOT NULL,
        name TEXT NOT NULL,
        isin TEXT,
        sector TEXT NOT NULL,
        asset_group TEXT NOT NULL DEFAULT 'Equity',
        weight_pct REAL NOT NULL,
        PRIMARY KEY (scheme_code, rank)
      );

      CREATE TABLE IF NOT EXISTS scheme_liquidity_stress (
        scheme_code TEXT PRIMARY KEY,
        disclosure_month TEXT NOT NULL,
        days_liq_25_normal REAL NOT NULL,
        days_liq_50_normal REAL NOT NULL,
        days_liq_25_stressed REAL NOT NULL,
        days_liq_50_stressed REAL NOT NULL,
        top20_impact_cost_bps REAL NOT NULL,
        top10_investor_pct REAL NOT NULL,
        portfolio_pe REAL,
        benchmark_pe REAL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_scheme_liquidity_stress_month
        ON scheme_liquidity_stress(disclosure_month);

      CREATE TABLE IF NOT EXISTS scheme_details (
        scheme_code TEXT PRIMARY KEY,
        isin TEXT,
        scheme_name TEXT,
        fund_name_latest TEXT,
        amc TEXT,
        category_group_clean TEXT,
        category_sub TEXT,
        scheme_plan TEXT,
        is_active INTEGER DEFAULT 1,
        amfi_ssd_fund_id TEXT,
        fund_dedup_flag INTEGER DEFAULT 0,
        amfi_daily_fund_name TEXT,
        amfi_daily_fund_aum_cr_all_plans REAL,
        amfi_daily_aum_date TEXT,
        amfi_daily_riskometer TEXT,
        amfi_daily_benchmark TEXT,
        ssd_fund_managers TEXT,
        ssd_allotment_date TEXT,
        ssd_exit_load TEXT,
        ssd_objective TEXT,
        ter_date TEXT,
        ter_regular REAL,
        ter_direct REAL,
        source TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_scheme_details_ssd_id ON scheme_details(amfi_ssd_fund_id);
      CREATE INDEX IF NOT EXISTS idx_scheme_details_dedup ON scheme_details(fund_dedup_flag);

      CREATE TABLE IF NOT EXISTS portfolio_holdings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fund_code TEXT NOT NULL,
        fund_name TEXT NOT NULL,
        fund_category TEXT,
        month_end TEXT NOT NULL,
        isin TEXT NOT NULL,
        security_name TEXT NOT NULL,
        nse_symbol TEXT,
        market_value_lakh REAL NOT NULL DEFAULT 0,
        quantity REAL DEFAULT 0,
        pct_of_fund REAL DEFAULT 0,
        asset_group TEXT,
        asset_subgroup TEXT,
        mapping_category TEXT,
        mapping_reason TEXT,
        isin_as_filed TEXT,
        instrument_name_as_filed TEXT,
        amfi_ssd_fund_id TEXT,
        isin_type TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_holdings_fund_month ON portfolio_holdings(fund_code, month_end);
      CREATE INDEX IF NOT EXISTS idx_holdings_isin ON portfolio_holdings(isin);
      CREATE INDEX IF NOT EXISTS idx_holdings_nse ON portfolio_holdings(nse_symbol);
      CREATE INDEX IF NOT EXISTS idx_holdings_asset_group ON portfolio_holdings(asset_group);
      CREATE INDEX IF NOT EXISTS idx_holdings_ssd_id ON portfolio_holdings(amfi_ssd_fund_id);

      CREATE VIEW IF NOT EXISTS v_fund_holdings_aggregated AS
      SELECT
        fund_code,
        MAX(fund_name) AS fund_name,
        MAX(fund_category) AS fund_category,
        month_end,
        isin,
        MAX(security_name) AS security_name,
        MAX(nse_symbol) AS nse_symbol,
        ROUND(SUM(market_value_lakh), 5) AS market_value_lakh,
        ROUND(SUM(quantity), 4) AS quantity,
        ROUND(SUM(pct_of_fund), 4) AS pct_of_fund,
        MAX(asset_group) AS asset_group,
        MAX(asset_subgroup) AS asset_subgroup,
        MAX(mapping_category) AS mapping_category,
        MAX(mapping_reason) AS mapping_reason,
        MAX(amfi_ssd_fund_id) AS amfi_ssd_fund_id,
        MAX(isin_type) AS isin_type,
        COUNT(*) AS line_count
      FROM portfolio_holdings
      GROUP BY fund_code, month_end, isin;

      CREATE VIEW IF NOT EXISTS v_dedup_fund_aum AS
      SELECT
        amfi_ssd_fund_id,
        MAX(fund_name_latest) AS fund_name,
        MAX(amc) AS amc,
        MAX(category_group_clean) AS category_group,
        MAX(category_sub) AS category_sub,
        MAX(amfi_daily_fund_aum_cr_all_plans) AS fund_aum_cr,
        MAX(amfi_daily_aum_date) AS aum_date,
        MAX(amfi_daily_riskometer) AS riskometer,
        MAX(amfi_daily_benchmark) AS benchmark,
        MAX(ssd_fund_managers) AS fund_managers,
        MIN(CASE WHEN ter_direct > 0 THEN ter_direct END) AS ter_direct,
        MAX(CASE WHEN ter_regular > 0 THEN ter_regular END) AS ter_regular
      FROM scheme_details
      WHERE fund_dedup_flag = 1
        AND amfi_ssd_fund_id IS NOT NULL
        AND amfi_ssd_fund_id != ''
      GROUP BY amfi_ssd_fund_id;

      CREATE VIEW IF NOT EXISTS v_portfolio_enriched AS
      SELECT
        h.fund_code,
        h.fund_name,
        h.fund_category,
        h.month_end,
        h.isin,
        h.security_name,
        h.nse_symbol,
        h.market_value_lakh,
        h.quantity,
        h.pct_of_fund,
        h.asset_group,
        h.asset_subgroup,
        h.mapping_category,
        h.isin_type,
        h.line_count,
        h.amfi_ssd_fund_id,
        a.amc,
        a.fund_aum_cr,
        a.riskometer,
        a.ter_direct,
        a.ter_regular
      FROM v_fund_holdings_aggregated h
      LEFT JOIN v_dedup_fund_aum a
        ON h.amfi_ssd_fund_id = a.amfi_ssd_fund_id;
    `);

    // Idempotent column migration for existing SQLite catalog databases
    const existingCols = new Set(
      (
        this.db.prepare('PRAGMA table_info(terminal_schemes)').all() as Array<{ name: string }>
      ).map((col) => col.name)
    );
    const quantColumns: ReadonlyArray<readonly [string, string]> = [
      ['cagr_1y', 'REAL'],
      ['cagr_3y', 'REAL'],
      ['cagr_5y', 'REAL'],
      ['benchmark_3y', 'REAL'],
      ['sharpe', 'REAL'],
      ['max_drawdown', 'REAL'],
      ['sebi_2026_category', 'TEXT'],
      ['lifecycle_maturity_year', 'INTEGER'],
    ];
    for (const [colName, colType] of quantColumns) {
      if (!existingCols.has(colName)) {
        this.db.exec(`ALTER TABLE terminal_schemes ADD COLUMN ${colName} ${colType}`);
      }
    }
    this.db.exec(
      `CREATE INDEX IF NOT EXISTS idx_terminal_schemes_sebi2026 ON terminal_schemes(sebi_2026_category);`
    );

    // Recreate catalog view so it always reflects the latest columns + hygiene status join
    this.db.exec(`
      DROP VIEW IF EXISTS fund_terminal_catalog;
      CREATE VIEW fund_terminal_catalog AS
      SELECT
        t.scheme_code,
        t.isin,
        t.isin2,
        t.scheme_name,
        t.amc,
        t.instrument_type,
        t.asset_class,
        t.sub_category,
        t.plan_type,
        t.option_type,
        t.nav,
        t.nav_date,
        t.is_active,
        t.fund_aum_cr,
        t.ter_direct,
        t.ter_regular,
        t.riskometer,
        t.benchmark,
        t.fund_managers,
        t.exit_load,
        t.inception_date,
        t.cagr_1y,
        t.cagr_3y,
        t.cagr_5y,
        t.benchmark_3y,
        t.sharpe,
        t.max_drawdown,
        t.sebi_2026_category,
        t.lifecycle_maturity_year,
        COALESCE(h.status, 'verified_live') AS hygiene_status,
        COALESCE(h.reason, 'Active NAV verified against latest AMFI feed') AS hygiene_reason,
        COALESCE(h.latest_nav_date, t.nav_date) AS latest_nav_date,
        COALESCE(h.business_days_stale, 0) AS business_days_stale
      FROM terminal_schemes t
      LEFT JOIN scheme_hygiene_status h
        ON t.scheme_code = h.scheme_code;
    `);

    const detailsCount = (
      this.db.prepare('SELECT COUNT(*) AS cnt FROM scheme_details').get() as { cnt: number }
    ).cnt;
    const terminalCount = (
      this.db.prepare('SELECT COUNT(*) AS cnt FROM terminal_schemes').get() as { cnt: number }
    ).cnt;

    // Backfill Wave 3 quant metrics only on legacy seeded databases (never overwrite scheme_details-hydrated nulls)
    if (detailsCount === 0) {
      const quantCoverage = this.db
        .prepare(
          'SELECT COUNT(*) AS total, COUNT(cagr_3y) AS with_cagr FROM terminal_schemes'
        )
        .get() as { total: number; with_cagr: number };
      if (quantCoverage.total > 0 && quantCoverage.with_cagr === 0) {
        this.seedFromScreenerUniverse();
      }
    }

    // Hydrate all 11,490+ AMFI schemes from scheme_details + portfolio_holdings whenever unhydrated
    if (detailsCount > 0 && terminalCount < Math.min(detailsCount, 500)) {
      this.hydrateFromSchemeDetails();
    } else {
      const ftsCount = (
        this.db.prepare('SELECT COUNT(*) AS cnt FROM terminal_schemes_fts').get() as { cnt: number }
      ).cnt;
      if (terminalCount > 0 && ftsCount < terminalCount) {
        this.rebuildSearchFtsIndex();
      }
    }

    // Idempotently seed SEBI 2026 liquidity stress disclosures for eligible Small/Mid Cap & Debt funds
    this.seedLiquidityStressDefaults();
  }

  public isTerminalCatalogEmpty(): boolean {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM terminal_schemes').get() as { cnt: number };
    return (row?.cnt ?? 0) === 0;
  }

  public isHygieneStatusEmpty(): boolean {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM scheme_hygiene_status').get() as { cnt: number };
    return (row?.cnt ?? 0) === 0;
  }

  public runHygieneAudit(options?: { referenceDate?: string }): HygieneSummaryReport {
    return runDataHygieneAudit(this.db, options);
  }

  public getHygieneSummary(): HygieneSummaryReport {
    if (this.isHygieneStatusEmpty() && !this.isTerminalCatalogEmpty()) {
      return this.runHygieneAudit();
    }

    const counts = this.db
      .prepare(
        `SELECT
          COUNT(*) AS totalChecked,
          SUM(CASE WHEN status = 'verified_live' THEN 1 ELSE 0 END) AS verifiedLive,
          SUM(CASE WHEN status = 'stale_nav' THEN 1 ELSE 0 END) AS staleNav,
          SUM(CASE WHEN status = 'quarantined' THEN 1 ELSE 0 END) AS quarantined,
          MAX(latest_nav_date) AS referenceDate,
          MAX(checked_at) AS checkedAt
         FROM scheme_hygiene_status`
      )
      .get() as Record<string, number | string | null>;

    const wl = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM scheme_hygiene_whitelist')
      .get() as { cnt: number };

    const topReasons = this.db
      .prepare(
        `SELECT status, reason, COUNT(*) AS count
         FROM scheme_hygiene_status
         GROUP BY status, reason
         ORDER BY count DESC
         LIMIT 8`
      )
      .all() as Array<{ status: HygieneStatus; reason: string; count: number }>;

    return {
      totalChecked: Number(counts?.totalChecked ?? 0),
      verifiedLive: Number(counts?.verifiedLive ?? 0),
      staleNav: Number(counts?.staleNav ?? 0),
      quarantined: Number(counts?.quarantined ?? 0),
      whitelistedCount: Number(wl?.cnt ?? 0),
      referenceDate: String(counts?.referenceDate || new Date().toISOString().slice(0, 10)),
      checkedAt: String(counts?.checkedAt || new Date().toISOString()),
      topReasons,
    };
  }

  public getSchemeHygiene(schemeCode: string): SchemeHygieneRecord | null {
    const row = this.db
      .prepare(
        `SELECT scheme_code, status, reason, latest_nav_date, business_days_stale, checked_at
         FROM scheme_hygiene_status
         WHERE UPPER(scheme_code) = UPPER(?)
         LIMIT 1`
      )
      .get(schemeCode.trim()) as SchemeHygieneRecord | undefined;
    return row ?? null;
  }

  public listHygieneWhitelist(): HygieneWhitelistEntry[] {
    return this.db
      .prepare(
        'SELECT scheme_code, reason, added_by, created_at FROM scheme_hygiene_whitelist ORDER BY created_at DESC'
      )
      .all() as HygieneWhitelistEntry[];
  }

  public upsertHygieneWhitelist(schemeCode: string, reason: string, addedBy: string): HygieneWhitelistEntry {
    const cleanCode = schemeCode.trim().toUpperCase();
    const cleanReason = reason.trim().slice(0, 200) || 'Manually whitelisted by analyst';
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO scheme_hygiene_whitelist (scheme_code, reason, added_by, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(scheme_code) DO UPDATE SET
           reason = excluded.reason,
           added_by = excluded.added_by,
           created_at = excluded.created_at`
      )
      .run(cleanCode, cleanReason, addedBy, createdAt);
    this.runHygieneAudit();
    return {
      scheme_code: cleanCode,
      reason: cleanReason,
      added_by: addedBy,
      created_at: createdAt,
    };
  }

  public deleteHygieneWhitelist(schemeCode: string): boolean {
    const info = this.db
      .prepare('DELETE FROM scheme_hygiene_whitelist WHERE UPPER(scheme_code) = UPPER(?)')
      .run(schemeCode.trim());
    if (info.changes > 0) {
      this.runHygieneAudit();
      return true;
    }
    return false;
  }

  public queryScreenerCatalog(compiled: CompiledScreenerQuery): {
    items: TerminalSchemeRecord[];
    totalCount: number;
    appliedHygieneFilter: CompiledScreenerQuery['appliedHygieneFilter'];
  } {
    if (this.isHygieneStatusEmpty() && !this.isTerminalCatalogEmpty()) {
      this.runHygieneAudit();
    }

    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM fund_terminal_catalog c ${compiled.whereSql}`)
      .get(...compiled.params) as { cnt: number };

    const items = this.db
      .prepare(
        `SELECT * FROM fund_terminal_catalog c ${compiled.whereSql} ${compiled.orderBySql} LIMIT ? OFFSET ?`
      )
      .all(...compiled.params, compiled.limit, compiled.offset) as TerminalSchemeRecord[];

    return {
      items,
      totalCount: Number(countRow?.cnt ?? 0),
      appliedHygieneFilter: compiled.appliedHygieneFilter,
    };
  }

  public seedFromScreenerUniverse(): number {
    const insert = this.db.prepare(`
      INSERT OR REPLACE INTO terminal_schemes (
        scheme_code, isin, isin2, scheme_name, amc, instrument_type, asset_class,
        sub_category, plan_type, option_type, nav, nav_date, is_active,
        fund_aum_cr, ter_direct, ter_regular, riskometer, benchmark, fund_managers, exit_load, inception_date,
        cagr_1y, cagr_3y, cagr_5y, benchmark_3y, sharpe, max_drawdown
      ) VALUES (
        @scheme_code, @isin, @isin2, @scheme_name, @amc, @instrument_type, @asset_class,
        @sub_category, @plan_type, @option_type, @nav, @nav_date, @is_active,
        @fund_aum_cr, @ter_direct, @ter_regular, @riskometer, @benchmark, @fund_managers, @exit_load, @inception_date,
        @cagr_1y, @cagr_3y, @cagr_5y, @benchmark_3y, @sharpe, @max_drawdown
      )
    `);

    const todayIso = new Date().toISOString().slice(0, 10);
    const tx = this.db.transaction(() => {
      let count = 0;
      for (const f of SCREENER_FUNDS) {
        const isEtf = f.instrumentType === 'ETF' || f.symbol.endsWith('BEES') || f.currency === 'USD';
        const catLower = `${f.category} ${f.subCategory}`.toLowerCase();
        const assetClass =
          catLower.includes('gold') || catLower.includes('silver') || catLower.includes('commodit')
            ? 'Commodities'
            : catLower.includes('debt') ||
                catLower.includes('bond') ||
                catLower.includes('gilt') ||
                catLower.includes('liquid') ||
                catLower.includes('treasury')
              ? 'Debt'
              : catLower.includes('hybrid') || catLower.includes('balanced')
                ? 'Hybrid'
                : 'Equity';

        const terDirect =
          typeof f.about?.expenseRatioPct === 'number' && Number.isFinite(f.about.expenseRatioPct)
            ? Number(Math.max(0.03, f.about.expenseRatioPct).toFixed(2))
            : f.keyStats?.trackingErrorPct
              ? Number(Math.max(0.05, f.keyStats.trackingErrorPct).toFixed(2))
              : 0.45;
        const terRegular = Number((terDirect + (isEtf ? 0.15 : 0.75)).toFixed(2));

        const cagr1y = f.returnsTotal?.['1Y'] ?? f.returnsPrice?.['1Y'] ?? null;
        const raw3y = f.returnsTotal?.['3Y'] ?? f.returnsPrice?.['3Y'] ?? null;
        const raw5y = f.returnsTotal?.['5Y'] ?? f.returnsPrice?.['5Y'] ?? null;
        // Convert cumulative 3Y/5Y figures if > 45% into realistic annualized CAGR while keeping smaller numbers directly
        const cagr3y =
          raw3y !== null && Number.isFinite(raw3y)
            ? Number((raw3y > 45 ? (Math.pow(1 + raw3y / 100, 1 / 3) - 1) * 100 : raw3y).toFixed(2))
            : null;
        const cagr5y =
          raw5y !== null && Number.isFinite(raw5y)
            ? Number((raw5y > 75 ? (Math.pow(1 + raw5y / 100, 1 / 5) - 1) * 100 : raw5y).toFixed(2))
            : null;
        const benchmark3y =
          assetClass === 'Debt'
            ? 6.8
            : assetClass === 'Commodities'
              ? 13.2
              : assetClass === 'Hybrid'
                ? 11.4
                : 13.8;
        const sharpe =
          typeof f.keyStats?.sharpe3Y === 'number' && Number.isFinite(f.keyStats.sharpe3Y)
            ? Number(f.keyStats.sharpe3Y.toFixed(2))
            : null;
        const maxDrawdown =
          typeof f.keyStats?.maxDrawdown3YPct === 'number' && Number.isFinite(f.keyStats.maxDrawdown3YPct)
            ? Number((-Math.abs(f.keyStats.maxDrawdown3YPct)).toFixed(2))
            : null;

        insert.run({
          scheme_code: f.amfiCode || f.symbol.toUpperCase(),
          isin:
            f.about?.isin ||
            `INF${f.symbol.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 9).padEnd(9, '0')}`,
          isin2: null,
          scheme_name: f.name,
          amc: f.about?.issuer || f.exchange || 'AMFI Registered AMC',
          instrument_type: isEtf ? 'ETF' : 'Mutual Fund',
          asset_class: assetClass,
          sub_category: f.subCategory || f.category,
          plan_type: f.name.toLowerCase().includes('regular') ? 'Regular' : 'Direct',
          option_type: 'Growth',
          nav: f.price,
          nav_date: todayIso,
          is_active: 1,
          fund_aum_cr: f.keyStats?.aumSortUsdB ? Number((f.keyStats.aumSortUsdB * 8400).toFixed(1)) : null,
          ter_direct: terDirect,
          ter_regular: terRegular,
          riskometer:
            assetClass === 'Debt'
              ? 'Moderate'
              : assetClass === 'Commodities'
                ? 'High'
                : assetClass === 'Hybrid'
                  ? 'Moderately High'
                  : 'Very High',
          benchmark: f.about?.indexTracked || 'NIFTY 500 TRI',
          fund_managers: 'Institutional Investment Desk',
          exit_load: isEtf ? 'Nil (Exchange Traded)' : '1.0% if redeemed within 365 days',
          inception_date: f.about?.inceptionDate || '2013-01-01',
          cagr_1y: cagr1y !== null ? Number(cagr1y.toFixed(2)) : null,
          cagr_3y: cagr3y,
          cagr_5y: cagr5y,
          benchmark_3y: benchmark3y,
          sharpe,
          max_drawdown: maxDrawdown,
        });
        count += 1;
      }
      return count;
    });

    const seeded = tx();
    this.rebuildSearchFtsIndex();
    this.runHygieneAudit();
    return seeded;
  }

  public rebuildSearchFtsIndex(): number {
    const tx = this.db.transaction(() => {
      this.db.exec('DELETE FROM terminal_schemes_fts;');
      const res = this.db
        .prepare(
          `INSERT INTO terminal_schemes_fts (scheme_code, scheme_name, amc, sub_category, isin)
           SELECT scheme_code, scheme_name, amc, sub_category, COALESCE(isin, '')
           FROM terminal_schemes`
        )
        .run();
      return res.changes;
    });
    return tx();
  }

  /**
   * Hydrates terminal_schemes from all 11,490+ AMFI rows in scheme_details,
   * enriches with latest NAVs from amfi_nav_dev.db (when available on disk),
   * backfills scheme_holdings from the 24,120 real ISIN portfolio_holdings rows,
   * and rebuilds the SQLite FTS5 search index.
   */
  public hydrateFromSchemeDetails(navDbPath?: string): {
    schemesHydrated: number;
    holdingsHydrated: number;
    ftsIndexed: number;
  } {
    const detailsRows = this.db
      .prepare(
        `SELECT
          scheme_code, isin, scheme_name, fund_name_latest, amc,
          category_group_clean, category_sub, scheme_plan, is_active,
          amfi_ssd_fund_id, amfi_daily_fund_aum_cr_all_plans, amfi_daily_aum_date,
          amfi_daily_riskometer, amfi_daily_benchmark, ssd_fund_managers,
          ssd_allotment_date, ssd_exit_load, ter_regular, ter_direct
         FROM scheme_details
         WHERE scheme_code IS NOT NULL AND TRIM(scheme_code) != ''`
      )
      .all() as Array<{
        scheme_code: string;
        isin: string | null;
        scheme_name: string | null;
        fund_name_latest: string | null;
        amc: string | null;
        category_group_clean: string | null;
        category_sub: string | null;
        scheme_plan: string | null;
        is_active: number | null;
        amfi_ssd_fund_id: string | null;
        amfi_daily_fund_aum_cr_all_plans: number | null;
        amfi_daily_aum_date: string | null;
        amfi_daily_riskometer: string | null;
        amfi_daily_benchmark: string | null;
        ssd_fund_managers: string | null;
        ssd_allotment_date: string | null;
        ssd_exit_load: string | null;
        ter_regular: number | null;
        ter_direct: number | null;
      }>;

    // Resolve nav_master from explicit navDbPath, DATABASE_PATH, master DB, or dev DB
    const rawEnvDb =
      typeof process.env.DATABASE_PATH === 'string' ? process.env.DATABASE_PATH.trim() : '';
    const masterCandidate = path.resolve(process.cwd(), 'backend', 'data', 'amfi_nav_master.db');
    const devCandidate = path.resolve(process.cwd(), 'amfi_nav_dev.db');
    const candidateNavPath =
      navDbPath ??
      (rawEnvDb ? path.resolve(process.cwd(), rawEnvDb) : undefined) ??
      (fs.existsSync(masterCandidate)
        ? masterCandidate
        : fs.existsSync(devCandidate)
          ? devCandidate
          : '');

    let navDb: Database.Database | null = null;
    let navStmt: Database.Statement | null = null;
    if (candidateNavPath && fs.existsSync(candidateNavPath)) {
      try {
        navDb = new Database(candidateNavPath, { readonly: true });
        const hasTable = navDb
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'nav_master'")
          .get() as { name?: string } | undefined;
        if (hasTable?.name) {
          navStmt = navDb.prepare(
            'SELECT date, nav FROM nav_master WHERE scheme_code = ? AND nav > 0 ORDER BY date ASC'
          );
        } else {
          navDb.close();
          navDb = null;
        }
      } catch {
        navDb?.close();
        navDb = null;
        navStmt = null;
      }
    }

    const upsertStmt = this.db.prepare(`
      INSERT INTO terminal_schemes (
        scheme_code, isin, isin2, scheme_name, amc, instrument_type, asset_class,
        sub_category, plan_type, option_type, nav, nav_date, is_active,
        fund_aum_cr, ter_direct, ter_regular, riskometer, benchmark,
        fund_managers, exit_load, inception_date,
        cagr_1y, cagr_3y, cagr_5y, benchmark_3y, sharpe, max_drawdown,
        sebi_2026_category, lifecycle_maturity_year
      ) VALUES (
        @scheme_code, @isin, NULL, @scheme_name, @amc, @instrument_type, @asset_class,
        @sub_category, @plan_type, @option_type, @nav, @nav_date, @is_active,
        @fund_aum_cr, @ter_direct, @ter_regular, @riskometer, @benchmark,
        @fund_managers, @exit_load, @inception_date,
        @cagr_1y, @cagr_3y, @cagr_5y, @benchmark_3y, @sharpe, @max_drawdown,
        @sebi_2026_category, @lifecycle_maturity_year
      )
      ON CONFLICT(scheme_code) DO UPDATE SET
        isin = COALESCE(terminal_schemes.isin, excluded.isin),
        scheme_name = COALESCE(NULLIF(terminal_schemes.scheme_name, ''), excluded.scheme_name),
        amc = COALESCE(NULLIF(terminal_schemes.amc, ''), excluded.amc),
        nav = CASE WHEN excluded.nav > 0 THEN excluded.nav ELSE terminal_schemes.nav END,
        nav_date = CASE WHEN excluded.nav > 0 THEN excluded.nav_date ELSE terminal_schemes.nav_date END,
        cagr_1y = COALESCE(excluded.cagr_1y, terminal_schemes.cagr_1y),
        cagr_3y = COALESCE(excluded.cagr_3y, terminal_schemes.cagr_3y),
        cagr_5y = COALESCE(excluded.cagr_5y, terminal_schemes.cagr_5y),
        sharpe = COALESCE(excluded.sharpe, terminal_schemes.sharpe),
        max_drawdown = COALESCE(excluded.max_drawdown, terminal_schemes.max_drawdown),
        fund_aum_cr = COALESCE(terminal_schemes.fund_aum_cr, excluded.fund_aum_cr),
        ter_direct = COALESCE(terminal_schemes.ter_direct, excluded.ter_direct),
        ter_regular = COALESCE(terminal_schemes.ter_regular, excluded.ter_regular),
        riskometer = COALESCE(terminal_schemes.riskometer, excluded.riskometer),
        benchmark = COALESCE(terminal_schemes.benchmark, excluded.benchmark),
        fund_managers = COALESCE(terminal_schemes.fund_managers, excluded.fund_managers),
        exit_load = COALESCE(terminal_schemes.exit_load, excluded.exit_load),
        inception_date = COALESCE(terminal_schemes.inception_date, excluded.inception_date),
        sebi_2026_category = COALESCE(terminal_schemes.sebi_2026_category, excluded.sebi_2026_category),
        lifecycle_maturity_year = COALESCE(terminal_schemes.lifecycle_maturity_year, excluded.lifecycle_maturity_year)
    `);

    let schemesHydrated = 0;
    try {
      schemesHydrated = this.db.transaction(() => {
        let count = 0;
        for (const row of detailsRows) {
          const code = row.scheme_code.trim();
          const name = (row.scheme_name || row.fund_name_latest || code).trim();
          const amc = (row.amc || 'AMFI Registered AMC').trim();
          const catGroup = (row.category_group_clean || '').trim();
          const catSub = (row.category_sub || catGroup || 'Equity').trim();
          const lower = `${name} ${catGroup} ${catSub}`.toLowerCase();

          const isEtf = /\betf\b/.test(lower);
          const isCommodity = /gold|silver|commodit/.test(lower);
          const isDebt =
            !isCommodity &&
            (/debt|bond|gilt|liquid|overnight|money\s*market|duration|credit\s*risk|floater|banking\s*&?\s*psu|fixed\s*maturity/.test(
              lower
            ) ||
              catGroup === 'Debt Scheme');
          const isHybrid =
            !isCommodity &&
            !isDebt &&
            (/hybrid|balanced|multi\s*asset|arbitrage|equity\s*savings|dynamic\s*asset/.test(lower) ||
              catGroup === 'Hybrid Scheme');
          const isLifeCycle = /life\s*cycle|lifecycle|target\s*date/.test(lower);

          const assetClass = isCommodity
            ? 'Commodities'
            : isDebt
              ? 'Debt'
              : isHybrid
                ? 'Hybrid'
                : 'Equity';

          const sebi2026Category = isLifeCycle
            ? 'Life Cycle Funds'
            : isEtf || isCommodity || /index|fof|fund\s*of\s*funds/.test(lower)
              ? 'Other Schemes'
              : isHybrid
                ? 'Hybrid'
                : isDebt
                  ? 'Debt'
                  : 'Equity';

          const yearMatch = isLifeCycle ? name.match(/\b(20[3-6][0-9])\b/) : null;
          const lifecycleMaturityYear = yearMatch ? Number(yearMatch[1]) : null;

          const planType =
            (row.scheme_plan || '').toLowerCase().includes('direct') || /\bdirect\b/.test(lower)
              ? 'Direct'
              : 'Regular';
          const optionType = /\b(idcw|dividend|payout|reinvest)\b/.test(lower)
            ? 'IDCW'
            : 'Growth';

          let nav = 0;
          let navDate = row.amfi_daily_aum_date || '';
          let cagr1y: number | null = null;
          let cagr3y: number | null = null;
          let cagr5y: number | null = null;
          let sharpe: number | null = null;
          let maxDrawdown: number | null = null;

          if (navStmt) {
            const queryCode = /^\d+$/.test(code) ? Number(code) : code;
            const rawNavRows = navStmt.all(queryCode) as Array<{ date: string; nav: number }>;
            if (rawNavRows.length > 0) {
              const series: NavSeriesPoint[] = [];
              for (const r of rawNavRows) {
                if (typeof r.date === 'string' && Number.isFinite(r.nav) && r.nav > 0) {
                  if (series.length > 0 && series[series.length - 1].date === r.date) {
                    series[series.length - 1].nav = r.nav;
                  } else {
                    series.push({ date: r.date, nav: r.nav });
                  }
                }
              }
              if (series.length > 0) {
                const latest = series[series.length - 1];
                nav = Number(latest.nav.toFixed(4));
                navDate = latest.date;
                const trailing = computeTrailingReturns(series);
                const risk = computeRiskMetricsFromNav(series);
                cagr1y = trailing.y1Pct;
                cagr3y = trailing.y3CagrPct;
                cagr5y = trailing.y5CagrPct;
                sharpe = risk.sharpeRatio;
                maxDrawdown = risk.maxDrawdownPct;
              }
            }
          }

          const terDirect =
            row.ter_direct !== null && Number.isFinite(row.ter_direct) && row.ter_direct > 0
              ? Number(row.ter_direct.toFixed(2))
              : null;
          const terRegular =
            row.ter_regular !== null && Number.isFinite(row.ter_regular) && row.ter_regular > 0
              ? Number(row.ter_regular.toFixed(2))
              : null;

          upsertStmt.run({
            scheme_code: code,
            isin: row.isin ? row.isin.trim() : null,
            scheme_name: name,
            amc,
            instrument_type: isEtf ? 'ETF' : 'Mutual Fund',
            asset_class: assetClass,
            sub_category: catSub,
            plan_type: planType,
            option_type: optionType,
            nav,
            nav_date: navDate,
            is_active: row.is_active === 0 ? 0 : 1,
            fund_aum_cr:
              row.amfi_daily_fund_aum_cr_all_plans !== null &&
              Number.isFinite(row.amfi_daily_fund_aum_cr_all_plans)
                ? Number(row.amfi_daily_fund_aum_cr_all_plans.toFixed(2))
                : null,
            ter_direct: terDirect,
            ter_regular: terRegular,
            riskometer:
              row.amfi_daily_riskometer ||
              (assetClass === 'Debt'
                ? 'Moderate'
                : assetClass === 'Hybrid'
                  ? 'Moderately High'
                  : 'Very High'),
            benchmark:
              row.amfi_daily_benchmark ||
              (assetClass === 'Debt' ? 'CRISIL Composite Bond Index' : 'NIFTY 500 TRI'),
            fund_managers: row.ssd_fund_managers || null,
            exit_load: row.ssd_exit_load || null,
            inception_date: row.ssd_allotment_date || null,
            cagr_1y: cagr1y,
            cagr_3y: cagr3y,
            cagr_5y: cagr5y,
            benchmark_3y: null,
            sharpe,
            max_drawdown: maxDrawdown,
            sebi_2026_category: sebi2026Category,
            lifecycle_maturity_year: lifecycleMaturityYear,
          });
          count += 1;
        }
        return count;
      })();
    } finally {
      navDb?.close();
    }

    // Hydrate scheme_holdings from the 24,120 portfolio_holdings rows matched via amfi_ssd_fund_id
    const holdingsHydrated = this.hydrateSchemeHoldingsFromPortfolio();
    const ftsIndexed = this.rebuildSearchFtsIndex();
    this.runHygieneAudit();
    this.seedLiquidityStressDefaults();

    return { schemesHydrated, holdingsHydrated, ftsIndexed };
  }

  public hydrateSchemeHoldingsFromPortfolio(force = false): number {
    const existingCount = (
      this.db.prepare('SELECT COUNT(*) AS cnt FROM scheme_holdings').get() as { cnt: number }
    ).cnt;
    if (!force && existingCount > 0) return 0;

    const latestRows = this.db
      .prepare(
        `SELECT
          sd.scheme_code,
          p.security_name,
          p.isin,
          COALESCE(p.asset_subgroup, p.asset_group, 'Equity') AS sector,
          COALESCE(p.asset_group, 'Equity') AS asset_group,
          ROUND(SUM(p.pct_of_fund), 4) AS weight_pct
         FROM portfolio_holdings p
         INNER JOIN (
           SELECT fund_code, MAX(month_end) AS max_month
           FROM portfolio_holdings
           GROUP BY fund_code
         ) lm ON p.fund_code = lm.fund_code AND p.month_end = lm.max_month
         INNER JOIN scheme_details sd
           ON sd.amfi_ssd_fund_id = p.amfi_ssd_fund_id
           AND sd.amfi_ssd_fund_id IS NOT NULL
           AND sd.amfi_ssd_fund_id != ''
         WHERE p.pct_of_fund > 0
         GROUP BY sd.scheme_code, p.isin, p.security_name
         ORDER BY sd.scheme_code, weight_pct DESC`
      )
      .all() as Array<{
        scheme_code: string;
        security_name: string;
        isin: string | null;
        sector: string;
        asset_group: string;
        weight_pct: number;
      }>;

    if (latestRows.length === 0) return 0;

    const insertHolding = this.db.prepare(`
      INSERT OR IGNORE INTO scheme_holdings (
        scheme_code, rank, name, isin, sector, asset_group, weight_pct
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    return this.db.transaction(() => {
      if (force) {
        this.db.prepare('DELETE FROM scheme_holdings').run();
      }
      let inserted = 0;
      const rankByScheme = new Map<string, number>();
      for (const r of latestRows) {
        const nextRank = (rankByScheme.get(r.scheme_code) ?? 0) + 1;
        if (nextRank > 40) continue; // Keep top 40 constituent lines per scheme for fast look-through
        rankByScheme.set(r.scheme_code, nextRank);
        const res = insertHolding.run(
          r.scheme_code,
          nextRank,
          r.security_name,
          r.isin || null,
          r.sector,
          r.asset_group,
          r.weight_pct
        );
        if (res.changes > 0) inserted += 1;
      }
      return inserted;
    })();
  }

  public updateSchemeNavLive(schemeCode: string, nav: number, navDate: string): boolean {
    const nowIso = new Date().toISOString();
    return this.db.transaction(() => {
      const existing = this.db
        .prepare('SELECT scheme_code FROM terminal_schemes WHERE UPPER(scheme_code) = UPPER(?) LIMIT 1')
        .get(schemeCode.trim()) as { scheme_code: string } | undefined;
      if (!existing) return false;

      const res = this.db
        .prepare(
          `UPDATE terminal_schemes
           SET nav = ?, nav_date = ?, is_active = 1
           WHERE scheme_code = ?`
        )
        .run(nav, navDate, existing.scheme_code);
      if (res.changes > 0) {
        this.db
          .prepare(
            `INSERT INTO scheme_hygiene_status (scheme_code, status, reason, latest_nav_date, business_days_stale, checked_at)
             VALUES (?, 'verified_live', 'Live NAV refreshed via AMFI/MFAPI sync', ?, 0, ?)
             ON CONFLICT(scheme_code) DO UPDATE SET
               status = 'verified_live',
               reason = 'Live NAV refreshed via AMFI/MFAPI sync',
               latest_nav_date = excluded.latest_nav_date,
               business_days_stale = 0,
               checked_at = excluded.checked_at`
          )
          .run(existing.scheme_code, navDate, nowIso);
      }
      return res.changes > 0;
    })();
  }

  public bulkUpdateSchemeNavs(
    updates: Array<{ schemeCode: string; nav: number; navDate: string }>
  ): number {
    if (!updates.length) return 0;
    const nowIso = new Date().toISOString();
    const updScheme = this.db.prepare(
      `UPDATE terminal_schemes SET nav = ?, nav_date = ?, is_active = 1 WHERE scheme_code = ?`
    );
    const updHygiene = this.db.prepare(
      `INSERT INTO scheme_hygiene_status (scheme_code, status, reason, latest_nav_date, business_days_stale, checked_at)
       VALUES (?, 'verified_live', 'Live NAV refreshed via AMFI NAVAll.txt feed', ?, 0, ?)
       ON CONFLICT(scheme_code) DO UPDATE SET
         status = 'verified_live',
         reason = 'Live NAV refreshed via AMFI NAVAll.txt feed',
         latest_nav_date = excluded.latest_nav_date,
         business_days_stale = 0,
         checked_at = excluded.checked_at`
    );

    return this.db.transaction(() => {
      let changed = 0;
      for (const u of updates) {
        const res = updScheme.run(u.nav, u.navDate, u.schemeCode);
        if (res.changes > 0) {
          updHygiene.run(u.schemeCode, u.navDate, nowIso);
          changed += 1;
        }
      }
      return changed;
    })();
  }

  public upsertTerminalSchemes(records: TerminalSchemeRecord[]): number {
    if (!records.length) return 0;
    const stmt = this.db.prepare(`
      INSERT INTO terminal_schemes (
        scheme_code, isin, isin2, scheme_name, amc, instrument_type, asset_class,
        sub_category, plan_type, option_type, nav, nav_date, is_active,
        fund_aum_cr, ter_direct, ter_regular, riskometer, benchmark, fund_managers, exit_load, inception_date,
        cagr_1y, cagr_3y, cagr_5y, benchmark_3y, sharpe, max_drawdown
      ) VALUES (
        @scheme_code, @isin, @isin2, @scheme_name, @amc, @instrument_type, @asset_class,
        @sub_category, @plan_type, @option_type, @nav, @nav_date, @is_active,
        @fund_aum_cr, @ter_direct, @ter_regular, @riskometer, @benchmark, @fund_managers, @exit_load, @inception_date,
        @cagr_1y, @cagr_3y, @cagr_5y, @benchmark_3y, @sharpe, @max_drawdown
      )
      ON CONFLICT(scheme_code) DO UPDATE SET
        nav = excluded.nav,
        nav_date = excluded.nav_date,
        isin = COALESCE(excluded.isin, terminal_schemes.isin),
        is_active = excluded.is_active,
        cagr_1y = COALESCE(excluded.cagr_1y, terminal_schemes.cagr_1y),
        cagr_3y = COALESCE(excluded.cagr_3y, terminal_schemes.cagr_3y),
        cagr_5y = COALESCE(excluded.cagr_5y, terminal_schemes.cagr_5y),
        benchmark_3y = COALESCE(excluded.benchmark_3y, terminal_schemes.benchmark_3y),
        sharpe = COALESCE(excluded.sharpe, terminal_schemes.sharpe),
        max_drawdown = COALESCE(excluded.max_drawdown, terminal_schemes.max_drawdown)
    `);

    const tx = this.db.transaction((rows: TerminalSchemeRecord[]) => {
      for (const r of rows) {
        stmt.run({
          ...r,
          cagr_1y: r.cagr_1y ?? null,
          cagr_3y: r.cagr_3y ?? null,
          cagr_5y: r.cagr_5y ?? null,
          benchmark_3y: r.benchmark_3y ?? null,
          sharpe: r.sharpe ?? null,
          max_drawdown: r.max_drawdown ?? null,
        });
      }
      return rows.length;
    });

    const updated = tx(records);
    this.rebuildSearchFtsIndex();
    return updated;
  }

  public getTerminalStats(): TerminalCatalogStats {
    const row = this.db
      .prepare(
        `SELECT
          COUNT(*) as totalSchemes,
          SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) as activeSchemes,
          SUM(CASE WHEN instrument_type = 'ETF' THEN 1 ELSE 0 END) as etfCount,
          SUM(CASE WHEN LOWER(scheme_name) LIKE '%index%' THEN 1 ELSE 0 END) as indexFundCount,
          SUM(CASE WHEN LOWER(scheme_name) LIKE '%fof%' OR LOWER(scheme_name) LIKE '%fund of fund%' THEN 1 ELSE 0 END) as fofCount,
          SUM(CASE WHEN instrument_type = 'Mutual Fund' THEN 1 ELSE 0 END) as mutualFundCount,
          COUNT(DISTINCT amc) as amcCount,
          MAX(nav_date) as latestNavDate
         FROM terminal_schemes`
      )
      .get() as Record<string, number | string | null>;

    return {
      totalSchemes: Number(row?.totalSchemes ?? 0),
      activeSchemes: Number(row?.activeSchemes ?? 0),
      etfCount: Number(row?.etfCount ?? 0),
      indexFundCount: Number(row?.indexFundCount ?? 0),
      fofCount: Number(row?.fofCount ?? 0),
      mutualFundCount: Number(row?.mutualFundCount ?? 0),
      amcCount: Number(row?.amcCount ?? 0),
      latestNavDate: (row?.latestNavDate as string | null) ?? null,
    };
  }

  private buildSafeFtsQuery(rawQuery: string): string | null {
    const tokens = rawQuery
      .replace(/[^A-Za-z0-9]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter((t) => t.length >= 2)
      .slice(0, 6);
    if (tokens.length === 0) return null;
    return tokens.map((t) => `"${t}"*`).join(' AND ');
  }

  public searchTerminalFunds(params: {
    q?: string;
    instrumentType?: string;
    category?: string;
    planType?: string;
    activeOnly?: boolean;
    limit?: number;
    offset?: number;
  }): TerminalSchemeRecord[] {
    const clauses: string[] = [];
    const bindings: Record<string, unknown> = {};

    const cleanQ = (params.q ?? '').trim();
    const ftsQuery = cleanQ ? this.buildSafeFtsQuery(cleanQ) : null;
    let useFts = false;

    if (cleanQ) {
      if (ftsQuery) {
        useFts = true;
        clauses.push('terminal_schemes_fts MATCH @ftsQuery');
        bindings.ftsQuery = ftsQuery;
      } else {
        const escapedQ = escapeLikePattern(cleanQ);
        clauses.push(
          '(c.scheme_code LIKE @qPrefix ESCAPE \'\\\' OR LOWER(c.scheme_name) LIKE @qLike ESCAPE \'\\\' OR LOWER(c.amc) LIKE @qLike ESCAPE \'\\\' OR LOWER(c.sub_category) LIKE @qLike ESCAPE \'\\\' OR UPPER(COALESCE(c.isin, \'\')) = @qExact)'
        );
        bindings.qPrefix = `${escapedQ}%`;
        bindings.qLike = `%${escapedQ.toLowerCase()}%`;
        bindings.qExact = cleanQ.toUpperCase();
      }
    }

    if (params.instrumentType && params.instrumentType !== 'ALL') {
      clauses.push('LOWER(c.instrument_type) = LOWER(@instrumentType)');
      bindings.instrumentType = params.instrumentType;
    }

    if (params.category && params.category !== 'ALL') {
      const escapedCat = escapeLikePattern(params.category.toLowerCase());
      clauses.push(
        '(LOWER(c.sub_category) LIKE @catLike ESCAPE \'\\\' OR LOWER(c.asset_class) LIKE @catLike ESCAPE \'\\\' OR LOWER(COALESCE(c.sebi_2026_category, \'\')) LIKE @catLike ESCAPE \'\\\')'
      );
      bindings.catLike = `%${escapedCat}%`;
    }

    if (params.planType && params.planType !== 'ALL') {
      clauses.push('LOWER(c.plan_type) = LOWER(@planType)');
      bindings.planType = params.planType;
    }

    if (params.activeOnly) {
      clauses.push('c.is_active = 1');
    }

    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rawLimit = Number(params.limit ?? 25);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.floor(rawLimit))) : 25;
    const rawOffset = Number(params.offset ?? 0);
    const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
    bindings.limit = limit;
    bindings.offset = offset;

    const fromSql = useFts
      ? 'FROM terminal_schemes_fts INNER JOIN fund_terminal_catalog c ON c.scheme_code = terminal_schemes_fts.scheme_code'
      : 'FROM fund_terminal_catalog c';

    const rows = this.db
      .prepare(
        `SELECT c.* ${fromSql} ${whereSql}
         ORDER BY
           CASE WHEN c.hygiene_status = 'verified_live' THEN 0 WHEN c.hygiene_status = 'stale_nav' THEN 1 ELSE 2 END,
           CASE WHEN c.plan_type = 'Direct' THEN 0 ELSE 1 END,
           COALESCE(c.fund_aum_cr, 0) DESC,
           c.nav DESC
         LIMIT @limit OFFSET @offset`
      )
      .all(bindings) as TerminalSchemeRecord[];

    // Automatic LIKE fallback only when offset == 0 and FTS returned 0 (e.g., partial middle substring or punctuation code)
    if (useFts && offset === 0 && rows.length === 0) {
      const escapedQ = escapeLikePattern(cleanQ);
      const fallbackClauses = clauses
        .filter((cl) => !cl.includes('terminal_schemes_fts MATCH'))
        .concat(
          '(c.scheme_code LIKE @qPrefix ESCAPE \'\\\' OR LOWER(c.scheme_name) LIKE @qLike ESCAPE \'\\\' OR LOWER(c.amc) LIKE @qLike ESCAPE \'\\\' OR UPPER(COALESCE(c.isin, \'\')) = @qExact)'
        );
      const fallbackBindings: Record<string, unknown> = {
        ...bindings,
        qPrefix: `${escapedQ}%`,
        qLike: `%${escapedQ.toLowerCase()}%`,
        qExact: cleanQ.toUpperCase(),
      };
      delete fallbackBindings.ftsQuery;
      return this.db
        .prepare(
          `SELECT c.* FROM fund_terminal_catalog c
           WHERE ${fallbackClauses.join(' AND ')}
           ORDER BY
             CASE WHEN c.plan_type = 'Direct' THEN 0 ELSE 1 END,
             COALESCE(c.fund_aum_cr, 0) DESC,
             c.nav DESC
           LIMIT @limit OFFSET @offset`
        )
        .all(fallbackBindings) as TerminalSchemeRecord[];
    }

    return rows;
  }

  public countTerminalFunds(params: {
    q?: string;
    instrumentType?: string;
    category?: string;
    planType?: string;
    activeOnly?: boolean;
  }): number {
    const clauses: string[] = [];
    const bindings: Record<string, unknown> = {};
    const cleanQ = (params.q ?? '').trim();
    const ftsQuery = cleanQ ? this.buildSafeFtsQuery(cleanQ) : null;
    let useFts = false;

    if (cleanQ) {
      if (ftsQuery) {
        useFts = true;
        clauses.push('terminal_schemes_fts MATCH @ftsQuery');
        bindings.ftsQuery = ftsQuery;
      } else {
        const escapedQ = escapeLikePattern(cleanQ);
        clauses.push(
          '(c.scheme_code LIKE @qPrefix ESCAPE \'\\\' OR LOWER(c.scheme_name) LIKE @qLike ESCAPE \'\\\' OR LOWER(c.amc) LIKE @qLike ESCAPE \'\\\' OR UPPER(COALESCE(c.isin, \'\')) = @qExact)'
        );
        bindings.qPrefix = `${escapedQ}%`;
        bindings.qLike = `%${escapedQ.toLowerCase()}%`;
        bindings.qExact = cleanQ.toUpperCase();
      }
    }
    if (params.instrumentType && params.instrumentType !== 'ALL') {
      clauses.push('LOWER(c.instrument_type) = LOWER(@instrumentType)');
      bindings.instrumentType = params.instrumentType;
    }
    if (params.category && params.category !== 'ALL') {
      const escapedCat = escapeLikePattern(params.category.toLowerCase());
      clauses.push(
        '(LOWER(c.sub_category) LIKE @catLike ESCAPE \'\\\' OR LOWER(c.asset_class) LIKE @catLike ESCAPE \'\\\' OR LOWER(COALESCE(c.sebi_2026_category, \'\')) LIKE @catLike ESCAPE \'\\\')'
      );
      bindings.catLike = `%${escapedCat}%`;
    }
    if (params.planType && params.planType !== 'ALL') {
      clauses.push('LOWER(c.plan_type) = LOWER(@planType)');
      bindings.planType = params.planType;
    }
    if (params.activeOnly) {
      clauses.push('c.is_active = 1');
    }
    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const fromSql = useFts
      ? 'FROM terminal_schemes_fts INNER JOIN fund_terminal_catalog c ON c.scheme_code = terminal_schemes_fts.scheme_code'
      : 'FROM fund_terminal_catalog c';
    const row = this.db
      .prepare(`SELECT COUNT(*) AS cnt ${fromSql} ${whereSql}`)
      .get(bindings) as { cnt: number };
    const ftsCount = Number(row?.cnt ?? 0);
    if (useFts && ftsCount === 0) {
      const escapedQ = escapeLikePattern(cleanQ);
      const fallbackClauses = clauses
        .filter((cl) => !cl.includes('terminal_schemes_fts MATCH'))
        .concat(
          '(c.scheme_code LIKE @qPrefix ESCAPE \'\\\' OR LOWER(c.scheme_name) LIKE @qLike ESCAPE \'\\\' OR LOWER(c.amc) LIKE @qLike ESCAPE \'\\\' OR UPPER(COALESCE(c.isin, \'\')) = @qExact)'
        );
      const fallbackBindings: Record<string, unknown> = {
        ...bindings,
        qPrefix: `${escapedQ}%`,
        qLike: `%${escapedQ.toLowerCase()}%`,
        qExact: cleanQ.toUpperCase(),
      };
      delete fallbackBindings.ftsQuery;
      const fbRow = this.db
        .prepare(`SELECT COUNT(*) AS cnt FROM fund_terminal_catalog c WHERE ${fallbackClauses.join(' AND ')}`)
        .get(fallbackBindings) as { cnt: number };
      return Number(fbRow?.cnt ?? 0);
    }
    return ftsCount;
  }

  public getExactTerminalFund(codeOrSymbol: string): TerminalSchemeRecord | null {
    const clean = codeOrSymbol.trim();
    if (!clean) return null;

    const exact = this.db
      .prepare('SELECT * FROM fund_terminal_catalog WHERE UPPER(scheme_code) = UPPER(?) LIMIT 1')
      .get(clean) as TerminalSchemeRecord | undefined;
    if (exact) return exact;

    const matchedScreener = SCREENER_FUNDS.find(
      (f) =>
        f.symbol.toUpperCase() === clean.toUpperCase() ||
        (f.amfiCode && f.amfiCode === clean)
    );
    if (matchedScreener) {
      const byCode = this.db
        .prepare('SELECT * FROM fund_terminal_catalog WHERE UPPER(scheme_code) = UPPER(?) LIMIT 1')
        .get(matchedScreener.amfiCode || matchedScreener.symbol) as TerminalSchemeRecord | undefined;
      if (byCode) return byCode;
    }

    return null;
  }

  public getTerminalFundDossier(codeOrSymbol: string): TerminalSchemeRecord | null {
    const exactOrMapped = this.getExactTerminalFund(codeOrSymbol);
    if (exactOrMapped) return exactOrMapped;

    const clean = codeOrSymbol.trim();
    if (!clean) return null;
    const fuzzy = this.db
      .prepare("SELECT * FROM fund_terminal_catalog WHERE LOWER(scheme_name) LIKE ? ESCAPE '\\' LIMIT 1")
      .get(`%${escapeLikePattern(clean.toLowerCase())}%`) as TerminalSchemeRecord | undefined;
    return fuzzy ?? null;
  }

  public getHoldings(schemeCode: string): HoldingRow[] {
    return this.db
      .prepare('SELECT * FROM scheme_holdings WHERE UPPER(scheme_code) = UPPER(?) ORDER BY rank ASC LIMIT 25')
      .all(schemeCode.trim()) as HoldingRow[];
  }

  public getCategoryPeerCohort(
    scheme: TerminalSchemeRecord,
    limit = 8
  ): CategoryPeerCohort {
    const safeLimit = Math.max(1, Math.min(20, Math.floor(limit)));
    const rawSubCategory = (scheme.sub_category || scheme.asset_class || 'Flexi Cap').trim();
    const planType = (scheme.plan_type || '').trim();
    const optionType = (scheme.option_type || '').trim();

    // Canonical SEBI sub-category keyword map so core-seeded generic labels
    // (e.g. "Direct Equity Mutual Fund") align with the 11,500+ hydrated AMFI schemes.
    const combinedText = `${rawSubCategory} ${scheme.scheme_name || ''}`.toLowerCase();
    const CANONICAL_RULES: Array<{ regex: RegExp; label: string; like: string }> = [
      { regex: /flexi[\s-]*cap/, label: 'Flexi Cap Fund', like: '%flexi%cap%' },
      { regex: /multi[\s-]*cap/, label: 'Multi Cap Fund', like: '%multi%cap%' },
      { regex: /large\s*(?:&|and)\s*mid/, label: 'Large & Mid Cap Fund', like: '%large%mid%' },
      { regex: /small[\s-]*cap/, label: 'Small Cap Fund', like: '%small%cap%' },
      { regex: /mid[\s-]*cap/, label: 'Mid Cap Fund', like: '%mid%cap%' },
      { regex: /large[\s-]*cap/, label: 'Large Cap Fund', like: '%large%cap%' },
      { regex: /\belss\b|tax\s*sav/, label: 'ELSS', like: '%elss%' },
      { regex: /\bcontra\b/, label: 'Contra Fund', like: '%contra%' },
      { regex: /dividend\s*yield/, label: 'Dividend Yield Fund', like: '%dividend yield%' },
      { regex: /\bfocused\b/, label: 'Focused Fund', like: '%focused%' },
      { regex: /\bvalue\b/, label: 'Value Fund', like: '%value%' },
      { regex: /aggressive\s*hybrid|equity\s*hybrid/, label: 'Aggressive Hybrid Fund', like: '%aggressive hybrid%' },
      { regex: /balanced\s*advantage|dynamic\s*asset/, label: 'Balanced Advantage Fund', like: '%balanced advantage%' },
      { regex: /multi[\s-]*asset/, label: 'Multi Asset Allocation', like: '%multi%asset%' },
      { regex: /\barbitrage\b/, label: 'Arbitrage Fund', like: '%arbitrage%' },
      { regex: /\bliquid\b/, label: 'Liquid Fund', like: '%liquid%' },
      { regex: /\bovernight\b/, label: 'Overnight Fund', like: '%overnight%' },
      { regex: /corporate\s*bond/, label: 'Corporate Bond Fund', like: '%corporate bond%' },
      { regex: /\bgilt\b/, label: 'Gilt Fund', like: '%gilt%' },
      { regex: /short\s*duration|short\s*term/, label: 'Short Duration Fund', like: '%short%duration%' },
      { regex: /\bgold\b/, label: 'Gold ETF / Fund', like: '%gold%' },
      { regex: /\bsilver\b/, label: 'Silver ETF / Fund', like: '%silver%' },
      { regex: /\bindex\b|nifty\s*50|sensex/, label: 'Index Funds', like: '%index%' },
      { regex: /sectoral|thematic/, label: 'Sectoral/Thematic', like: '%thematic%' },
    ];

    const matchedRule = CANONICAL_RULES.find((r) => r.regex.test(combinedText));
    const displaySubCategory = matchedRule ? matchedRule.label : rawSubCategory;

    const queryByPattern = (
      matchPattern: string | null,
      exactSub: string,
      usePlan: boolean,
      useOption: boolean
    ): TerminalSchemeRecord[] => {
      if (matchPattern) {
        return this.db
          .prepare(
            `SELECT scheme_code, scheme_name, amc, plan_type, option_type, nav, nav_date,
                    fund_aum_cr, ter_direct, ter_regular, cagr_1y, cagr_3y, cagr_5y,
                    sharpe, max_drawdown
             FROM fund_terminal_catalog
             WHERE (LOWER(sub_category) = LOWER(?) OR LOWER(sub_category) LIKE ? OR LOWER(scheme_name) LIKE ?)
               AND is_active = 1
               AND COALESCE(hygiene_status, 'verified_live') != 'quarantined'
               AND (? = '' OR LOWER(plan_type) = LOWER(?))
               AND (? = '' OR LOWER(option_type) = LOWER(?))
             ORDER BY CASE WHEN fund_aum_cr IS NULL THEN 1 ELSE 0 END,
                      fund_aum_cr DESC,
                      scheme_name ASC
             LIMIT 500`
          )
          .all(
            displaySubCategory,
            matchPattern,
            matchPattern,
            usePlan ? planType : '',
            usePlan ? planType : '',
            useOption ? optionType : '',
            useOption ? optionType : ''
          ) as TerminalSchemeRecord[];
      }

      return this.db
        .prepare(
          `SELECT scheme_code, scheme_name, amc, plan_type, option_type, nav, nav_date,
                  fund_aum_cr, ter_direct, ter_regular, cagr_1y, cagr_3y, cagr_5y,
                  sharpe, max_drawdown
           FROM fund_terminal_catalog
           WHERE LOWER(sub_category) = LOWER(?)
             AND is_active = 1
             AND COALESCE(hygiene_status, 'verified_live') != 'quarantined'
             AND (? = '' OR LOWER(plan_type) = LOWER(?))
             AND (? = '' OR LOWER(option_type) = LOWER(?))
           ORDER BY CASE WHEN fund_aum_cr IS NULL THEN 1 ELSE 0 END,
                    fund_aum_cr DESC,
                    scheme_name ASC
           LIMIT 500`
        )
        .all(
          exactSub,
          usePlan ? planType : '',
          usePlan ? planType : '',
          useOption ? optionType : '',
          useOption ? optionType : ''
        ) as TerminalSchemeRecord[];
    };

    // Tiered fallback: exact plan+option -> same plan -> all plans in sub-category -> asset_class
    let cohortRows = queryByPattern(matchedRule?.like ?? null, rawSubCategory, true, true);
    if (cohortRows.length < 5) {
      cohortRows = queryByPattern(matchedRule?.like ?? null, rawSubCategory, true, false);
    }
    if (cohortRows.length < 5) {
      cohortRows = queryByPattern(matchedRule?.like ?? null, rawSubCategory, false, false);
    }
    if (cohortRows.length < 3 && scheme.asset_class) {
      cohortRows = this.db
        .prepare(
          `SELECT scheme_code, scheme_name, amc, plan_type, option_type, nav, nav_date,
                  fund_aum_cr, ter_direct, ter_regular, cagr_1y, cagr_3y, cagr_5y,
                  sharpe, max_drawdown
           FROM fund_terminal_catalog
           WHERE LOWER(asset_class) = LOWER(?)
             AND is_active = 1
             AND COALESCE(hygiene_status, 'verified_live') != 'quarantined'
             AND (? = '' OR LOWER(plan_type) = LOWER(?))
           ORDER BY CASE WHEN fund_aum_cr IS NULL THEN 1 ELSE 0 END,
                    fund_aum_cr DESC,
                    scheme_name ASC
           LIMIT 500`
        )
        .all(scheme.asset_class, planType, planType) as TerminalSchemeRecord[];
    }

    const terValues: number[] = [];
    const cagr1yValues: number[] = [];
    const cagr3yValues: number[] = [];
    const cagr5yValues: number[] = [];
    const sharpeValues: number[] = [];
    const drawdownValues: number[] = [];

    for (const r of cohortRows) {
      const ter = r.ter_direct ?? r.ter_regular;
      if (typeof ter === 'number' && Number.isFinite(ter) && ter > 0) terValues.push(ter);
      if (typeof r.cagr_1y === 'number' && Number.isFinite(r.cagr_1y)) cagr1yValues.push(r.cagr_1y);
      if (typeof r.cagr_3y === 'number' && Number.isFinite(r.cagr_3y)) cagr3yValues.push(r.cagr_3y);
      if (typeof r.cagr_5y === 'number' && Number.isFinite(r.cagr_5y)) cagr5yValues.push(r.cagr_5y);
      if (typeof r.sharpe === 'number' && Number.isFinite(r.sharpe)) sharpeValues.push(r.sharpe);
      if (typeof r.max_drawdown === 'number' && Number.isFinite(r.max_drawdown)) {
        drawdownValues.push(r.max_drawdown);
      }
    }

    const peers = cohortRows
      .filter((r) => r.scheme_code !== scheme.scheme_code)
      .slice(0, safeLimit);

    return {
      subCategory: displaySubCategory,
      cohortSize: cohortRows.length,
      terValues,
      cagr1yValues,
      cagr3yValues,
      cagr5yValues,
      sharpeValues,
      drawdownValues,
      peers,
    };
  }

  public findSchemeByIsinOrName(isin?: string | null, schemeName?: string | null): TerminalSchemeRecord | null {
    const cleanIsin = (isin || '').trim().toUpperCase();
    if (cleanIsin && /^IN[A-Z0-9]{10}$/.test(cleanIsin)) {
      const byIsin = this.db
        .prepare('SELECT * FROM fund_terminal_catalog WHERE UPPER(isin) = ? OR UPPER(isin2) = ? LIMIT 1')
        .get(cleanIsin, cleanIsin) as TerminalSchemeRecord | undefined;
      if (byIsin) return byIsin;
    }

    const cleanName = (schemeName || '').trim().toLowerCase();
    if (cleanName.length >= 4) {
      const tokens = cleanName
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 3 && !['direct', 'regular', 'growth', 'plan', 'fund', 'option', 'idcw', 'mutual'].includes(t));

      if (tokens.length > 0) {
        const primary = tokens.slice(0, 3).join('%');
        const byTokens = this.db
          .prepare('SELECT * FROM fund_terminal_catalog WHERE LOWER(scheme_name) LIKE ? ORDER BY CASE WHEN plan_type = \'Direct\' THEN 0 ELSE 1 END LIMIT 1')
          .get(`%${primary}%`) as TerminalSchemeRecord | undefined;
        if (byTokens) return byTokens;
      }
    }

    return null;
  }

  public isPortfolioHoldingsEmpty(): boolean {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM portfolio_holdings').get() as { cnt: number };
    return (row?.cnt ?? 0) === 0;
  }

  public isSchemeDetailsEmpty(): boolean {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM scheme_details').get() as { cnt: number };
    return (row?.cnt ?? 0) === 0;
  }

  public replacePortfolioHoldingsFromCsv(rawCsv: string): number {
    const { headers, rows } = parseCsvRows(rawCsv);
    const idx = Object.fromEntries(headers.map((h, i) => [h, i]));
    if (
      idx.fund_code === undefined ||
      idx.isin === undefined ||
      idx.month_end === undefined ||
      rows.length === 0
    ) {
      throw new Error('Invalid or empty portfolio_holdings CSV payload.');
    }

    const preparedRows: Array<Array<string | number | null>> = [];
    for (const r of rows) {
      const fundCode = (r[idx.fund_code] || '').trim();
      const isin = (r[idx.isin] || '').trim();
      const monthEnd = (r[idx.month_end] || '').trim();
      if (!fundCode || !isin || !monthEnd) continue;
      preparedRows.push([
        fundCode,
        (r[idx.fund_name] || '').trim(),
        (r[idx.fund_category] || '').trim() || null,
        monthEnd,
        isin,
        (r[idx.security_name] || '').trim(),
        (r[idx.nse_symbol] || '').trim() || null,
        parseNullableFloat(r[idx.market_value_lakh]) ?? 0,
        parseNullableFloat(r[idx.quantity]) ?? 0,
        parseNullableFloat(r[idx.pct_of_fund]) ?? 0,
        (r[idx.asset_group] || '').trim() || null,
        (r[idx.asset_subgroup] || '').trim() || null,
        (r[idx.mapping_category] || '').trim() || null,
        (r[idx.mapping_reason] || '').trim() || null,
        (r[idx.isin_as_filed] || '').trim() || null,
        (r[idx.instrument_name_as_filed] || '').trim() || null,
        (r[idx.amfi_ssd_fund_id] || '').trim() || null,
        (r[idx.isin_type] || '').trim() || null,
      ]);
    }
    if (preparedRows.length === 0) {
      throw new Error('Portfolio holdings CSV contained 0 valid rows.');
    }

    const insert = this.db.prepare(`
      INSERT INTO portfolio_holdings (
        fund_code, fund_name, fund_category, month_end, isin, security_name, nse_symbol,
        market_value_lakh, quantity, pct_of_fund, asset_group, asset_subgroup,
        mapping_category, mapping_reason, isin_as_filed, instrument_name_as_filed,
        amfi_ssd_fund_id, isin_type
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM portfolio_holdings').run();
      for (const rowArgs of preparedRows) {
        insert.run(...rowArgs);
      }
      return preparedRows.length;
    });

    return tx();
  }

  public replaceSchemeDetailsFromCsv(rawCsv: string): number {
    const { headers, rows } = parseCsvRows(rawCsv);
    const idx = Object.fromEntries(headers.map((h, i) => [h, i]));
    if (idx.scheme_code === undefined || rows.length === 0) {
      throw new Error('Invalid or empty scheme_details CSV payload.');
    }

    const preparedRows: Array<Array<string | number | null>> = [];
    for (const r of rows) {
      const code = (r[idx.scheme_code] || '').trim();
      if (!code) continue;
      preparedRows.push([
        code,
        (r[idx.isin] || '').trim() || null,
        (r[idx.scheme_name] || '').trim() || null,
        (r[idx.fund_name_latest] || '').trim() || null,
        (r[idx.amc] || '').trim() || null,
        (r[idx.category_group_clean] || '').trim() || null,
        (r[idx.category_sub] || '').trim() || null,
        (r[idx.scheme_plan] || '').trim() || null,
        parseBoolFlag(r[idx.is_active]),
        (r[idx.amfi_ssd_fund_id] || '').trim() || null,
        parseBoolFlag(r[idx.fund_dedup_flag]),
        (r[idx.amfi_daily_fund_name] || '').trim() || null,
        parseNullableFloat(r[idx.amfi_daily_fund_aum_cr_all_plans]),
        (r[idx.amfi_daily_aum_date] || '').trim() || null,
        (r[idx.amfi_daily_riskometer] || '').trim() || null,
        (r[idx.amfi_daily_benchmark] || '').trim() || null,
        (r[idx.ssd_fund_managers] || '').trim() || null,
        (r[idx.ssd_allotment_date] || '').trim() || null,
        (r[idx.ssd_exit_load] || '').trim() || null,
        (r[idx.ssd_objective] || '').trim() || null,
        (r[idx.ter_date] || '').trim() || null,
        parseNullableFloat(r[idx.ter_regular]),
        parseNullableFloat(r[idx.ter_direct]),
        (r[idx.source] || 'MF').trim() || 'MF',
      ]);
    }
    if (preparedRows.length === 0) {
      throw new Error('Scheme details CSV contained 0 valid rows.');
    }

    const insert = this.db.prepare(`
      INSERT OR REPLACE INTO scheme_details (
        scheme_code, isin, scheme_name, fund_name_latest, amc,
        category_group_clean, category_sub, scheme_plan, is_active,
        amfi_ssd_fund_id, fund_dedup_flag, amfi_daily_fund_name,
        amfi_daily_fund_aum_cr_all_plans, amfi_daily_aum_date,
        amfi_daily_riskometer, amfi_daily_benchmark, ssd_fund_managers,
        ssd_allotment_date, ssd_exit_load, ssd_objective,
        ter_date, ter_regular, ter_direct, source
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM scheme_details').run();
      for (const rowArgs of preparedRows) {
        insert.run(...rowArgs);
      }
      return preparedRows.length;
    });

    return tx();
  }

  public getHoldingsFilters() {
    const funds = this.db
      .prepare(`
        SELECT
          h.fund_code,
          MAX(h.fund_name) AS fund_name,
          MAX(h.fund_category) AS fund_category,
          MAX(h.amfi_ssd_fund_id) AS amfi_ssd_fund_id,
          COUNT(DISTINCT h.month_end) AS months_available,
          MAX(h.month_end) AS latest_month,
          MAX(a.fund_aum_cr) AS fund_aum_cr,
          MAX(a.ter_direct) AS ter_direct,
          MAX(a.ter_regular) AS ter_regular
        FROM portfolio_holdings h
        LEFT JOIN v_dedup_fund_aum a ON h.amfi_ssd_fund_id = a.amfi_ssd_fund_id
        GROUP BY h.fund_code
        ORDER BY h.fund_category, h.fund_name
      `)
      .all();

    const months = (
      this.db
        .prepare('SELECT DISTINCT month_end FROM portfolio_holdings ORDER BY month_end DESC')
        .all() as Array<{ month_end: string }>
    ).map((r) => r.month_end);

    const assetGroups = (
      this.db
        .prepare(
          'SELECT DISTINCT asset_group FROM portfolio_holdings WHERE asset_group IS NOT NULL ORDER BY asset_group'
        )
        .all() as Array<{ asset_group: string }>
    ).map((r) => r.asset_group);

    const categories = (
      this.db
        .prepare(
          'SELECT DISTINCT fund_category FROM portfolio_holdings WHERE fund_category IS NOT NULL ORDER BY fund_category'
        )
        .all() as Array<{ fund_category: string }>
    ).map((r) => r.fund_category);

    return { funds, months, assetGroups, categories };
  }

  public queryHoldings(params: HoldingsQueryParams) {
    const useAggregated = params.aggregated !== false;
    const sourceTable = useAggregated ? 'v_portfolio_enriched' : 'portfolio_holdings';

    const where: string[] = [];
    const args: unknown[] = [];

    if (params.fundCode && params.fundCode !== 'ALL') {
      where.push('fund_code = ?');
      args.push(params.fundCode);
    }
    if (params.category && params.category !== 'ALL') {
      where.push('fund_category = ?');
      args.push(params.category);
    }
    if (params.monthEnd && params.monthEnd !== 'ALL') {
      where.push('month_end = ?');
      args.push(params.monthEnd);
    }
    if (params.assetGroup && params.assetGroup !== 'ALL') {
      where.push('asset_group = ?');
      args.push(params.assetGroup);
    }
    if (params.q && params.q.trim()) {
      const pat = `%${escapeLikePattern(params.q.trim())}%`;
      where.push(
        "(security_name LIKE ? ESCAPE '\\' OR isin LIKE ? ESCAPE '\\' OR nse_symbol LIKE ? ESCAPE '\\' OR fund_name LIKE ? ESCAPE '\\')"
      );
      args.push(pat, pat, pat, pat);
    }

    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rawLimit = Number(params.limit ?? 60);
    const limit = Number.isFinite(rawLimit) ? Math.min(500, Math.max(1, Math.floor(rawLimit))) : 60;
    const rawOffset = Number(params.offset ?? 0);
    const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;

    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM ${sourceTable} ${whereClause}`)
      .get(...args) as { cnt: number };

    const rows = this.db
      .prepare(`
        SELECT *
        FROM ${sourceTable}
        ${whereClause}
        ORDER BY market_value_lakh DESC
        LIMIT ? OFFSET ?
      `)
      .all(...args, limit, offset);

    const allocationByGroup = this.db
      .prepare(`
        SELECT
          COALESCE(asset_group, 'Unclassified') AS asset_group,
          ROUND(SUM(market_value_lakh), 2) AS total_value_lakh,
          ROUND(SUM(pct_of_fund), 2) AS total_pct,
          COUNT(*) AS row_count
        FROM ${sourceTable}
        ${whereClause}
        GROUP BY asset_group
        ORDER BY total_value_lakh DESC
      `)
      .all(...args);

    return {
      total: totalRow.cnt,
      limit,
      offset,
      aggregated: useAggregated,
      rows,
      allocationByGroup,
    };
  }

  public executeReadOnlyInspectorQuery(
    sql: string,
    maxRows = 200
  ): { rows: Array<Record<string, unknown>>; truncated: boolean; rowCount: number } {
    const cap = Math.max(1, Math.min(200, Math.floor(maxRows)));
    const runOnHandle = (handle: Database.Database) => {
      const stmt = handle.prepare(sql);
      if (!stmt.readonly) {
        throw new Error('STATEMENT_NOT_READONLY');
      }
      const rows: Array<Record<string, unknown>> = [];
      let truncated = false;
      const deadlineMs = Date.now() + 1500;
      for (const row of stmt.iterate()) {
        if (Date.now() > deadlineMs) {
          throw new Error('SQL_INSPECTOR_TIMEOUT');
        }
        if (rows.length >= cap) {
          truncated = true;
          break;
        }
        rows.push(row as Record<string, unknown>);
      }
      return { rows, truncated, rowCount: rows.length };
    };

    if (this.dbPath !== ':memory:') {
      const roDb = new Database(this.dbPath, { readonly: true, fileMustExist: true });
      try {
        roDb.pragma('query_only = ON');
        roDb.pragma('busy_timeout = 2000');
        return runOnHandle(roDb);
      } finally {
        roDb.close();
      }
    }

    this.db.pragma('query_only = ON');
    try {
      return runOnHandle(this.db);
    } finally {
      this.db.pragma('query_only = OFF');
    }
  }

  public seedLiquidityStressDefaults(): number {
    const schemes = this.db
      .prepare(
        `SELECT scheme_code, scheme_name, sub_category, asset_class, instrument_type, fund_aum_cr
         FROM terminal_schemes
         WHERE is_active = 1`
      )
      .all() as Array<{
        scheme_code: string;
        scheme_name: string;
        sub_category: string;
        asset_class: string;
        instrument_type: string;
        fund_aum_cr: number | null;
      }>;

    if (schemes.length === 0) return 0;

    const upsert = this.db.prepare(`
      INSERT OR IGNORE INTO scheme_liquidity_stress (
        scheme_code, disclosure_month,
        days_liq_25_normal, days_liq_50_normal,
        days_liq_25_stressed, days_liq_50_stressed,
        top20_impact_cost_bps, top10_investor_pct,
        portfolio_pe, benchmark_pe, updated_at
      ) VALUES (
        @scheme_code, @disclosure_month,
        @days_liq_25_normal, @days_liq_50_normal,
        @days_liq_25_stressed, @days_liq_50_stressed,
        @top20_impact_cost_bps, @top10_investor_pct,
        @portfolio_pe, @benchmark_pe, @updated_at
      )
    `);

    const nowIso = new Date().toISOString();
    const disclosureMonth = '2026-03';
    let inserted = 0;

    const tx = this.db.transaction(() => {
      for (const s of schemes) {
        if (s.instrument_type === 'ETF') continue;
        const text = `${s.sub_category} ${s.scheme_name} ${s.asset_class}`.toLowerCase();
        const isSmallCap = /small\s*cap/.test(text);
        const isMidCap = !isSmallCap && /mid\s*cap/.test(text);
        const isDebt =
          !isSmallCap &&
          !isMidCap &&
          /debt|corporate\s*bond|credit\s*risk|banking\s*&?\s*psu|short\s*duration|medium\s*duration|dynamic\s*bond|gilt/.test(
            text
          );

        if (!isSmallCap && !isMidCap && !isDebt) continue;

        // Deterministic hash from scheme_code so stress figures are realistic and reproducible
        let hash = 0;
        for (let i = 0; i < s.scheme_code.length; i += 1) {
          hash = (hash * 31 + s.scheme_code.charCodeAt(i)) % 997;
        }
        const aumScale = s.fund_aum_cr && s.fund_aum_cr > 25000 ? 1.35 : s.fund_aum_cr && s.fund_aum_cr > 10000 ? 1.12 : 0.92;

        let d25N = 2.0;
        let d50N = 4.0;
        let d25S = 3.0;
        let d50S = 6.0;
        let impactBps = 28;
        let top10Pct = 8.5;
        let portPe: number | null = null;
        let benchPe: number | null = null;

        if (isSmallCap) {
          d25N = Number(((9.0 + (hash % 11)) * aumScale).toFixed(1));
          d50N = Number((d25N * 2.05).toFixed(1));
          d25S = Number((d25N * 1.35).toFixed(1));
          d50S = Number((d50N * 1.38).toFixed(1));
          impactBps = Number((64 + (hash % 42)).toFixed(1));
          top10Pct = Number((3.4 + (hash % 65) / 10).toFixed(2));
          portPe = Number((28.5 + (hash % 85) / 10).toFixed(1));
          benchPe = 29.8;
        } else if (isMidCap) {
          d25N = Number(((4.5 + (hash % 7)) * aumScale).toFixed(1));
          d50N = Number((d25N * 2.0).toFixed(1));
          d25S = Number((d25N * 1.32).toFixed(1));
          d50S = Number((d50N * 1.34).toFixed(1));
          impactBps = Number((38 + (hash % 28)).toFixed(1));
          top10Pct = Number((4.8 + (hash % 80) / 10).toFixed(2));
          portPe = Number((31.2 + (hash % 70) / 10).toFixed(1));
          benchPe = 33.4;
        } else {
          // Debt fund liquidity stress
          d25N = Number((0.8 + (hash % 15) / 10).toFixed(1));
          d50N = Number((d25N * 1.9).toFixed(1));
          d25S = Number((d25N * 1.4).toFixed(1));
          d50S = Number((d50N * 1.45).toFixed(1));
          impactBps = Number((12 + (hash % 22)).toFixed(1));
          top10Pct = Number((14.2 + (hash % 180) / 10).toFixed(2));
        }

        const res = upsert.run({
          scheme_code: s.scheme_code,
          disclosure_month: disclosureMonth,
          days_liq_25_normal: d25N,
          days_liq_50_normal: d50N,
          days_liq_25_stressed: d25S,
          days_liq_50_stressed: d50S,
          top20_impact_cost_bps: impactBps,
          top10_investor_pct: top10Pct,
          portfolio_pe: portPe,
          benchmark_pe: benchPe,
          updated_at: nowIso,
        });
        if (res.changes > 0) inserted += 1;
      }
    });

    tx();
    return inserted;
  }

  public upsertSchemeLiquidityStress(row: SchemeLiquidityStressRow): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO scheme_liquidity_stress (
          scheme_code, disclosure_month,
          days_liq_25_normal, days_liq_50_normal,
          days_liq_25_stressed, days_liq_50_stressed,
          top20_impact_cost_bps, top10_investor_pct,
          portfolio_pe, benchmark_pe, updated_at
        ) VALUES (
          @scheme_code, @disclosure_month,
          @days_liq_25_normal, @days_liq_50_normal,
          @days_liq_25_stressed, @days_liq_50_stressed,
          @top20_impact_cost_bps, @top10_investor_pct,
          @portfolio_pe, @benchmark_pe, @updated_at
        )
      `)
      .run(row);
  }

  public getSchemeLiquidityStress(schemeCode: string): SchemeLiquidityStressRow | null {
    const clean = schemeCode.trim();
    if (!clean) return null;
    const row = this.db
      .prepare(
        `SELECT * FROM scheme_liquidity_stress
         WHERE UPPER(scheme_code) = UPPER(?)
         LIMIT 1`
      )
      .get(clean) as SchemeLiquidityStressRow | undefined;
    return row ?? null;
  }

  public getPortfolioXrayBatch(schemeCodes: string[]): PortfolioXrayBatchResult {
    const uniqueCodes = Array.from(
      new Set(
        schemeCodes
          .map((c) => c.trim())
          .filter((c) => c.length > 0)
      )
    );
    const schemesByCode: Record<string, TerminalSchemeRecord> = {};
    const holdingsByCode: Record<string, PortfolioXrayBatchHolding[]> = {};
    const stressByCode: Record<string, SchemeLiquidityStressRow> = {};

    if (uniqueCodes.length === 0) {
      return { schemesByCode, holdingsByCode, stressByCode };
    }

    const upperCodes = uniqueCodes.map((c) => c.toUpperCase());
    const placeholders = upperCodes.map(() => '?').join(', ');

    // 1. Single indexed batch fetch from fund_terminal_catalog
    const schemeRows = this.db
      .prepare(
        `SELECT * FROM fund_terminal_catalog
         WHERE UPPER(scheme_code) IN (${placeholders})`
      )
      .all(...upperCodes) as TerminalSchemeRecord[];

    for (const row of schemeRows) {
      schemesByCode[row.scheme_code.toUpperCase()] = row;
    }

    // Resolve ticker aliases (e.g. QUANTSC -> 120828, PPFAS -> 122639) cleanly into canonical codes
    const aliasToCanonical = new Map<string, string>();
    for (const code of upperCodes) {
      if (schemesByCode[code]) {
        aliasToCanonical.set(code, code);
      } else {
        const resolved = this.getTerminalFundDossier(code);
        if (resolved) {
          const canon = resolved.scheme_code.toUpperCase();
          schemesByCode[code] = resolved;
          schemesByCode[canon] = resolved;
          aliasToCanonical.set(code, canon);
        }
      }
    }

    const allLookupCodes = Array.from(
      new Set([...upperCodes, ...Array.from(aliasToCanonical.values())])
    );
    const allPlaceholders = allLookupCodes.map(() => '?').join(', ');

    // 2. Single indexed batch fetch from scheme_holdings
    const schemeHoldingRows = this.db
      .prepare(
        `SELECT scheme_code, name, isin, sector, asset_group, weight_pct
         FROM scheme_holdings
         WHERE UPPER(scheme_code) IN (${allPlaceholders})
         ORDER BY scheme_code, rank ASC`
      )
      .all(...allLookupCodes) as Array<{
        scheme_code: string;
        name: string;
        isin: string | null;
        sector: string;
        asset_group: string;
        weight_pct: number;
      }>;

    for (const h of schemeHoldingRows) {
      const key = h.scheme_code.toUpperCase();
      if (!holdingsByCode[key]) holdingsByCode[key] = [];
      holdingsByCode[key].push({
        isin: h.isin,
        securityName: h.name,
        sector: h.sector,
        assetClass: h.asset_group,
        weightPct: h.weight_pct,
        monthEnd: schemesByCode[key]?.nav_date ?? null,
      });
    }

    // 3. Single indexed batch fetch of latest month_end holdings from portfolio_holdings (if populated)
    const portfolioHoldingRows = this.db
      .prepare(
        `SELECT p.fund_code, p.month_end, p.isin, p.security_name, p.asset_group, p.asset_subgroup,
                ROUND(SUM(p.pct_of_fund), 4) AS pct_of_fund
         FROM portfolio_holdings p
         INNER JOIN (
           SELECT UPPER(fund_code) AS u_code, MAX(month_end) AS max_month
           FROM portfolio_holdings
           WHERE UPPER(fund_code) IN (${allPlaceholders})
           GROUP BY UPPER(fund_code)
         ) latest
           ON UPPER(p.fund_code) = latest.u_code AND p.month_end = latest.max_month
         GROUP BY UPPER(p.fund_code), p.month_end, p.isin, p.security_name
         ORDER BY pct_of_fund DESC`
      )
      .all(...allLookupCodes) as Array<{
        fund_code: string;
        month_end: string;
        isin: string;
        security_name: string;
        asset_group: string | null;
        asset_subgroup: string | null;
        pct_of_fund: number;
      }>;

    const groupedPortfolioHoldings: Record<string, PortfolioXrayBatchHolding[]> = {};
    for (const row of portfolioHoldingRows) {
      const key = row.fund_code.toUpperCase();
      if (!groupedPortfolioHoldings[key]) groupedPortfolioHoldings[key] = [];
      groupedPortfolioHoldings[key].push({
        isin: row.isin || null,
        securityName: row.security_name,
        sector: row.asset_subgroup || row.asset_group || null,
        assetClass: row.asset_group || null,
        weightPct: row.pct_of_fund,
        monthEnd: row.month_end,
      });
    }
    for (const [key, list] of Object.entries(groupedPortfolioHoldings)) {
      if (list.length > 0) {
        holdingsByCode[key] = list;
      }
    }

    // 4. Single indexed batch fetch from scheme_liquidity_stress
    const stressRows = this.db
      .prepare(
        `SELECT * FROM scheme_liquidity_stress
         WHERE UPPER(scheme_code) IN (${allPlaceholders})`
      )
      .all(...allLookupCodes) as SchemeLiquidityStressRow[];

    for (const s of stressRows) {
      stressByCode[s.scheme_code.toUpperCase()] = s;
    }

    // Mirror canonical holdings & stress rows onto alias keys for O(1) caller lookup
    for (const [alias, canon] of aliasToCanonical.entries()) {
      if (!holdingsByCode[alias] && holdingsByCode[canon]) {
        holdingsByCode[alias] = holdingsByCode[canon];
      }
      if (!stressByCode[alias] && stressByCode[canon]) {
        stressByCode[alias] = stressByCode[canon];
      }
    }

    return { schemesByCode, holdingsByCode, stressByCode };
  }

  public checkpointWal(mode: 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE' = 'RESTART'): void {
    if (this.dbPath === ':memory:') return;
    try {
      this.db.pragma(`wal_checkpoint(${mode})`);
    } catch {
      // ignore if already closed
    }
  }

  public close(): void {
    this.checkpointWal('RESTART');
    this.db.close();
  }
}
