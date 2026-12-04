import Decimal from 'decimal.js';

const FinDecimal = Decimal.clone({
  precision: 28,
  rounding: Decimal.ROUND_HALF_EVEN,
});

export type RollingWindowKey = '1Y' | '3Y' | '5Y';

export interface DailyNavPoint {
  /** ISO YYYY-MM-DD */
  time: string;
  close: number;
}

export interface RollingReturnPoint {
  time: string;
  startDate: string;
  fundCagr: number;
  benchmarkCagr: number | null;
  excessCagr: number | null;
}

export interface RollingDistributionBucket {
  id: 'lt_0' | '0_5' | '5_10' | '10_15' | '15_20' | 'gt_20';
  label: string;
  count: number;
  pct: number;
}

export interface RollingReturnsSummary {
  window: RollingWindowKey;
  windowDays: number;
  windowCount: number;
  mean: number | null;
  median: number | null;
  min: number | null;
  max: number | null;
  stdDev: number | null;
  positiveWindowsPct: number | null;
  benchmarkBeatRatePct: number | null;
  avgExcessCagr: number | null;
  benchmarkComparedCount: number;
  buckets: RollingDistributionBucket[];
  rollingSeries: RollingReturnPoint[];
  insufficientHistory: boolean;
  note?: string;
}

export const ROLLING_WINDOW_DAYS: Record<RollingWindowKey, number> = {
  '1Y': 365,
  '3Y': 1095,
  '5Y': 1825,
};

const HOLIDAY_TOLERANCE_DAYS = 7;
const MS_PER_DAY = 86_400_000;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

interface IndexedNavPoint {
  time: string;
  dayMs: number;
  close: number;
}

function parseIsoUtcMs(iso: string): number | null {
  if (!ISO_DATE_RE.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return dt.getTime();
}

function normalizeNavSeries(series: DailyNavPoint[]): IndexedNavPoint[] {
  const dedup = new Map<string, IndexedNavPoint>();
  for (const pt of series) {
    if (!pt || typeof pt.time !== 'string' || typeof pt.close !== 'number') continue;
    if (!Number.isFinite(pt.close) || pt.close <= 0) continue;
    const ms = parseIsoUtcMs(pt.time);
    if (ms === null) continue;
    dedup.set(pt.time, { time: pt.time, dayMs: ms, close: pt.close });
  }
  return Array.from(dedup.values()).sort((a, b) => a.dayMs - b.dayMs);
}

/**
 * Finds the nearest available NAV on or prior to `targetMs` within `toleranceDays` calendar days.
 */
function findPriorNavWithinTolerance(
  series: IndexedNavPoint[],
  targetMs: number,
  toleranceDays: number
): IndexedNavPoint | null {
  if (series.length === 0) return null;
  const minAllowedMs = targetMs - toleranceDays * MS_PER_DAY;
  let lo = 0;
  let hi = series.length - 1;
  let bestIdx = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].dayMs <= targetMs) {
      bestIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (bestIdx === -1) return null;
  const candidate = series[bestIdx];
  if (candidate.dayMs < minAllowedMs) return null;
  return candidate;
}

function computeAnnualizedCagrPct(
  startNav: number,
  endNav: number,
  elapsedDays: number
): number {
  const ratio = new FinDecimal(endNav).div(new FinDecimal(startNav));
  const years = new FinDecimal(elapsedDays).div(365);
  const cagr = ratio.pow(new FinDecimal(1).div(years)).minus(1).times(100);
  return cagr.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber();
}

function buildEmptyBuckets(): RollingDistributionBucket[] {
  return [
    { id: 'lt_0', label: '< 0%', count: 0, pct: 0 },
    { id: '0_5', label: '0–5%', count: 0, pct: 0 },
    { id: '5_10', label: '5–10%', count: 0, pct: 0 },
    { id: '10_15', label: '10–15%', count: 0, pct: 0 },
    { id: '15_20', label: '15–20%', count: 0, pct: 0 },
    { id: 'gt_20', label: '> 20%', count: 0, pct: 0 },
  ];
}

function classifyBucketIndex(cagrPct: number): number {
  if (cagrPct < 0) return 0;
  if (cagrPct < 5) return 1;
  if (cagrPct < 10) return 2;
  if (cagrPct < 15) return 3;
  if (cagrPct < 20) return 4;
  return 5;
}

/**
 * Computes true daily-step rolling 1Y (365d), 3Y (1095d), or 5Y (1825d) annualized CAGR
 * across a fund NAV series and optional benchmark NAV series, using a 7-calendar-day
 * holiday tolerance for prior start-date lookups.
 */
