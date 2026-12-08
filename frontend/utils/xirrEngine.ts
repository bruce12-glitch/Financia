import Decimal from 'decimal.js';
import {
  calendarDaysBetween,
  isValidIsoDate,
  sortTransactionsChronologically,
  type PortfolioTransaction,
} from './portfolioLedgerEngine.ts';

const FinDecimal = Decimal.clone({
  precision: 28,
  rounding: Decimal.ROUND_HALF_EVEN,
});

export interface CashflowEntry {
  /** ISO YYYY-MM-DD */
  date: string;
  /** Outflows (SIP / Lump-Sum buys) < 0; Inflows (Redemptions / Terminal Market Value) > 0 */
  amount: number;
}

export interface XirrResult {
  /** Annualized XIRR as a percentage (e.g., 16.42 for +16.42%), or null when < 30 days or invalid */
  xirrPct: number | null;
  /** Non-annualized absolute return % = (inflows - outflows) / outflows * 100 */
  absoluteReturnPct: number;
  holdingDays: number;
  method: 'newton_raphson' | 'bisection' | 'short_horizon_fallback' | 'invalid';
  note?: string;
}

export interface BenchmarkNavPoint {
  time: string;
  close: number;
}

export interface ShadowBenchmarkCurvePoint {
  time: string;
  portfolioValue: number;
  benchmarkValue: number;
  investedCapital: number;
}

export interface ShadowBenchmarkResult {
  benchmarkSymbol: string;
  benchmarkName: string;
  portfolioXirr: XirrResult;
  benchmarkXirr: XirrResult;
  /** Portfolio XIRR - Benchmark XIRR in percentage points (null if either XIRR unavailable) */
  alphaPct: number | null;
  /** Alpha in basis points (1% = 100 bps) */
  alphaBps: number | null;
  portfolioFinalValueInr: number;
  benchmarkFinalValueInr: number;
  benchmarkUnitsHeld: number;
  curve: ShadowBenchmarkCurvePoint[];
}

const SHORT_HORIZON_DAYS = 30;
const DAYS_PER_YEAR = 365;
const MIN_RATE = -0.999;
const MAX_RATE = 25.0; // 2,500% cap for numeric stability

function computeXnpvAndDerivative(
  rate: number,
  amounts: number[],
  yearFractions: number[]
): { npv: number; dNpv: number } {
  const base = 1 + rate;
  if (base <= 0) {
    return { npv: Number.NaN, dNpv: Number.NaN };
  }
  let npv = 0;
  let dNpv = 0;
  for (let i = 0; i < amounts.length; i++) {
    const t = yearFractions[i];
    const cf = amounts[i];
    const factor = Math.pow(base, -t);
    npv += cf * factor;
    if (t !== 0) {
      dNpv += -t * cf * factor / base;
    }
  }
  return { npv, dNpv };
}

/**
 * Exact Cashflow-Weighted Annualized XIRR calculator.
 * Uses Newton-Raphson with deterministic bounded bisection fallback.
 * For holding periods < 30 days, avoids annualized blow-up and returns absolute return + explicit note.
 */
