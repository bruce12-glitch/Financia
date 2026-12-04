import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateInformationRatio,
  calculateMultiPeriodInformationRatio,
  SEBI_IR_CIRCULAR_REF,
} from './informationRatioEngine.ts';
import type { DailyNavPoint } from './rollingReturnsEngine.ts';

function buildTradingSeries(days: number, dailyReturns: (i: number) => number): DailyNavPoint[] {
  const out: DailyNavPoint[] = [];
  let nav = 100;
  let dt = new Date(Date.UTC(2022, 0, 3));
  let count = 0;

  while (count <= days) {
    if (dt.getUTCDay() !== 0 && dt.getUTCDay() !== 6) {
      if (count > 0) {
        nav = nav * (1 + dailyReturns(count));
      }
      out.push({
        time: dt.toISOString().slice(0, 10),
        close: Number(nav.toFixed(6)),
      });
      count++;
    }
    dt = new Date(dt.getTime() + 86_400_000);
  }
  return out;
}

describe('informationRatioEngine (SEBI Circular 2025/6 Parity)', () => {
  it('computes exact daily excess return, annualized Tracking Error, and Information Ratio via exact-date inner join', () => {
    // Benchmark: alternating +0.5% / -0.2%
    // Fund: benchmark + deterministic excess (+0.04% on even days, +0.01% on odd days -> mean excess +0.025%/day, daily std ~0.015%)
    const bench = buildTradingSeries(300, (i) => (i % 2 === 0 ? 0.005 : -0.002));
    const fund = buildTradingSeries(300, (i) => {
      const b = i % 2 === 0 ? 0.005 : -0.002;
      const excess = i % 2 === 0 ? 0.0004 : 0.0001;
      return b + excess;
    });

    // Inject an unmatched extra date in fund (must NOT be forward-filled)
    fund.push({ time: '2023-12-31', close: 999.99 });

    const res = calculateInformationRatio({
      fundSeries: fund,
      benchmarkSeries: bench,
      window: '1Y',
    });

    assert.equal(res.overlappingTradingDays, 252);
    assert.equal(res.lowSignal, false);
    assert.equal(res.zeroTrackingError, false);
    assert.equal(res.signalFlag, null);
    assert.ok(res.annualizedActiveReturnPct !== null);
    // Expected active return ~ 0.00025 * 252 * 100 = 6.30%
    assert.ok(Math.abs(res.annualizedActiveReturnPct - 6.3) < 0.2, `Got ${res.annualizedActiveReturnPct}`);
    assert.ok(res.trackingErrorPct !== null && res.trackingErrorPct > 0);
    assert.ok(res.informationRatio !== null && res.informationRatio > 10);
  });

  it('flags windows with fewer than 250 overlapping trading days as Low-Signal Window (< 1Y)', () => {
    const bench = buildTradingSeries(120, (i) => (i % 2 === 0 ? 0.003 : -0.001));
    const fund = buildTradingSeries(120, (i) => (i % 2 === 0 ? 0.004 : -0.0015));

    const report = calculateMultiPeriodInformationRatio({
      fundSeries: fund,
      benchmarkSeries: bench,
      assetClass: 'Equity',
    });

    assert.equal(report.circularRef, SEBI_IR_CIRCULAR_REF);
    assert.equal(report.isEquityOrientedScheme, true);
    assert.equal(report.byWindow['1Y'].lowSignal, true);
    assert.equal(report.byWindow['1Y'].signalFlag, 'Low-Signal Window (< 1Y)');
  });

  it('guards against zero tracking error when scheme identically tracks benchmark', () => {
    const identical = buildTradingSeries(260, (i) => (i % 3 === 0 ? 0.004 : -0.001));
    const res = calculateInformationRatio({
      fundSeries: identical,
      benchmarkSeries: identical,
      window: '1Y',
    });

    assert.equal(res.zeroTrackingError, true);
    assert.equal(res.trackingErrorPct, 0);
    assert.equal(res.informationRatio, null);
    assert.match(res.signalFlag ?? '', /Zero Tracking Error/i);
  });
});
