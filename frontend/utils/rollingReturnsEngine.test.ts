import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { calculateRollingReturns, type DailyNavPoint } from './rollingReturnsEngine.ts';

function generateSyntheticSeries(
  startIso: string,
  days: number,
  annualRate: number,
  skipWeekends = true
): DailyNavPoint[] {
  const [y, m, d] = startIso.split('-').map(Number);
  const startMs = Date.UTC(y, m - 1, d);
  const dailyGrowth = Math.pow(1 + annualRate, 1 / 365);
  const out: DailyNavPoint[] = [];

  for (let i = 0; i <= days; i++) {
    const dt = new Date(startMs + i * 86_400_000);
    const dow = dt.getUTCDay();
    if (skipWeekends && (dow === 0 || dow === 6)) continue;
    const iso = dt.toISOString().slice(0, 10);
    out.push({
      time: iso,
      close: Number((100 * Math.pow(dailyGrowth, i)).toFixed(4)),
    });
  }
  return out;
}

describe('rollingReturnsEngine (Daily Rolling 1Y/3Y/5Y CAGR)', () => {
  it('computes exact ~15% daily rolling 1Y & 3Y CAGR with holiday/weekend tolerance and 100% benchmark beat rate', () => {
    const fund = generateSyntheticSeries('2020-01-01', 1500, 0.15, true);
    const bench = generateSyntheticSeries('2020-01-01', 1500, 0.10, true);

    const res1Y = calculateRollingReturns({
      fundSeries: fund,
      benchmarkSeries: bench,
      window: '1Y',
    });

    assert.equal(res1Y.insufficientHistory, false);
    assert.ok(res1Y.windowCount > 500);
    assert.ok(res1Y.mean !== null && Math.abs(res1Y.mean - 15.0) < 0.1);
    assert.ok(res1Y.median !== null && Math.abs(res1Y.median - 15.0) < 0.1);
    assert.equal(res1Y.positiveWindowsPct, 100);
    assert.equal(res1Y.benchmarkBeatRatePct, 100);
    assert.ok(res1Y.avgExcessCagr !== null && Math.abs(res1Y.avgExcessCagr - 5.0) < 0.1);

    // Bucket 15–20% (or 10–15% depending on 14.99 vs 15.00 rounding) sums to 100% across all 6 buckets
    assert.equal(res1Y.buckets.length, 6);
    const totalCount = res1Y.buckets.reduce((s, b) => s + b.count, 0);
    assert.equal(totalCount, res1Y.windowCount);

    const res3Y = calculateRollingReturns({
      fundSeries: fund,
      benchmarkSeries: bench,
      window: '3Y',
    });
    assert.equal(res3Y.insufficientHistory, false);
    assert.ok(res3Y.windowCount > 150);
    assert.ok(res3Y.mean !== null && Math.abs(res3Y.mean - 15.0) < 0.1);
  });

  it('handles insufficient history (< 1Y) cleanly without throwing or returning NaN', () => {
    const shortFund = generateSyntheticSeries('2025-01-01', 180, 0.12, true);
    const res = calculateRollingReturns({
      fundSeries: shortFund,
      window: '1Y',
    });
    assert.equal(res.insufficientHistory, true);
    assert.equal(res.windowCount, 0);
    assert.equal(res.mean, null);
    assert.equal(res.buckets.length, 6);
  });

  it('respects holiday tolerance and skips windows with gaps > 7 calendar days', () => {
    const sparse: DailyNavPoint[] = [
      { time: '2023-01-01', close: 100 },
      { time: '2024-01-20', close: 120 }, // 19 days past 1Y mark -> outside 7d tolerance
      { time: '2024-01-04', close: 112 }, // 3 days past 1Y mark -> within 7d tolerance
    ];
    const res = calculateRollingReturns({
      fundSeries: sparse,
      window: '1Y',
      holidayToleranceDays: 7,
    });
    assert.equal(res.windowCount, 1);
    assert.equal(res.rollingSeries[0].time, '2024-01-04');
  });
});
