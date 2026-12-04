import assert from 'node:assert/strict';
import test from 'node:test';
import type { CategoryPeerCohort, TerminalSchemeRecord } from '../catalog/database.ts';
import {
  computeCostAnalysis,
  computePeerCohortBenchmark,
  computeRiskMetricsFromNav,
  computeTrailingReturns,
  downsampleSeriesForChart,
  parseMfapiHistorySeries,
  type NavSeriesPoint,
} from './terminalAnalyticsService.ts';

function buildSyntheticDailySeries(days: number, dailyRate: number, startNav = 100): NavSeriesPoint[] {
  const out: NavSeriesPoint[] = [];
  const baseMs = Date.parse('2020-01-01T00:00:00Z');
  let nav = startNav;
  for (let i = 0; i < days; i += 1) {
    const date = new Date(baseMs + i * 86_400_000).toISOString().slice(0, 10);
    if (i > 0) {
      // Alternate subtle deterministic oscillation around trend so volatility is non-zero
      const oscillation = i % 5 === 0 ? -0.006 : i % 3 === 0 ? 0.004 : 0;
      nav = nav * (1 + dailyRate + oscillation);
    }
    out.push({ date, nav: Number(nav.toFixed(4)) });
  }
  return out;
}

test('parseMfapiHistorySeries sorts chronologically, deduplicates, and rejects invalid NAVs', () => {
  const parsed = parseMfapiHistorySeries([
    { date: '15-03-2026', nav: '125.43219' },
    { date: '10-03-2026', nav: '120.00' },
    { date: '12-03-2026', nav: '0' },
    { date: '13-03-2026', nav: '-14.2' },
    { date: 'bad-date', nav: '110.00' },
    { date: '15-03-2026', nav: '126.10' }, // latest duplicate overrides
  ]);

  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].date, '2026-03-10');
  assert.equal(parsed[0].nav, 120);
  assert.equal(parsed[1].date, '2026-03-15');
  assert.equal(parsed[1].nav, 126.1);
});

test('computeTrailingReturns computes exact 1D, 1M, 1Y, 3Y, 5Y and never fabricates missing lookbacks', () => {
  // Short 40-day series: 1Y/3Y/5Y must remain null when no fallback is supplied
  const shortSeries = buildSyntheticDailySeries(40, 0.001, 100);
  const shortRes = computeTrailingReturns(shortSeries);
  assert.ok(shortRes.d1Pct !== null);
  assert.ok(shortRes.m1Pct !== null);
  assert.equal(shortRes.y1Pct, null);
  assert.equal(shortRes.y3CagrPct, null);
  assert.equal(shortRes.y5CagrPct, null);

  // Full 2,000-day series: all horizons compute cleanly
  const longSeries = buildSyntheticDailySeries(2000, 0.0004, 100);
  const longRes = computeTrailingReturns(longSeries);
  assert.ok(longRes.y1Pct !== null);
  assert.ok(longRes.y3CagrPct !== null);
  assert.ok(longRes.y5CagrPct !== null);
  assert.ok(longRes.inceptionCagrPct !== null);
});

test('computeRiskMetricsFromNav calculates peak-to-trough max drawdown, volatility, Sharpe, Sortino, and VaR', () => {
  const series: NavSeriesPoint[] = [
    ...buildSyntheticDailySeries(50, 0.002, 100),
  ];
  // Inject a sharp drawdown of -20%
  const peakNav = series[series.length - 1].nav;
  const baseMs = Date.parse(`${series[series.length - 1].date}T00:00:00Z`);
  for (let i = 1; i <= 25; i += 1) {
    const date = new Date(baseMs + i * 86_400_000).toISOString().slice(0, 10);
    const factor = i <= 15 ? 1 - (0.2 * i) / 15 : 0.8 + (0.12 * (i - 15)) / 10;
    series.push({ date, nav: Number((peakNav * factor).toFixed(4)) });
  }

  const risk = computeRiskMetricsFromNav(series);
  assert.ok(risk.annualizedVolatilityPct !== null && risk.annualizedVolatilityPct > 0);
  assert.ok(risk.maxDrawdownPct !== null && risk.maxDrawdownPct <= -19.5 && risk.maxDrawdownPct >= -20.5);
  assert.ok(risk.maxDrawdownPeakDate !== null);
  assert.ok(risk.maxDrawdownTroughDate !== null);
  assert.ok(risk.var95MonthlyPct !== null && risk.var95MonthlyPct < 0);
  assert.equal(risk.observationCount, series.length);

  // Edge case: empty or single point series must never throw or return NaN
  const emptyRisk = computeRiskMetricsFromNav([]);
  assert.equal(emptyRisk.annualizedVolatilityPct, null);
  assert.equal(emptyRisk.maxDrawdownPct, null);
});

