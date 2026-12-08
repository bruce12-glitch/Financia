import {
  calculateBollingerSeries,
  calculateEmaSeries,
  calculateMacdSeries,
  calculateRsiSeries,
  type BollingerBandResult,
  type IndicatorInputBar,
  type MacdSeriesResult,
  type TimeValuePoint,
} from './chartIndicators.ts';
import type {
  ChartDatasetKind,
  NormalizedChartBar,
  NormalizedChartDataset,
} from './chartDataAdapter.ts';

export {
  calculateBollingerSeries,
  calculateEmaSeries,
  calculateMacdSeries,
  calculateRsiSeries,
  type BollingerBandResult,
  type IndicatorInputBar,
  type MacdSeriesResult,
  type TimeValuePoint,
};

export type TechnicalSignalAction = 'Upward' | 'Neutral' | 'Downward' | 'Disabled';
export type TechnicalSummaryVerdict =
  | 'Strong Upward'
  | 'Upward'
  | 'Neutral'
  | 'Downward'
  | 'Strong Downward';

export interface TechnicalIndicatorSignal {
  id: string;
  name: string;
  group: 'oscillator' | 'moving_average';
  value: number | null;
  formattedValue: string;
  action: TechnicalSignalAction;
  requiresOhlcv: boolean;
  disabledReason?: string;
}

export interface TechnicalGroupSummary {
  buy: number;
  neutral: number;
  sell: number;
  disabled: number;
  score: number; // -100 to +100
  verdict: TechnicalSummaryVerdict;
}

export interface TechnicalSummaryReport {
  dataMode: ChartDatasetKind;
  barCount: number;
  latestTime: string | null;
  latestClose: number | null;
  overall: TechnicalGroupSummary;
  oscillators: TechnicalGroupSummary;
  movingAverages: TechnicalGroupSummary;
  indicators: TechnicalIndicatorSignal[];
}

function roundTo(value: number, decimals = 4): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Simple Moving Average over closing prices.
 */
export function calculateSmaSeries(
  bars: ReadonlyArray<IndicatorInputBar>,
  period: number
): TimeValuePoint[] {
  if (!Number.isInteger(period) || period < 1 || bars.length < period) {
    return [];
  }
  const cleanBars = bars.filter((b) => Number.isFinite(b.close));
  if (cleanBars.length < period) return [];
  const out: TimeValuePoint[] = [];
  let sum = 0;
  for (let i = 0; i < cleanBars.length; i++) {
    sum += cleanBars[i].close;
    if (i >= period) {
      sum -= cleanBars[i - period].close;
    }
    if (i >= period - 1) {
      out.push({ time: cleanBars[i].time, value: roundTo(sum / period, 4) });
    }
  }
  return out;
}

/**
 * Weighted Moving Average over closing prices.
 */
export function calculateWmaSeries(
  values: ReadonlyArray<number>,
  period: number
): Array<number | null> {
  if (!Number.isInteger(period) || period < 1) {
    return values.map(() => null);
  }
  const denom = (period * (period + 1)) / 2;
  const out: Array<number | null> = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i++) {
    let weighted = 0;
    for (let j = 0; j < period; j++) {
      weighted += values[i - period + 1 + j] * (j + 1);
    }
    out[i] = roundTo(weighted / denom, 4);
  }
  return out;
}

/**
 * Hull Moving Average (HMA) over closing prices: WMA(2*WMA(n/2) - WMA(n), sqrt(n)).
 */
export function calculateHullMaLatest(
  bars: ReadonlyArray<IndicatorInputBar>,
  period = 9
): number | null {
  const half = Math.max(1, Math.floor(period / 2));
  const sqrtPeriod = Math.max(1, Math.round(Math.sqrt(period)));
  if (bars.length < period + sqrtPeriod) return null;

  const closes = bars.map((b) => b.close);
  const wmaHalf = calculateWmaSeries(closes, half);
  const wmaFull = calculateWmaSeries(closes, period);
  const diff: number[] = [];
  for (let i = period - 1; i < closes.length; i++) {
    const a = wmaHalf[i];
    const b = wmaFull[i];
    if (a !== null && b !== null) {
      diff.push(2 * a - b);
    }
  }
  if (diff.length < sqrtPeriod) return null;
  const hmaSeries = calculateWmaSeries(diff, sqrtPeriod);
  return hmaSeries[hmaSeries.length - 1] ?? null;
}

