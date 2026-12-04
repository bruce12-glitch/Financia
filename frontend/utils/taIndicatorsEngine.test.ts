import test from 'node:test';
import assert from 'node:assert/strict';
import type { NormalizedChartBar, NormalizedChartDataset } from './chartDataAdapter.ts';
import {
  calculateAdxLatest,
  calculateAtrSeries,
  calculateCciLatest,
  calculateHullMaLatest,
  calculateMomentumLatest,
  calculateSmaSeries,
  calculateStochasticLatest,
  calculateVwmaLatest,
  calculateWilliamsRLatest,
  calculateWmaSeries,
  evaluateTechnicalSummary,
} from './taIndicatorsEngine.ts';

function makeSyntheticBars(count: number, trend: 'up' | 'down' | 'osc', withOhlcv: boolean): NormalizedChartBar[] {
  const bars: NormalizedChartBar[] = [];
  const startMs = Date.UTC(2023, 0, 2);
  let price = 100;
  let dayOffset = 0;

  for (let i = 0; i < count; i++) {
    // Advance weekdays only
    let d = new Date(startMs + dayOffset * 86_400_000);
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
      dayOffset += 1;
      d = new Date(startMs + dayOffset * 86_400_000);
    }
    const iso = d.toISOString().slice(0, 10);
    dayOffset += 1;

    if (trend === 'up') {
      price = price * (1 + 0.003 + Math.sin(i / 7) * 0.002);
    } else if (trend === 'down') {
      price = Math.max(10, price * (1 - 0.003 + Math.sin(i / 7) * 0.0015));
    } else {
      price = 100 + Math.sin(i / 4) * 8;
    }

    const close = Number(price.toFixed(4));
    const open = withOhlcv ? Number((close * (1 - 0.002)).toFixed(4)) : close;
    const high = withOhlcv ? Number((Math.max(open, close) * 1.008).toFixed(4)) : close;
    const low = withOhlcv ? Number((Math.min(open, close) * 0.992).toFixed(4)) : close;

    bars.push({
      time: iso,
      open,
      high,
      low,
      close,
      value: close,
      volume: withOhlcv ? 100_000 + (i % 10) * 15_000 : null,
    });
  }
  return bars;
}

test('calculateSmaSeries and calculateWmaSeries compute exact moving averages', () => {
  const bars = makeSyntheticBars(10, 'up', false).map((b, idx) => ({
    ...b,
    close: (idx + 1) * 10,
    value: (idx + 1) * 10,
  }));
  const sma = calculateSmaSeries(bars, 3);
  assert.equal(sma.length, 8);
  assert.equal(sma[0].value, 20);
  assert.equal(sma[sma.length - 1].value, 90);

  const wma = calculateWmaSeries([10, 20, 30, 40], 3);
  assert.equal(wma.length, 4);
  assert.equal(wma[0], null);
  assert.equal(wma[1], null);
  // (10*1 + 20*2 + 30*3) / 6 = 140 / 6 = 23.3333
  assert.ok(wma[2] !== null && Math.abs(wma[2] - 23.3333) < 0.001);
});

test('evaluateTechnicalSummary gates OHLCV/volume indicators cleanly for nav_only Mutual Funds', () => {
  const bars = makeSyntheticBars(240, 'up', false);
  const dataset: NormalizedChartDataset = {
    kind: 'nav_only',
    bars,
    hasVolume: false,
    startDate: bars[0].time,
    endDate: bars[bars.length - 1].time,
  };

  const report = evaluateTechnicalSummary(dataset);
  assert.equal(report.dataMode, 'nav_only');
  assert.equal(report.barCount, 240);
  assert.ok(report.overall.score >= -100 && report.overall.score <= 100);
  assert.ok(report.overall.verdict === 'Strong Upward' || report.overall.verdict === 'Upward');

  const disabled = report.indicators.filter((ind) => ind.action === 'Disabled');
  assert.ok(disabled.length > 0, 'Expected OHLCV-only indicators to be disabled on nav_only series');
  for (const ind of disabled) {
    assert.equal(ind.requiresOhlcv, true);
    assert.ok(ind.disabledReason && ind.disabledReason.length > 5);
  }
});

test('evaluateTechnicalSummary enables full OHLCV suite for ETFs and Commodities', () => {
  const bars = makeSyntheticBars(240, 'down', true);
  const dataset: NormalizedChartDataset = {
    kind: 'ohlcv',
    bars,
    hasVolume: true,
    startDate: bars[0].time,
    endDate: bars[bars.length - 1].time,
  };

  const report = evaluateTechnicalSummary(dataset);
  assert.equal(report.dataMode, 'ohlcv');
  const disabled = report.indicators.filter((ind) => ind.action === 'Disabled');
  assert.equal(disabled.length, 0, 'Expected zero disabled indicators on valid OHLCV dataset');
  assert.ok(report.overall.verdict === 'Downward' || report.overall.verdict === 'Strong Downward');

  // Verify individual OHLCV oscillator helpers produce finite values
  assert.ok(calculateAtrSeries(bars, 14).length > 200);
  assert.notEqual(calculateStochasticLatest(bars), null);
  assert.notEqual(calculateCciLatest(bars), null);
  assert.notEqual(calculateAdxLatest(bars), null);
  assert.notEqual(calculateWilliamsRLatest(bars), null);
  assert.notEqual(calculateHullMaLatest(bars), null);
  assert.notEqual(calculateVwmaLatest(bars), null);
  assert.notEqual(calculateMomentumLatest(bars), null);
});
