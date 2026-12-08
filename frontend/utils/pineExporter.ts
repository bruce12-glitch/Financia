import type { ChartDatasetKind } from './chartDataAdapter.ts';
import type { BacktestStrategyConfig } from './backtestEngine.ts';

export interface PineExportContext {
  symbol: string;
  instrumentName: string;
  dataMode: ChartDatasetKind;
  config: BacktestStrategyConfig;
}

function sanitizePineString(raw: string): string {
  return (
    raw
      .replace(/["\\\r\n\u2028\u2029]/g, '')
      .trim()
      .slice(0, 80) || 'Financia Instrument'
  );
}

function finiteClamp(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * Generates syntactically valid TradingView Pine Script v5 strategy code
 * honoring zero-lookahead T+1 execution (`process_orders_on_close=false`) and Indian cost parity.
 */
export function generatePineScriptV5(ctx: PineExportContext): string {
  const safeName = sanitizePineString(`${ctx.symbol} — ${ctx.instrumentName}`);
  const cfg = ctx.config;
  const isNavOnly = ctx.dataMode === 'nav_only';

  const initialCapital = Math.round(finiteClamp(cfg.initialCapital, 100_000, 1000, 1_000_000_000));
  const brokerageBps = finiteClamp(cfg.brokerageBps, 5, 0, 500);
  const sttBps = finiteClamp(cfg.sttBps, 10, 0, 500);
  const stampDutyBps = finiteClamp(cfg.stampDutyBps, 1.5, 0, 500);
  const slippageBps = finiteClamp(cfg.slippageBps, 5, 0, 500);
  const exitLoadPct = finiteClamp(cfg.exitLoadPct, 1, 0, 10);

  // Average per-side commission % so round-trip buy (brokerage + stamp) + sell (brokerage + STT) matches backtestEngine
  const commissionPct = isNavOnly
    ? Number(exitLoadPct.toFixed(4))
    : Number(((2 * brokerageBps + sttBps + stampDutyBps) / 200).toFixed(4));
  const slippageTicks = isNavOnly ? 0 : Math.max(0, Math.round(slippageBps));

  const fastEmaPeriod = Math.round(finiteClamp(cfg.fastEmaPeriod, 20, 2, 400));
  const slowEmaPeriod = Math.max(
    fastEmaPeriod + 1,
    Math.round(finiteClamp(cfg.slowEmaPeriod, 50, 3, 500))
  );
  const safeFastEma = Math.min(fastEmaPeriod, slowEmaPeriod - 1);
  const rsiPeriod = Math.round(finiteClamp(cfg.rsiPeriod, 14, 2, 200));
  const rsiOversold = finiteClamp(cfg.rsiOversold, 32, 1, 98);
  const rsiOverbought = Math.max(rsiOversold + 1, finiteClamp(cfg.rsiOverbought, 70, 2, 99));
  const bbPeriod = Math.round(finiteClamp(cfg.bbPeriod, 20, 5, 250));
  const bbStdDev = finiteClamp(cfg.bbStdDev, 2, 0.5, 5);

  const header = [
    '//@version=5',
    `// Financia Quantitative Backtester Export — ${safeName}`,
    `// Data Mode: ${isNavOnly ? 'NAV-Only Daily Series (Mutual Fund)' : 'OHLCV Exchange Series (ETF/Commodity)'}`,
    '// Strict Zero-Lookahead Execution: Signals evaluated on bar close execute on bar t+1 open/NAV',
    isNavOnly
      ? `// Cost Model: Exit Load ${exitLoadPct}% (NAV-only, slippage=0)`
      : `// Cost Model Parity: Brokerage ${brokerageBps}bps/side, STT ${sttBps}bps sell, Stamp ${stampDutyBps}bps buy, Slippage ${slippageBps}bps`,
    `strategy("Financia: ${safeName}", overlay=true, initial_capital=${initialCapital}, default_qty_type=strategy.percent_of_equity, default_qty_value=100, commission_type=strategy.commission.percent, commission_value=${commissionPct}, slippage=${slippageTicks}, process_orders_on_close=false)`,
    '',
  ];

  let body: string[] = [];

  if (cfg.strategyId === 'ema_crossover') {
    body = [
      `fastLen = input.int(${safeFastEma}, "Fast EMA Period", minval=2)`,
      `slowLen = input.int(${slowEmaPeriod}, "Slow EMA Period", minval=3)`,
      '',
      'fastEma = ta.ema(close, fastLen)',
      'slowEma = ta.ema(close, slowLen)',
      '',
      'longCondition  = ta.crossover(fastEma, slowEma)',
      'exitCondition  = ta.crossunder(fastEma, slowEma)',
      '',
      'if (longCondition)',
      '    strategy.entry("Long", strategy.long)',
      'if (exitCondition)',
      '    strategy.close("Long")',
      '',
      'plot(fastEma, "Fast EMA", color=color.new(#2563eb, 0), linewidth=2)',
      'plot(slowEma, "Slow EMA", color=color.new(#d97706, 0), linewidth=2)',
    ];
  } else if (cfg.strategyId === 'rsi_mean_reversion') {
    body = [
      `rsiLen        = input.int(${rsiPeriod}, "RSI Period", minval=2)`,
      `rsiOversold   = input.float(${rsiOversold}, "Oversold Entry Level")`,
      `rsiOverbought = input.float(${rsiOverbought}, "Overbought Exit Level")`,
      '',
      'rsiVal = ta.rsi(close, rsiLen)',
      'longCondition = ta.crossover(rsiVal, rsiOversold)',
      'exitCondition = rsiVal >= rsiOverbought',
      '',
      'if (longCondition)',
      '    strategy.entry("Long", strategy.long)',
      'if (exitCondition)',
      '    strategy.close("Long")',
      '',
      'plot(ta.ema(close, 50), "Trend Reference EMA(50)", color=color.new(#64748b, 40))',
    ];
  } else if (cfg.strategyId === 'bollinger_breakout') {
    body = [
      `bbLen  = input.int(${bbPeriod}, "Bollinger Period", minval=5)`,
      `bbMult = input.float(${bbStdDev}, "Bollinger StdDev Multiplier")`,
      '',
      '[mid, upper, lower] = ta.bb(close, bbLen, bbMult)',
      'longCondition = ta.crossover(close, lower)',
      'exitCondition = close >= upper',
      '',
      'if (longCondition)',
      '    strategy.entry("Long", strategy.long)',
      'if (exitCondition)',
      '    strategy.close("Long")',
      '',
      'plot(upper, "BB Upper", color=color.new(#64748b, 35))',
      'plot(mid,   "BB Basis", color=color.new(#2563eb, 20))',
      'plot(lower, "BB Lower", color=color.new(#64748b, 35))',
    ];
  } else if (cfg.strategyId === 'macd_trend') {
    body = [
      '[macdLine, signalLine, _] = ta.macd(close, 12, 26, 9)',
      'longCondition = ta.crossover(macdLine, signalLine)',
      'exitCondition = ta.crossunder(macdLine, signalLine)',
      '',
      'if (longCondition)',
      '    strategy.entry("Long", strategy.long)',
      'if (exitCondition)',
      '    strategy.close("Long")',
      '',
      'plot(ta.ema(close, 20), "EMA 20", color=color.new(#2563eb, 10))',
    ];
  } else {
    body = [
      '// Buy & Hold Benchmark Strategy',
      'if (bar_index == 0)',
      '    strategy.entry("BuyAndHold", strategy.long)',
      '',
      'plot(close, "Close / NAV", color=color.new(#059669, 0), linewidth=2)',
    ];
  }

  return [...header, ...body, ''].join('\n');
}
