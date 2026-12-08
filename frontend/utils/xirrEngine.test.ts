import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCashflowsFromTransactions,
  calculateXirr,
  computeShadowBenchmark,
  computeTwrr,
  type BenchmarkNavPoint,
} from './xirrEngine.ts';
import type { PortfolioTransaction } from './portfolioLedgerEngine.ts';

describe('xirrEngine (Cashflow-Weighted XIRR & Shadow Benchmark)', () => {
  it('calculates exact annualized XIRR for a 1-year lump-sum investment (+20% exact)', () => {
    const res = calculateXirr([
      { date: '2024-01-01', amount: -100000 },
      { date: '2024-12-31', amount: 120000 }, // 365 days in leap year 2024 = 365d exactly
    ]);
    assert.equal(res.method === 'newton_raphson' || res.method === 'bisection', true);
    assert.ok(res.xirrPct !== null);
    assert.ok(Math.abs(res.xirrPct - 20.0) < 0.05, `Expected ~20%, got ${res.xirrPct}`);
    assert.equal(res.absoluteReturnPct, 20);
  });

  it('calculates accurate XIRR across irregular SIPs and partial redemptions', () => {
    // Ground-truth check: compound every cashflow forward at exactly 15% annualized
    const r = 0.15;
    const valDate = '2025-07-01';
    const flows = [
      { date: '2024-01-01', amount: -10000 },
      { date: '2024-04-15', amount: -15000 },
      { date: '2024-09-20', amount: -12000 },
      { date: '2025-01-10', amount: 8000 }, // partial redemption
    ];
    const toMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
    const endMs = toMs(valDate);
    let terminalVal = 0;
    for (const f of flows) {
      const yrs = (endMs - toMs(f.date)) / (86_400_000 * 365);
      terminalVal += -f.amount * Math.pow(1 + r, yrs);
    }

    const res = calculateXirr([...flows, { date: valDate, amount: Number(terminalVal.toFixed(2)) }]);
    assert.ok(res.xirrPct !== null);
    assert.ok(Math.abs(res.xirrPct - 15.0) < 0.05, `Expected ~15.00%, got ${res.xirrPct}`);
  });

  it('handles holding periods < 30 days by returning absolute return and short-horizon note', () => {
    const res = calculateXirr([
      { date: '2025-05-01', amount: -50000 },
      { date: '2025-05-20', amount: 52500 },
    ]);
    assert.equal(res.xirrPct, null);
    assert.equal(res.method, 'short_horizon_fallback');
    assert.equal(res.absoluteReturnPct, 5);
    assert.match(res.note ?? '', /requires >= 30d/i);
  });

  it('handles negative XIRR cleanly via Newton-Raphson / bisection fallback', () => {
    const res = calculateXirr([
      { date: '2024-01-01', amount: -100000 },
      { date: '2024-12-31', amount: 75000 },
    ]);
    assert.ok(res.xirrPct !== null);
    assert.ok(Math.abs(res.xirrPct - -25.0) < 0.05, `Expected ~-25%, got ${res.xirrPct}`);
  });

  it('replays exact historical cashflows into Shadow Benchmark and computes Alpha bps', () => {
    const txs: PortfolioTransaction[] = [
      {
        id: 't1',
        schemeCode: 'PPFAS',
        schemeName: 'Parag Parikh Flexi Cap',
        assetClass: 'Equity',
        type: 'sip',
        date: '2024-01-01',
        units: 100,
        nav: 100,
        amountInr: 10000,
      },
      {
        id: 't2',
        schemeCode: 'PPFAS',
        schemeName: 'Parag Parikh Flexi Cap',
        assetClass: 'Equity',
        type: 'sip',
        date: '2024-07-01',
        units: 100,
        nav: 110,
        amountInr: 11000,
      },
    ];

    // Benchmark rises linearly from 100 -> 112 over the year (~12% annualized)
    const benchSeries: BenchmarkNavPoint[] = [
      { time: '2024-01-01', close: 100 },
      { time: '2024-04-01', close: 103 },
      { time: '2024-07-01', close: 106 },
      { time: '2024-10-01', close: 109 },
      { time: '2024-12-31', close: 112 },
    ];

    // Portfolio ends at NAV 130 -> 200 * 130 = ₹26,000 (strongly outperforming benchmark)
    const result = computeShadowBenchmark({
      transactions: txs,
      portfolioCurrentValueInr: 26000,
      valuationDateIso: '2024-12-31',
      benchmarkSymbol: 'NIFTYBEES',
      benchmarkName: 'Nifty 50 Index Proxy',
      benchmarkNavSeries: benchSeries,
    });

    assert.ok(result.portfolioXirr.xirrPct !== null);
    assert.ok(result.benchmarkXirr.xirrPct !== null);
    assert.ok(result.alphaPct !== null && result.alphaPct > 10);
    assert.ok(result.alphaBps !== null && result.alphaBps > 1000);
    assert.ok(result.curve.length >= 5);
    assert.equal(result.curve[result.curve.length - 1].portfolioValue, 26000);
    assert.ok(result.benchmarkFinalValueInr > 21000 && result.benchmarkFinalValueInr < 24000);

    const cfs = buildCashflowsFromTransactions(txs, 26000, '2024-12-31');
    assert.equal(cfs.length, 3);
    assert.equal(cfs[0].amount, -10000);
    assert.equal(cfs[2].amount, 26000);
  });

  it('computes true Time-Weighted Rate of Return (TWRR) independent of large late inflows', () => {
    const txs: PortfolioTransaction[] = [
      {
        id: 't1',
        schemeCode: 'PPFAS',
        schemeName: 'Parag Parikh Flexi Cap',
        assetClass: 'Equity',
        type: 'lump_sum',
        date: '2024-01-01',
        units: 100,
        nav: 100,
        amountInr: 10000,
      },
      {
        id: 't2',
        schemeCode: 'PPFAS',
        schemeName: 'Parag Parikh Flexi Cap',
        assetClass: 'Equity',
        type: 'sip',
        date: '2024-07-01',
        units: 5000,
        nav: 120,
        amountInr: 600000,
      },
    ];
    // H1 (+20%): NAV 100 -> 120; H2 (+10%): NAV 120 -> 132. True TWRR = 1.2 * 1.1 - 1 = +32.0%
    const navSeries: BenchmarkNavPoint[] = [
      { time: '2024-01-01', close: 100 },
      { time: '2024-07-01', close: 120 },
      { time: '2024-12-31', close: 132 },
    ];
    const totalValueEnd = 5100 * 132;
    const twrr = computeTwrr({
      transactions: txs,
      portfolioCurrentValueInr: totalValueEnd,
      valuationDateIso: '2024-12-31',
      schemeNavSeriesByCode: { PPFAS: navSeries },
    });

    assert.equal(twrr.method, 'twrr_chain');
    assert.equal(twrr.subPeriodCount, 2);
    assert.ok(twrr.cumulativeTwrrPct !== null);
    assert.ok(Math.abs(twrr.cumulativeTwrrPct - 32) < 0.25, `Expected ~32% TWRR, got ${twrr.cumulativeTwrrPct}`);
    assert.ok(twrr.annualizedTwrrPct !== null);

    // Sub-30d window returns cumulative without misleading annualized projection
    const shortTwrr = computeTwrr({
      transactions: [txs[0]],
      portfolioCurrentValueInr: 10200,
      valuationDateIso: '2024-01-15',
      schemeNavSeriesByCode: { PPFAS: [{ time: '2024-01-01', close: 100 }, { time: '2024-01-15', close: 102 }] },
    });
    assert.equal(shortTwrr.cumulativeTwrrPct, 2);
    assert.equal(shortTwrr.annualizedTwrrPct, null);
  });
});
