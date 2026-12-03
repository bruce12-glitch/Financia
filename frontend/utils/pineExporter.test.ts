import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BACKTEST_CONFIG } from './backtestEngine.ts';
import { generatePineScriptV5 } from './pineExporter.ts';

test('generatePineScriptV5 emits valid Pine v5 header with zero-lookahead process_orders_on_close=false', () => {
  const script = generatePineScriptV5({
    symbol: 'NIFTYBEES',
    instrumentName: 'Nippon India ETF Nifty 50 BeES',
    dataMode: 'ohlcv',
    config: {
      ...DEFAULT_BACKTEST_CONFIG,
      strategyId: 'ema_crossover',
      fastEmaPeriod: 12,
      slowEmaPeriod: 26,
      initialCapital: 250_000,
    },
  });

  assert.ok(script.startsWith('//@version=5\n'));
  assert.ok(script.includes('process_orders_on_close=false'));
  assert.ok(script.includes('initial_capital=250000'));
  assert.ok(script.includes('ta.crossover(fastEma, slowEma)'));
  assert.ok(script.includes('fastLen = input.int(12,'));
  assert.ok(script.includes('slowLen = input.int(26,'));
});

test('generatePineScriptV5 sanitizes quotes/newlines and supports all strategy types', () => {
  const strategies = [
    'ema_crossover',
    'rsi_mean_reversion',
    'bollinger_breakout',
    'macd_trend',
    'buy_and_hold',
  ] as const;

  for (const strategyId of strategies) {
    const script = generatePineScriptV5({
      symbol: 'PPFAS"122639\n',
      instrumentName: 'Parag Parikh "Flexi" Cap\\Direct',
      dataMode: 'nav_only',
      config: { ...DEFAULT_BACKTEST_CONFIG, strategyId, exitLoadPct: 1.0 },
    });

    assert.ok(script.includes('//@version=5'));
    assert.ok(script.includes('commission_value=1'));
    assert.ok(script.includes('slippage=0'));
    assert.ok(!script.includes('Parag Parikh "Flexi"'), 'Double quotes should be sanitized');
  }
});
