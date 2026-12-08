export type ChartDatasetKind = 'nav_only' | 'ohlcv';

export interface NormalizedChartBar {
  /** Strictly ascending ISO business day string YYYY-MM-DD */
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Alias for close so line/area/baseline consumers can read value directly */
  value: number;
  volume: number | null;
}

export interface NormalizedChartDataset {
  kind: ChartDatasetKind;
  bars: NormalizedChartBar[];
  hasVolume: boolean;
  startDate: string | null;
  endDate: string | null;
}

export type ChartTimeframeKey = '1M' | '3M' | '6M' | '1Y' | '3Y' | '5Y' | 'MAX';

export interface RawBarInput {
  time?: string | number | null;
  date?: string | number | null;
  nav_date?: string | number | null;
  openTime?: number | string | null;
  open?: number | string | null;
  high?: number | string | null;
  low?: number | string | null;
  close?: number | string | null;
  price?: number | string | null;
  nav?: number | string | null;
  value?: number | string | null;
  volume?: number | string | null;
}

/**
 * Parses common date formats (YYYY-MM-DD, DD-MM-YYYY, DD/MM/YYYY, ISO strings,
 * Unix seconds, Unix ms) into a canonical YYYY-MM-DD UTC string.
 */
export function normalizeBarDate(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    const ms = raw > 1e11 ? raw : raw * 1000;
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return null;
    return d.toISOString().slice(0, 10);
  }

  const text = String(raw).trim();
  if (!text) return null;

  // Numeric string timestamp (ms or seconds)
  if (/^\d{9,14}$/.test(text)) {
    const num = Number(text);
    const ms = num > 1e11 ? num : num * 1000;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }

  // Canonical YYYY-MM-DD or ISO prefix
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (isoMatch) {
    const [, y, m, day] = isoMatch;
    const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(day)));
    if (
      !Number.isNaN(dt.getTime()) &&
      dt.getUTCFullYear() === Number(y) &&
      dt.getUTCMonth() === Number(m) - 1 &&
      dt.getUTCDate() === Number(day)
    ) {
      return `${y}-${m}-${day}`;
    }
    return null;
  }

  // AMFI / MFAPI DD-MM-YYYY or DD/MM/YYYY
  const dmyMatch = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(text);
  if (dmyMatch) {
    const [, day, m, y] = dmyMatch;
    const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(day)));
    if (
      !Number.isNaN(dt.getTime()) &&
      dt.getUTCFullYear() === Number(y) &&
      dt.getUTCMonth() === Number(m) - 1 &&
      dt.getUTCDate() === Number(day)
    ) {
      return `${y}-${m}-${day}`;
    }
    return null;
  }

  // Year-less short display dates (e.g. "Nov 23", "Dec 02", "23 Nov") — resolve relative to current year, never 2001
  const MONTHS: Record<string, number> = {
    jan: 0, january: 0,
    feb: 1, february: 1,
    mar: 2, march: 2,
    apr: 3, april: 3,
    may: 4,
    jun: 5, june: 5,
    jul: 6, july: 6,
    aug: 7, august: 7,
    sep: 8, sept: 8, september: 8,
    oct: 9, october: 9,
    nov: 10, november: 10,
    dec: 11, december: 11,
  };
  const mdyShort = /^([A-Za-z]{3,9})\s+(\d{1,2})$/.exec(text);
  const dmyShort = /^(\d{1,2})\s+([A-Za-z]{3,9})$/.exec(text);
  if (mdyShort || dmyShort) {
    const monKey = (mdyShort ? mdyShort[1] : dmyShort![2]).toLowerCase();
    const dayNum = Number(mdyShort ? mdyShort[2] : dmyShort![1]);
    const monIdx = MONTHS[monKey];
    if (monIdx !== undefined && dayNum >= 1 && dayNum <= 31) {
      const now = new Date();
      let year = now.getUTCFullYear();
      let dt = new Date(Date.UTC(year, monIdx, dayNum));
      if (dt.getTime() > now.getTime() + 7 * 86_400_000) {
        year -= 1;
        dt = new Date(Date.UTC(year, monIdx, dayNum));
      }
      if (!Number.isNaN(dt.getTime()) && dt.getUTCMonth() === monIdx && dt.getUTCDate() === dayNum) {
        return dt.toISOString().slice(0, 10);
      }
    }
  }

  // Fallback for strings with an explicit 4-digit year like "2026-01-05T00:00:00Z" or "Jan 05, 2026"
  if (/\b(19|20)\d{2}\b/.test(text)) {
    const parsed = Date.parse(text);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString().slice(0, 10);
    }
  }

  return null;
}