export function calculateXirr(cashflows: CashflowEntry[]): XirrResult {
  const cleaned = cashflows
    .filter(
      (c) =>
        c &&
        typeof c.date === 'string' &&
        isValidIsoDate(c.date) &&
        typeof c.amount === 'number' &&
        Number.isFinite(c.amount) &&
        Math.abs(c.amount) > 1e-8
    )
    .sort((a, b) => a.date.localeCompare(b.date));

  if (cleaned.length < 2) {
    return {
      xirrPct: null,
      absoluteReturnPct: 0,
      holdingDays: 0,
      method: 'invalid',
      note: 'At least two dated cashflows are required.',
    };
  }

  let totalOutflowsDec = new FinDecimal(0);
  let totalInflowsDec = new FinDecimal(0);
  let hasNegative = false;
  let hasPositive = false;

  for (const cf of cleaned) {
    if (cf.amount < 0) {
      hasNegative = true;
      totalOutflowsDec = totalOutflowsDec.plus(new FinDecimal(cf.amount).abs());
    } else if (cf.amount > 0) {
      hasPositive = true;
      totalInflowsDec = totalInflowsDec.plus(new FinDecimal(cf.amount));
    }
  }

  const absoluteReturnPct = totalOutflowsDec.gt(0)
    ? totalInflowsDec
        .minus(totalOutflowsDec)
        .div(totalOutflowsDec)
        .times(100)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
        .toNumber()
    : 0;

  if (!hasNegative || !hasPositive) {
    return {
      xirrPct: null,
      absoluteReturnPct,
      holdingDays: 0,
      method: 'invalid',
      note: 'Cashflows must include both investments (outflows) and current value/redemptions (inflows).',
    };
  }

  const firstDate = cleaned[0].date;
  const lastDate = cleaned[cleaned.length - 1].date;
  const holdingDays = Math.max(0, calendarDaysBetween(firstDate, lastDate));

  if (holdingDays < SHORT_HORIZON_DAYS) {
    return {
      xirrPct: null,
      absoluteReturnPct,
      holdingDays,
      method: 'short_horizon_fallback',
      note: 'Annualized XIRR requires >= 30d',
    };
  }

  // Merge same-day cashflows for clean conditioning
  const mergedMap = new Map<string, Decimal>();
  for (const cf of cleaned) {
    const prev = mergedMap.get(cf.date) ?? new FinDecimal(0);
    mergedMap.set(cf.date, prev.plus(new FinDecimal(cf.amount)));
  }
  const merged = Array.from(mergedMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .filter(([, amt]) => !amt.isZero());

  const amounts = merged.map(([, amt]) => amt.toNumber());
  const yearFractions = merged.map(
    ([d]) => calendarDaysBetween(firstDate, d) / DAYS_PER_YEAR
  );

  const tol = 1e-7;
  const initialGuesses = [0.12, 0.0, 0.25, -0.2, 0.5, -0.5];

  // 1. Newton-Raphson across deterministic guesses
  for (const guess of initialGuesses) {
    let rate = guess;
    for (let iter = 0; iter < 60; iter++) {
      const { npv, dNpv } = computeXnpvAndDerivative(rate, amounts, yearFractions);
      if (!Number.isFinite(npv) || !Number.isFinite(dNpv)) break;
      if (Math.abs(npv) < tol) {
        if (rate >= MIN_RATE && rate <= MAX_RATE) {
          return {
            xirrPct: new FinDecimal(rate)
              .times(100)
              .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
              .toNumber(),
            absoluteReturnPct,
            holdingDays,
            method: 'newton_raphson',
          };
        }
        break;
      }
      if (Math.abs(dNpv) < 1e-12) break;
      const step = npv / dNpv;
      const nextRate = rate - step;
      if (!Number.isFinite(nextRate) || nextRate <= MIN_RATE || nextRate > MAX_RATE) break;
      if (Math.abs(nextRate - rate) < 1e-9) {
        const check = computeXnpvAndDerivative(nextRate, amounts, yearFractions);
        if (Math.abs(check.npv) < 1e-4) {
          return {
            xirrPct: new FinDecimal(nextRate)
              .times(100)
              .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
              .toNumber(),
            absoluteReturnPct,
            holdingDays,
            method: 'newton_raphson',
          };
        }
        break;
      }
      rate = nextRate;
    }
  }

  // 2. Deterministic bounded bisection fallback across segmented brackets
  const grid = [
    -0.99, -0.95, -0.8, -0.6, -0.4, -0.2, -0.05, 0.0, 0.05, 0.15, 0.3, 0.6, 1.0, 2.0, 5.0, 10.0,
    25.0,
  ];
  for (let g = 0; g < grid.length - 1; g++) {
    let lo = grid[g];
    let hi = grid[g + 1];
    let fLo = computeXnpvAndDerivative(lo, amounts, yearFractions).npv;
    const fHi = computeXnpvAndDerivative(hi, amounts, yearFractions).npv;
    if (!Number.isFinite(fLo) || !Number.isFinite(fHi)) continue;
    if (Math.abs(fLo) < tol) {
      return {
        xirrPct: new FinDecimal(lo).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
        absoluteReturnPct,
        holdingDays,
        method: 'bisection',
      };
    }
    if ((fLo > 0 && fHi < 0) || (fLo < 0 && fHi > 0)) {
      for (let iter = 0; iter < 100; iter++) {
        const mid = (lo + hi) / 2;
        const fMid = computeXnpvAndDerivative(mid, amounts, yearFractions).npv;
        if (!Number.isFinite(fMid)) break;
        if (Math.abs(fMid) < tol || Math.abs(hi - lo) < 1e-9) {
          return {
            xirrPct: new FinDecimal(mid)
              .times(100)
              .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
              .toNumber(),
            absoluteReturnPct,
            holdingDays,
            method: 'bisection',
          };
        }
        if ((fLo > 0 && fMid > 0) || (fLo < 0 && fMid < 0)) {
          lo = mid;
          fLo = fMid;
        } else {
          hi = mid;
        }
      }
    }
  }

  return {
    xirrPct: null,
    absoluteReturnPct,
    holdingDays,
    method: 'invalid',
    note: 'XIRR did not converge within bounded annualized range.',
  };
}

/**
 * Builds dated cashflows for a set of portfolio transactions plus a terminal market valuation.
 */
export function buildCashflowsFromTransactions(
  transactions: PortfolioTransaction[],
  terminalValueInr: number,
  valuationDateIso: string
): CashflowEntry[] {
  const sorted = sortTransactionsChronologically(transactions);
  const cfs: CashflowEntry[] = sorted.map((tx) => ({
    date: tx.date,
    amount: tx.type === 'redemption' ? Math.abs(tx.amountInr) : -Math.abs(tx.amountInr),
  }));

  if (terminalValueInr > 0 && isValidIsoDate(valuationDateIso)) {
    cfs.push({
      date: valuationDateIso,
      amount: new FinDecimal(terminalValueInr).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
    });
  }
  return cfs;
}

/**
 * Finds the benchmark NAV on or immediately preceding `targetDate` (or the earliest available bar
 * if `targetDate` predates the series).
 */
function findNavOnOrBeforeStrict(series: BenchmarkNavPoint[], targetDate: string): number {
  if (series.length === 0 || targetDate < series[0].time) return 0;
  let lo = 0;
  let hi = series.length - 1;
  let bestIdx = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].time <= targetDate) {
      bestIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return series[bestIdx].close;
}

