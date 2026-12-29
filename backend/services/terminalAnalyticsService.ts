import Decimal from 'decimal.js';
import type { CategoryPeerCohort, TerminalSchemeRecord } from '../catalog/database.ts';
import type { NavDatabaseService } from './navDatabaseService.ts';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_EVEN });

export interface NavSeriesPoint {
  date: string; // ISO YYYY-MM-DD
  nav: number;
}

export interface TrailingReturnsSummary {
  d1Pct: number | null;
  w1Pct: number | null;
  m1Pct: number | null;
  m3Pct: number | null;
  m6Pct: number | null;
  ytdPct: number | null;
  y1Pct: number | null;
  y3CagrPct: number | null;
  y5CagrPct: number | null;
  inceptionCagrPct: number | null;
}

export interface ComputedRiskMetrics {
  annualizedVolatilityPct: number | null;
  sharpeRatio: number | null;
  sortinoRatio: number | null;
  maxDrawdownPct: number | null;
  maxDrawdownPeakDate: string | null;
  maxDrawdownTroughDate: string | null;
  calmarRatio: number | null;
  var95MonthlyPct: number | null;
  positiveDaysPct: number | null;
  observationCount: number;
  startDate: string | null;
  endDate: string | null;
  riskFreeRatePct: number;
}

export interface CostAnalysisSummary {
  terDirectPct: number | null;
  terRegularPct: number | null;
  spreadBps: number | null;
  estimated10YrFeeDiffOn10LInr: number | null;
}

export interface PeerCohortBenchmark {
  subCategory: string;
  cohortSize: number;
  medianTerPct: number | null;
  median1yPct: number | null;
  median3yPct: number | null;
  median5yPct: number | null;
  medianSharpe: number | null;
  medianMaxDrawdownPct: number | null;
  terCostPercentile: number | null; // higher = lower TER than peers
  cagr3yPercentile: number | null; // higher = stronger historical 3Y CAGR than peers
  sharpePercentile: number | null;
  peers: Array<{
    schemeCode: string;
    schemeName: string;
    amc: string;
    planType: string;
    nav: number;
    navDate: string;
    aumCr: number | null;
    terPct: number | null;
    cagr1y: number | null;
    cagr3y: number | null;
    cagr5y: number | null;
    sharpe: number | null;
    maxDrawdown: number | null;
  }>;
}

export interface LiveNavHistoryResult {
  source: 'mfapi_live' | 'sqlite_nav_master' | 'catalog_snapshot';
  fullSeries: NavSeriesPoint[];
  chartSeries: NavSeriesPoint[];
}

const DEFAULT_RISK_FREE_RATE_PCT = 6.5;
const TRADING_DAYS_PER_YEAR = 252;
const HISTORY_FETCH_TIMEOUT_MS = 3_500;
const MAX_CHART_POINTS = 520;

interface HistoryCircuitState {
  failures: number;
  openedUntilMs: number;
}

const historyCircuit: HistoryCircuitState = {
  failures: 0,
  openedUntilMs: 0,
};

export function resetAnalyticsHistoryCircuitForTests(): void {
  historyCircuit.failures = 0;
  historyCircuit.openedUntilMs = 0;
}

function roundDecimal(value: Decimal, decimals: number): number {
  return Number(value.toDecimalPlaces(decimals, Decimal.ROUND_HALF_EVEN).toFixed(decimals));
}

export function parseDateToIso(raw: string): string | null {
  const clean = (raw || '').trim();
  if (!clean) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;

  const dmy = clean.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  }
  return null;
}

/**
 * Parses MFAPI or SQLite raw NAV points into strictly sorted, deduplicated chronological points.
 * Rejects non-positive, NaN, or malformed rows.
 */
export function parseMfapiHistorySeries(
  raw: Array<{ date?: string; nav?: string | number }>
): NavSeriesPoint[] {
  const byDate = new Map<string, number>();

  for (const row of raw) {
    if (!row) continue;
    const iso = typeof row.date === 'string' ? parseDateToIso(row.date) : null;
    if (!iso) continue;
    const numeric = typeof row.nav === 'number' ? row.nav : Number(String(row.nav ?? '').trim());
    if (!Number.isFinite(numeric) || numeric <= 0) continue;
    byDate.set(iso, roundDecimal(new Decimal(numeric), 4));
  }

  return Array.from(byDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, nav]) => ({ date, nav }));
}