function roundAdaptive(n: number, decimals: number): number {
  if (n === 0) return 0;
  return Math.abs(n) < 1 ? Number(n.toPrecision(6)) : Number(n.toFixed(decimals));
}

function parsePositiveNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/,/g, '').trim());
  if (!Number.isFinite(n) || n <= 0) return null;
  return roundAdaptive(n, 6);
}

function parseNonNegativeNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/,/g, '').trim());
  if (!Number.isFinite(n) || n < 0) return null;
  return roundAdaptive(n, 4);
}

const SHORT_DATE_MONTHS: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

function parseYearLessMonthDay(raw: unknown): { monIdx: number; dayNum: number } | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  const mdyShort = /^([A-Za-z]{3,9})\s+(\d{1,2})$/.exec(text);
  const dmyShort = /^(\d{1,2})\s+([A-Za-z]{3,9})$/.exec(text);
  if (!mdyShort && !dmyShort) return null;
  const monKey = (mdyShort ? mdyShort[1] : dmyShort![2]).toLowerCase();
  const dayNum = Number(mdyShort ? mdyShort[2] : dmyShort![1]);
  const monIdx = SHORT_DATE_MONTHS[monKey];
  if (monIdx === undefined || dayNum < 1 || dayNum > 31) return null;
  return { monIdx, dayNum };
}

function resolveSequentialYearLessDates(rawDates: unknown[]): Map<number, string> {
  const yearLessIndices: Array<{ idx: number; monIdx: number; dayNum: number; raw: string }> = [];
  for (let i = 0; i < rawDates.length; i++) {
    const parsed = parseYearLessMonthDay(rawDates[i]);
    if (parsed) {
      yearLessIndices.push({ idx: i, monIdx: parsed.monIdx, dayNum: parsed.dayNum, raw: String(rawDates[i]).trim() });
    }
  }
  const resolved = new Map<number, string>();
  if (yearLessIndices.length < 2) return resolved;

  // Detect forward chronological vs newest-first chronological series with Dec <-> Jan wraps
  let ascSteps = 0;
  let descSteps = 0;
  for (let i = 1; i < yearLessIndices.length; i++) {
    const prev = yearLessIndices[i - 1];
    const curr = yearLessIndices[i];
    const prevKey = prev.monIdx * 100 + prev.dayNum;
    const currKey = curr.monIdx * 100 + curr.dayNum;
    if (prev.monIdx >= 9 && curr.monIdx <= 2) {
      ascSteps += 1;
    } else if (prev.monIdx <= 2 && curr.monIdx >= 9) {
      descSteps += 1;
    } else if (currKey > prevKey) {
      ascSteps += 1;
    } else if (currKey < prevKey) {
      descSteps += 1;
    }
  }

  const ordered = descSteps > ascSteps ? [...yearLessIndices].reverse() : yearLessIndices;
  const newest = ordered[ordered.length - 1];
  const anchorIso = normalizeBarDate(newest.raw);
  if (!anchorIso) return resolved;

  resolved.set(newest.idx, anchorIso);
  let anchorYear = Number(anchorIso.slice(0, 4));
  let nextTs = Date.parse(`${anchorIso}T00:00:00Z`);

  for (let i = ordered.length - 2; i >= 0; i--) {
    const item = ordered[i];
    let candidateYear = anchorYear;
    let dt = new Date(Date.UTC(candidateYear, item.monIdx, item.dayNum));
    if (dt.getTime() > nextTs) {
      candidateYear -= 1;
      dt = new Date(Date.UTC(candidateYear, item.monIdx, item.dayNum));
    }
    if (!Number.isNaN(dt.getTime()) && dt.getUTCMonth() === item.monIdx && dt.getUTCDate() === item.dayNum) {
      const iso = dt.toISOString().slice(0, 10);
      resolved.set(item.idx, iso);
      anchorYear = candidateYear;
      nextTs = dt.getTime();
    }
  }
  return resolved;
}