export function calculateRollingReturns(params: {
  fundSeries: DailyNavPoint[];
  benchmarkSeries?: DailyNavPoint[];
  window: RollingWindowKey;
  holidayToleranceDays?: number;
}): RollingReturnsSummary {
  const {
    fundSeries,
    benchmarkSeries = [],
    window,
    holidayToleranceDays = HOLIDAY_TOLERANCE_DAYS,
  } = params;

  const windowDays = ROLLING_WINDOW_DAYS[window];
  const normFund = normalizeNavSeries(fundSeries);
  const normBench = normalizeNavSeries(benchmarkSeries);
  const benchByDate = new Map<string, IndexedNavPoint>();
  for (const pt of normBench) {
    benchByDate.set(pt.time, pt);
  }

  const rollingSeries: RollingReturnPoint[] = [];

  for (const endPt of normFund) {
    const targetStartMs = endPt.dayMs - windowDays * MS_PER_DAY;
    const startPt = findPriorNavWithinTolerance(normFund, targetStartMs, holidayToleranceDays);
    if (!startPt) continue;

    const elapsedDays = Math.round((endPt.dayMs - startPt.dayMs) / MS_PER_DAY);
    if (elapsedDays < windowDays - holidayToleranceDays) continue;

    const fundCagr = computeAnnualizedCagrPct(startPt.close, endPt.close, elapsedDays);

    let benchmarkCagr: number | null = null;
    let excessCagr: number | null = null;

    // Only compute benchmark rolling return if benchmark has an exact observation on endPt.time
    // (or within tolerance) AND a matching start observation within tolerance.
    const benchEnd = benchByDate.get(endPt.time) ?? null;
    if (benchEnd) {
      const benchStart = findPriorNavWithinTolerance(
        normBench,
        benchEnd.dayMs - windowDays * MS_PER_DAY,
        holidayToleranceDays
      );
      if (benchStart) {
        const bElapsed = Math.round((benchEnd.dayMs - benchStart.dayMs) / MS_PER_DAY);
        if (bElapsed >= windowDays - holidayToleranceDays) {
          benchmarkCagr = computeAnnualizedCagrPct(benchStart.close, benchEnd.close, bElapsed);
          excessCagr = new FinDecimal(fundCagr)
            .minus(new FinDecimal(benchmarkCagr))
            .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
            .toNumber();
        }
      }
    }

    rollingSeries.push({
      time: endPt.time,
      startDate: startPt.time,
      fundCagr,
      benchmarkCagr,
      excessCagr,
    });
  }

  const buckets = buildEmptyBuckets();
  const n = rollingSeries.length;

  if (n === 0) {
    return {
      window,
      windowDays,
      windowCount: 0,
      mean: null,
      median: null,
      min: null,
      max: null,
      stdDev: null,
      positiveWindowsPct: null,
      benchmarkBeatRatePct: null,
      avgExcessCagr: null,
      benchmarkComparedCount: 0,
      buckets,
      rollingSeries: [],
      insufficientHistory: true,
      note: `Insufficient NAV history for ${window} (${windowDays}d) daily rolling windows.`,
    };
  }

  let sumDec = new FinDecimal(0);
  let positiveCount = 0;
  let benchComparedCount = 0;
  let benchBeatCount = 0;
  let excessSumDec = new FinDecimal(0);
  const sortedVals: number[] = [];

  for (const pt of rollingSeries) {
    const valDec = new FinDecimal(pt.fundCagr);
    sumDec = sumDec.plus(valDec);
    sortedVals.push(pt.fundCagr);
    if (pt.fundCagr > 0) positiveCount++;
    buckets[classifyBucketIndex(pt.fundCagr)].count++;

    if (pt.benchmarkCagr !== null && pt.excessCagr !== null) {
      benchComparedCount++;
      excessSumDec = excessSumDec.plus(new FinDecimal(pt.excessCagr));
      if (pt.fundCagr > pt.benchmarkCagr) benchBeatCount++;
    }
  }

  sortedVals.sort((a, b) => a - b);
  const meanDec = sumDec.div(n);
  const medianDec =
    n % 2 === 1
      ? new FinDecimal(sortedVals[(n - 1) >> 1])
      : new FinDecimal(sortedVals[n / 2 - 1]).plus(sortedVals[n / 2]).div(2);

  let varianceSum = new FinDecimal(0);
  for (const v of sortedVals) {
    const diff = new FinDecimal(v).minus(meanDec);
    varianceSum = varianceSum.plus(diff.times(diff));
  }
  const stdDevDec = n > 1 ? varianceSum.div(n - 1).sqrt() : new FinDecimal(0);

  for (const bucket of buckets) {
    bucket.pct = new FinDecimal(bucket.count)
      .div(n)
      .times(100)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      .toNumber();
  }

  const positiveWindowsPct = new FinDecimal(positiveCount)
    .div(n)
    .times(100)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
    .toNumber();

  const benchmarkBeatRatePct =
    benchComparedCount > 0
      ? new FinDecimal(benchBeatCount)
          .div(benchComparedCount)
          .times(100)
          .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
          .toNumber()
      : null;

  const avgExcessCagr =
    benchComparedCount > 0
      ? excessSumDec
          .div(benchComparedCount)
          .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
          .toNumber()
      : null;

  return {
    window,
    windowDays,
    windowCount: n,
    mean: meanDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
    median: medianDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
    min: new FinDecimal(sortedVals[0]).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
    max: new FinDecimal(sortedVals[n - 1]).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
    stdDev: stdDevDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
    positiveWindowsPct,
    benchmarkBeatRatePct,
    avgExcessCagr,
    benchmarkComparedCount: benchComparedCount,
    buckets,
    rollingSeries,
    insufficientHistory: false,
  };
}
