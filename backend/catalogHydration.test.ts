import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { FinanciaMutualFundDatabase } from './catalog/database.ts';
import {
  parseAmfiNavAllText,
  refreshSchemeNavLive,
  resetLiveNavCircuitForTests,
  syncCatalogFromAmfiNavAll,
} from './services/liveNavSyncService.ts';

function createTempHydrationDb(): { dir: string; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'financia-hydration-'));
  const dbPath = path.join(dir, 'catalog.sqlite');

  // Pre-seed raw AMFI scheme_details & portfolio_holdings matching exact on-disk schema
  const raw = new Database(dbPath);
  raw.exec(`
    CREATE TABLE scheme_details (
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

    CREATE TABLE portfolio_holdings (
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
  `);

  const insertScheme = raw.prepare(`
    INSERT INTO scheme_details (
      scheme_code, isin, scheme_name, fund_name_latest, amc,
      category_group_clean, category_sub, scheme_plan, is_active,
      amfi_ssd_fund_id, fund_dedup_flag, amfi_daily_fund_aum_cr_all_plans,
      amfi_daily_riskometer, amfi_daily_benchmark, ssd_fund_managers,
      ssd_allotment_date, ssd_exit_load, ter_regular, ter_direct
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertScheme.run(
    '122639',
    'INF879O01027',
    'Parag Parikh Flexi Cap Fund - Direct Plan - Growth',
    'Parag Parikh Flexi Cap Fund',
    'PPFAS Mutual Fund',
    'Equity Scheme',
    'Flexi Cap Fund',
    'Direct',
    'PPFAS_FC',
    76500,
    'Very High',
    'NIFTY 500 TRI',
    'Rajeev Thakkar',
    '2013-05-24',
    '2% within 365 days',
    1.33,
    0.63
  );
  insertScheme.run(
    '122640',
    'INF879O01019',
    'Parag Parikh Flexi Cap Fund - Regular Plan - Growth',
    'Parag Parikh Flexi Cap Fund',
    'PPFAS Mutual Fund',
    'Equity Scheme',
    'Flexi Cap Fund',
    'Regular',
    'PPFAS_FC',
    76500,
    'Very High',
    'NIFTY 500 TRI',
    'Rajeev Thakkar',
    '2013-05-24',
    '2% within 365 days',
    1.33,
    0.63
  );
  insertScheme.run(
    '119598',
    'INF200KA1Y55',
    'SBI Corporate Bond Fund - Direct Plan - Growth',
    'SBI Corporate Bond Fund',
    'SBI Mutual Fund',
    'Debt Scheme',
    'Corporate Bond Fund',
    'Direct',
    'SBI_CB',
    21400,
    'Moderate',
    'NIFTY Corporate Bond Index',
    'Rajeev Radhakrishnan',
    '2019-02-01',
    'Nil',
    0.81,
    0.36
  );
  insertScheme.run(
    '118834',
    'INF769K01BI1',
    'Mirae Asset Large & Midcap Fund - Direct Plan - Growth',
    'Mirae Asset Large & Midcap Fund',
    'Mirae Asset Mutual Fund',
    'Equity Scheme',
    'Large & Mid Cap Fund',
    'Direct',
    'MIRAE_LM',
    38900,
    'Very High',
    'NIFTY LargeMidcap 250 TRI',
    'Neelesh Surana',
    '2013-01-01',
    '1% within 365 days',
    1.56,
    0.55
  );

  const insertHolding = raw.prepare(`
    INSERT INTO portfolio_holdings (
      fund_code, fund_name, fund_category, month_end, isin, security_name,
      market_value_lakh, quantity, pct_of_fund, asset_group, asset_subgroup, amfi_ssd_fund_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertHolding.run(
    '122639',
    'Parag Parikh Flexi Cap Fund',
    'Flexi Cap Fund',
    '2026-03-31',
    'INE040A01034',
    'HDFC Bank Ltd.',
    61500,
    4000000,
    8.15,
    'Equity',
    'Financial Services',
    'PPFAS_FC'
  );
  insertHolding.run(
    '122639',
    'Parag Parikh Flexi Cap Fund',
    'Flexi Cap Fund',
    '2026-03-31',
    'INE154A01025',
    'ITC Ltd.',
    48500,
    9800000,
    6.42,
    'Equity',
    'Consumer Staples',
    'PPFAS_FC'
  );
  raw.close();

  return { dir, dbPath };
}

test('FinanciaMutualFundDatabase hydrates scheme_details + portfolio_holdings and supports FTS5 search & pagination', () => {
  const { dir, dbPath } = createTempHydrationDb();
  try {
    const mfDb = new FinanciaMutualFundDatabase(dbPath);
    const stats = mfDb.getTerminalStats();
    assert.ok(stats.totalSchemes >= 4, `Expected hydrated schemes >= 4, got ${stats.totalSchemes}`);

    // FTS5 search across hydrated schemes
    const ppfasDirect = mfDb.searchTerminalFunds({
      q: 'Parag Parikh',
      planType: 'Direct',
      limit: 10,
      offset: 0,
    });
    assert.ok(ppfasDirect.length >= 1, 'FTS5 search must match Parag Parikh Direct');
    assert.equal(ppfasDirect[0].plan_type, 'Direct');

    // Pagination + total count consistency
    const totalDirect = mfDb.countTerminalFunds({ planType: 'Direct' });
    const page1 = mfDb.searchTerminalFunds({ planType: 'Direct', limit: 2, offset: 0 });
    const page2 = mfDb.searchTerminalFunds({ planType: 'Direct', limit: 2, offset: 2 });
    assert.ok(totalDirect >= 3);
    assert.equal(page1.length, 2);
    assert.ok(page2.length >= 1);
    assert.notEqual(page1[0].scheme_code, page2[0].scheme_code);

    // FTS5 punctuation / injection resilience (must never throw SQLITE_ERROR)
    const trickyQuery = mfDb.searchTerminalFunds({
      q: 'Large & Midcap "Fund" OR (DROP TABLE*) --',
      limit: 10,
    });
    assert.ok(Array.isArray(trickyQuery));

    // Hydrated holdings linked via amfi_ssd_fund_id
    const holdings = mfDb.getHoldings('122639');
    assert.ok(holdings.length >= 2, 'Holdings should hydrate from portfolio_holdings via amfi_ssd_fund_id');
    assert.equal(holdings[0].isin, 'INE040A01034');

    mfDb.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parseAmfiNavAllText parses semicolon-delimited AMFI NAVAll lines strictly', () => {
  const sample = [
    'Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Net Asset Value;Date',
    '',
    'Open Ended Schemes(Equity Scheme - Flexi Cap Fund)',
    '122639;INF879O01027;-;Parag Parikh Flexi Cap Fund - Direct Plan - Growth;88.4521;03-Apr-2026',
    '119598;INF200KA1Y55;-;SBI Corporate Bond Fund - Direct Plan - Growth;15.7240;03-Apr-2026',
    'BADCODE;INF000;INF000;Invalid;N.A.;03-Apr-2026',
    '120001;INF000;INF000;Negative;-5.00;03-Apr-2026',
  ].join('\n');

  const parsed = parseAmfiNavAllText(sample);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0], { schemeCode: '122639', nav: 88.4521, navDate: '2026-04-03' });
  assert.deepEqual(parsed[1], { schemeCode: '119598', nav: 15.724, navDate: '2026-04-03' });
});

