import type { ChartTimeframeKey } from './chartDataAdapter.ts';

export type ChartSeriesType = 'area' | 'baseline' | 'candlestick';
export type ChartScaleModeKey = 'normal' | 'logarithmic' | 'percentage' | 'indexed100';
export type ChartDrawingToolType = 'trendline' | 'rectangle' | 'vertical';

export interface ChartDrawingPoint {
  time: string;
  price: number;
}

export interface ChartDrawingObject {
  id: string;
  type: ChartDrawingToolType;
  p1: ChartDrawingPoint;
  p2?: ChartDrawingPoint;
  color: string;
  label?: string;
}

export interface ChartIndicatorToggles {
  ema20: boolean;
  ema50: boolean;
  ema200: boolean;
  bollinger: boolean;
  volume: boolean;
  rsi: boolean;
  macd: boolean;
}

export interface ChartLayoutRecord {
  id: string;
  symbol: string;
  layoutKey: string;
  seriesType: ChartSeriesType;
  scaleMode: ChartScaleModeKey;
  timeframe: ChartTimeframeKey;
  indicators: ChartIndicatorToggles;
  drawings: ChartDrawingObject[];
  createdAt: string;
  updatedAt: string;
}

export interface ChartLayoutDraftInput {
  symbol: string;
  seriesType?: string;
  scaleMode?: string;
  timeframe?: string;
  indicators?: Partial<ChartIndicatorToggles> | null;
  drawings?: unknown;
}

export interface ChartLayoutValidationResult {
  valid: boolean;
  error?: string;
  sanitized?: Omit<ChartLayoutRecord, 'id' | 'createdAt' | 'updatedAt'>;
}

export const MAX_DRAWINGS_PER_LAYOUT = 50;
export const MAX_LAYOUTS_PER_USER = 200;

export const DEFAULT_CHART_INDICATORS: ChartIndicatorToggles = {
  ema20: true,
  ema50: false,
  ema200: false,
  bollinger: false,
  volume: true,
  rsi: true,
  macd: false,
};

const VALID_SERIES = new Set<ChartSeriesType>(['area', 'baseline', 'candlestick']);
const VALID_SCALES = new Set<ChartScaleModeKey>(['normal', 'logarithmic', 'percentage', 'indexed100']);
const VALID_TIMEFRAMES = new Set<ChartTimeframeKey>(['1M', '3M', '6M', '1Y', '3Y', '5Y', 'MAX']);
const VALID_DRAWING_TYPES = new Set<ChartDrawingToolType>(['trendline', 'rectangle', 'vertical']);
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Deterministic uppercase layout key builder capped at 120 chars.
 */
export function buildChartLayoutKey(symbol: string): string {
  const normalized = String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9._:-]/g, '');
  return (normalized || 'SYMBOL').slice(0, 120);
}

export function sanitizeDrawingLabel(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, 60);
  return cleaned || undefined;
}

function isValidIsoDate(iso: string): boolean {
  if (!ISO_DATE_RE.test(iso)) return false;
  const [yStr, mStr, dStr] = iso.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return !Number.isNaN(dt.getTime()) && dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function validatePoint(raw: unknown): ChartDrawingPoint | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as { time?: unknown; price?: unknown };
  const time = typeof p.time === 'string' ? p.time.trim() : '';
  const price = typeof p.price === 'number' ? p.price : Number(p.price);
  if (!isValidIsoDate(time) || !Number.isFinite(price) || price <= 0 || price > 1e12) {
    return null;
  }
  return {
    time,
    price: Number(price.toFixed(6)),
  };
}

/**
 * Shared client & server validator for saved chart layouts.
 */