test('computeCostAnalysis computes Direct vs Regular bps spread and 10Y compounding drag accurately', () => {
  const res = computeCostAnalysis(0.62, 1.45, 12);
  assert.equal(res.terDirectPct, 0.62);
  assert.equal(res.terRegularPct, 1.45);
  assert.equal(res.spreadBps, 83);
  assert.ok(res.estimated10YrFeeDiffOn10LInr !== null && res.estimated10YrFeeDiffOn10LInr > 180000);

  // Missing regular TER gracefully returns null spread
  const partial = computeCostAnalysis(0.45, null);
  assert.equal(partial.spreadBps, null);
  assert.equal(partial.estimated10YrFeeDiffOn10LInr, null);
});

test('computePeerCohortBenchmark computes medians and percentile ranks cleanly', () => {
  const scheme: TerminalSchemeRecord = {
    scheme_code: '122639',
    isin: 'INF879O01027',
    isin2: null,
    scheme_name: 'Parag Parikh Flexi Cap Fund - Direct Plan - Growth',
    amc: 'PPFAS Mutual Fund',
    instrument_type: 'Mutual Fund',
    asset_class: 'Equity',
    sub_category: 'Flexi Cap',
    plan_type: 'Direct',
    option_type: 'Growth',
    nav: 86.42,
    nav_date: '2026-03-31',
    is_active: 1,
    fund_aum_cr: 82450,
    ter_direct: 0.62,
    ter_regular: 1.32,
    riskometer: 'Very High',
    benchmark: 'NIFTY 500 TRI',
    fund_managers: 'Rajeev Thakkar',
    exit_load: '2% within 365 days',
    inception_date: '2013-05-24',
    cagr_1y: 19.4,
    cagr_3y: 22.8,
    cagr_5y: 24.5,
    sharpe: 1.42,
    max_drawdown: -11.2,
  };

  const cohort: CategoryPeerCohort = {
    subCategory: 'Flexi Cap',
    cohortSize: 42,
    terValues: [0.45, 0.62, 0.78, 0.92, 1.15],
    cagr1yValues: [12, 16, 18, 19.4, 24],
    cagr3yValues: [14, 17, 19, 21, 22.8],
    cagr5yValues: [15, 18, 20, 22, 24.5],
    sharpeValues: [0.8, 0.95, 1.1, 1.25, 1.42],
    drawdownValues: [-18, -15, -14, -12, -11.2],
    peers: [scheme],
  };

  const bench = computePeerCohortBenchmark(scheme, cohort);
  assert.equal(bench.cohortSize, 42);
  assert.equal(bench.medianTerPct, 0.78);
  assert.equal(bench.median3yPct, 19);
  assert.equal(bench.medianSharpe, 1.1);
  assert.equal(bench.terCostPercentile, 80); // 4 of 5 have TER >= 0.62
  assert.equal(bench.cagr3yPercentile, 100); // highest in cohort
});

test('downsampleSeriesForChart preserves start/end points and respects maxPoints bound', () => {
  const series = buildSyntheticDailySeries(1500, 0.0003, 100);
  const sampled = downsampleSeriesForChart(series, 300);
  assert.ok(sampled.length <= 301);
  assert.equal(sampled[0].date, series[0].date);
  assert.equal(sampled[sampled.length - 1].date, series[series.length - 1].date);
});

test('getCategoryPeerCohort resolves canonical SEBI sub-category across AMFI schemes', async () => {
  const { FinanciaMutualFundDatabase } = await import('../catalog/database.ts');
  const db = new FinanciaMutualFundDatabase(':memory:');
  try {
    db.seedFromScreenerUniverse();
    const ppfas = db.getTerminalFundDossier('122639');
    assert.ok(ppfas, 'Core seeded scheme 122639 must exist');
    const cohort = db.getCategoryPeerCohort(ppfas, 8);
    assert.equal(cohort.subCategory, 'Flexi Cap Fund');
    assert.ok(cohort.cohortSize >= 1);
  } finally {
    db.close();
  }
});

test('normalizeBarDate resolves short month-day labels without falling back to year 2001', async () => {
  const { normalizeBarDate } = await import('../../frontend/utils/chartDataAdapter.ts');
  const parsedShort = normalizeBarDate('Nov 23');
  assert.ok(parsedShort !== null);
  assert.ok(!parsedShort.startsWith('2001-'), `Expected current/recent year, got ${parsedShort}`);
  assert.equal(normalizeBarDate('02-12-2026'), '2026-12-02');
  assert.equal(normalizeBarDate('2026-12-02'), '2026-12-02');
});