/**
 * Volume Weighted Moving Average (OHLCV only).
 */
export function calculateVwmaLatest(
  bars: ReadonlyArray<NormalizedChartBar>,
  period = 20
): number | null {
  if (bars.length < period) return null;
  const slice = bars.slice(-period);
  let pvSum = 0;
  let vSum = 0;
  for (const bar of slice) {
    if (bar.volume === null || !Number.isFinite(bar.volume) || bar.volume <= 0) {
      return null;
    }
    pvSum += bar.close * bar.volume;
    vSum += bar.volume;
  }
  return vSum > 0 ? roundTo(pvSum / vSum, 4) : null;
}

/**
 * Wilder's Average True Range (ATR) over OHLCV bars.
 * Requires true High / Low / Close range (should only be invoked for `ohlcv` datasets).
 */
export function calculateAtrSeries(
  bars: ReadonlyArray<Pick<NormalizedChartBar, 'time' | 'high' | 'low' | 'close'>>,
  period = 14
): TimeValuePoint[] {
  if (!Number.isInteger(period) || period < 1 || bars.length <= period) {
    return [];
  }

  const trueRanges: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const cur = bars[i];
    const prevClose = bars[i - 1].close;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prevClose),
      Math.abs(cur.low - prevClose)
    );
    trueRanges.push(tr);
  }

  if (trueRanges.length < period) {
    return [];
  }

  let atrSum = 0;
  for (let i = 0; i < period; i++) {
    atrSum += trueRanges[i];
  }
  let atr = atrSum / period;
  const out: TimeValuePoint[] = [
    { time: bars[period].time, value: roundTo(atr, 4) },
  ];

  for (let i = period; i < trueRanges.length; i++) {
    atr = (atr * (period - 1) + trueRanges[i]) / period;
    out.push({ time: bars[i + 1].time, value: roundTo(atr, 4) });
  }

  return out;
}

/**
 * Stochastic %K (14, 3) over OHLCV bars.
 */
export function calculateStochasticLatest(
  bars: ReadonlyArray<NormalizedChartBar>,
  kPeriod = 14,
  smoothK = 3
): number | null {
  if (bars.length < kPeriod + smoothK - 1) return null;
  const rawK: number[] = [];
  for (let i = kPeriod - 1; i < bars.length; i++) {
    let highest = -Infinity;
    let lowest = Infinity;
    for (let j = i - kPeriod + 1; j <= i; j++) {
      if (bars[j].high > highest) highest = bars[j].high;
      if (bars[j].low < lowest) lowest = bars[j].low;
    }
    const range = highest - lowest;
    rawK.push(range > 0 ? ((bars[i].close - lowest) / range) * 100 : 50);
  }
  if (rawK.length < smoothK) return null;
  const tail = rawK.slice(-smoothK);
  const avg = tail.reduce((acc, v) => acc + v, 0) / smoothK;
  return roundTo(avg, 2);
}

/**
 * Commodity Channel Index CCI(20) over OHLCV bars.
 */
export function calculateCciLatest(
  bars: ReadonlyArray<NormalizedChartBar>,
  period = 20
): number | null {
  if (bars.length < period) return null;
  const slice = bars.slice(-period);
  const tps = slice.map((b) => (b.high + b.low + b.close) / 3);
  const sma = tps.reduce((a, b) => a + b, 0) / period;
  const meanDev = tps.reduce((a, tp) => a + Math.abs(tp - sma), 0) / period;
  if (meanDev === 0) return 0;
  return roundTo((tps[tps.length - 1] - sma) / (0.015 * meanDev), 2);
}

