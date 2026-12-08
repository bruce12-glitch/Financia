import test from 'node:test';
import assert from 'node:assert/strict';
import type { NormalizedChartBar } from './chartDataAdapter.ts';
import { computeSeasonalityMatrix, MONTH_LABELS } from './seasonalityEngine.ts';

function makeMonthlySeries(monthlyCloses: Array<{ date: string; close: number }>): NormalizedChartBar[] {
  return monthlyCloses.map(({ date, close }) => ({
    time: date,
    open: close,
    high: close,
    low: close,
    close,
    value: close,
    volume: null,
  }));
}

test('computeSeasonalityMatrix returns empty structure for < 2 bars', () => {
  const res = computeSeasonalityMatrix([]);
  assert.deepEqual(res.years, []);
  assert.equal(res.monthlyStats.length, 12);
  assert.equal(res.bestMonth, null);
  assert.equal(res.worstMonth, null);
  assert.equal(res.overallWinRatePct, null);
});

test('computeSeasonalityMatrix calculates exact monthly returns, compounded yearly totals, and win rates', () => {
  const bars = makeMonthlySeries([
    { date: '2024-01-02', close: 100 },
    { date: '2024-01-31', close: 110 }, // Jan 2024: +10%
    { date: '2024-02-29', close: 99 },  // Feb 2024: -10% vs Jan end (110 -> 99)
    { date: '2024-03-28', close: 118.8 }, // Mar 2024: +20% vs Feb end (99 -> 118.8)
    { date: '2025-01-02', close: 118.8 }, // First trading bar of Jan 2025 (no multi-month gap chaining)
    { date: '2025-01-31', close: 130.68 }, // Jan 2025: +10% (118.8 -> 130.68)
    { date: '2025-02-28', close: 124.146 }, // Feb 2025: -5% vs Jan 2025 end
  ]);

  const res = computeSeasonalityMatrix(bars);
  assert.deepEqual(res.years, [2025, 2024]); // newest year first
  assert.equal(MONTH_LABELS.length, 12);

  // 2024 Jan, Feb, Mar
  assert.equal(res.cellsByYear[2024][0].returnPct, 10);
  assert.equal(res.cellsByYear[2024][1].returnPct, -10);
  assert.equal(res.cellsByYear[2024][2].returnPct, 20);
  // Compounded 2024: (1.1 * 0.9 * 1.2 - 1) * 100 = 18.8%
  assert.equal(res.yearlyTotalsPct[2024], 18.8);

  // Jan average across 2024 (+10%) & 2025 (+10%) = +10%, 100% win rate
  assert.equal(res.monthlyStats[0].avgReturnPct, 10);
  assert.equal(res.monthlyStats[0].winRatePct, 100);
  assert.equal(res.monthlyStats[0].sampleCount, 2);

  // Feb average across 2024 (-10%) & 2025 (-5%) = -7.5%, 0% win rate
  assert.equal(res.monthlyStats[1].avgReturnPct, -7.5);
  assert.equal(res.monthlyStats[1].winRatePct, 0);

  assert.equal(res.bestMonth?.label, 'Mar');
  assert.equal(res.worstMonth?.label, 'Feb');
  // 3 positive months out of 5 = 60%
  assert.equal(res.overallWinRatePct, 60);
});