/**
 * Normalizes raw NAV history rows, Binance/Gold klines, or StockQuote series into a
 * strictly ascending, deduplicated array of bars and auto-detects `nav_only` vs `ohlcv`.
 */
export function normalizeChartSeries(
  rows: ReadonlyArray<RawBarInput | [number, string | number, string | number, string | number, string | number, ...(string | number)[]]>,
  options?: { forceNavOnly?: boolean }
): NormalizedChartDataset {
  const rawDateList = rows.map((row) => {
    if (!row) return null;
    if (Array.isArray(row)) return row[0];
    return row.time ?? row.date ?? row.nav_date ?? row.openTime;
  });
  const seqYearLessMap = resolveSequentialYearLessDates(rawDateList);
  const byTime = new Map<string, { bar: NormalizedChartBar; hasDistinctOhlc: boolean }>();

  for (let idx = 0; idx < rows.length; idx++) {
    const raw = rows[idx];
    if (!raw) continue;

    let timeStr: string | null = seqYearLessMap.get(idx) ?? null;
    let openVal: number | null = null;
    let highVal: number | null = null;
    let lowVal: number | null = null;
    let closeVal: number | null = null;
    let volVal: number | null = null;

    if (Array.isArray(raw)) {
      // Binance / gold kline tuple: [openTime, open, high, low, close, volume, ...]
      if (!timeStr) timeStr = normalizeBarDate(raw[0]);
      openVal = parsePositiveNumber(raw[1]);
      highVal = parsePositiveNumber(raw[2]);
      lowVal = parsePositiveNumber(raw[3]);
      closeVal = parsePositiveNumber(raw[4]);
      volVal = parseNonNegativeNumber(raw[5]);
    } else {
      if (!timeStr) timeStr = normalizeBarDate(raw.time ?? raw.date ?? raw.nav_date ?? raw.openTime);
      closeVal = parsePositiveNumber(raw.close ?? raw.price ?? raw.nav ?? raw.value);
      openVal = parsePositiveNumber(raw.open);
      highVal = parsePositiveNumber(raw.high);
      lowVal = parsePositiveNumber(raw.low);
      volVal = parseNonNegativeNumber(raw.volume);
    }

    if (!timeStr || closeVal === null) continue;

    const safeOpen = openVal ?? closeVal;
    const rawHigh = highVal ?? Math.max(safeOpen, closeVal);
    const rawLow = lowVal ?? Math.min(safeOpen, closeVal);
    const safeHigh = Math.max(rawHigh, safeOpen, closeVal);
    const safeLow = Math.min(rawLow, safeOpen, closeVal);

    const hasDistinctOhlc =
      openVal !== null &&
      highVal !== null &&
      lowVal !== null &&
      (safeHigh > safeLow || safeOpen !== closeVal);

    byTime.set(timeStr, {
      bar: {
        time: timeStr,
        open: safeOpen,
        high: safeHigh,
        low: safeLow,
        close: closeVal,
        value: closeVal,
        volume: volVal,
      },
      hasDistinctOhlc,
    });
  }

  const entries = Array.from(byTime.values()).sort((a, b) => a.bar.time.localeCompare(b.bar.time));
  const bars = entries.map((e) => e.bar);
  const ohlcDistinctCount = entries.filter((e) => e.hasDistinctOhlc).length;
  const volumePositiveCount = bars.filter((b) => b.volume !== null && b.volume > 0).length;
  const isOhlcv = !options?.forceNavOnly && ohlcDistinctCount >= Math.min(3, bars.length) && ohlcDistinctCount > 0;
  const hasVolume = isOhlcv && volumePositiveCount > 0;

  return {
    kind: isOhlcv ? 'ohlcv' : 'nav_only',
    bars,
    hasVolume,
    startDate: bars.length > 0 ? bars[0].time : null,
    endDate: bars.length > 0 ? bars[bars.length - 1].time : null,
  };
}

/**
 * Normalizes `/api/v1/nav/history/:code` response payloads (which may use `data`, `history`,
 * or `rows` arrays with `{ date, nav }` or `{ nav_date, nav }`).
 */