/**
 * Wilder's ADX(14) + DI+/DI- over OHLCV bars.
 */
export function calculateAdxLatest(
  bars: ReadonlyArray<NormalizedChartBar>,
  period = 14
): { adx: number; plusDi: number; minusDi: number } | null {
  if (!Number.isInteger(period) || period < 2 || bars.length < period * 2 + 1) return null;
  for (let i = 0; i < bars.length; i++) {
    if (
      !Number.isFinite(bars[i].high) ||
      !Number.isFinite(bars[i].low) ||
      !Number.isFinite(bars[i].close)
    ) {
      return null;
    }
  }

  const tr: number[] = [];
  const plusDm: number[] = [];
  const minusDm: number[] = [];

  for (let i = 1; i < bars.length; i++) {
    const upMove = bars[i].high - bars[i - 1].high;
    const downMove = bars[i - 1].low - bars[i].low;
    plusDm.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDm.push(downMove > upMove && downMove > 0 ? downMove : 0);
    tr.push(
      Math.max(
        bars[i].high - bars[i].low,
        Math.abs(bars[i].high - bars[i - 1].close),
        Math.abs(bars[i].low - bars[i - 1].close)
      )
    );
  }

  let trSmooth = tr.slice(0, period).reduce((a, b) => a + b, 0);
  let pSmooth = plusDm.slice(0, period).reduce((a, b) => a + b, 0);
  let mSmooth = minusDm.slice(0, period).reduce((a, b) => a + b, 0);

  const dxValues: number[] = [];
  const initPDi = trSmooth > 0 ? (100 * pSmooth) / trSmooth : 0;
  const initMDi = trSmooth > 0 ? (100 * mSmooth) / trSmooth : 0;
  const initSum = initPDi + initMDi;
  dxValues.push(initSum > 0 ? (100 * Math.abs(initPDi - initMDi)) / initSum : 0);
  let lastPlusDi = initPDi;
  let lastMinusDi = initMDi;

  // Apply Wilder's smoothing starting cleanly at `i = period` without skipping `tr[period]`
  for (let i = period; i < tr.length; i++) {
    trSmooth = trSmooth - trSmooth / period + tr[i];
    pSmooth = pSmooth - pSmooth / period + plusDm[i];
    mSmooth = mSmooth - mSmooth / period + minusDm[i];
    const pDi = trSmooth > 0 ? (100 * pSmooth) / trSmooth : 0;
    const mDi = trSmooth > 0 ? (100 * mSmooth) / trSmooth : 0;
    const diSum = pDi + mDi;
    dxValues.push(diSum > 0 ? (100 * Math.abs(pDi - mDi)) / diSum : 0);
    lastPlusDi = pDi;
    lastMinusDi = mDi;
  }

  if (dxValues.length < period) return null;
  let adx = dxValues.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < dxValues.length; i++) {
    adx = (adx * (period - 1) + dxValues[i]) / period;
  }

  return {
    adx: roundTo(adx, 2),
    plusDi: roundTo(lastPlusDi, 2),
    minusDi: roundTo(lastMinusDi, 2),
  };
}

/**
 * Williams %R(14) over OHLCV bars.
 */
export function calculateWilliamsRLatest(
  bars: ReadonlyArray<NormalizedChartBar>,
  period = 14
): number | null {
  if (bars.length < period) return null;
  const slice = bars.slice(-period);
  let highest = -Infinity;
  let lowest = Infinity;
  for (const b of slice) {
    if (b.high > highest) highest = b.high;
    if (b.low < lowest) lowest = b.low;
  }
  const range = highest - lowest;
  if (range <= 0) return -50;
  return roundTo(((highest - slice[slice.length - 1].close) / range) * -100, 2);
}

/**
 * Awesome Oscillator: SMA(5, median) - SMA(34, median) (OHLCV only).
 */
