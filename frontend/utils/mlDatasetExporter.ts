import type { ChartDatasetKind, NormalizedChartDataset } from './chartDataAdapter.ts';
import {
  calculateAtrSeries,
  calculateBollingerSeries,
  calculateEmaSeries,
  calculateMacdSeries,
  calculateRsiSeries,
} from './taIndicatorsEngine.ts';

export interface MlDatasetFundMetadata {
  schemeCode: string;
  schemeName: string;
  amc?: string | null;
  category?: string | null;
  instrumentType: 'Mutual Fund' | 'ETF' | 'Commodity' | string;
  dataMode: ChartDatasetKind;
}

export interface MlFeatureExportOptions {
  includeTrend?: boolean;
  includeMomentum?: boolean;
  includeVolatility?: boolean;
  includeReturns?: boolean;
  dropWarmupNaNs?: boolean;
}

export interface MlFeatureRow {
  scheme_code: string;
  scheme_name: string;
  amc: string;
  category: string;
  date: string;
  nav?: number;
  open?: number | null;
  high?: number | null;
  low?: number | null;
  close?: number;
  volume?: number | null;
  ema_9?: number | null;
  ema_21?: number | null;
  ema_50?: number | null;
  ema_200?: number | null;
  rsi_14?: number | null;
  macd?: number | null;
  macd_signal?: number | null;
  macd_hist?: number | null;
  bb_upper?: number | null;
  bb_mid?: number | null;
  bb_lower?: number | null;
  atr_14?: number | null;
  ret_1d?: number | null;
  ret_5d?: number | null;
  ret_20d?: number | null;
  log_ret_1d?: number | null;
  vol_20d_ann?: number | null;
  drawdown_from_peak_pct?: number | null;
}

export interface MlDatasetExportResult {
  metadata: {
    exportedAt: string;
    schemeCode: string;
    schemeName: string;
    amc: string;
    category: string;
    instrumentType: string;
    dataMode: ChartDatasetKind;
    dropWarmupNaNs: boolean;
    activeFeatures: string[];
    disabledOhlcvFeatures: string[];
    totalSourceBars: number;
    exportedRows: number;
  };
  columns: string[];
  rowCount: number;
  rows: MlFeatureRow[];
}

const FORMULA_TRIGGER_REGEX = /^[=+\-@\t\r]/;

function roundNum(val: number, decimals = 6): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

/**
 * Neutralizes spreadsheet formula injection on string metadata cells per OWASP / RFC-4180
 * while leaving legitimate numeric values (including negative returns like -0.0142) untouched.
 */