/**
 * Shadow Benchmark Replay Engine:
 * Takes the user's exact historical ₹ cashflow dates and amounts, replays every
 * investment/redemption into a selected benchmark NAV series, and computes
 * daily aligned Portfolio vs. Benchmark equity curves, Benchmark XIRR, and Alpha.
 */
export function computeShadowBenchmark(params: {
  transactions: PortfolioTransaction[];
  portfolioCurrentValueInr: number;
  valuationDateIso: string;
  benchmarkSymbol: string;
  benchmarkName: string;
  benchmarkNavSeries: BenchmarkNavPoint[];
  /** Optional per-scheme NAV series for more granular portfolio curve valuation */
  schemeNavSeriesByCode?: Record<string, BenchmarkNavPoint[]>;
}): ShadowBenchmarkResult {
  const {
    transactions,
    portfolioCurrentValueInr,
    valuationDateIso,
    benchmarkSymbol,
    benchmarkName,
    benchmarkNavSeries,
    schemeNavSeriesByCode = {},
  } = params;

  const sortedTxs = sortTransactionsChronologically(transactions);
  const sortedBench = [...benchmarkNavSeries]
    .filter((p) => p && isValidIsoDate(p.time) && Number.isFinite(p.close) && p.close > 0)
    .sort((a, b) => a.time.localeCompare(b.time));

  const portfolioCashflows = buildCashflowsFromTransactions(
    sortedTxs,
    portfolioCurrentValueInr,
    valuationDateIso
  );
  const portfolioXirr = calculateXirr(portfolioCashflows);

  if (sortedTxs.length === 0 || sortedBench.length === 0 || !isValidIsoDate(valuationDateIso)) {
    return {
      benchmarkSymbol,
      benchmarkName,
      portfolioXirr,
      benchmarkXirr: {
        xirrPct: null,
        absoluteReturnPct: 0,
        holdingDays: 0,
        method: 'invalid',
        note: !isValidIsoDate(valuationDateIso)
          ? 'Invalid valuation date supplied.'
          : 'Insufficient benchmark NAV history.',
      },
      alphaPct: null,
      alphaBps: null,
      portfolioFinalValueInr: new FinDecimal(portfolioCurrentValueInr)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
        .toNumber(),
      benchmarkFinalValueInr: 0,
      benchmarkUnitsHeld: 0,
      curve: [],
    };
  }

  // Replay exact cashflows into shadow benchmark units without pre-series lookahead
  let benchUnitsDec = new FinDecimal(0);
  const benchCashflows: CashflowEntry[] = [];

  for (const tx of sortedTxs) {
    const benchNav = new FinDecimal(findNavOnOrBeforeStrict(sortedBench, tx.date));
    const amtDec = new FinDecimal(tx.amountInr).abs();
    if (benchNav.lte(0)) continue;

    if (tx.type === 'sip' || tx.type === 'lump_sum') {
      const unitsBought = amtDec.div(benchNav).toDecimalPlaces(6, Decimal.ROUND_HALF_EVEN);
      benchUnitsDec = benchUnitsDec.plus(unitsBought);
      benchCashflows.push({ date: tx.date, amount: -amtDec.toNumber() });
    } else {
      const unitsToSell = amtDec.div(benchNav).toDecimalPlaces(6, Decimal.ROUND_HALF_EVEN);
      const actualUnitsSold = Decimal.min(benchUnitsDec, unitsToSell);
      const actualProceeds = actualUnitsSold.times(benchNav).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
      benchUnitsDec = benchUnitsDec.minus(actualUnitsSold);
      if (actualProceeds.gt(0)) {
        benchCashflows.push({ date: tx.date, amount: actualProceeds.toNumber() });
      }
    }
  }

  const terminalBenchNav = new FinDecimal(findNavOnOrBeforeStrict(sortedBench, valuationDateIso));
  const benchFinalValDec = benchUnitsDec
    .times(terminalBenchNav)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);

  if (benchFinalValDec.gt(0)) {
    benchCashflows.push({
      date: valuationDateIso,
      amount: benchFinalValDec.toNumber(),
    });
  }

  const benchmarkXirr = calculateXirr(benchCashflows);

  // Build daily aligned curve from first transaction date through valuationDateIso
  const firstTxDate = sortedTxs[0].date;
  const dateCandidates = sortedBench
    .filter((p) => p.time >= firstTxDate && p.time <= valuationDateIso)
    .map((p) => p.time);

  // Ensure every transaction date & valuation date is included so chart aligns cleanly
  const dateSet = new Set<string>(dateCandidates);
  for (const tx of sortedTxs) {
    if (tx.date <= valuationDateIso) dateSet.add(tx.date);
  }
  dateSet.add(valuationDateIso);
  const timeline = Array.from(dateSet).sort((a, b) => a.localeCompare(b));

  // Pre-sort per-scheme NAV curves when supplied
  const sortedSchemeSeries: Record<string, BenchmarkNavPoint[]> = {};
  for (const [code, pts] of Object.entries(schemeNavSeriesByCode)) {
    sortedSchemeSeries[code.toUpperCase()] = [...pts]
      .filter((p) => p && isValidIsoDate(p.time) && Number.isFinite(p.close) && p.close > 0)
      .sort((a, b) => a.time.localeCompare(b.time));
  }

  const schemeUnits = new Map<string, Decimal>();
  const schemeLots = new Map<string, Array<{ units: Decimal; costRemaining: Decimal }>>();
  const schemeLastNav = new Map<string, Decimal>();
  let runningBenchUnits = new FinDecimal(0);
  let runningInvested = new FinDecimal(0);
  let txCursor = 0;

  const curve: ShadowBenchmarkCurvePoint[] = [];

  for (const day of timeline) {
    const dayBenchNav = new FinDecimal(findNavOnOrBeforeStrict(sortedBench, day));

    while (txCursor < sortedTxs.length && sortedTxs[txCursor].date <= day) {
      const tx = sortedTxs[txCursor++];
      const code = tx.schemeCode.toUpperCase();
      const txUnits = new FinDecimal(tx.units).abs();
      const txAmt = new FinDecimal(tx.amountInr).abs();
      const txBenchNav = new FinDecimal(findNavOnOrBeforeStrict(sortedBench, tx.date));

      schemeLastNav.set(code, new FinDecimal(tx.nav));

      if (tx.type === 'sip' || tx.type === 'lump_sum') {
        schemeUnits.set(code, (schemeUnits.get(code) ?? new FinDecimal(0)).plus(txUnits));
        const lots = schemeLots.get(code) ?? [];
        lots.push({ units: txUnits, costRemaining: txAmt });
        schemeLots.set(code, lots);
        runningInvested = runningInvested.plus(txAmt);
        if (txBenchNav.gt(0)) {
          runningBenchUnits = runningBenchUnits.plus(txAmt.div(txBenchNav));
        }
      } else {
        const curU = schemeUnits.get(code) ?? new FinDecimal(0);
        const lots = schemeLots.get(code) ?? [];
        let toRedeem = Decimal.min(curU, txUnits);
        let costRemoved = new FinDecimal(0);
        for (const lot of lots) {
          if (toRedeem.lte(0)) break;
          if (lot.units.lte(0)) continue;
          const used = Decimal.min(lot.units, toRedeem);
          const partCost = used.eq(lot.units)
            ? lot.costRemaining
            : lot.costRemaining.times(used).div(lot.units);
          lot.units = lot.units.minus(used);
          lot.costRemaining = Decimal.max(new FinDecimal(0), lot.costRemaining.minus(partCost));
          costRemoved = costRemoved.plus(partCost);
          toRedeem = toRedeem.minus(used);
        }
        schemeUnits.set(code, Decimal.max(new FinDecimal(0), curU.minus(txUnits)));
        runningInvested = Decimal.max(new FinDecimal(0), runningInvested.minus(costRemoved));
        if (txBenchNav.gt(0)) {
          const sellBenchU = Decimal.min(runningBenchUnits, txAmt.div(txBenchNav));
          runningBenchUnits = runningBenchUnits.minus(sellBenchU);
        }
      }
    }

    let portValDec = new FinDecimal(0);
    if (day === valuationDateIso && portfolioCurrentValueInr > 0) {
      portValDec = new FinDecimal(portfolioCurrentValueInr);
    } else {
      for (const [code, units] of schemeUnits.entries()) {
        if (units.lte(0)) continue;
        const series = sortedSchemeSeries[code];
        const navOnDay =
          series && series.length > 0 && series[0].time <= day
            ? new FinDecimal(findNavOnOrBeforeStrict(series, day))
            : schemeLastNav.get(code) ?? new FinDecimal(0);
        portValDec = portValDec.plus(units.times(navOnDay));
      }
    }

    const benchValDec = runningBenchUnits.times(dayBenchNav);

    curve.push({
      time: day,
      portfolioValue: portValDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
      benchmarkValue: benchValDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
      investedCapital: runningInvested.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
    });
  }

  let alphaPct: number | null = null;
  let alphaBps: number | null = null;
  if (portfolioXirr.xirrPct !== null && benchmarkXirr.xirrPct !== null) {
    const diff = new FinDecimal(portfolioXirr.xirrPct).minus(
      new FinDecimal(benchmarkXirr.xirrPct)
    );
    alphaPct = diff.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber();
    alphaBps = diff.times(100).toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN).toNumber();
  }

  return {
    benchmarkSymbol,
    benchmarkName,
    portfolioXirr,
    benchmarkXirr,
    alphaPct,
    alphaBps,
    portfolioFinalValueInr: new FinDecimal(portfolioCurrentValueInr)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      .toNumber(),
    benchmarkFinalValueInr: benchFinalValDec.toNumber(),
    benchmarkUnitsHeld: benchUnitsDec.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toNumber(),
    curve,
  };
}

