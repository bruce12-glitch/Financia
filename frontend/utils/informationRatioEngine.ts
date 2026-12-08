import Decimal from 'decimal.js';
import type { DailyNavPoint } from './rollingReturnsEngine.ts';

const FinDecimal = Decimal.clone({
  precision: 28,
  rounding: Decimal.ROUND_HALF_EVEN,
});

export type IrWindowKey = '1Y' | '3Y' | '5Y' | 'INCEPTION';

export interface InformationRatioWindowResult {
  window: IrWindowKey;
  overlappingTradingDays: number;
  startDate: string | null;
  endDate: string | null;
  /** Annualized active return (%) = mean(daily excess return) * 252 * 100 */
  annualizedActiveReturnPct: number | null;
  /** Annualized scheme arithmetic return (%) */
  annualizedFundReturnPct: number | null;
  /** Annualized benchmark arithmetic return (%) */
  annualizedBenchmarkReturnPct: number | null;
  /** Annualized Tracking Error (%) = sample_std(daily excess return) * sqrt(252) * 100 */
  trackingErrorPct: number | null;
  /** SEBI Information Ratio = Annualized Active Return / Annualized Tracking Error */
  informationRatio: number | null;
  lowSignal: boolean;
  zeroTrackingError: boolean;
  signalFlag: string | null;
}

export interface MultiPeriodInformationRatioReport {
  circularRef: string;
  methodologyTooltip: string;
  isEquityOrientedScheme: boolean;
  scopeNote: string;
  totalOverlappingDays: number;
  byWindow: Record<IrWindowKey, InformationRatioWindowResult>;
}

export const SEBI_IR_CIRCULAR_REF = 'SEBI/HO/IMD/IMD-PoD-2/P/CIR/2025/6';

export const SEBI_IR_METHODOLOGY_TOOLTIP =
  'Aligned with SEBI Circular SEBI/HO/IMD/IMD-PoD-2/P/CIR/2025/6: computed via exact-date inner join against Tier 1 benchmark daily arithmetic excess returns (r_p - r_b), annualized over 252 trading days, divided by annualized daily Tracking Error (σ_e × √252). Mandatory SEBI disclosure applies to equity-oriented schemes.';

const TRADING_DAYS_PER_YEAR = 252;
const MIN_SIGNAL_TRADING_DAYS = 250;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const WINDOW_TRADING_DAYS: Record<IrWindowKey, number | null> = {
  '1Y': 252,
  '3Y': 756,
  '5Y': 1260,
  INCEPTION: null,
};

interface AlignedReturnObs {
  date: string;
  fundReturn: Decimal;
  benchReturn: Decimal;
  excessReturn: Decimal;
}

function buildValidNavMap(series: DailyNavPoint[]): Map<string, Decimal> {
  const map = new Map<string, Decimal>();
  for (const pt of series) {
    if (!pt || typeof pt.time !== 'string' || !ISO_DATE_RE.test(pt.time)) continue;
    if (typeof pt.close !== 'number' || !Number.isFinite(pt.close) || pt.close <= 0) continue;
    map.set(pt.time, new FinDecimal(pt.close));
  }
  return map;
}

/**
 * Performs a strict exact-date inner join between scheme and benchmark NAV series
 * (never forward-filling missing benchmark gaps) and computes daily arithmetic returns.
 */
