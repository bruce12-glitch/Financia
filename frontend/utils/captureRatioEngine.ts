import Decimal from 'decimal.js';
import type { DailyNavPoint } from './rollingReturnsEngine.ts';

const FinDecimal = Decimal.clone({
  precision: 28,
  rounding: Decimal.ROUND_HALF_EVEN,
});

export type CaptureQuadrantLabel =
  | 'Defensive Compounder'
  | 'Aggressive Outperformer'
  | 'Capital Preserver'
  | 'Lagging / High-Risk'
  | 'Insufficient Data';

export interface FundCaptureRatioResult {
  symbol: string;
  name: string;
  monthsEvaluated: number;
  upMonthsCount: number;
  downMonthsCount: number;
  /** Geometrically compounded annualized upside capture % (100 = benchmark parity) */
  upsideCapturePct: number | null;
  /** Geometrically compounded annualized downside capture % (100 = benchmark parity; lower is better) */
  downsideCapturePct: number | null;
  /** Capture Ratio = Upside Capture / Downside Capture (> 1.0 indicates asymmetric upside) */
  captureRatio: number | null;
  quadrant: CaptureQuadrantLabel;
  note?: string;
}

export interface CaptureComparisonInputFund {
  symbol: string;
  name: string;
  series: DailyNavPoint[];
}