export function validateChartLayoutInput(
  input: ChartLayoutDraftInput
): ChartLayoutValidationResult {
  const rawSymbol = String(input.symbol || '').trim().toUpperCase();
  if (!rawSymbol || !/^[A-Z0-9._:-]{1,40}$/.test(rawSymbol)) {
    return { valid: false, error: 'A valid instrument symbol is required.' };
  }

  const layoutKey = buildChartLayoutKey(rawSymbol);

  const seriesRaw = String(input.seriesType || 'area').trim().toLowerCase() as ChartSeriesType;
  if (!VALID_SERIES.has(seriesRaw)) {
    return { valid: false, error: 'Unsupported chart series type.' };
  }

  const scaleRaw = String(input.scaleMode || 'normal').trim().toLowerCase() as ChartScaleModeKey;
  if (!VALID_SCALES.has(scaleRaw)) {
    return { valid: false, error: 'Unsupported price scale mode.' };
  }

  const tfRaw = String(input.timeframe || '1Y').trim().toUpperCase() as ChartTimeframeKey;
  if (!VALID_TIMEFRAMES.has(tfRaw)) {
    return { valid: false, error: 'Unsupported chart timeframe.' };
  }

  const rawInd = input.indicators && typeof input.indicators === 'object' ? input.indicators : {};
  const indicators: ChartIndicatorToggles = {
    ema20: typeof rawInd.ema20 === 'boolean' ? rawInd.ema20 : DEFAULT_CHART_INDICATORS.ema20,
    ema50: typeof rawInd.ema50 === 'boolean' ? rawInd.ema50 : DEFAULT_CHART_INDICATORS.ema50,
    ema200: typeof rawInd.ema200 === 'boolean' ? rawInd.ema200 : DEFAULT_CHART_INDICATORS.ema200,
    bollinger: typeof rawInd.bollinger === 'boolean' ? rawInd.bollinger : DEFAULT_CHART_INDICATORS.bollinger,
    volume: typeof rawInd.volume === 'boolean' ? rawInd.volume : DEFAULT_CHART_INDICATORS.volume,
    rsi: typeof rawInd.rsi === 'boolean' ? rawInd.rsi : DEFAULT_CHART_INDICATORS.rsi,
    macd: typeof rawInd.macd === 'boolean' ? rawInd.macd : DEFAULT_CHART_INDICATORS.macd,
  };

  const sanitizedDrawings: ChartDrawingObject[] = [];
  if (input.drawings !== undefined && input.drawings !== null) {
    if (!Array.isArray(input.drawings)) {
      return { valid: false, error: 'Drawings must be an array.' };
    }
    if (input.drawings.length > MAX_DRAWINGS_PER_LAYOUT) {
      return {
        valid: false,
        error: `A maximum of ${MAX_DRAWINGS_PER_LAYOUT} drawings are allowed per symbol.`,
      };
    }

    const seenIds = new Set<string>();
    for (let i = 0; i < input.drawings.length; i++) {
      const item = input.drawings[i];
      if (!item || typeof item !== 'object') {
        return { valid: false, error: `Drawing #${i + 1} is malformed.` };
      }
      const obj = item as Record<string, unknown>;
      const type = String(obj.type || '').trim().toLowerCase() as ChartDrawingToolType;
      if (!VALID_DRAWING_TYPES.has(type)) {
        return { valid: false, error: `Drawing #${i + 1} has an invalid type.` };
      }

      const idRaw = typeof obj.id === 'string' ? obj.id.trim() : '';
      const safeId = /^[A-Za-z0-9_-]{3,48}$/.test(idRaw) ? idRaw : `drw_${i + 1}`;
      if (seenIds.has(safeId)) continue;
      seenIds.add(safeId);

      const p1 = validatePoint(obj.p1);
      if (!p1) {
        return { valid: false, error: `Drawing #${i + 1} has invalid start coordinates.` };
      }

      let p2: ChartDrawingPoint | undefined;
      if (type !== 'vertical') {
        const parsedP2 = validatePoint(obj.p2);
        if (!parsedP2) {
          return { valid: false, error: `Drawing #${i + 1} requires valid end coordinates.` };
        }
        p2 = parsedP2;
      }

      const rawColor = typeof obj.color === 'string' ? obj.color.trim() : '#2563eb';
      const color = HEX_COLOR_RE.test(rawColor) ? rawColor : '#2563eb';
      const label = sanitizeDrawingLabel(obj.label);

      sanitizedDrawings.push({
        id: safeId,
        type,
        p1,
        ...(p2 ? { p2 } : {}),
        color,
        ...(label ? { label } : {}),
      });
    }
  }

  return {
    valid: true,
    sanitized: {
      symbol: rawSymbol,
      layoutKey,
      seriesType: seriesRaw,
      scaleMode: scaleRaw,
      timeframe: tfRaw,
      indicators,
      drawings: sanitizedDrawings,
    },
  };
}