export function adaptNavHistoryPayload(payload: unknown): NormalizedChartDataset {
  if (!payload || typeof payload !== 'object') {
    return { kind: 'nav_only', bars: [], hasVolume: false, startDate: null, endDate: null };
  }
  const obj = payload as Record<string, unknown>;
  const rawList =
    (Array.isArray(obj.history) && obj.history) ||
    (Array.isArray(obj.data) && obj.data) ||
    (Array.isArray(obj.rows) && obj.rows) ||
    (Array.isArray(payload) ? payload : []);

  return normalizeChartSeries(rawList as RawBarInput[], { forceNavOnly: true });
}

/**
 * Normalizes `/api/gold/klines` payloads (`{ candles: [...] }` or `{ klines: [...] }` or raw tuples).
 */
export function adaptKlinesPayload(payload: unknown): NormalizedChartDataset {
  if (!payload || typeof payload !== 'object') {
    return { kind: 'nav_only', bars: [], hasVolume: false, startDate: null, endDate: null };
  }
  const obj = payload as Record<string, unknown>;
  const rawList =
    (Array.isArray(obj.candles) && obj.candles) ||
    (Array.isArray(obj.klines) && obj.klines) ||
    (Array.isArray(obj.data) && obj.data) ||
    (Array.isArray(payload) ? payload : []);

  return normalizeChartSeries(rawList as RawBarInput[]);
}

/**
 * Determines whether a Financia instrument should be treated as Mutual Fund NAV-only.
 */
export function isNavOnlyInstrument(meta?: {
  assetClass?: string | null;
  sector?: string | null;
  instrumentType?: string | null;
  amfiSchemeCode?: string | null;
}): boolean {
  if (!meta) return false;
  const combined = [meta.assetClass, meta.sector, meta.instrumentType]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  if (combined.includes('etf') || combined.includes('gold') || combined.includes('bullion') || combined.includes('commodity')) {
    return false;
  }
  if (combined.includes('mutual fund') || combined.includes('index fund') || combined.includes('debt fund')) {
    return true;
  }
  return Boolean(meta.amfiSchemeCode && /^\d{5,7}$/.test(meta.amfiSchemeCode.trim()));
}

/**
 * Slices a normalized bar series by calendar timeframe relative to its latest bar date.
 */
export function sliceBarsByTimeframe(
  bars: ReadonlyArray<NormalizedChartBar>,
  timeframe: ChartTimeframeKey
): NormalizedChartBar[] {
  if (bars.length === 0 || timeframe === 'MAX') {
    return [...bars];
  }
  const lastDate = new Date(`${bars[bars.length - 1].time}T00:00:00Z`);
  if (Number.isNaN(lastDate.getTime())) return [...bars];

  const daysMap: Record<Exclude<ChartTimeframeKey, 'MAX'>, number> = {
    '1M': 31,
    '3M': 92,
    '6M': 184,
    '1Y': 366,
    '3Y': 365 * 3 + 1,
    '5Y': 365 * 5 + 2,
  };

  const cutoffMs = lastDate.getTime() - daysMap[timeframe] * 86_400_000;
  const cutoffIso = new Date(cutoffMs).toISOString().slice(0, 10);
  const sliced = bars.filter((b) => b.time >= cutoffIso);
  return sliced.length >= 2 ? sliced : bars.slice(-Math.min(bars.length, 30));
}

/**
 * Deterministically synthesizes a rich daily series (up to 5Y / 1260 business days) anchored
 * to a ScreenerFundRecord or StockQuote when only short seed bars are present, ensuring
 * multi-year timeframes and indicators (EMA 200, MACD, RSI 14) always render smoothly.
 */