export function formatSafeCsvCell(
  value: string | number | null | undefined,
  isStringMetadata = false
): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    return String(value);
  }
  const raw = String(value);
  const formulaUnsafe =
    isStringMetadata &&
    (FORMULA_TRIGGER_REGEX.test(raw) || FORMULA_TRIGGER_REGEX.test(raw.trimStart()));
  const neutralized = formulaUnsafe ? `'${raw}` : raw;
  const needsQuote = formulaUnsafe || /[",\r\n]/.test(neutralized);
  if (!needsQuote) return neutralized;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

/**
 * Builds an aligned ML-ready feature dataset from Wave 1 normalized bars using Wave 2's
 * pure TypeScript `taIndicatorsEngine.ts`. Strictly preserves `nav_only` asset gating
 * (never fabricating fake High/Low/Volume or ATR bars for Indian Mutual Funds).
 */
export function buildMlFeatureDataset(
  dataset: NormalizedChartDataset,
  meta: MlDatasetFundMetadata,
  options: MlFeatureExportOptions = {}
): MlDatasetExportResult {
  const includeTrend = options.includeTrend !== false;
  const includeMomentum = options.includeMomentum !== false;
  const includeVolatility = options.includeVolatility !== false;
  const includeReturns = options.includeReturns !== false;
  const dropWarmupNaNs = Boolean(options.dropWarmupNaNs);

  const effectiveMode: ChartDatasetKind =
    meta.dataMode === 'nav_only' || dataset.kind === 'nav_only' ? 'nav_only' : 'ohlcv';
  const isNavOnly = effectiveMode === 'nav_only';

  const bars = dataset.bars;
  const ema9Map = includeTrend ? new Map(calculateEmaSeries(bars, 9).map((p) => [p.time, p.value])) : new Map<string, number>();
  const ema21Map = includeTrend ? new Map(calculateEmaSeries(bars, 21).map((p) => [p.time, p.value])) : new Map<string, number>();
  const ema50Map = includeTrend ? new Map(calculateEmaSeries(bars, 50).map((p) => [p.time, p.value])) : new Map<string, number>();
  const ema200Map = includeTrend ? new Map(calculateEmaSeries(bars, 200).map((p) => [p.time, p.value])) : new Map<string, number>();

  const rsi14Map = includeMomentum ? new Map(calculateRsiSeries(bars, 14).map((p) => [p.time, p.value])) : new Map<string, number>();
  const macdRes = includeMomentum ? calculateMacdSeries(bars, 12, 26, 9) : { macd: [], signal: [], histogram: [] };
  const macdMap = new Map(macdRes.macd.map((p) => [p.time, p.value]));
  const macdSignalMap = new Map(macdRes.signal.map((p) => [p.time, p.value]));
  const macdHistMap = new Map(macdRes.histogram.map((p) => [p.time, p.value]));

  const bbRes = includeVolatility
    ? calculateBollingerSeries(bars, 20, 2)
    : { upper: [], middle: [], lower: [] };
  const bbUpperMap = new Map(bbRes.upper.map((p) => [p.time, p.value]));
  const bbMidMap = new Map(bbRes.middle.map((p) => [p.time, p.value]));
  const bbLowerMap = new Map(bbRes.lower.map((p) => [p.time, p.value]));

  // Only compute ATR(14) on genuine OHLCV series — never fabricate for Daily-NAV Mutual Funds
  const atr14Map =
    includeVolatility && !isNavOnly
      ? new Map(calculateAtrSeries(bars, 14).map((p) => [p.time, p.value]))
      : new Map<string, number>();

  const columns: string[] = [
    'scheme_code',
    'scheme_name',
    'amc',
    'category',
    'date',
  ];

  const activeFeatures: string[] = [];
  const disabledOhlcvFeatures: string[] = [];

  if (isNavOnly) {
    columns.push('nav', 'volume');
    activeFeatures.push('nav');
    disabledOhlcvFeatures.push('open', 'high', 'low', 'volume');
  } else {
    columns.push('open', 'high', 'low', 'close', 'volume');
    activeFeatures.push('open', 'high', 'low', 'close', 'volume');
  }

  if (includeTrend) {
    const trendCols = ['ema_9', 'ema_21', 'ema_50', 'ema_200'];
    columns.push(...trendCols);
    activeFeatures.push(...trendCols);
  }
  if (includeMomentum) {
    const momCols = ['rsi_14', 'macd', 'macd_signal', 'macd_hist'];
    columns.push(...momCols);
    activeFeatures.push(...momCols);
  }
  if (includeVolatility) {
    columns.push('bb_upper', 'bb_mid', 'bb_lower', 'atr_14');
    activeFeatures.push('bb_upper', 'bb_mid', 'bb_lower');
    if (isNavOnly) {
      disabledOhlcvFeatures.push('atr_14');
    } else {
      activeFeatures.push('atr_14');
    }
  }
  if (includeReturns) {
    const retCols = ['ret_1d', 'ret_5d', 'ret_20d', 'log_ret_1d'];
    columns.push(...retCols);
    activeFeatures.push(...retCols);
  }
  if (includeVolatility) {
    columns.push('vol_20d_ann', 'drawdown_from_peak_pct');
    activeFeatures.push('vol_20d_ann', 'drawdown_from_peak_pct');
  }

  const dailyReturns: Array<number | null> = [];
  let runningPeak = 0;

  const fullRows: MlFeatureRow[] = bars.map((bar, idx) => {
    const close = bar.close;
    if (close > runningPeak) runningPeak = close;

    const prev1 = idx >= 1 ? bars[idx - 1].close : null;
    const prev5 = idx >= 5 ? bars[idx - 5].close : null;
    const prev20 = idx >= 20 ? bars[idx - 20].close : null;

    const ret1d = prev1 && prev1 > 0 ? roundNum((close - prev1) / prev1, 6) : null;
    const ret5d = prev5 && prev5 > 0 ? roundNum((close - prev5) / prev5, 6) : null;
    const ret20d = prev20 && prev20 > 0 ? roundNum((close - prev20) / prev20, 6) : null;
    const logRet1d = prev1 && prev1 > 0 && close > 0 ? roundNum(Math.log(close / prev1), 6) : null;

    dailyReturns.push(ret1d);

    let vol20dAnn: number | null = null;
    if (idx >= 20) {
      const windowRets: number[] = [];
      for (let j = idx - 19; j <= idx; j++) {
        const r = dailyReturns[j];
        if (r !== null) windowRets.push(r);
      }
      if (windowRets.length === 20) {
        const mean = windowRets.reduce((s, v) => s + v, 0) / 20;
        const variance =
          windowRets.reduce((s, v) => s + (v - mean) * (v - mean), 0) / 19;
        vol20dAnn = roundNum(Math.sqrt(variance) * Math.sqrt(252) * 100, 4);
      }
    }

    const drawdownPct =
      runningPeak > 0 ? roundNum(((close - runningPeak) / runningPeak) * 100, 4) : 0;

    const row: MlFeatureRow = {
      scheme_code: meta.schemeCode,
      scheme_name: meta.schemeName,
      amc: (meta.amc || '').trim(),
      category: (meta.category || '').trim(),
      date: bar.time,
    };

    if (isNavOnly) {
      row.nav = close;
      row.volume = null;
    } else {
      row.open = bar.open;
      row.high = bar.high;
      row.low = bar.low;
      row.close = close;
      row.volume = bar.volume;
    }

    if (includeTrend) {
      row.ema_9 = ema9Map.get(bar.time) ?? null;
      row.ema_21 = ema21Map.get(bar.time) ?? null;
      row.ema_50 = ema50Map.get(bar.time) ?? null;
      row.ema_200 = ema200Map.get(bar.time) ?? null;
    }
    if (includeMomentum) {
      row.rsi_14 = rsi14Map.get(bar.time) ?? null;
      row.macd = macdMap.get(bar.time) ?? null;
      row.macd_signal = macdSignalMap.get(bar.time) ?? null;
      row.macd_hist = macdHistMap.get(bar.time) ?? null;
    }
    if (includeVolatility) {
      row.bb_upper = bbUpperMap.get(bar.time) ?? null;
      row.bb_mid = bbMidMap.get(bar.time) ?? null;
      row.bb_lower = bbLowerMap.get(bar.time) ?? null;
      row.atr_14 = isNavOnly ? null : (atr14Map.get(bar.time) ?? null);
    }
    if (includeReturns) {
      row.ret_1d = ret1d;
      row.ret_5d = ret5d;
      row.ret_20d = ret20d;
      row.log_ret_1d = logRet1d;
    }
    if (includeVolatility) {
      row.vol_20d_ann = vol20dAnn;
      row.drawdown_from_peak_pct = drawdownPct;
    }

    return row;
  });

  // Columns required to be non-null when dropWarmupNaNs === true (excluding intentionally null OHLCV cols on nav_only)
  const requiredIndicatorCols = activeFeatures.filter(
    (col) => !['nav', 'open', 'high', 'low', 'close', 'volume', 'drawdown_from_peak_pct'].includes(col)
  );

  const finalRows = dropWarmupNaNs
    ? fullRows.filter((row) =>
        requiredIndicatorCols.every((col) => {
          const val = row[col as keyof MlFeatureRow];
          return val !== null && val !== undefined;
        })
      )
    : fullRows;

  return {
    metadata: {
      exportedAt: new Date().toISOString(),
      schemeCode: meta.schemeCode,
      schemeName: meta.schemeName,
      amc: (meta.amc || '').trim(),
      category: (meta.category || '').trim(),
      instrumentType: meta.instrumentType,
      dataMode: effectiveMode,
      dropWarmupNaNs,
      activeFeatures,
      disabledOhlcvFeatures,
      totalSourceBars: bars.length,
      exportedRows: finalRows.length,
    },
    columns,
    rowCount: finalRows.length,
    rows: finalRows,
  };
}

const STRING_METADATA_COLUMNS: ReadonlySet<string> = new Set([
  'scheme_code',
  'scheme_name',
  'amc',
  'category',
]);

/**
 * Serializes an ML feature dataset to RFC-4180 CSV with strict formula-injection neutralization
 * on metadata string columns while preserving raw numeric columns (including negative floats).
 */
export function formatMlDatasetCsv(exported: MlDatasetExportResult): string {
  const headerLine = exported.columns.map((c) => formatSafeCsvCell(c, false)).join(',');
  const dataLines = exported.rows.map((row) =>
    exported.columns
      .map((col) =>
        formatSafeCsvCell(
          row[col as keyof MlFeatureRow] as string | number | null | undefined,
          STRING_METADATA_COLUMNS.has(col)
        )
      )
      .join(',')
  );
  return [headerLine, ...dataLines].join('\r\n');
}

/**
 * Serializes an ML feature dataset to structured JSON with full metadata and column manifest.
 */
export function formatMlDatasetJson(exported: MlDatasetExportResult): string {
  return JSON.stringify(exported, null, 2);
}

/**
 * Builds a clean, safe filename for client-side download.
 */
export function buildMlExportFilename(schemeCode: string, format: 'csv' | 'json'): string {
  const safeCode = schemeCode.trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'instrument';
  return `financia_${safeCode}_ml_features.${format}`;
}
