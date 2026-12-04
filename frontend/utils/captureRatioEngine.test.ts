import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateCaptureRatios,
  classifyCaptureQuadrant,
  computeCaptureQuadrantComparison,
} from './captureRatioEngine.ts';
import type { DailyNavPoint } from './rollingReturnsEngine.ts';

function buildMonthlySeries(monthlyReturns: number[], startYear = 2023): DailyNavPoint[] {
  const out: DailyNavPoint[] = [];
  let nav = 100;
  // Base month 0
  out.push({ time: `${startYear - 1}-12-28`, close: nav });
  for (let i = 0; i < monthlyReturns.length; i++) {
    const year = startYear + Math.floor(i / 12);
    const month = (i % 12) + 1;
    nav = nav * (1 + monthlyReturns[i]);
    const ym = `${year}-${String(month).padStart(2, '0')}`;
    out.push({ time: `${ym}-28`, close: Number(nav.toFixed(6)) });
  }
  return out;
}

describe('captureRatioEngine (Upside/Downside Capture & 4-Quadrant Classification)', () => {
  it('classifies a Defensive Compounder (Up >= 100%, Down < 100%) accurately', () => {
    const benchReturns = [0.04, -0.03, 0.05, -0.04, 0.03, -0.02, 0.06, -0.05, 0.04, -0.03, 0.05, -0.02];
    // Captures 110% of up months and only 70% of down months
    const fundReturns = benchReturns.map((r) => (r > 0 ? r * 1.1 : r * 0.7));

    const res = calculateCaptureRatios({
      symbol: 'PPFAS',
      name: 'Parag Parikh Flexi Cap',
      fundSeries: buildMonthlySeries(fundReturns),
      benchmarkSeries: buildMonthlySeries(benchReturns),
    });

    assert.equal(res.upMonthsCount, 6);
    assert.equal(res.downMonthsCount, 6);
    assert.ok(res.upsideCapturePct !== null && res.upsideCapturePct > 105);
    assert.ok(res.downsideCapturePct !== null && res.downsideCapturePct < 75);
    assert.ok(res.captureRatio !== null && res.captureRatio > 1.4);
    assert.equal(res.quadrant, 'Defensive Compounder');
  });

  it('handles zero negative benchmark months cleanly without NaN or Infinity', () => {
    const allUpBench = [0.02, 0.03, 0.01, 0.04, 0.02, 0.03];
    const allUpFund = [0.025, 0.035, 0.012, 0.045, 0.022, 0.031];

    const res = calculateCaptureRatios({
      symbol: 'NIFTYBEES',
      name: 'Nifty 50 ETF',
      fundSeries: buildMonthlySeries(allUpFund),
      benchmarkSeries: buildMonthlySeries(allUpBench),
    });

    assert.equal(res.downMonthsCount, 0);
    assert.equal(res.downsideCapturePct, null);
    assert.equal(res.captureRatio, null);
    assert.ok(res.upsideCapturePct !== null && res.upsideCapturePct > 100);
    assert.equal(res.quadrant, 'Insufficient Data');
    assert.match(res.note ?? '', /No negative benchmark months/i);
  });

  it('compares multiple funds simultaneously across all 4 quadrants', () => {
    const benchReturns = [0.04, -0.04, 0.05, -0.03, 0.03, -0.05, 0.04, -0.02];
    const benchSeries = buildMonthlySeries(benchReturns);

    const report = computeCaptureQuadrantComparison({
      benchmarkSymbol: 'NIFTYBEES',
      benchmarkName: 'Nifty 50 Proxy',
      benchmarkSeries: benchSeries,
      funds: [
        {
          symbol: 'DEF',
          name: 'Defensive',
          series: buildMonthlySeries(benchReturns.map((r) => (r > 0 ? r * 1.1 : r * 0.6))),
        },
        {
          symbol: 'AGG',
          name: 'Aggressive',
          series: buildMonthlySeries(benchReturns.map((r) => (r > 0 ? r * 1.3 : r * 1.25))),
        },
        {
          symbol: 'PRES',
          name: 'Preserver',
          series: buildMonthlySeries(benchReturns.map((r) => (r > 0 ? r * 0.8 : r * 0.5))),
        },
        {
          symbol: 'LAG',
          name: 'Laggard',
          series: buildMonthlySeries(benchReturns.map((r) => (r > 0 ? r * 0.7 : r * 1.3))),
        },
      ],
    });

    assert.equal(report.funds.length, 4);
    assert.equal(report.funds[0].quadrant, 'Defensive Compounder');
    assert.equal(report.funds[1].quadrant, 'Aggressive Outperformer');
    assert.equal(report.funds[2].quadrant, 'Capital Preserver');
    assert.equal(report.funds[3].quadrant, 'Lagging / High-Risk');
    assert.equal(classifyCaptureQuadrant(100, 99.9), 'Defensive Compounder');
  });
});