export interface CaptureQuadrantComparisonReport {
  benchmarkSymbol: string;
  benchmarkName: string;
  funds: FundCaptureRatioResult[];
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Resamples a daily NAV series to month-end closing NAVs keyed by YYYY-MM.
 */
function resampleToMonthEndNavs(series: DailyNavPoint[]): Map<string, Decimal> {
  const valid = series
    .filter(
      (pt) =>
        pt &&
        typeof pt.time === 'string' &&
        ISO_DATE_RE.test(pt.time) &&
        typeof pt.close === 'number' &&
        Number.isFinite(pt.close) &&
        pt.close > 0
    )
    .sort((a, b) => a.time.localeCompare(b.time));

  const byMonth = new Map<string, Decimal>();
  for (const pt of valid) {
    const ym = pt.time.slice(0, 7);
    byMonth.set(ym, new FinDecimal(pt.close));
  }
  return byMonth;
}

function compoundAnnualizedReturn(monthlyReturns: Decimal[]): Decimal {
  const n = monthlyReturns.length;
  if (n === 0) return new FinDecimal(0);
  let prod = new FinDecimal(1);
  for (const r of monthlyReturns) {
    const factor = new FinDecimal(1).plus(r);
    if (factor.lte(0)) return new FinDecimal(-1);
    prod = prod.times(factor);
  }
  return prod.pow(new FinDecimal(12).div(n)).minus(1);
}

export function classifyCaptureQuadrant(
  upsideCapturePct: number | null,
  downsideCapturePct: number | null
): CaptureQuadrantLabel {
  if (upsideCapturePct === null || downsideCapturePct === null) {
    return 'Insufficient Data';
  }
  if (upsideCapturePct >= 100 && downsideCapturePct < 100) {
    return 'Defensive Compounder';
  }
  if (upsideCapturePct >= 100 && downsideCapturePct >= 100) {
    return 'Aggressive Outperformer';
  }
  if (upsideCapturePct < 100 && downsideCapturePct < 100) {
    return 'Capital Preserver';
  }
  return 'Lagging / High-Risk';
}

/**
 * Computes monthly geometrically compounded Upside Capture %, Downside Capture %,
 * Capture Ratio (Up / Down), and institutional 4-quadrant classification for a single fund
 * against a benchmark series.
 */
export function calculateCaptureRatios(params: {
  symbol: string;
  name: string;
  fundSeries: DailyNavPoint[];
  benchmarkSeries: DailyNavPoint[];
}): FundCaptureRatioResult {
  const { symbol, name, fundSeries, benchmarkSeries } = params;
  const fundMonths = resampleToMonthEndNavs(fundSeries);
  const benchMonths = resampleToMonthEndNavs(benchmarkSeries);

  const commonMonths = Array.from(fundMonths.keys())
    .filter((ym) => benchMonths.has(ym))
    .sort((a, b) => a.localeCompare(b));

  if (commonMonths.length < 3) {
    return {
      symbol,
      name,
      monthsEvaluated: Math.max(0, commonMonths.length - 1),
      upMonthsCount: 0,
      downMonthsCount: 0,
      upsideCapturePct: null,
      downsideCapturePct: null,
      captureRatio: null,
      quadrant: 'Insufficient Data',
      note: 'Requires at least 3 overlapping month-end observations.',
    };
  }

  const upFund: Decimal[] = [];
  const upBench: Decimal[] = [];
  const downFund: Decimal[] = [];
  const downBench: Decimal[] = [];

  for (let i = 1; i < commonMonths.length; i++) {
    const prevYm = commonMonths[i - 1];
    const currYm = commonMonths[i];
    const fPrev = fundMonths.get(prevYm)!;
    const fCurr = fundMonths.get(currYm)!;
    const bPrev = benchMonths.get(prevYm)!;
    const bCurr = benchMonths.get(currYm)!;

    if (fPrev.lte(0) || bPrev.lte(0)) continue;

    const rFund = fCurr.minus(fPrev).div(fPrev);
    const rBench = bCurr.minus(bPrev).div(bPrev);

    if (rBench.gt(0)) {
      upFund.push(rFund);
      upBench.push(rBench);
    } else if (rBench.lt(0)) {
      downFund.push(rFund);
      downBench.push(rBench);
    }
  }

  let upsideCapturePct: number | null = null;
  if (upBench.length > 0) {
    const annUpBench = compoundAnnualizedReturn(upBench);
    const annUpFund = compoundAnnualizedReturn(upFund);
    if (annUpBench.abs().gt('1e-10')) {
      upsideCapturePct = annUpFund
        .div(annUpBench)
        .times(100)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
        .toNumber();
    }
  }

  let downsideCapturePct: number | null = null;
  if (downBench.length > 0) {
    const annDownBench = compoundAnnualizedReturn(downBench);
    const annDownFund = compoundAnnualizedReturn(downFund);
    if (annDownBench.abs().gt('1e-10')) {
      downsideCapturePct = annDownFund
        .div(annDownBench)
        .times(100)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
        .toNumber();
    }
  }

  let captureRatio: number | null = null;
  if (upsideCapturePct !== null && downsideCapturePct !== null && downsideCapturePct > 0.01) {
    captureRatio = new FinDecimal(upsideCapturePct)
      .div(new FinDecimal(downsideCapturePct))
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      .toNumber();
  }

  const quadrant = classifyCaptureQuadrant(upsideCapturePct, downsideCapturePct);
  const note =
    downBench.length === 0
      ? 'No negative benchmark months in sample; Downside Capture unavailable.'
      : upBench.length === 0
        ? 'No positive benchmark months in sample; Upside Capture unavailable.'
        : downsideCapturePct !== null && downsideCapturePct <= 0
          ? 'Negative downside capture (scheme generated positive return during benchmark drawdowns).'
          : undefined;

  return {
    symbol,
    name,
    monthsEvaluated: commonMonths.length - 1,
    upMonthsCount: upBench.length,
    downMonthsCount: downBench.length,
    upsideCapturePct,
    downsideCapturePct,
    captureRatio,
    quadrant,
    ...(note ? { note } : {}),
  };
}

/**
 * Evaluates 1–6 compared funds simultaneously against a shared benchmark series
 * for the 4-Quadrant Capture Ratio comparison chart.
 */
export function computeCaptureQuadrantComparison(params: {
  benchmarkSymbol: string;
  benchmarkName: string;
  benchmarkSeries: DailyNavPoint[];
  funds: CaptureComparisonInputFund[];
}): CaptureQuadrantComparisonReport {
  const boundedFunds = params.funds.slice(0, 6);
  return {
    benchmarkSymbol: params.benchmarkSymbol,
    benchmarkName: params.benchmarkName,
    funds: boundedFunds.map((f) =>
      calculateCaptureRatios({
        symbol: f.symbol,
        name: f.name,
        fundSeries: f.series,
        benchmarkSeries: params.benchmarkSeries,
      })
    ),
  };
}
