export interface TimeValuePoint {
  time: string;
  value: number;
}

export interface BollingerBandResult {
  upper: TimeValuePoint[];
  middle: TimeValuePoint[];
  lower: TimeValuePoint[];
}

export interface MacdSeriesResult {
  macd: TimeValuePoint[];
  signal: TimeValuePoint[];
  histogram: Array<TimeValuePoint & { color: string }>;
}

export interface IndicatorInputBar {
  time: string;
  close: number;
}

function roundTo(value: number, decimals = 4): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Calculates Exponential Moving Average (EMA) over strictly ascending closing bars.
 * Seeds the first EMA value with the Simple Moving Average of the first `period` bars.
 */
export function calculateEmaSeries(
  bars: ReadonlyArray<IndicatorInputBar>,
  period: number
): TimeValuePoint[] {
  if (!Number.isInteger(period) || period < 1 || bars.length < period) {
    return [];
  }
  const cleanBars = bars.filter((b) => Number.isFinite(b.close));
  if (cleanBars.length < period) {
    return [];
  }

  const out: TimeValuePoint[] = [];
  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += cleanBars[i].close;
  }
  let ema = sum / period;
  out.push({ time: cleanBars[period - 1].time, value: roundTo(ema, 4) });

  const multiplier = 2 / (period + 1);
  for (let i = period; i < cleanBars.length; i++) {
    ema = (cleanBars[i].close - ema) * multiplier + ema;
    out.push({ time: cleanBars[i].time, value: roundTo(ema, 4) });
  }

  return out;
}

/**
 * Calculates Bollinger Bands (middle SMA, upper +k*sigma, lower -k*sigma) using population std dev.
 */
export function calculateBollingerSeries(
  bars: ReadonlyArray<IndicatorInputBar>,
  period = 20,
  stdDevMultiplier = 2
): BollingerBandResult {
  if (
    !Number.isInteger(period) ||
    period < 2 ||
    !Number.isFinite(stdDevMultiplier) ||
    stdDevMultiplier <= 0 ||
    bars.length < period
  ) {
    return { upper: [], middle: [], lower: [] };
  }

  const upper: TimeValuePoint[] = [];
  const middle: TimeValuePoint[] = [];
  const lower: TimeValuePoint[] = [];

  for (let i = period - 1; i < bars.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      sum += bars[j].close;
    }
    const mean = sum / period;

    let sqSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = bars[j].close - mean;
      sqSum += diff * diff;
    }
    const sigma = Math.sqrt(sqSum / period);
    const time = bars[i].time;

    middle.push({ time, value: roundTo(mean, 4) });
    upper.push({ time, value: roundTo(mean + stdDevMultiplier * sigma, 4) });
    lower.push({ time, value: roundTo(mean - stdDevMultiplier * sigma, 4) });
  }

  return { upper, middle, lower };
}

/**
 * Calculates Wilder's Smoothed Relative Strength Index (RSI, default 14).
 * Returns values strictly bounded in [0, 100].
 */
export function calculateRsiSeries(
  bars: ReadonlyArray<IndicatorInputBar>,
  period = 14
): TimeValuePoint[] {
  if (!Number.isInteger(period) || period < 1 || bars.length <= period) {
    return [];
  }

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const delta = bars[i].close - bars[i - 1].close;
    if (delta >= 0) gainSum += delta;
    else lossSum += Math.abs(delta);
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;

  const toRsi = (g: number, l: number): number => {
    if (l === 0 && g === 0) return 50;
    if (l === 0) return 100;
    const rs = g / l;
    return roundTo(100 - 100 / (1 + rs), 2);
  };

  const out: TimeValuePoint[] = [
    { time: bars[period].time, value: toRsi(avgGain, avgLoss) },
  ];

  for (let i = period + 1; i < bars.length; i++) {
    const delta = bars[i].close - bars[i - 1].close;
    const gain = delta > 0 ? delta : 0;
    const loss = delta < 0 ? Math.abs(delta) : 0;

    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;

    out.push({ time: bars[i].time, value: toRsi(avgGain, avgLoss) });
  }

  return out;
}

/**
 * Calculates MACD (fast=12, slow=26, signal=9) returning aligned macd, signal, and histogram arrays.
 */
export function calculateMacdSeries(
  bars: ReadonlyArray<IndicatorInputBar>,
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9
): MacdSeriesResult {
  if (
    !Number.isInteger(fastPeriod) ||
    !Number.isInteger(slowPeriod) ||
    !Number.isInteger(signalPeriod) ||
    fastPeriod < 1 ||
    slowPeriod <= fastPeriod ||
    signalPeriod < 1 ||
    bars.length < slowPeriod + signalPeriod - 1
  ) {
    return { macd: [], signal: [], histogram: [] };
  }

  const fastEma = calculateEmaSeries(bars, fastPeriod);
  const slowEma = calculateEmaSeries(bars, slowPeriod);
  const fastByTime = new Map(fastEma.map((p) => [p.time, p.value]));

  const macdLine: TimeValuePoint[] = [];
  for (const slowPt of slowEma) {
    const fastVal = fastByTime.get(slowPt.time);
    if (fastVal !== undefined) {
      macdLine.push({
        time: slowPt.time,
        value: roundTo(fastVal - slowPt.value, 4),
      });
    }
  }

  if (macdLine.length < signalPeriod) {
    return { macd: macdLine, signal: [], histogram: [] };
  }

  const signalInput: IndicatorInputBar[] = macdLine.map((p) => ({
    time: p.time,
    close: p.value,
  }));
  const signalLine = calculateEmaSeries(signalInput, signalPeriod);
  const signalByTime = new Map(signalLine.map((p) => [p.time, p.value]));

  const histogram: Array<TimeValuePoint & { color: string }> = [];
  let prevHist = 0;
  for (const mPt of macdLine) {
    const sigVal = signalByTime.get(mPt.time);
    if (sigVal === undefined) continue;
    const hVal = roundTo(mPt.value - sigVal, 4);
    const color =
      hVal >= 0
        ? hVal >= prevHist
          ? 'rgba(5, 150, 105, 0.78)'
          : 'rgba(5, 150, 105, 0.38)'
        : hVal <= prevHist
          ? 'rgba(220, 38, 38, 0.78)'
          : 'rgba(220, 38, 38, 0.38)';
    histogram.push({ time: mPt.time, value: hVal, color });
    prevHist = hVal;
  }

  return {
    macd: macdLine,
    signal: signalLine,
    histogram,
  };
}