function buildAlignedDailyReturns(
  fundSeries: DailyNavPoint[],
  benchmarkSeries: DailyNavPoint[]
): AlignedReturnObs[] {
  const fundMap = buildValidNavMap(fundSeries);
  const benchMap = buildValidNavMap(benchmarkSeries);

  const overlappingDates: string[] = [];
  for (const dt of fundMap.keys()) {
    if (benchMap.has(dt)) {
      overlappingDates.push(dt);
    }
  }
  overlappingDates.sort((a, b) => a.localeCompare(b));

  const observations: AlignedReturnObs[] = [];
  for (let i = 1; i < overlappingDates.length; i++) {
    const prevDate = overlappingDates[i - 1];
    const currDate = overlappingDates[i];

    const pPrev = fundMap.get(prevDate)!;
    const pCurr = fundMap.get(currDate)!;
    const bPrev = benchMap.get(prevDate)!;
    const bCurr = benchMap.get(currDate)!;

    if (pPrev.lte(0) || bPrev.lte(0)) continue;

    // Normalize extended multi-week gaps (> 7 calendar days) onto per-trading-day basis while preserving standard 1-day/weekend steps
    const calGapDays = Math.round(
      (Date.parse(`${currDate}T00:00:00Z`) - Date.parse(`${prevDate}T00:00:00Z`)) / 86_400_000
    );
    const stepDays =
      calGapDays > 7 ? Math.max(2, Math.round((calGapDays * TRADING_DAYS_PER_YEAR) / 365.25)) : 1;

    const rawP = pCurr.minus(pPrev).div(pPrev);
    const rawB = bCurr.minus(bPrev).div(bPrev);
    const sqrtStep = stepDays > 1 ? new FinDecimal(stepDays).sqrt() : new FinDecimal(1);

    const rP = stepDays > 1 ? rawP.div(stepDays) : rawP;
    const rB = stepDays > 1 ? rawB.div(stepDays) : rawB;
    const excess = stepDays > 1 ? rawP.minus(rawB).div(sqrtStep) : rP.minus(rB);

    observations.push({
      date: currDate,
      fundReturn: rP,
      benchReturn: rB,
      excessReturn: excess,
    });
  }

  return observations;
}

function evaluateIrSlice(
  window: IrWindowKey,
  slice: AlignedReturnObs[]
): InformationRatioWindowResult {
  const n = slice.length;
  if (n < 2) {
    return {
      window,
      overlappingTradingDays: n,
      startDate: slice[0]?.date ?? null,
      endDate: slice[n - 1]?.date ?? null,
      annualizedActiveReturnPct: null,
      annualizedFundReturnPct: null,
      annualizedBenchmarkReturnPct: null,
      trackingErrorPct: null,
      informationRatio: null,
      lowSignal: true,
      zeroTrackingError: false,
      signalFlag: 'Low-Signal Window (< 1Y)',
    };
  }

  let sumFund = new FinDecimal(0);
  let sumBench = new FinDecimal(0);
  let sumExcess = new FinDecimal(0);

  for (const obs of slice) {
    sumFund = sumFund.plus(obs.fundReturn);
    sumBench = sumBench.plus(obs.benchReturn);
    sumExcess = sumExcess.plus(obs.excessReturn);
  }

  const meanFund = sumFund.div(n);
  const meanBench = sumBench.div(n);
  const meanExcess = sumExcess.div(n);

  let sqDiffSum = new FinDecimal(0);
  for (const obs of slice) {
    const diff = obs.excessReturn.minus(meanExcess);
    sqDiffSum = sqDiffSum.plus(diff.times(diff));
  }

  const dailyTe = sqDiffSum.div(n - 1).sqrt();
  const sqrt252 = new FinDecimal(TRADING_DAYS_PER_YEAR).sqrt();
  const annualizedTe = dailyTe.times(sqrt252);
  const annualizedActive = meanExcess.times(TRADING_DAYS_PER_YEAR);
  const annualizedFund = meanFund.times(TRADING_DAYS_PER_YEAR);
  const annualizedBench = meanBench.times(TRADING_DAYS_PER_YEAR);

  const teEpsilon = new FinDecimal('1e-10');
  const zeroTrackingError = annualizedTe.lte(teEpsilon);
  const irDec = zeroTrackingError ? null : annualizedActive.div(annualizedTe);

  const lowSignal = n < MIN_SIGNAL_TRADING_DAYS;
  let signalFlag: string | null = null;
  if (zeroTrackingError) {
    signalFlag = 'Zero Tracking Error (Identical to Benchmark)';
  } else if (lowSignal) {
    signalFlag = 'Low-Signal Window (< 1Y)';
  }

  return {
    window,
    overlappingTradingDays: n,
    startDate: slice[0].date,
    endDate: slice[n - 1].date,
    annualizedActiveReturnPct: annualizedActive
      .times(100)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      .toNumber(),
    annualizedFundReturnPct: annualizedFund
      .times(100)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      .toNumber(),
    annualizedBenchmarkReturnPct: annualizedBench
      .times(100)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      .toNumber(),
    trackingErrorPct: annualizedTe
      .times(100)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      .toNumber(),
    informationRatio: irDec
      ? irDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber()
      : null,
    lowSignal,
    zeroTrackingError,
    signalFlag,
  };
}

