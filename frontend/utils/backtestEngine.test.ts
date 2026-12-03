import test from 'node:test';
import assert from 'node:assert/strict';
import type { NormalizedChartBar, NormalizedChartDataset } from './chartDataAdapter.ts';
import {
  DEFAULT_BACKTEST_CONFIG,
  runBacktestParameterSweep,
  runZeroLookaheadBacktest,
} from './backtestEngine.ts';

function buildWaveDataset(kind: 'nav_only' | 'ohlcv', count = 260): NormalizedChartDataset {
  const bars: NormalizedChartBar[] = [];
  const startMs = Date.UTC(2023, 0, 2);
  let dayOffset = 0;

  for (let i = 0; i < count; i++) {
    let d = new Date(startMs + dayOffset * 86_400_000);
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
      dayOffset += 1;
      d = new Date(startMs + dayOffset * 86_400_000);
    }
    const iso = d.toISOString().slice(0, 10);
    dayOffset += 1;

    // Deliberate multi-cycle trend wave to trigger clean EMA / RSI entries and exits
    const base = 100 + i * 0.18 + Math.sin(i / 14) * 16;
    const close = Number(base.toFixed(4));
    const open = kind === 'ohlcv' ? Number((close * 1.004).toFixed(4)) : close;
    const high = kind === 'ohlcv' ? Number((Math.max(open, close) * 1.01).toFixed(4)) : close;
    const low = kind === 'ohlcv' ? Number((Math.min(open, close) * 0.99).toFixed(4)) : close;

    bars.push({
      time: iso,
      open,
      high,
      low,
      close,
      value: close,
      volume: kind === 'ohlcv' ? 250_000 : null,
    });
  }

  return {
    kind,
    bars,
    hasVolume: kind === 'ohlcv',
    startDate: bars[0]?.time ?? null,
    endDate: bars[bars.length - 1]?.time ?? null,
  };
}

test('zero-lookahead parity: every trade executes strictly at bar t+1 and marker times exist on series', () => {
  const dataset = buildWaveDataset('ohlcv', 260);
  const result = runZeroLookaheadBacktest(dataset, {
    ...DEFAULT_BACKTEST_CONFIG,
    strategyId: 'ema_crossover',
    fastEmaPeriod: 9,
    slowEmaPeriod: 21,
  });

  assert.ok(result.trades.length >= 2, 'Expected at least 1 round trip on cyclical wave');
  const barIndexByTime = new Map(dataset.bars.map((b, idx) => [b.time, idx]));

  for (const trade of result.trades) {
    const sigIdx = barIndexByTime.get(trade.signalTime);
    const execIdx = barIndexByTime.get(trade.executionTime);
    assert.notEqual(sigIdx, undefined);
    assert.notEqual(execIdx, undefined);
    assert.equal(execIdx, (sigIdx as number) + 1, 'Trade MUST execute strictly at bar t + 1 (never on signal bar)');
    assert.notEqual(trade.signalTime, trade.executionTime);
  }

  // Every lightweight-charts v5 marker time MUST exactly match an existing bar time
  for (const m of result.markers) {
    assert.ok(barIndexByTime.has(m.time), `Marker time ${m.time} not found on primary series`);
    assert.ok(m.position === 'belowBar' || m.position === 'aboveBar');
    assert.ok(m.shape === 'arrowUp' || m.shape === 'arrowDown');
  }

  assert.equal(result.equityCurve.length, dataset.bars.length);
  assert.equal(result.drawdownCurve.length, dataset.bars.length);
  assert.ok(result.metrics.totalFeesPaid > 0, 'ETF trades should incur brokerage/STT/stamp duty');
});

test('Mutual Fund nav_only backtest applies exit load within exit-load window and annual TER drag', () => {
  const dataset = buildWaveDataset('nav_only', 240);
  const withFees = runZeroLookaheadBacktest(dataset, {
    ...DEFAULT_BACKTEST_CONFIG,
    strategyId: 'ema_crossover',
    fastEmaPeriod: 9,
    slowEmaPeriod: 21,
    terAnnualPct: 1.2,
    exitLoadPct: 1.0,
    exitLoadWindowDays: 365,
  });

  const zeroFees = runZeroLookaheadBacktest(dataset, {
    ...DEFAULT_BACKTEST_CONFIG,
    strategyId: 'ema_crossover',
    fastEmaPeriod: 9,
    slowEmaPeriod: 21,
    terAnnualPct: 0,
    exitLoadPct: 0,
    exitLoadWindowDays: 365,
  });

  assert.equal(withFees.dataMode, 'nav_only');
  assert.ok(withFees.metrics.totalTerDragPaid > 0, 'Expected TER drag > 0 for Mutual Funds');
  assert.ok(withFees.metrics.totalExitLoadPaid > 0, 'Expected Exit Load > 0 when selling within 365 days');
  assert.ok(withFees.metrics.finalEquity < zeroFees.metrics.finalEquity, 'Fees & TER should reduce net final equity');
});

test('SIP allocation mode injects monthly installments and increases totalInvested', () => {
  const dataset = buildWaveDataset('nav_only', 220);
  const res = runZeroLookaheadBacktest(dataset, {
    ...DEFAULT_BACKTEST_CONFIG,
    strategyId: 'buy_and_hold',
    allocationMode: 'sip',
    initialCapital: 50_000,
    monthlySipAmount: 10_000,
  });

  assert.ok(res.metrics.totalInvested > 50_000, 'SIP mode should add monthly installments beyond initial capital');
  assert.ok(res.metrics.finalEquity > 0);
});

test('runBacktestParameterSweep evaluates parameter grid and identifies best Sharpe config', () => {
  const dataset = buildWaveDataset('ohlcv', 220);
  const sweep = runBacktestParameterSweep(dataset, {
    ...DEFAULT_BACKTEST_CONFIG,
    strategyId: 'ema_crossover',
  });

  assert.ok(sweep.grid.length > 5);
  assert.notEqual(sweep.best, null);
  for (const pt of sweep.grid) {
    assert.ok((sweep.best?.sharpeRatio ?? -Infinity) >= pt.sharpeRatio);
  }
});