export interface TwrrResult {
  cumulativeTwrrPct: number | null;
  annualizedTwrrPct: number | null;
  holdingDays: number;
  subPeriodCount: number;
  method: 'twrr_chain' | 'insufficient';
  note?: string;
}

/**
 * Computes true Time-Weighted Rate of Return (TWRR) by chaining sub-period growth factors
 * between external cashflow dates so SIP/lump-sum timing does not skew manager performance.
 */
export function computeTwrr(params: {
  transactions: PortfolioTransaction[];
  portfolioCurrentValueInr: number;
  valuationDateIso: string;
  schemeNavSeriesByCode?: Record<string, BenchmarkNavPoint[]>;
}): TwrrResult {
  const {
    transactions,
    portfolioCurrentValueInr,
    valuationDateIso,
    schemeNavSeriesByCode = {},
  } = params;

  const sortedTxs = sortTransactionsChronologically(transactions).filter(
    (tx) => isValidIsoDate(tx.date) && Number.isFinite(tx.amountInr) && tx.amountInr >= 0
  );

  if (sortedTxs.length === 0 || !isValidIsoDate(valuationDateIso) || portfolioCurrentValueInr < 0) {
    return {
      cumulativeTwrrPct: null,
      annualizedTwrrPct: null,
      holdingDays: 0,
      subPeriodCount: 0,
      method: 'insufficient',
      note: 'Requires at least one valid transaction and valuation date.',
    };
  }

  const firstDate = sortedTxs[0].date;
  const endDate = valuationDateIso >= firstDate ? valuationDateIso : sortedTxs[sortedTxs.length - 1].date;
  const holdingDays = Math.max(
    0,
    Math.round((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${firstDate}T00:00:00Z`)) / 86_400_000)
  );

  const sortedSchemeSeries: Record<string, BenchmarkNavPoint[]> = {};
  for (const [code, pts] of Object.entries(schemeNavSeriesByCode)) {
    sortedSchemeSeries[code.toUpperCase()] = [...pts]
      .filter((p) => p && isValidIsoDate(p.time) && Number.isFinite(p.close) && p.close > 0)
      .sort((a, b) => a.time.localeCompare(b.time));
  }

  const txByDate = new Map<string, PortfolioTransaction[]>();
  for (const tx of sortedTxs) {
    const arr = txByDate.get(tx.date);
    if (arr) arr.push(tx);
    else txByDate.set(tx.date, [tx]);
  }

  const eventDates = Array.from(new Set([...txByDate.keys(), endDate])).sort((a, b) =>
    a.localeCompare(b)
  );

  const schemeUnits = new Map<string, Decimal>();
  const schemeLastNav = new Map<string, Decimal>();

  const valueHoldingsOnDate = (day: string, dayTxs?: PortfolioTransaction[]): Decimal => {
    const dayTxNav = new Map<string, Decimal>();
    if (dayTxs) {
      for (const tx of dayTxs) {
        if (Number.isFinite(tx.nav) && tx.nav > 0) {
          dayTxNav.set(tx.schemeCode.toUpperCase(), new FinDecimal(tx.nav));
        }
      }
    }
    let total = new FinDecimal(0);
    for (const [code, units] of schemeUnits.entries()) {
      if (units.lte(0)) continue;
      const series = sortedSchemeSeries[code];
      const nav =
        dayTxNav.get(code) ??
        (series && series.length > 0 && series[0].time <= day
          ? new FinDecimal(findNavOnOrBeforeStrict(series, day))
          : schemeLastNav.get(code) ?? new FinDecimal(0));
      total = total.plus(units.times(nav));
    }
    return total;
  };

  let cumulativeFactor = new FinDecimal(1);
  let periodStartVal = new FinDecimal(0);
  let subPeriodCount = 0;

  for (let i = 0; i < eventDates.length; i++) {
    const day = eventDates[i];
    const dayTxs = txByDate.get(day) ?? [];
    const isFinalDay = day === endDate;

    let netExternalFlow = new FinDecimal(0);
    for (const tx of dayTxs) {
      const amt = new FinDecimal(tx.amountInr).abs();
      netExternalFlow =
        tx.type === 'redemption' ? netExternalFlow.minus(amt) : netExternalFlow.plus(amt);
    }

    if (i > 0 && periodStartVal.gt(0)) {
      const preCashflowVal = isFinalDay
        ? Decimal.max(new FinDecimal(0), new FinDecimal(portfolioCurrentValueInr).minus(netExternalFlow))
        : valueHoldingsOnDate(day, dayTxs);
      const periodRatio = preCashflowVal.div(periodStartVal);
      if (periodRatio.gt(0)) {
        cumulativeFactor = cumulativeFactor.times(periodRatio);
        subPeriodCount += 1;
      }
    }

    // Apply external cashflows / unit deltas on `day`
    for (const tx of dayTxs) {
      const code = tx.schemeCode.toUpperCase();
      const txUnits = new FinDecimal(tx.units).abs();
      if (Number.isFinite(tx.nav) && tx.nav > 0) {
        schemeLastNav.set(code, new FinDecimal(tx.nav));
      }
      const curU = schemeUnits.get(code) ?? new FinDecimal(0);
      if (tx.type === 'redemption') {
        schemeUnits.set(code, Decimal.max(new FinDecimal(0), curU.minus(txUnits)));
      } else {
        schemeUnits.set(code, curU.plus(txUnits));
      }
    }

    if (!isFinalDay) {
      const postCashflowUnitsVal = valueHoldingsOnDate(day, dayTxs);
      periodStartVal = postCashflowUnitsVal.gt(0)
        ? postCashflowUnitsVal
        : Decimal.max(new FinDecimal(0), periodStartVal.plus(netExternalFlow));
    }
  }

  if (subPeriodCount === 0) {
    // Same-day buy & value without prior holding period
    return {
      cumulativeTwrrPct: 0,
      annualizedTwrrPct: null,
      holdingDays,
      subPeriodCount: 0,
      method: 'twrr_chain',
      note: 'Same-day entry — holding period starts today.',
    };
  }

  const cumulativeTwrrPct = cumulativeFactor
    .minus(1)
    .times(100)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
    .toNumber();

  let annualizedTwrrPct: number | null = null;
  let note: string | undefined;
  if (holdingDays >= 30 && cumulativeFactor.gt(0)) {
    const rawAnn = (Math.pow(cumulativeFactor.toNumber(), 365 / holdingDays) - 1) * 100;
    if (Number.isFinite(rawAnn)) {
      annualizedTwrrPct = new FinDecimal(rawAnn)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
        .toNumber();
    }
  } else if (holdingDays < 30) {
    note = 'Sub-30d window — annualized TWRR omitted per GIPS standard.';
  }

  return {
    cumulativeTwrrPct,
    annualizedTwrrPct,
    holdingDays,
    subPeriodCount,
    method: 'twrr_chain',
    note,
  };
}