function daysBetweenIso(startIso: string, endIso: string): number {
  const startMs = Date.parse(`${startIso}T00:00:00Z`);
  const endMs = Date.parse(`${endIso}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return 0;
  return Math.max(0, Math.round((endMs - startMs) / 86_400_000));
}

function shiftIsoDateDays(iso: string, deltaDays: number): string {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  const shifted = new Date(ms + deltaDays * 86_400_000);
  return shifted.toISOString().slice(0, 10);
}

/**
 * Finds the point closest to (and on or before) targetIso, within a tolerance window.
 */
function findAnchorPoint(
  series: NavSeriesPoint[],
  targetIso: string,
  maxDriftDays: number
): NavSeriesPoint | null {
  if (series.length < 2) return null;
  if (series[0].date > targetIso) {
    // Earliest available data is after target date; allow only if within tolerance
    const drift = daysBetweenIso(targetIso, series[0].date);
    return drift <= maxDriftDays ? series[0] : null;
  }

  let lo = 0;
  let hi = series.length - 1;
  let bestIdx = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].date <= targetIso) {
      bestIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const candidate = series[bestIdx];
  if (daysBetweenIso(candidate.date, targetIso) > maxDriftDays) {
    return null;
  }
  return candidate;
}

function computeSimpleReturnPct(startNav: number, endNav: number): number | null {
  if (!Number.isFinite(startNav) || !Number.isFinite(endNav) || startNav <= 0 || endNav <= 0) {
    return null;
  }
  const pct = new Decimal(endNav).minus(startNav).div(startNav).mul(100);
  return roundDecimal(pct, 2);
}

function computeCagrPct(startNav: number, endNav: number, years: number): number | null {
  if (
    !Number.isFinite(startNav) ||
    !Number.isFinite(endNav) ||
    startNav <= 0 ||
    endNav <= 0 ||
    !Number.isFinite(years) ||
    years <= 0
  ) {
    return null;
  }
  const ratio = new Decimal(endNav).div(startNav).toNumber();
  const cagr = (Math.pow(ratio, 1 / years) - 1) * 100;
  if (!Number.isFinite(cagr)) return null;
  return roundDecimal(new Decimal(cagr), 2);
}

export function computeTrailingReturns(
  series: NavSeriesPoint[],
  fallbackCatalog?: {
    cagr1y?: number | null;
    cagr3y?: number | null;
    cagr5y?: number | null;
  }
): TrailingReturnsSummary {
  if (series.length < 2) {
    return {
      d1Pct: null,
      w1Pct: null,
      m1Pct: null,
      m3Pct: null,
      m6Pct: null,
      ytdPct: null,
      y1Pct: fallbackCatalog?.cagr1y ?? null,
      y3CagrPct: fallbackCatalog?.cagr3y ?? null,
      y5CagrPct: fallbackCatalog?.cagr5y ?? null,
      inceptionCagrPct: null,
    };
  }

  const latest = series[series.length - 1];
  const prev = series[series.length - 2];
  const first = series[0];

  const d1Pct = computeSimpleReturnPct(prev.nav, latest.nav);

  const w1Anchor = findAnchorPoint(series, shiftIsoDateDays(latest.date, -7), 5);
  const m1Anchor = findAnchorPoint(series, shiftIsoDateDays(latest.date, -30), 10);
  const m3Anchor = findAnchorPoint(series, shiftIsoDateDays(latest.date, -91), 12);
  const m6Anchor = findAnchorPoint(series, shiftIsoDateDays(latest.date, -182), 15);

  const ytdYear = latest.date.slice(0, 4);
  const ytdAnchor = findAnchorPoint(series, `${ytdYear}-01-01`, 15);

  const y1Anchor = findAnchorPoint(series, shiftIsoDateDays(latest.date, -365), 20);
  const y3Anchor = findAnchorPoint(series, shiftIsoDateDays(latest.date, -1095), 30);
  const y5Anchor = findAnchorPoint(series, shiftIsoDateDays(latest.date, -1826), 35);

  const totalDays = daysBetweenIso(first.date, latest.date);
  const inceptionCagrPct =
    totalDays >= 365
      ? computeCagrPct(first.nav, latest.nav, totalDays / 365.25)
      : totalDays >= 30
      ? computeSimpleReturnPct(first.nav, latest.nav)
      : null;

  const y1Computed = y1Anchor ? computeSimpleReturnPct(y1Anchor.nav, latest.nav) : null;
  const y3Computed = y3Anchor
    ? computeCagrPct(
        y3Anchor.nav,
        latest.nav,
        Math.max(1, daysBetweenIso(y3Anchor.date, latest.date) / 365.25)
      )
    : null;
  const y5Computed = y5Anchor
    ? computeCagrPct(
        y5Anchor.nav,
        latest.nav,
        Math.max(1, daysBetweenIso(y5Anchor.date, latest.date) / 365.25)
      )
    : null;

  return {
    d1Pct,
    w1Pct: w1Anchor ? computeSimpleReturnPct(w1Anchor.nav, latest.nav) : null,
    m1Pct: m1Anchor ? computeSimpleReturnPct(m1Anchor.nav, latest.nav) : null,
    m3Pct: m3Anchor ? computeSimpleReturnPct(m3Anchor.nav, latest.nav) : null,
    m6Pct: m6Anchor ? computeSimpleReturnPct(m6Anchor.nav, latest.nav) : null,
    ytdPct: ytdAnchor ? computeSimpleReturnPct(ytdAnchor.nav, latest.nav) : null,
    y1Pct: y1Computed ?? fallbackCatalog?.cagr1y ?? null,
    y3CagrPct: y3Computed ?? fallbackCatalog?.cagr3y ?? null,
    y5CagrPct: y5Computed ?? fallbackCatalog?.cagr5y ?? null,
    inceptionCagrPct,
  };
}

export function computeRiskMetricsFromNav(
  series: NavSeriesPoint[],
  options?: {
    riskFreeRatePct?: number;
    fallbackSharpe?: number | null;
    fallbackMaxDrawdown?: number | null;
  }
): ComputedRiskMetrics {
  const riskFreeRatePct = options?.riskFreeRatePct ?? DEFAULT_RISK_FREE_RATE_PCT;
  if (series.length < 2) {
    return {
      annualizedVolatilityPct: null,
      sharpeRatio: options?.fallbackSharpe ?? null,
      sortinoRatio: null,
      maxDrawdownPct: options?.fallbackMaxDrawdown ?? null,
      maxDrawdownPeakDate: null,
      maxDrawdownTroughDate: null,
      calmarRatio: null,
      var95MonthlyPct: null,
      positiveDaysPct: null,
      observationCount: series.length,
      startDate: series[0]?.date ?? null,
      endDate: series[series.length - 1]?.date ?? null,
      riskFreeRatePct,
    };
  }

  // Track full-series Max Drawdown across all available points
  let peakNav = series[0].nav;
  let peakDate = series[0].date;
  let maxDd = 0;
  let maxDdPeakDate: string | null = null;
  let maxDdTroughDate: string | null = null;

  for (let i = 1; i < series.length; i += 1) {
    const curr = series[i];
    if (curr.nav > peakNav) {
      peakNav = curr.nav;
      peakDate = curr.date;
    } else if (peakNav > 0 && curr.nav > 0) {
      const dd = ((curr.nav - peakNav) / peakNav) * 100;
      if (dd < maxDd) {
        maxDd = dd;
        maxDdPeakDate = peakDate;
        maxDdTroughDate = curr.date;
      }
    }
  }

  // Use trailing 3 years (up to 760 observations) for risk-adjusted ratios if available
  const windowSeries = series.length > 760 ? series.slice(-760) : series;

  const dailyReturns: number[] = [];
  let positiveDays = 0;

  for (let i = 1; i < windowSeries.length; i += 1) {
    const prev = windowSeries[i - 1];
    const curr = windowSeries[i];
    if (prev.nav > 0 && curr.nav > 0) {
      const r = (curr.nav - prev.nav) / prev.nav;
      dailyReturns.push(r);
      if (r > 0) positiveDays += 1;
    }
  }

  const n = dailyReturns.length;
  const positiveDaysPct =
    n > 0 ? roundDecimal(new Decimal(positiveDays).div(n).mul(100), 1) : null;

  let annualizedVolatilityPct: number | null = null;
  let sharpeRatio: number | null = options?.fallbackSharpe ?? null;
  let sortinoRatio: number | null = null;
  let var95MonthlyPct: number | null = null;

  if (n >= 15) {
    const mean = dailyReturns.reduce((acc, r) => acc + r, 0) / n;
    const variance =
      dailyReturns.reduce((acc, r) => acc + (r - mean) * (r - mean), 0) / Math.max(1, n - 1);
    const dailyVol = Math.sqrt(Math.max(0, variance));
    const annualVol = dailyVol * Math.sqrt(TRADING_DAYS_PER_YEAR);
    annualizedVolatilityPct = roundDecimal(new Decimal(annualVol * 100), 2);

    const spanDays = daysBetweenIso(windowSeries[0].date, windowSeries[windowSeries.length - 1].date);
    const annualizedReturn =
      spanDays >= 180
        ? Math.pow(
            windowSeries[windowSeries.length - 1].nav / windowSeries[0].nav,
            365.25 / spanDays
          ) - 1
        : mean * TRADING_DAYS_PER_YEAR;

    const rf = riskFreeRatePct / 100;

    if (annualVol > 1e-6) {
      sharpeRatio = roundDecimal(new Decimal((annualizedReturn - rf) / annualVol), 2);
    }

    const downsideSqSum = dailyReturns.reduce((acc, r) => acc + (r < 0 ? r * r : 0), 0);
    const downsideDevAnnual = Math.sqrt(downsideSqSum / n) * Math.sqrt(TRADING_DAYS_PER_YEAR);
    if (downsideDevAnnual > 1e-6) {
      sortinoRatio = roundDecimal(new Decimal((annualizedReturn - rf) / downsideDevAnnual), 2);
    }

    // Historical 21-trading-day rolling 95% VaR if >= 60 daily obs; else parametric monthly VaR
    if (windowSeries.length >= 60) {
      const rolling21d: number[] = [];
      for (let i = 21; i < windowSeries.length; i += 1) {
        const base = windowSeries[i - 21].nav;
        const curr = windowSeries[i].nav;
        if (base > 0 && curr > 0) {
          rolling21d.push(((curr - base) / base) * 100);
        }
      }
      if (rolling21d.length > 0) {
        rolling21d.sort((a, b) => a - b);
        const idx5 = Math.max(0, Math.floor(rolling21d.length * 0.05));
        var95MonthlyPct = roundDecimal(new Decimal(rolling21d[idx5]), 2);
      } else {
        const monthlyVolPct = dailyVol * Math.sqrt(21) * 100;
        var95MonthlyPct = roundDecimal(new Decimal(-1.645 * monthlyVolPct), 2);
      }
    } else {
      const monthlyVolPct = dailyVol * Math.sqrt(21) * 100;
      var95MonthlyPct = roundDecimal(new Decimal(-1.645 * monthlyVolPct), 2);
    }
  }

  const maxDrawdownPct =
    maxDd < 0
      ? roundDecimal(new Decimal(maxDd), 2)
      : options?.fallbackMaxDrawdown ?? (n >= 2 ? 0 : null);

  let calmarRatio: number | null = null;
  if (maxDrawdownPct !== null && maxDrawdownPct < -0.1) {
    const spanDays = daysBetweenIso(windowSeries[0].date, windowSeries[windowSeries.length - 1].date);
    if (spanDays >= 180) {
      const cagrPct =
        (Math.pow(
          windowSeries[windowSeries.length - 1].nav / windowSeries[0].nav,
          365.25 / spanDays
        ) -
          1) *
        100;
      calmarRatio = roundDecimal(new Decimal(cagrPct).div(Math.abs(maxDrawdownPct)), 2);
    }
  }

  return {
    annualizedVolatilityPct,
    sharpeRatio,
    sortinoRatio,
    maxDrawdownPct,
    maxDrawdownPeakDate: maxDdPeakDate,
    maxDrawdownTroughDate: maxDdTroughDate,
    calmarRatio,
    var95MonthlyPct,
    positiveDaysPct,
    observationCount: series.length,
    startDate: series[0].date,
    endDate: series[series.length - 1].date,
    riskFreeRatePct,
  };
}

export function computeCostAnalysis(
  terDirectPct: number | null | undefined,
  terRegularPct: number | null | undefined,
  assumedGrossReturnPct = 12.0
): CostAnalysisSummary {
  const direct =
    typeof terDirectPct === 'number' && Number.isFinite(terDirectPct) && terDirectPct >= 0
      ? roundDecimal(new Decimal(terDirectPct), 2)
      : null;
  const regular =
    typeof terRegularPct === 'number' && Number.isFinite(terRegularPct) && terRegularPct >= 0
      ? roundDecimal(new Decimal(terRegularPct), 2)
      : null;

  if (direct === null || regular === null || regular < direct) {
    return {
      terDirectPct: direct,
      terRegularPct: regular,
      spreadBps: null,
      estimated10YrFeeDiffOn10LInr: null,
    };
  }

  const spreadBps = Math.round(new Decimal(regular).minus(direct).mul(100).toNumber());
  const principal = new Decimal(1_000_000); // ₹10,00,000 institutional reference
  const directFactor = new Decimal(1)
    .plus(new Decimal(assumedGrossReturnPct).minus(direct).div(100))
    .pow(10);
  const regularFactor = new Decimal(1)
    .plus(new Decimal(assumedGrossReturnPct).minus(regular).div(100))
    .pow(10);
  const diffInr = roundDecimal(principal.mul(directFactor.minus(regularFactor)), 0);

  return {
    terDirectPct: direct,
    terRegularPct: regular,
    spreadBps,
    estimated10YrFeeDiffOn10LInr: Math.max(0, diffInr),
  };
}

function computeMedian(values: number[]): number | null {
  const clean = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const mid = Math.floor(clean.length / 2);
  const raw = clean.length % 2 === 1 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
  return roundDecimal(new Decimal(raw), 2);
}

/**
 * Percentile rank in [0, 100]. When `lowerIsBetter` is true (e.g. TER),
 * returns percentage of cohort with TER >= target.
 */
function computePercentileRank(
  target: number | null | undefined,
  values: number[],
  lowerIsBetter = false
): number | null {
  if (target === null || target === undefined || !Number.isFinite(target)) return null;
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length < 2) return null;

  const favorableCount = clean.filter((v) => (lowerIsBetter ? v >= target : v <= target)).length;
  return Math.round((favorableCount / clean.length) * 100);
}

export function computePeerCohortBenchmark(
  scheme: TerminalSchemeRecord | null,
  cohort: CategoryPeerCohort,
  computed3yCagr?: number | null,
  computedSharpe?: number | null
): PeerCohortBenchmark {
  const schemeTer = scheme?.ter_direct ?? scheme?.ter_regular ?? null;
  const scheme3y = computed3yCagr ?? scheme?.cagr_3y ?? null;
  const schemeSharpe = computedSharpe ?? scheme?.sharpe ?? null;

  return {
    subCategory: cohort.subCategory,
    cohortSize: cohort.cohortSize,
    medianTerPct: computeMedian(cohort.terValues),
    median1yPct: computeMedian(cohort.cagr1yValues),
    median3yPct: computeMedian(cohort.cagr3yValues),
    median5yPct: computeMedian(cohort.cagr5yValues),
    medianSharpe: computeMedian(cohort.sharpeValues),
    medianMaxDrawdownPct: computeMedian(cohort.drawdownValues),
    terCostPercentile: computePercentileRank(schemeTer, cohort.terValues, true),
    cagr3yPercentile: computePercentileRank(scheme3y, cohort.cagr3yValues, false),
    sharpePercentile: computePercentileRank(schemeSharpe, cohort.sharpeValues, false),
    peers: cohort.peers.map((p) => ({
      schemeCode: p.scheme_code,
      schemeName: p.scheme_name,
      amc: p.amc,
      planType: p.plan_type,
      nav: p.nav,
      navDate: p.nav_date,
      aumCr: p.fund_aum_cr,
      terPct: p.ter_direct ?? p.ter_regular ?? null,
      cagr1y: p.cagr_1y ?? null,
      cagr3y: p.cagr_3y ?? null,
      cagr5y: p.cagr_5y ?? null,
      sharpe: p.sharpe ?? null,
      maxDrawdown: p.max_drawdown ?? null,
    })),
  };
}

export function downsampleSeriesForChart(
  series: NavSeriesPoint[],
  maxPoints = MAX_CHART_POINTS
): NavSeriesPoint[] {
  if (series.length <= maxPoints) return series;
  const stride = Math.ceil(series.length / maxPoints);
  const out: NavSeriesPoint[] = [];
  for (let i = 0; i < series.length; i += stride) {
    out.push(series[i]);
  }
  const last = series[series.length - 1];
  if (out[out.length - 1]?.date !== last.date) {
    out.push(last);
  }
  return out;
}

export async function fetchLiveNavHistory(
  schemeCode: string,
  navDb?: NavDatabaseService | null,
  options?: {
    catalogFallback?: { nav: number; navDate: string } | null;
    fetcher?: typeof fetch;
    timeoutMs?: number;
  }
): Promise<LiveNavHistoryResult> {
  const cleanCode = schemeCode.trim();

  // 1. Check local SQLite nav_master first
  let localSeries: NavSeriesPoint[] = [];
  if (navDb && navDb.isConnected()) {
    const history = navDb.getSchemeHistory(cleanCode, { page: 1, pageSize: 2000 });
    if (history && history.data.length > 0) {
      localSeries = parseMfapiHistorySeries(
        history.data.map((pt) => ({ date: pt.nav_date, nav: pt.nav }))
      );
    }
  }

  // If local nav_master already has substantial history (>= 60 obs), serve it directly with zero latency
  if (localSeries.length >= 60) {
    return {
      source: 'sqlite_nav_master',
      fullSeries: localSeries,
      chartSeries: downsampleSeriesForChart(localSeries),
    };
  }

  // 2. For 5-7 digit AMFI scheme codes, fetch full history from mfapi.in with strict timeout + circuit breaker
  if (/^\d{5,7}$/.test(cleanCode) && Date.now() >= historyCircuit.openedUntilMs) {
    const url = `https://api.mfapi.in/mf/${encodeURIComponent(cleanCode)}`;
    const timeoutMs = options?.timeoutMs ?? HISTORY_FETCH_TIMEOUT_MS;

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let res: Response;
      try {
        res = options?.fetcher
          ? await options.fetcher(url)
          : await fetch(url, {
              signal: controller.signal,
              headers: {
                Accept: 'application/json',
                'User-Agent': 'FinanciaResearchPlatform/1.0',
              },
            });
      } finally {
        clearTimeout(timer);
      }

      if (res.ok) {
        const json = (await res.json()) as {
          data?: Array<{ date?: string; nav?: string }>;
        };
        const parsed = Array.isArray(json?.data) ? parseMfapiHistorySeries(json.data) : [];
        if (parsed.length >= 2) {
          historyCircuit.failures = 0;
          historyCircuit.openedUntilMs = 0;
          return {
            source: 'mfapi_live',
            fullSeries: parsed,
            chartSeries: downsampleSeriesForChart(parsed),
          };
        }
      } else {
        throw new Error(`MFAPI_HTTP_${res.status}`);
      }
    } catch {
      historyCircuit.failures += 1;
      if (historyCircuit.failures >= 3) {
        historyCircuit.openedUntilMs = Date.now() + 60_000;
      }
    }
  }

  if (localSeries.length > 0) {
    return {
      source: 'sqlite_nav_master',
      fullSeries: localSeries,
      chartSeries: downsampleSeriesForChart(localSeries),
    };
  }

  if (
    options?.catalogFallback &&
    Number.isFinite(options.catalogFallback.nav) &&
    options.catalogFallback.nav > 0 &&
    options.catalogFallback.navDate
  ) {
    const pt = {
      date: parseDateToIso(options.catalogFallback.navDate) ?? options.catalogFallback.navDate,
      nav: roundDecimal(new Decimal(options.catalogFallback.nav), 4),
    };
    return {
      source: 'catalog_snapshot',
      fullSeries: [pt],
      chartSeries: [pt],
    };
  }

  return {
    source: 'catalog_snapshot',
    fullSeries: [],
    chartSeries: [],
  };
}