test('refreshSchemeNavLive updates SQLite on success and trips circuit breaker after 3 failures', async () => {
  const { dir, dbPath } = createTempHydrationDb();
  try {
    resetLiveNavCircuitForTests();
    const mfDb = new FinanciaMutualFundDatabase(dbPath);

    // 1) Successful MFAPI live refresh
    const okResult = await refreshSchemeNavLive(mfDb, '122639', {
      fetcher: async () =>
        new Response(
          JSON.stringify({
            meta: { scheme_code: 122639 },
            data: [{ date: '04-04-2026', nav: '91.2345' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
    });
    assert.equal(okResult.updated, true);
    assert.equal(okResult.source, 'mfapi_live');
    assert.equal(okResult.nav, 91.2345);
    assert.equal(okResult.navDate, '2026-04-04');

    const updatedDossier = mfDb.getTerminalFundDossier('122639');
    assert.equal(updatedDossier?.nav, 91.2345);
    assert.equal(updatedDossier?.nav_date, '2026-04-04');

    // 2) Bulk AMFI sync updates matching SQLite rows atomically
    const bulk = await syncCatalogFromAmfiNavAll(mfDb, {
      fetcher: async () =>
        new Response(
          '119598;INF200KA1Y55;-;SBI Corporate Bond Direct;16.1025;04-Apr-2026\n',
          { status: 200 }
        ),
    });
    assert.equal(bulk.source, 'amfi_navall');
    assert.equal(bulk.updatedCount, 1);
    assert.equal(mfDb.getTerminalFundDossier('119598')?.nav, 16.1025);

    // 3) 3 consecutive failures open the circuit breaker and serve SQLite cache cleanly
    const failingFetcher: typeof fetch = async () => {
      throw new Error('ECONNREFUSED');
    };
    await refreshSchemeNavLive(mfDb, '122639', { fetcher: failingFetcher });
    await refreshSchemeNavLive(mfDb, '122639', { fetcher: failingFetcher });
    await refreshSchemeNavLive(mfDb, '122639', { fetcher: failingFetcher });

    let calledWhileOpen = false;
    const circuitRes = await refreshSchemeNavLive(mfDb, '122639', {
      fetcher: async () => {
        calledWhileOpen = true;
        return new Response('{}', { status: 200 });
      },
    });
    assert.equal(circuitRes.source, 'circuit_open');
    assert.equal(circuitRes.updated, false);
    assert.equal(circuitRes.nav, 91.2345);
    assert.equal(calledWhileOpen, false);

    resetLiveNavCircuitForTests();
    mfDb.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hydrateFromSchemeDetails stores nulls when nav_master is absent and computes real metrics when present', () => {
  const { dir, dbPath } = createTempHydrationDb();
  const prevDbPath = process.env.DATABASE_PATH;
  try {
    const missingNavPath = path.join(dir, 'nonexistent_nav_master.db');
    process.env.DATABASE_PATH = missingNavPath;

    const mfDb = new FinanciaMutualFundDatabase(dbPath);
    const noNavScheme = mfDb.getExactTerminalFund('122639');
    assert.ok(noNavScheme);
    assert.equal(noNavScheme.nav, 0);
    assert.equal(noNavScheme.cagr_1y, null);
    assert.equal(noNavScheme.cagr_3y, null);
    assert.equal(noNavScheme.cagr_5y, null);
    assert.equal(noNavScheme.benchmark_3y, null);
    assert.equal(noNavScheme.sharpe, null);
    assert.equal(noNavScheme.max_drawdown, null);
    mfDb.close();

    // Reopening existing hydrated catalog must NOT overwrite null metrics with seedFromScreenerUniverse()
    const mfDbReopen = new FinanciaMutualFundDatabase(dbPath);
    const reopenedScheme = mfDbReopen.getExactTerminalFund('122639');
    assert.ok(reopenedScheme);
    assert.equal(reopenedScheme.cagr_3y, null);
    assert.equal(reopenedScheme.sharpe, null);

    // Create a temp nav_master with 400 days of chronological NAV history for 122639
    const realNavDbPath = path.join(dir, 'test_nav_master.db');
    const navRaw = new Database(realNavDbPath);
    navRaw.exec(
      'CREATE TABLE nav_master(scheme_code BIGINT, date VARCHAR, nav DOUBLE, scheme_name VARCHAR, isin VARCHAR, "source" VARCHAR);' +
      'CREATE INDEX idx_nav_scheme ON nav_master(scheme_code);'
    );
    const ins = navRaw.prepare(
      'INSERT INTO nav_master VALUES (?, ?, ?, ?, ?, ?)'
    );
    const startMs = Date.parse('2025-01-01T00:00:00Z');
    for (let i = 0; i < 400; i += 1) {
      const iso = new Date(startMs + i * 86_400_000).toISOString().slice(0, 10);
      const nav = Number((50 + i * 0.05 + (i % 5 === 0 ? -0.4 : 0.1)).toFixed(4));
      ins.run(122639, iso, nav, 'Parag Parikh Flexi Cap Fund - Direct Plan - Growth', 'INF879O01027', 'MF');
    }
    navRaw.close();

    mfDbReopen.hydrateFromSchemeDetails(realNavDbPath);
    const enriched = mfDbReopen.getExactTerminalFund('122639');
    assert.ok(enriched);
    assert.ok(enriched.nav > 65);
    assert.ok(typeof enriched.cagr_1y === 'number' && enriched.cagr_1y > 0);
    assert.equal(enriched.cagr_3y, null); // < 3 years of history
    assert.equal(enriched.benchmark_3y, null);
    assert.ok(enriched.sharpe !== null);
    assert.ok(typeof enriched.max_drawdown === 'number' && enriched.max_drawdown <= 0);
    mfDbReopen.close();
  } finally {
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