export function calculateAwesomeOscillatorLatest(
  bars: ReadonlyArray<NormalizedChartBar>
): number | null {
  if (bars.length < 34) return null;
  const medians = bars.map((b) => (b.high + b.low) / 2);
  const sma5 = medians.slice(-5).reduce((a, b) => a + b, 0) / 5;
  const sma34 = medians.slice(-34).reduce((a, b) => a + b, 0) / 34;
  return roundTo(sma5 - sma34, 4);
}

/**
 * Momentum(10) = Close[t] - Close[t-10] (works on both nav_only and ohlcv).
 */
export function calculateMomentumLatest(
  bars: ReadonlyArray<IndicatorInputBar>,
  period = 10
): number | null {
  if (bars.length <= period) return null;
  const latest = bars[bars.length - 1].close;
  const prev = bars[bars.length - 1 - period].close;
  return roundTo(latest - prev, 4);
}

function classifyScoreToVerdict(score: number): TechnicalSummaryVerdict {
  if (score >= 45) return 'Strong Upward';
  if (score >= 15) return 'Upward';
  if (score <= -45) return 'Strong Downward';
  if (score <= -15) return 'Downward';
  return 'Neutral';
}

function aggregateSignals(signals: ReadonlyArray<TechnicalIndicatorSignal>): TechnicalGroupSummary {
  let buy = 0;
  let neutral = 0;
  let sell = 0;
  let disabled = 0;
  for (const s of signals) {
    if (s.action === 'Upward') buy += 1;
    else if (s.action === 'Downward') sell += 1;
    else if (s.action === 'Neutral') neutral += 1;
    else disabled += 1;
  }
  const active = buy + neutral + sell;
  const score = active > 0 ? Math.round(((buy - sell) / active) * 100) : 0;
  return {
    buy,
    neutral,
    sell,
    disabled,
    score,
    verdict: classifyScoreToVerdict(score),
  };
}

const NAV_ONLY_DISABLED_REASON =
  'Requires intraday High/Low/Volume (disabled for daily-NAV Mutual Funds)';

/**
 * Evaluates the full institutional Technical Momentum Suite on a normalized dataset.
 * Strictly gates OHLCV-only oscillators/MAs for `nav_only` Mutual Funds without fabricating High/Low/Volume.
 */