/**
 * Computes SEBI Circular SEBI/HO/IMD/IMD-PoD-2/P/CIR/2025/6 compliant Information Ratio
 * and annualized Tracking Error for a specified window ('1Y' | '3Y' | '5Y' | 'INCEPTION').
 */
export function calculateInformationRatio(params: {
  fundSeries: DailyNavPoint[];
  benchmarkSeries: DailyNavPoint[];
  window?: IrWindowKey;
}): InformationRatioWindowResult {
  const window = params.window ?? '1Y';
  const aligned = buildAlignedDailyReturns(params.fundSeries, params.benchmarkSeries);
  const maxDays = WINDOW_TRADING_DAYS[window];
  const slice = maxDays !== null && aligned.length > maxDays ? aligned.slice(-maxDays) : aligned;
  return evaluateIrSlice(window, slice);
}

/**
 * Computes multi-period SEBI Information Ratio across 1Y, 3Y, 5Y, and Since-Inception windows.
 */
export function calculateMultiPeriodInformationRatio(params: {
  fundSeries: DailyNavPoint[];
  benchmarkSeries: DailyNavPoint[];
  assetClass?: string;
}): MultiPeriodInformationRatioReport {
  const aligned = buildAlignedDailyReturns(params.fundSeries, params.benchmarkSeries);
  const assetNorm = String(params.assetClass ?? 'Equity').toLowerCase();
  const isExplicitNonEquity =
    assetNorm.includes('debt') ||
    assetNorm.includes('liquid') ||
    assetNorm.includes('gilt') ||
    assetNorm.includes('overnight') ||
    assetNorm.includes('money market') ||
    assetNorm.includes('gold') ||
    assetNorm.includes('silver') ||
    assetNorm.includes('conservative hybrid');
  const isEquityOrientedScheme =
    !isExplicitNonEquity &&
    /\b(equity|elss|flexi|multi[\s-]*cap|large[\s-]*cap|mid[\s-]*cap|small[\s-]*cap|large\s*&\s*mid|value|contra|dividend\s*yield|focused|sectoral|thematic|index|nifty|sensex|aggressive\s*hybrid|balanced\s*advantage|arbitrage|equity\s*savings)\b/.test(
      assetNorm
    );

  const sliceFor = (w: IrWindowKey): InformationRatioWindowResult => {
    const maxDays = WINDOW_TRADING_DAYS[w];
    const slice = maxDays !== null && aligned.length > maxDays ? aligned.slice(-maxDays) : aligned;
    return evaluateIrSlice(w, slice);
  };

  return {
    circularRef: SEBI_IR_CIRCULAR_REF,
    methodologyTooltip: SEBI_IR_METHODOLOGY_TOOLTIP,
    isEquityOrientedScheme,
    scopeNote: isEquityOrientedScheme
      ? 'Equity-oriented scheme within mandatory SEBI Tier 1 IR disclosure scope.'
      : 'Non-equity / multi-asset scheme — SEBI IR displayed as supplemental analytical parity.',
    totalOverlappingDays: aligned.length,
    byWindow: {
      '1Y': sliceFor('1Y'),
      '3Y': sliceFor('3Y'),
      '5Y': sliceFor('5Y'),
      INCEPTION: sliceFor('INCEPTION'),
    },
  };
}
