import type { NormalizedChartBar } from './chartDataAdapter.ts';

export const MONTH_LABELS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export interface SeasonalityCell {
  year: number;
  month: number; // 0..11
  returnPct: number | null;
  observations: number;
  startClose: number | null;
  endClose: number | null;
}

export interface MonthlySeasonalityStat {
  month: number; // 0..11
  label: string;
  avgReturnPct: number | null;
  medianReturnPct: number | null;
  winRatePct: number | null;
  sampleCount: number;
  bestReturnPct: number | null;
  worstReturnPct: number | null;
}

export interface SeasonalityMatrixResult {
  years: number[];
  cellsByYear: Record<number, SeasonalityCell[]>;
  yearlyTotalsPct: Record<number, number | null>;
  monthlyStats: MonthlySeasonalityStat[];
  bestMonth: MonthlySeasonalityStat | null;
  worstMonth: MonthlySeasonalityStat | null;
  overallWinRatePct: number | null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function computeMedian(nums: number[]): number | null {
  if (nums.length === 0) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return round2(sorted[mid]);
  return round2((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * Computes institutional calendar monthly/yearly seasonality return matrix
 * from strictly ascending daily NAV or OHLCV bars.
 */
export function computeSeasonalityMatrix(
  bars: ReadonlyArray<NormalizedChartBar>
): SeasonalityMatrixResult {
  if (bars.length < 2) {
    return {
      years: [],
      cellsByYear: {},
      yearlyTotalsPct: {},
      monthlyStats: MONTH_LABELS.map((label, month) => ({
        month,
        label,
        avgReturnPct: null,
        medianReturnPct: null,
        winRatePct: null,
        sampleCount: 0,
        bestReturnPct: null,
        worstReturnPct: null,
      })),
      bestMonth: null,
      worstMonth: null,
      overallWinRatePct: null,
    };
  }

  // Group bars by YYYY-MM
  interface MonthBucket {
    year: number;
    month: number;
    firstClose: number;
    lastClose: number;
    prevMonthEndClose: number | null;
    count: number;
  }

  const buckets = new Map<string, MonthBucket>();
  const orderedKeys: string[] = [];

  const sortedBars = [...bars].sort((a, b) => a.time.localeCompare(b.time));

  for (const bar of sortedBars) {
    const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(bar.time);
    if (!m) continue;
    const year = Number(m[1]);
    const month = Number(m[2]) - 1;
    if (month < 0 || month > 11 || !Number.isFinite(bar.close) || bar.close <= 0) continue;

    const key = `${year}-${String(month + 1).padStart(2, '0')}`;
    const existing = buckets.get(key);
    if (!existing) {
      const prevKey = orderedKeys.length > 0 ? orderedKeys[orderedKeys.length - 1] : null;
      const prevBucket = prevKey ? buckets.get(prevKey) : null;
      const isConsecutiveMonth =
        prevBucket !== null &&
        prevBucket !== undefined &&
        prevBucket.year * 12 + prevBucket.month + 1 === year * 12 + month;
      buckets.set(key, {
        year,
        month,
        firstClose: bar.close,
        lastClose: bar.close,
        // Only chain prior month-end close when consecutive calendar month is present (never chain across missing-month gaps)
        prevMonthEndClose: isConsecutiveMonth ? prevBucket.lastClose : null,
        count: 1,
      });
      orderedKeys.push(key);
    } else {
      existing.lastClose = bar.close;
      existing.count += 1;
    }
  }

  const yearSet = new Set<number>();
  for (const b of buckets.values()) yearSet.add(b.year);
  const years = Array.from(yearSet).sort((a, b) => b - a); // newest year first for terminal scan

  const cellsByYear: Record<number, SeasonalityCell[]> = {};
  const yearlyTotalsPct: Record<number, number | null> = {};
  const returnsByMonth: number[][] = Array.from({ length: 12 }, () => []);
  const allMonthReturns: number[] = [];

  for (const year of years) {
    const row: SeasonalityCell[] = [];
    let compoundFactor = 1;
    let validMonths = 0;

    for (let month = 0; month < 12; month++) {
      const key = `${year}-${String(month + 1).padStart(2, '0')}`;
      const bucket = buckets.get(key);
      if (!bucket) {
        row.push({
          year,
          month,
          returnPct: null,
          observations: 0,
          startClose: null,
          endClose: null,
        });
        continue;
      }

      const base = bucket.prevMonthEndClose ?? bucket.firstClose;
      const rawRet = base > 0 ? (bucket.lastClose - base) / base : null;
      if (rawRet !== null && Number.isFinite(rawRet) && (bucket.prevMonthEndClose !== null || bucket.count >= 2)) {
        const retPct = round2(rawRet * 100);
        returnsByMonth[month].push(retPct);
        allMonthReturns.push(retPct);
        // Compound exact unrounded monthly return ratio instead of truncated 2dp %
        compoundFactor *= 1 + rawRet;
        validMonths += 1;
        row.push({
          year,
          month,
          returnPct: retPct,
          observations: bucket.count,
          startClose: base,
          endClose: bucket.lastClose,
        });
      } else {
        row.push({
          year,
          month,
          returnPct: null,
          observations: bucket.count,
          startClose: base,
          endClose: bucket.lastClose,
        });
      }
    }

    cellsByYear[year] = row;
    yearlyTotalsPct[year] = validMonths > 0 ? round2((compoundFactor - 1) * 100) : null;
  }

  const monthlyStats: MonthlySeasonalityStat[] = MONTH_LABELS.map((label, month) => {
    const vals = returnsByMonth[month];
    if (vals.length === 0) {
      return {
        month,
        label,
        avgReturnPct: null,
        medianReturnPct: null,
        winRatePct: null,
        sampleCount: 0,
        bestReturnPct: null,
        worstReturnPct: null,
      };
    }
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    const wins = vals.filter((v) => v > 0).length;
    return {
      month,
      label,
      avgReturnPct: round2(avg),
      medianReturnPct: computeMedian(vals),
      winRatePct: round2((wins / vals.length) * 100),
      sampleCount: vals.length,
      bestReturnPct: round2(Math.max(...vals)),
      worstReturnPct: round2(Math.min(...vals)),
    };
  });

  const populatedStats = monthlyStats.filter((s) => s.avgReturnPct !== null);
  const bestMonth =
    populatedStats.length > 0
      ? populatedStats.reduce((best, cur) =>
          (cur.avgReturnPct ?? -Infinity) > (best.avgReturnPct ?? -Infinity) ? cur : best
        )
      : null;
  const worstMonth =
    populatedStats.length > 0
      ? populatedStats.reduce((worst, cur) =>
          (cur.avgReturnPct ?? Infinity) < (worst.avgReturnPct ?? Infinity) ? cur : worst
        )
      : null;

  const overallWinRatePct =
    allMonthReturns.length > 0
      ? round2((allMonthReturns.filter((r) => r > 0).length / allMonthReturns.length) * 100)
      : null;

  return {
    years,
    cellsByYear,
    yearlyTotalsPct,
    monthlyStats,
    bestMonth,
    worstMonth,
    overallWinRatePct,
  };
}