export function evaluateTechnicalSummary(
  dataset: NormalizedChartDataset
): TechnicalSummaryReport {
  const bars = dataset.bars;
  const isNavOnly = dataset.kind === 'nav_only';
  const latestBar = bars.length > 0 ? bars[bars.length - 1] : null;
  const latestClose = latestBar?.close ?? null;
  const indicators: TechnicalIndicatorSignal[] = [];

  // --- MOVING AVERAGES ---
  const maPeriods = [10, 20, 30, 50, 100, 200] as const;
  for (const p of maPeriods) {
    const emaSeries = calculateEmaSeries(bars, p);
    const emaVal = emaSeries.length > 0 ? emaSeries[emaSeries.length - 1].value : null;
    indicators.push({
      id: `ema_${p}`,
      name: `Exponential Moving Average (${p})`,
      group: 'moving_average',
      value: emaVal,
      formattedValue: emaVal !== null ? emaVal.toFixed(2) : '—',
      action:
        emaVal === null || latestClose === null
          ? 'Neutral'
          : latestClose > emaVal * 1.0005
            ? 'Upward'
            : latestClose < emaVal * 0.9995
              ? 'Downward'
              : 'Neutral',
      requiresOhlcv: false,
    });

    const smaSeries = calculateSmaSeries(bars, p);
    const smaVal = smaSeries.length > 0 ? smaSeries[smaSeries.length - 1].value : null;
    indicators.push({
      id: `sma_${p}`,
      name: `Simple Moving Average (${p})`,
      group: 'moving_average',
      value: smaVal,
      formattedValue: smaVal !== null ? smaVal.toFixed(2) : '—',
      action:
        smaVal === null || latestClose === null
          ? 'Neutral'
          : latestClose > smaVal * 1.0005
            ? 'Upward'
            : latestClose < smaVal * 0.9995
              ? 'Downward'
              : 'Neutral',
      requiresOhlcv: false,
    });
  }

  const hmaVal = calculateHullMaLatest(bars, 9);
  indicators.push({
    id: 'hma_9',
    name: 'Hull Moving Average (9)',
    group: 'moving_average',
    value: hmaVal,
    formattedValue: hmaVal !== null ? hmaVal.toFixed(2) : '—',
    action:
      hmaVal === null || latestClose === null
        ? 'Neutral'
        : latestClose > hmaVal * 1.0005
          ? 'Upward'
          : latestClose < hmaVal * 0.9995
            ? 'Downward'
            : 'Neutral',
    requiresOhlcv: false,
  });

  if (isNavOnly || !dataset.hasVolume) {
    indicators.push({
      id: 'vwma_20',
      name: 'Volume Weighted MA (20)',
      group: 'moving_average',
      value: null,
      formattedValue: 'N/A',
      action: 'Disabled',
      requiresOhlcv: true,
      disabledReason: NAV_ONLY_DISABLED_REASON,
    });
  } else {
    const vwmaVal = calculateVwmaLatest(bars, 20);
    indicators.push({
      id: 'vwma_20',
      name: 'Volume Weighted MA (20)',
      group: 'moving_average',
      value: vwmaVal,
      formattedValue: vwmaVal !== null ? vwmaVal.toFixed(2) : '—',
      action:
        vwmaVal === null || latestClose === null
          ? 'Neutral'
          : latestClose > vwmaVal
            ? 'Upward'
            : latestClose < vwmaVal
              ? 'Downward'
              : 'Neutral',
      requiresOhlcv: true,
    });
  }

  // --- OSCILLATORS ---
  const rsiSeries = calculateRsiSeries(bars, 14);
  const rsiVal = rsiSeries.length > 0 ? rsiSeries[rsiSeries.length - 1].value : null;
  indicators.push({
    id: 'rsi_14',
    name: 'Relative Strength Index (14)',
    group: 'oscillator',
    value: rsiVal,
    formattedValue: rsiVal !== null ? rsiVal.toFixed(2) : '—',
    action:
      rsiVal === null
        ? 'Neutral'
        : rsiVal < 30
          ? 'Upward'
          : rsiVal > 70
            ? 'Downward'
            : 'Neutral',
    requiresOhlcv: false,
  });

  const macdRes = calculateMacdSeries(bars, 12, 26, 9);
  const macdLast = macdRes.macd.length > 0 ? macdRes.macd[macdRes.macd.length - 1].value : null;
  const sigLast =
    macdRes.signal.length > 0 ? macdRes.signal[macdRes.signal.length - 1].value : null;
  indicators.push({
    id: 'macd_12_26',
    name: 'MACD Level (12, 26)',
    group: 'oscillator',
    value: macdLast,
    formattedValue: macdLast !== null ? macdLast.toFixed(3) : '—',
    action:
      macdLast === null || sigLast === null
        ? 'Neutral'
        : macdLast > sigLast
          ? 'Upward'
          : macdLast < sigLast
            ? 'Downward'
            : 'Neutral',
    requiresOhlcv: false,
  });

  const momVal = calculateMomentumLatest(bars, 10);
  indicators.push({
    id: 'momentum_10',
    name: 'Momentum (10)',
    group: 'oscillator',
    value: momVal,
    formattedValue: momVal !== null ? momVal.toFixed(2) : '—',
    action:
      momVal === null
        ? 'Neutral'
        : momVal > 0
          ? 'Upward'
          : momVal < 0
            ? 'Downward'
            : 'Neutral',
    requiresOhlcv: false,
  });

  // OHLCV-Gated Oscillators
  if (isNavOnly) {
    const gatedList: Array<{ id: string; name: string }> = [
      { id: 'stoch_k', name: 'Stochastic %K (14, 3, 3)' },
      { id: 'cci_20', name: 'Commodity Channel Index (20)' },
      { id: 'adx_14', name: 'Average Directional Index (14)' },
      { id: 'awesome_osc', name: 'Awesome Oscillator' },
      { id: 'williams_r', name: 'Williams Percent Range (14)' },
      { id: 'atr_14', name: 'Average True Range (14)' },
    ];
    for (const item of gatedList) {
      indicators.push({
        id: item.id,
        name: item.name,
        group: 'oscillator',
        value: null,
        formattedValue: 'N/A',
        action: 'Disabled',
        requiresOhlcv: true,
        disabledReason: NAV_ONLY_DISABLED_REASON,
      });
    }
  } else {
    const stochVal = calculateStochasticLatest(bars, 14, 3);
    indicators.push({
      id: 'stoch_k',
      name: 'Stochastic %K (14, 3, 3)',
      group: 'oscillator',
      value: stochVal,
      formattedValue: stochVal !== null ? stochVal.toFixed(2) : '—',
      action:
        stochVal === null
          ? 'Neutral'
          : stochVal < 20
            ? 'Upward'
            : stochVal > 80
              ? 'Downward'
              : 'Neutral',
      requiresOhlcv: true,
    });

    const cciVal = calculateCciLatest(bars, 20);
    indicators.push({
      id: 'cci_20',
      name: 'Commodity Channel Index (20)',
      group: 'oscillator',
      value: cciVal,
      formattedValue: cciVal !== null ? cciVal.toFixed(2) : '—',
      action:
        cciVal === null
          ? 'Neutral'
          : cciVal < -100
            ? 'Upward'
            : cciVal > 100
              ? 'Downward'
              : 'Neutral',
      requiresOhlcv: true,
    });

    const adxRes = calculateAdxLatest(bars, 14);
    indicators.push({
      id: 'adx_14',
      name: 'Average Directional Index (14)',
      group: 'oscillator',
      value: adxRes?.adx ?? null,
      formattedValue: adxRes ? adxRes.adx.toFixed(2) : '—',
      action:
        !adxRes || adxRes.adx < 20
          ? 'Neutral'
          : adxRes.plusDi > adxRes.minusDi
            ? 'Upward'
            : 'Downward',
      requiresOhlcv: true,
    });

    const aoVal = calculateAwesomeOscillatorLatest(bars);
    indicators.push({
      id: 'awesome_osc',
      name: 'Awesome Oscillator',
      group: 'oscillator',
      value: aoVal,
      formattedValue: aoVal !== null ? aoVal.toFixed(3) : '—',
      action:
        aoVal === null
          ? 'Neutral'
          : aoVal > 0
            ? 'Upward'
            : aoVal < 0
              ? 'Downward'
              : 'Neutral',
      requiresOhlcv: true,
    });

    const wrVal = calculateWilliamsRLatest(bars, 14);
    indicators.push({
      id: 'williams_r',
      name: 'Williams Percent Range (14)',
      group: 'oscillator',
      value: wrVal,
      formattedValue: wrVal !== null ? wrVal.toFixed(2) : '—',
      action:
        wrVal === null
          ? 'Neutral'
          : wrVal < -80
            ? 'Upward'
            : wrVal > -20
              ? 'Downward'
              : 'Neutral',
      requiresOhlcv: true,
    });

    const atrSeries = calculateAtrSeries(bars, 14);
    const atrVal = atrSeries.length > 0 ? atrSeries[atrSeries.length - 1].value : null;
    indicators.push({
      id: 'atr_14',
      name: 'Average True Range (14)',
      group: 'oscillator',
      value: atrVal,
      formattedValue: atrVal !== null ? atrVal.toFixed(3) : '—',
      action: 'Neutral',
      requiresOhlcv: true,
    });
  }

  const oscSignals = indicators.filter((i) => i.group === 'oscillator');
  const maSignals = indicators.filter((i) => i.group === 'moving_average');

  return {
    dataMode: dataset.kind,
    barCount: bars.length,
    latestTime: latestBar?.time ?? null,
    latestClose,
    overall: aggregateSignals(indicators),
    oscillators: aggregateSignals(oscSignals),
    movingAverages: aggregateSignals(maSignals),
    indicators,
  };
}