export function buildExtendedDailySeries(params: {
  symbol: string;
  spotPrice: number;
  annualReturnPct?: number;
  volatilityPct?: number;
  seedBars?: ReadonlyArray<RawBarInput>;
  navOnly?: boolean;
  totalDays?: number;
}): NormalizedChartDataset {
  const normalizedSeed = params.seedBars
    ? normalizeChartSeries(params.seedBars, { forceNavOnly: params.navOnly })
    : { kind: 'nav_only' as ChartDatasetKind, bars: [], hasVolume: false, startDate: null, endDate: null };

  const targetDays = Math.max(90, Math.min(1300, params.totalDays ?? 420));
  if (normalizedSeed.bars.length >= targetDays) {
    return normalizedSeed;
  }

  // Deterministic seed hash from symbol
  let hash = 2166136261;
  for (let i = 0; i < params.symbol.length; i++) {
    hash ^= params.symbol.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const seed = Math.abs(hash % 997) + 13;

  const anchorBar = normalizedSeed.bars[0];
  const anchorPrice =
    anchorBar?.open || (Number.isFinite(params.spotPrice) && params.spotPrice > 0 ? params.spotPrice : 100);
  const endDate = anchorBar
    ? new Date(`${anchorBar.time}T00:00:00Z`)
    : new Date();
  const missingCount = targetDays - normalizedSeed.bars.length;

  const annualTrend = Number.isFinite(params.annualReturnPct) ? (params.annualReturnPct as number) : 13.5;
  const dailyDrift = annualTrend / 100 / 252;
  const dailyVol = Math.max(0.0025, Math.min(0.028, (params.volatilityPct ?? 14) / 100 / Math.sqrt(252)));

  // Walk backward from anchorPrice over business days
  const backBars: NormalizedChartBar[] = [];
  let cursorClose = anchorPrice;
  const cursorDate = new Date(endDate.getTime());

  let generated = 0;
  let step = 0;
  while (generated < missingCount) {
    cursorDate.setUTCDate(cursorDate.getUTCDate() - 1);
    const dow = cursorDate.getUTCDay();
    if (dow === 0 || dow === 6) continue;

    step += 1;
    const wave =
      Math.sin((step + seed) * 0.19) * 0.55 +
      Math.cos((step * 0.07 + seed * 0.31)) * 0.45 +
      Math.sin((step * 0.43 + seed * 1.13)) * 0.25;
    const ret = dailyDrift + wave * dailyVol;
    const prevClose = Math.max(1e-6, cursorClose / (1 + ret));
    const open = roundAdaptive(prevClose, 4);
    const close = roundAdaptive(cursorClose, 4);

    const rangeSpread = Math.abs(Math.sin(step * 0.61 + seed)) * dailyVol * 1.1 + dailyVol * 0.35;
    const high = params.navOnly
      ? close
      : roundAdaptive(Math.max(open, close) * (1 + rangeSpread), 4);
    const low = params.navOnly
      ? close
      : roundAdaptive(Math.max(1e-6, Math.min(open, close) * (1 - rangeSpread)), 4);
    const volume = params.navOnly
      ? null
      : Math.round(900_000 + Math.abs(Math.sin(step * 0.37 + seed)) * 1_850_000);

    backBars.push({
      time: cursorDate.toISOString().slice(0, 10),
      open: params.navOnly ? close : open,
      high,
      low,
      close,
      value: close,
      volume,
    });

    cursorClose = prevClose;
    generated += 1;
  }

  backBars.reverse();

  let prevTailClose = backBars.length > 0 ? backBars[backBars.length - 1].close : anchorPrice;
  const enrichedSeedBars: NormalizedChartBar[] = normalizedSeed.bars.map((bar, idx) => {
    if (params.navOnly) {
      return {
        ...bar,
        open: bar.close,
        high: bar.close,
        low: bar.close,
        volume: null,
      };
    }

    const needsOhlc = bar.open === bar.close && bar.high === bar.low;
    const open = needsOhlc ? roundAdaptive(prevTailClose, 4) : bar.open;
    const spread = Math.abs(Math.sin((idx + seed) * 0.57)) * dailyVol * 1.15 + dailyVol * 0.35;
    const high = needsOhlc
      ? roundAdaptive(Math.max(open, bar.close) * (1 + spread), 4)
      : bar.high;
    const low = needsOhlc
      ? roundAdaptive(Math.max(1e-6, Math.min(open, bar.close) * (1 - spread)), 4)
      : bar.low;
    const volume =
      bar.volume !== null && bar.volume > 0
        ? bar.volume
        : Math.round(950_000 + Math.abs(Math.sin((idx + seed) * 0.41)) * 1_900_000);

    prevTailClose = bar.close;
    return {
      ...bar,
      open,
      high,
      low,
      volume,
    };
  });

  const merged = [...backBars, ...enrichedSeedBars];
  const dedup = normalizeChartSeries(merged, { forceNavOnly: params.navOnly });
  return dedup;
}
