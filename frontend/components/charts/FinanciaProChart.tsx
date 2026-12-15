import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AreaSeries,
  BaselineSeries,
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type MouseEventParams,
  type SeriesMarker,
  type SeriesType,
  type Time,
} from 'lightweight-charts';
import {
  sliceBarsByTimeframe,
  type ChartTimeframeKey,
  type NormalizedChartBar,
  type NormalizedChartDataset,
} from '../../utils/chartDataAdapter.ts';
import {
  calculateBollingerSeries,
  calculateEmaSeries,
  calculateMacdSeries,
  calculateRsiSeries,
} from '../../utils/chartIndicators.ts';
import {
  DEFAULT_CHART_INDICATORS,
  MAX_DRAWINGS_PER_LAYOUT,
  validateChartLayoutInput,
  type ChartDrawingObject,
  type ChartDrawingPoint,
  type ChartIndicatorToggles,
  type ChartLayoutRecord,
  type ChartScaleModeKey,
  type ChartSeriesType,
} from '../../utils/chartLayoutEngine.ts';
import { apiFetch, isJsonResponse } from '../../services/financiaApiClient';
import {
  computeBarAndDaySpan,
  DeltaMeasurePlugin,
} from '../../utils/chartPlugins/deltaMeasurePlugin.ts';
import {
  DrawingToolsPlugin,
  snapPriceToBar,
} from '../../utils/chartPlugins/drawingToolsPlugin.ts';
import { loadStoredAuthSession } from '../../utils/authEngine.ts';
import type { PriceAlert } from '../../utils/alertEngine.ts';
import { ChartToolbar, type ActiveChartTool } from './ChartToolbar.tsx';

export interface CompareChartSeriesInput {
  symbol: string;
  name: string;
  color: string;
  bars: NormalizedChartBar[];
}

export interface FinanciaProChartProps {
  mode?: 'single' | 'compare';
  symbol: string;
  instrumentName?: string;
  currencySymbol?: string;
  /** Single-instrument normalized dataset */
  dataset?: NormalizedChartDataset;
  /** Compare mode series (up to 4 instruments rendered in IndexedTo100 mode) */
  compareSeries?: CompareChartSeriesInput[];
  /** Active user price alerts (rendered as dashed horizontal price lines) */
  alerts?: PriceAlert[];
  /** Callback to open existing SetAlertModal pre-filled at hovered/latest price */
  onRequestCreateAlert?: (suggestedPrice: number) => void;
  /** Optional external timeframe control */
  timeframe?: ChartTimeframeKey;
  onTimeframeChange?: (tf: ChartTimeframeKey) => void;
  /** Height of canvas area in px */
  height?: number;
  /** Compact sparkline/trend presentation without drawing rail or persistence chrome */
  compact?: boolean;
  /** Enable GET/PUT /api/chart-layouts persistence */
  enableLayoutPersistence?: boolean;
  /** Default series type override */
  defaultSeriesType?: ChartSeriesType;
  /** Default indicators override */
  defaultIndicators?: Partial<ChartIndicatorToggles>;
  /** Optional Wave 2 backtest trade markers rendered via v5 createSeriesMarkers() */
  backtestMarkers?: Array<{
    time: string;
    position: 'belowBar' | 'aboveBar';
    shape: 'arrowUp' | 'arrowDown';
    color: string;
    text?: string;
  }>;
  /** Optional Wave 4 user average cost NAV dashed horizontal reference line */
  averageCostLine?: {
    price: number;
    label?: string;
  } | null;
  /** Optional Wave 4 SIP / Lump-Sum / Redemption markers rendered via v5 createSeriesMarkers() */
  transactionMarkers?: Array<{
    time: string;
    position: 'belowBar' | 'aboveBar';
    shape: 'arrowUp' | 'arrowDown' | 'circle';
    color: string;
    text?: string;
  }>;
  /** Optional Wave 2 backtest strategy equity curve sub-pane */
  equityCurve?: Array<{ time: string; value: number }>;
  /** Optional Wave 2 buy-and-hold benchmark equity curve overlay on equity pane */
  benchmarkCurve?: Array<{ time: string; value: number }>;
  /** Optional Wave 2 drawdown % sub-pane */
  drawdownCurve?: Array<{ time: string; value: number }>;
  className?: string;
}

interface HudReadout {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  changePct: number;
  volume: number | null;
  ema20?: number;
  ema50?: number;
  ema200?: number;
  bbUpper?: number;
  bbLower?: number;
  rsi?: number;
  macd?: number;
  macdSignal?: number;
}

const COMPARE_PALETTE = ['#2563eb', '#059669', '#d97706', '#9333ea'];

function mapScaleMode(mode: ChartScaleModeKey): PriceScaleMode {
  switch (mode) {
    case 'logarithmic':
      return PriceScaleMode.Logarithmic;
    case 'percentage':
      return PriceScaleMode.Percentage;
    case 'indexed100':
      return PriceScaleMode.IndexedTo100;
    default:
      return PriceScaleMode.Normal;
  }
}

function getAlertLineColor(priority?: PriceAlert['priority']): string {
  if (priority === 'high') return '#e11d48';
  if (priority === 'low') return '#059669';
  return '#d97706';
}

function formatPriceNum(val: number, currencySymbol: string): string {
  if (!Number.isFinite(val)) return '—';
  const formatted =
    Math.abs(val) >= 1000
      ? val.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : val.toFixed(2);
  return `${currencySymbol}${formatted}`;
}

function formatVolumeNum(vol: number | null): string {
  if (vol === null || !Number.isFinite(vol) || vol <= 0) return '—';
  if (vol >= 1e7) return `${(vol / 1e7).toFixed(2)}Cr`;
  if (vol >= 1e5) return `${(vol / 1e5).toFixed(2)}L`;
  if (vol >= 1e3) return `${(vol / 1e3).toFixed(1)}K`;
  return String(Math.round(vol));
}

function buildChartThemeOptions(isDark: boolean) {
  return {
    layout: {
      background: { type: ColorType.Solid, color: isDark ? '#0b1220' : '#ffffff' },
      textColor: isDark ? '#94a3b8' : '#475569',
      fontFamily: "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Inter', sans-serif",
      fontSize: 11,
      panes: {
        enableResize: true,
        separatorColor: isDark ? 'rgba(148, 163, 184, 0.2)' : 'rgba(148, 163, 184, 0.35)',
        separatorHoverColor: isDark ? 'rgba(59, 130, 246, 0.55)' : 'rgba(37, 99, 235, 0.45)',
      },
    },
    grid: {
      vertLines: { color: isDark ? 'rgba(148, 163, 184, 0.08)' : 'rgba(148, 163, 184, 0.16)' },
      horzLines: { color: isDark ? 'rgba(148, 163, 184, 0.08)' : 'rgba(148, 163, 184, 0.16)' },
    },
    crosshair: {
      mode: CrosshairMode.Normal,
      vertLine: {
        color: isDark ? 'rgba(148, 163, 184, 0.45)' : 'rgba(71, 85, 105, 0.38)',
        labelBackgroundColor: isDark ? '#1e293b' : '#0f172a',
      },
      horzLine: {
        color: isDark ? 'rgba(148, 163, 184, 0.45)' : 'rgba(71, 85, 105, 0.38)',
        labelBackgroundColor: isDark ? '#1e293b' : '#0f172a',
      },
    },
    rightPriceScale: {
      borderColor: isDark ? 'rgba(148, 163, 184, 0.18)' : 'rgba(203, 213, 225, 0.9)',
    },
    timeScale: {
      borderColor: isDark ? 'rgba(148, 163, 184, 0.18)' : 'rgba(203, 213, 225, 0.9)',
      timeVisible: false,
      rightOffset: 6,
      fixLeftEdge: false,
      fixRightEdge: false,
    },
  };
}

const EMPTY_COMPARE_SERIES: CompareChartSeriesInput[] = [];
const EMPTY_ALERTS: PriceAlert[] = [];
const EMPTY_VISIBLE_BARS: NormalizedChartBar[] = [];
const EMPTY_VISIBLE_COMPARE: Array<
  CompareChartSeriesInput & { baseClose: number; byTime: Map<string, NormalizedChartBar> }
> = [];

export const FinanciaProChart: React.FC<FinanciaProChartProps> = ({
  mode = 'single',
  symbol,
  instrumentName,
  currencySymbol = '₹',
  dataset,
  compareSeries = EMPTY_COMPARE_SERIES,
  alerts = EMPTY_ALERTS,
  onRequestCreateAlert,
  timeframe: controlledTimeframe,
  onTimeframeChange,
  height = 460,
  compact = false,
  enableLayoutPersistence = false,
  defaultSeriesType,
  defaultIndicators,
  backtestMarkers,
  averageCostLine,
  transactionMarkers,
  equityCurve,
  benchmarkCurve,
  drawdownCurve,
  className = '',
}) => {
  const isCompare = mode === 'compare';
  const isNavOnly = !isCompare && (dataset?.kind === 'nav_only' || !dataset);
  const hasVolume = !isCompare && Boolean(dataset?.hasVolume && !isNavOnly);

  const [internalTf, setInternalTf] = useState<ChartTimeframeKey>('1Y');
  const timeframe = controlledTimeframe ?? internalTf;
  const setTimeframe = useCallback(
    (tf: ChartTimeframeKey) => {
      if (onTimeframeChange) onTimeframeChange(tf);
      else setInternalTf(tf);
    },
    [onTimeframeChange]
  );

  const [seriesType, setSeriesType] = useState<ChartSeriesType>(() => {
    if (defaultSeriesType) return defaultSeriesType;
    return isNavOnly ? 'area' : 'candlestick';
  });
  const [scaleMode, setScaleMode] = useState<ChartScaleModeKey>(
    isCompare ? 'indexed100' : 'normal'
  );
  const [indicators, setIndicators] = useState<ChartIndicatorToggles>(() => ({
    ...DEFAULT_CHART_INDICATORS,
    ...(compact ? { ema20: false, volume: false, rsi: false, macd: false } : {}),
    ...(defaultIndicators || {}),
  }));

  const [showDrawingRail, setShowDrawingRail] = useState(false);
  const [activeTool, setActiveTool] = useState<ActiveChartTool>('select');
  const [magnetEnabled, setMagnetEnabled] = useState(true);
  const [drawings, setDrawings] = useState<ChartDrawingObject[]>([]);
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'auth_required' | 'error'>('idle');
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [isDark, setIsDark] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : false
  );

  const [hud, setHud] = useState<HudReadout | null>(null);
  const [compareHover, setCompareHover] = useState<{
    time: string;
    values: Record<string, { price: number; indexed: number; pct: number }>;
  } | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const primarySeriesRef = useRef<ISeriesApi<SeriesType, Time> | null>(null);
  const markersApiRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const measurePluginRef = useRef<DeltaMeasurePlugin | null>(null);
  const drawingPluginRef = useRef<DrawingToolsPlugin | null>(null);
  const draftAnchorRef = useRef<ChartDrawingPoint | null>(null);
  const measureAnchorRef = useRef<ChartDrawingPoint | null>(null);
  const shiftDraggingRef = useRef<boolean>(false);
  const latestHoveredPriceRef = useRef<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const averageCostLineRef = useRef(averageCostLine);
  averageCostLineRef.current = averageCostLine;
  const symbolAlertsRef = useRef<PriceAlert[]>([]);
  const transactionMarkersRef = useRef(transactionMarkers);
  transactionMarkersRef.current = transactionMarkers;
  const backtestMarkersRef = useRef(backtestMarkers);
  backtestMarkersRef.current = backtestMarkers;

  // Refs synced for event listeners inside chart effect
  const activeToolRef = useRef<ActiveChartTool>(activeTool);
  activeToolRef.current = activeTool;
  const magnetRef = useRef<boolean>(magnetEnabled);
  magnetRef.current = magnetEnabled;
  const drawingsRef = useRef<ChartDrawingObject[]>(drawings);
  drawingsRef.current = drawings;

  // Clear pending save confirmation timer on unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  // Enforce asset-class gating when symbol/dataset switches between MF (nav_only) and ETF (ohlcv)
  useEffect(() => {
    if (isCompare) return;
    if (isNavOnly && seriesType === 'candlestick') {
      setSeriesType('area');
    }
  }, [isCompare, isNavOnly, seriesType]);

  // Reset drawings & anchor when symbol changes (before saved layout hydrates)
  const prevSymbolRef = useRef<string>(symbol);
  useEffect(() => {
    if (prevSymbolRef.current !== symbol) {
      prevSymbolRef.current = symbol;
      setDrawings([]);
      setSelectedDrawingId(null);
      draftAnchorRef.current = null;
      measureAnchorRef.current = null;
      measurePluginRef.current?.clear();
      setSaveStatus('idle');
      setSaveMessage(null);
      if (!isCompare) {
        setSeriesType(isNavOnly ? 'area' : defaultSeriesType ?? 'candlestick');
      }
    }
  }, [symbol, isCompare, isNavOnly, defaultSeriesType]);

  // Observe Light/Dark theme mutations on <html>
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const syncTheme = () => {
      const darkNow = document.documentElement.classList.contains('dark');
      setIsDark(darkNow);
    };
    syncTheme();
    const obs = new MutationObserver(syncTheme);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);

  // Apply live theme options without recreating chart
  useEffect(() => {
    if (chartRef.current) {
      chartRef.current.applyOptions(buildChartThemeOptions(isDark));
    }
    measurePluginRef.current?.setTheme(isDark);
    drawingPluginRef.current?.setTheme(isDark);
  }, [isDark]);

  // Load saved user chart layout from /api/chart-layouts on symbol change
  useEffect(() => {
    if (!enableLayoutPersistence || isCompare || !symbol) return;
    const session = loadStoredAuthSession();
    if (!session?.token) return;

    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch(`/api/chart-layouts?symbol=${encodeURIComponent(symbol)}`, {
          headers: { Authorization: `Bearer ${session.token}` },
        });
        if (!res.ok || !isJsonResponse(res) || cancelled) return;
        const payload = (await res.json()) as { layouts?: ChartLayoutRecord[] };
        const saved = payload.layouts?.[0];
        if (!saved || cancelled) return;

        setSeriesType(isNavOnly && saved.seriesType === 'candlestick' ? 'area' : saved.seriesType);
        setScaleMode(saved.scaleMode);
        setTimeframe(saved.timeframe);
        setIndicators({ ...DEFAULT_CHART_INDICATORS, ...saved.indicators });
        setDrawings(Array.isArray(saved.drawings) ? saved.drawings : []);
      } catch {
        // Non-blocking: fall back to defaults cleanly
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [enableLayoutPersistence, isCompare, symbol, isNavOnly, setTimeframe]);

  // Filtered single-instrument bars for current timeframe
  const visibleBars = useMemo(() => {
    if (isCompare || !dataset) return EMPTY_VISIBLE_BARS;
    return sliceBarsByTimeframe(dataset.bars, timeframe);
  }, [isCompare, dataset, timeframe]);

  const barsByTime = useMemo(() => {
    const map = new Map<string, { bar: NormalizedChartBar; index: number }>();
    visibleBars.forEach((bar, index) => map.set(bar.time, { bar, index }));
    return map;
  }, [visibleBars]);

  // Filtered compare series for current timeframe (capped to 4 curves)
  const visibleCompareSeries = useMemo(() => {
    if (!isCompare || compareSeries.length === 0) return EMPTY_VISIBLE_COMPARE;
    return compareSeries.slice(0, 4).map((item, idx) => {
      const sliced = sliceBarsByTimeframe(item.bars, timeframe);
      const baseClose = sliced[0]?.close || 1;
      const byTime = new Map<string, NormalizedChartBar>();
      sliced.forEach((b) => byTime.set(b.time, b));
      return {
        ...item,
        color: item.color || COMPARE_PALETTE[idx % COMPARE_PALETTE.length],
        bars: sliced,
        baseClose,
        byTime,
      };
    });
  }, [isCompare, compareSeries, timeframe]);

  // Precompute indicator series over full dataset so EMA200/RSI/MACD stay accurate at left edge of 1M/3M slices
  const indicatorData = useMemo(() => {
    if (isCompare || !dataset || dataset.bars.length === 0 || visibleBars.length === 0) {
      return {
        ema20: [],
        ema50: [],
        ema200: [],
        bb: { upper: [], middle: [], lower: [] },
        rsi: [],
        macd: { macd: [], signal: [], histogram: [] },
        maps: {
          ema20: new Map<string, number>(),
          ema50: new Map<string, number>(),
          ema200: new Map<string, number>(),
          bbUpper: new Map<string, number>(),
          bbLower: new Map<string, number>(),
          rsi: new Map<string, number>(),
          macd: new Map<string, number>(),
          macdSignal: new Map<string, number>(),
        },
      };
    }

    const startTime = visibleBars[0].time;
    const filterVisible = <T extends { time: string }>(arr: T[]) =>
      arr.filter((pt) => pt.time >= startTime);

    const ema20 = indicators.ema20 ? filterVisible(calculateEmaSeries(dataset.bars, 20)) : [];
    const ema50 = indicators.ema50 ? filterVisible(calculateEmaSeries(dataset.bars, 50)) : [];
    const ema200 = indicators.ema200 ? filterVisible(calculateEmaSeries(dataset.bars, 200)) : [];
    const bbFull = indicators.bollinger ? calculateBollingerSeries(dataset.bars, 20, 2) : { upper: [], middle: [], lower: [] };
    const bb = {
      upper: filterVisible(bbFull.upper),
      middle: filterVisible(bbFull.middle),
      lower: filterVisible(bbFull.lower),
    };
    const rsi = indicators.rsi ? filterVisible(calculateRsiSeries(dataset.bars, 14)) : [];
    const macdFull = indicators.macd
      ? calculateMacdSeries(dataset.bars, 12, 26, 9)
      : { macd: [], signal: [], histogram: [] };
    const macd = {
      macd: filterVisible(macdFull.macd),
      signal: filterVisible(macdFull.signal),
      histogram: filterVisible(macdFull.histogram),
    };

    return {
      ema20,
      ema50,
      ema200,
      bb,
      rsi,
      macd,
      maps: {
        ema20: new Map(ema20.map((p) => [p.time, p.value])),
        ema50: new Map(ema50.map((p) => [p.time, p.value])),
        ema200: new Map(ema200.map((p) => [p.time, p.value])),
        bbUpper: new Map(bb.upper.map((p) => [p.time, p.value])),
        bbLower: new Map(bb.lower.map((p) => [p.time, p.value])),
        rsi: new Map(rsi.map((p) => [p.time, p.value])),
        macd: new Map(macd.macd.map((p) => [p.time, p.value])),
        macdSignal: new Map(macd.signal.map((p) => [p.time, p.value])),
      },
    };
  }, [isCompare, dataset, visibleBars, indicators]);

  // Build latest HUD readout helper
  const buildHudForBar = useCallback(
    (bar: NormalizedChartBar, idx: number): HudReadout => {
      const prevClose = idx > 0 ? visibleBars[idx - 1].close : bar.open;
      const changePct = prevClose > 0 ? ((bar.close - prevClose) / prevClose) * 100 : 0;
      return {
        time: bar.time,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        changePct,
        volume: bar.volume,
        ema20: indicatorData.maps.ema20.get(bar.time),
        ema50: indicatorData.maps.ema50.get(bar.time),
        ema200: indicatorData.maps.ema200.get(bar.time),
        bbUpper: indicatorData.maps.bbUpper.get(bar.time),
        bbLower: indicatorData.maps.bbLower.get(bar.time),
        rsi: indicatorData.maps.rsi.get(bar.time),
        macd: indicatorData.maps.macd.get(bar.time),
        macdSignal: indicatorData.maps.macdSignal.get(bar.time),
      };
    },
    [visibleBars, indicatorData.maps]
  );

  // Sync drawings state into DrawingToolsPlugin
  useEffect(() => {
    drawingPluginRef.current?.setDrawings(drawings);
  }, [drawings]);

  useEffect(() => {
    drawingPluginRef.current?.setSelectedId(selectedDrawingId);
  }, [selectedDrawingId]);

  // Keyboard Delete / Backspace to remove selected drawing, Escape to cancel tool
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedDrawingId) {
        e.preventDefault();
        setDrawings((prev) => prev.filter((d) => d.id !== selectedDrawingId));
        setSelectedDrawingId(null);
      } else if (e.key === 'Escape') {
        draftAnchorRef.current = null;
        measureAnchorRef.current = null;
        drawingPluginRef.current?.setPreview(null);
        measurePluginRef.current?.clear();
        setSelectedDrawingId(null);
        setActiveTool('select');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedDrawingId]);

  // Active alerts matching current symbol
  const symbolAlerts = useMemo(() => {
    if (isCompare || !symbol) return [];
    const norm = symbol.trim().toUpperCase();
    return alerts.filter(
      (a) => a.ticker.trim().toUpperCase() === norm && a.notificationsEnabled !== false
    );
  }, [alerts, isCompare, symbol]);
  symbolAlertsRef.current = symbolAlerts;

  const syncPriceLinesAndAutoscale = useCallback(
    (
      series: ISeriesApi<SeriesType, Time>,
      bars: NormalizedChartBar[],
      alertsForSym: PriceAlert[],
      avgCost: FinanciaProChartProps['averageCostLine'],
      currSym: string
    ) => {
      for (const existing of priceLinesRef.current) {
        try {
          series.removePriceLine(existing);
        } catch {
          // ignore stale line
        }
      }
      priceLinesRef.current = [];

      for (const alert of alertsForSym) {
        const priorityLabel = (alert.priority ?? 'medium').toUpperCase();
        const line = series.createPriceLine({
          price: alert.targetPrice,
          color: getAlertLineColor(alert.priority),
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: `Alert ${alert.condition === 'above' ? '▲' : '▼'} ${priorityLabel}`,
        });
        priceLinesRef.current.push(line);
      }

      if (
        avgCost &&
        typeof avgCost.price === 'number' &&
        Number.isFinite(avgCost.price) &&
        avgCost.price > 0
      ) {
        const avgPrice = avgCost.price;
        const latestClose = bars[bars.length - 1]?.close ?? avgPrice;
        if (latestClose > 0 && avgPrice >= latestClose * 0.4 && avgPrice <= latestClose * 2.2) {
          series.applyOptions({
            autoscaleInfoProvider: (
              original: () => { priceRange?: { minValue: number; maxValue: number } } | null
            ) => {
              const res = original();
              if (!res || !res.priceRange) return res;
              return {
                ...res,
                priceRange: {
                  minValue: Math.min(res.priceRange.minValue, avgPrice * 0.99),
                  maxValue: Math.max(res.priceRange.maxValue, avgPrice * 1.01),
                },
              };
            },
          });
        }
        const avgLine = series.createPriceLine({
          price: avgPrice,
          color: '#2563eb',
          lineWidth: 2,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: avgCost.label || `Avg Cost ${currSym}${avgPrice.toFixed(2)}`,
        });
        priceLinesRef.current.push(avgLine);
      } else {
        series.applyOptions({ autoscaleInfoProvider: undefined });
      }
    },
    []
  );

  const syncMarkersOverlay = useCallback(
    (
      series: ISeriesApi<SeriesType, Time>,
      bars: NormalizedChartBar[],
      barLookup: Map<string, { bar: NormalizedChartBar; index: number }>,
      btMarkers: FinanciaProChartProps['backtestMarkers'],
      txMarkers: FinanciaProChartProps['transactionMarkers']
    ) => {
      if (markersApiRef.current) {
        try {
          markersApiRef.current.detach();
        } catch {
          // ignore
        }
        markersApiRef.current = null;
      }

      const mergedMarkers: SeriesMarker<Time>[] = [];
      const firstBarTime = bars[0]?.time;
      const lastBarTime = bars[bars.length - 1]?.time;

      const snapDateToVisibleBar = (isoDate: string): string | null => {
        if (barLookup.has(isoDate)) return isoDate;
        if (!firstBarTime || !lastBarTime) return null;
        if (isoDate < firstBarTime || isoDate > lastBarTime) return null;
        let lo = 0;
        let hi = bars.length - 1;
        let bestIdx = hi;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (bars[mid].time >= isoDate) {
            bestIdx = mid;
            hi = mid - 1;
          } else {
            lo = mid + 1;
          }
        }
        return bars[bestIdx]?.time ?? null;
      };

      if (btMarkers && btMarkers.length > 0) {
        for (const m of btMarkers) {
          if (!barLookup.has(m.time)) continue;
          mergedMarkers.push({
            time: m.time as Time,
            position: m.position,
            shape: m.shape,
            color: m.color,
            text: m.text ?? '',
          });
        }
      }

      if (txMarkers && txMarkers.length > 0) {
        for (const m of txMarkers) {
          const snapped = snapDateToVisibleBar(m.time);
          if (!snapped) continue;
          mergedMarkers.push({
            time: snapped as Time,
            position: m.position,
            shape: m.shape,
            color: m.color,
            text: m.text ?? '',
          });
        }
      }

      if (mergedMarkers.length > 0) {
        mergedMarkers.sort((a, b) => String(a.time).localeCompare(String(b.time)));
        markersApiRef.current = createSeriesMarkers(series, mergedMarkers);
      }
    },
    []
  );

  // Effective series type obeying asset-class gating
  const effectiveSeriesType: ChartSeriesType =
    isNavOnly && seriesType === 'candlestick' ? 'area' : seriesType;

  // Compute dynamic height when multi-pane sub-panes are enabled
  const subPaneCount = isCompare || compact
    ? 0
    : (hasVolume && indicators.volume ? 1 : 0) +
      (indicators.rsi ? 1 : 0) +
      (indicators.macd ? 1 : 0);
  const computedHeight = Math.max(height, compact ? height : 390 + subPaneCount * 88);

  // Main Lightweight Charts v5 lifecycle effect
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const initialWidth = Math.max(280, container.clientWidth || 640);
    const chart = createChart(container, {
      ...buildChartThemeOptions(isDark),
      width: initialWidth,
      height: computedHeight,
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
    });
    chartRef.current = chart;

    chart.priceScale('right').applyOptions({
      mode: mapScaleMode(isCompare ? (scaleMode === 'percentage' ? 'percentage' : 'indexed100') : scaleMode),
      scaleMargins: { top: 0.12, bottom: 0.08 },
    });

    priceLinesRef.current = [];
    primarySeriesRef.current = null;
    measurePluginRef.current = null;
    drawingPluginRef.current = null;

    if (isCompare) {
      // --- COMPARE MODE: IndexedTo100 Multi-Instrument Series ---
      const seriesList: Array<{
        symbol: string;
        series: ISeriesApi<SeriesType, Time>;
        baseClose: number;
      }> = [];

      visibleCompareSeries.forEach((item) => {
        if (item.bars.length === 0) return;
        const lineSeries = chart.addSeries(LineSeries, {
          color: item.color,
          lineWidth: 2,
          title: item.symbol,
          priceLineVisible: false,
          lastValueVisible: true,
        });
        lineSeries.setData(item.bars.map((b) => ({ time: b.time as Time, value: b.close })));
        seriesList.push({ symbol: item.symbol, series: lineSeries, baseClose: item.baseClose });
      });

      chart.timeScale().fitContent();

      // Default hover readout to each series' latest available point (using latest end timestamp)
      const latestMap: Record<string, { price: number; indexed: number; pct: number }> = {};
      let latestTime = '';
      visibleCompareSeries.forEach((item) => {
        const last = item.bars[item.bars.length - 1];
        if (!last) return;
        if (!latestTime || last.time > latestTime) {
          latestTime = last.time;
        }
        const pct = item.baseClose > 0 ? ((last.close - item.baseClose) / item.baseClose) * 100 : 0;
        latestMap[item.symbol] = {
          price: last.close,
          indexed: 100 + pct,
          pct,
        };
      });
      setCompareHover(latestTime ? { time: latestTime, values: latestMap } : null);

      const handleCompareCrosshair = (param: MouseEventParams<Time>) => {
        if (!param.time || typeof param.time !== 'string') {
          setCompareHover(latestTime ? { time: latestTime, values: latestMap } : null);
          return;
        }
        const vals: Record<string, { price: number; indexed: number; pct: number }> = {};
        visibleCompareSeries.forEach((item) => {
          const bar = item.byTime.get(param.time as string);
          if (!bar) return;
          const pct = item.baseClose > 0 ? ((bar.close - item.baseClose) / item.baseClose) * 100 : 0;
          vals[item.symbol] = { price: bar.close, indexed: 100 + pct, pct };
        });
        setCompareHover({ time: param.time, values: vals });
      };
      chart.subscribeCrosshairMove(handleCompareCrosshair);

      const resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const w = Math.floor(entry.contentRect.width);
          const h = Math.max(computedHeight, Math.floor(entry.contentRect.height) || computedHeight);
          if (w > 0) {
            chart.applyOptions({ width: w, height: h });
          }
        }
      });
      resizeObserver.observe(container);

      return () => {
        chart.unsubscribeCrosshairMove(handleCompareCrosshair);
        resizeObserver.disconnect();
        chart.remove();
        chartRef.current = null;
      };
    }

    // --- SINGLE-INSTRUMENT PRO MODE ---
    if (visibleBars.length === 0) {
      const resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const w = Math.floor(entry.contentRect.width);
          if (w > 0) chart.applyOptions({ width: w });
        }
      });
      resizeObserver.observe(container);
      return () => {
        resizeObserver.disconnect();
        chart.remove();
        chartRef.current = null;
      };
    }

    const firstClose = visibleBars[0].close;
    const lastClose = visibleBars[visibleBars.length - 1].close;
    const isPositiveTrend = lastClose >= firstClose;

    let mainSeries: ISeriesApi<SeriesType, Time>;
    if (effectiveSeriesType === 'candlestick') {
      const cs = chart.addSeries(CandlestickSeries, {
        upColor: '#059669',
        downColor: '#e11d48',
        borderUpColor: '#059669',
        borderDownColor: '#e11d48',
        wickUpColor: '#059669',
        wickDownColor: '#e11d48',
      });
      cs.setData(
        visibleBars.map((b) => ({
          time: b.time as Time,
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
        }))
      );
      mainSeries = cs;
    } else if (effectiveSeriesType === 'baseline') {
      const bs = chart.addSeries(BaselineSeries, {
        baseValue: { type: 'price', price: firstClose },
        topLineColor: '#059669',
        topFillColor1: 'rgba(5, 150, 105, 0.24)',
        topFillColor2: 'rgba(5, 150, 105, 0.02)',
        bottomLineColor: '#e11d48',
        bottomFillColor1: 'rgba(225, 29, 72, 0.02)',
        bottomFillColor2: 'rgba(225, 29, 72, 0.24)',
        lineWidth: 2,
      });
      bs.setData(visibleBars.map((b) => ({ time: b.time as Time, value: b.close })));
      mainSeries = bs;
    } else {
      const accent = isPositiveTrend ? '#059669' : '#e11d48';
      const as = chart.addSeries(AreaSeries, {
        lineColor: accent,
        topColor: isPositiveTrend ? 'rgba(5, 150, 105, 0.24)' : 'rgba(225, 29, 72, 0.22)',
        bottomColor: isPositiveTrend ? 'rgba(5, 150, 105, 0.01)' : 'rgba(225, 29, 72, 0.01)',
        lineWidth: 2,
      });
      as.setData(visibleBars.map((b) => ({ time: b.time as Time, value: b.close })));
      mainSeries = as;
    }

    primarySeriesRef.current = mainSeries;

    syncMarkersOverlay(
      mainSeries,
      visibleBars,
      barsByTime,
      backtestMarkersRef.current,
      transactionMarkersRef.current
    );

    // Attach Delta Measure & Drawing Tools primitives in full mode
    if (!compact) {
      const measurePlugin = new DeltaMeasurePlugin();
      measurePlugin.setCurrencySymbol(currencySymbol);
      measurePlugin.setTheme(isDark);
      mainSeries.attachPrimitive(measurePlugin);
      measurePluginRef.current = measurePlugin;

      const drawingPlugin = new DrawingToolsPlugin();
      drawingPlugin.setTheme(isDark);
      drawingPlugin.setDrawings(drawingsRef.current);
      drawingPlugin.setSelectedId(selectedDrawingId);
      mainSeries.attachPrimitive(drawingPlugin);
      drawingPluginRef.current = drawingPlugin;
    }

    // Price overlays (Pane 0)
    if (!compact && indicatorData.ema20.length > 0) {
      const s = chart.addSeries(LineSeries, {
        color: '#f59e0b',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      s.setData(indicatorData.ema20.map((p) => ({ time: p.time as Time, value: p.value })));
    }
    if (!compact && indicatorData.ema50.length > 0) {
      const s = chart.addSeries(LineSeries, {
        color: '#8b5cf6',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      s.setData(indicatorData.ema50.map((p) => ({ time: p.time as Time, value: p.value })));
    }
    if (!compact && indicatorData.ema200.length > 0) {
      const s = chart.addSeries(LineSeries, {
        color: '#0ea5e9',
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      s.setData(indicatorData.ema200.map((p) => ({ time: p.time as Time, value: p.value })));
    }
    if (!compact && indicatorData.bb.upper.length > 0) {
      const upperSeries = chart.addSeries(LineSeries, {
        color: 'rgba(100, 116, 139, 0.72)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      const lowerSeries = chart.addSeries(LineSeries, {
        color: 'rgba(100, 116, 139, 0.72)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      upperSeries.setData(indicatorData.bb.upper.map((p) => ({ time: p.time as Time, value: p.value })));
      lowerSeries.setData(indicatorData.bb.lower.map((p) => ({ time: p.time as Time, value: p.value })));
    }

    // Native LWC v5 Multi-Panes: Volume (OHLCV only), RSI(14), MACD(12,26,9)
    let nextPaneIndex = 1;
    const panesToStretch: Array<{ index: number; factor: number }> = [];

    if (!compact && hasVolume && indicators.volume) {
      const volPaneIdx = nextPaneIndex++;
      const volSeries = chart.addSeries(
        HistogramSeries,
        {
          priceFormat: { type: 'volume' },
          priceLineVisible: false,
          lastValueVisible: false,
        },
        volPaneIdx
      );
      volSeries.setData(
        visibleBars.map((b) => ({
          time: b.time as Time,
          value: b.volume ?? 0,
          color:
            b.close >= b.open
              ? 'rgba(5, 150, 105, 0.45)'
              : 'rgba(225, 29, 72, 0.45)',
        }))
      );
      panesToStretch.push({ index: volPaneIdx, factor: 0.22 });
    }

    if (!compact && indicators.rsi && indicatorData.rsi.length > 0) {
      const rsiPaneIdx = nextPaneIndex++;
      const rsiSeries = chart.addSeries(
        LineSeries,
        {
          color: '#7c3aed',
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: true,
          title: 'RSI(14)',
        },
        rsiPaneIdx
      );
      rsiSeries.setData(indicatorData.rsi.map((p) => ({ time: p.time as Time, value: p.value })));
      rsiSeries.createPriceLine({
        price: 70,
        color: 'rgba(225, 29, 72, 0.55)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'OB 70',
      });
      rsiSeries.createPriceLine({
        price: 30,
        color: 'rgba(5, 150, 105, 0.55)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'OS 30',
      });
      panesToStretch.push({ index: rsiPaneIdx, factor: 0.25 });
    }

    if (!compact && indicators.macd && indicatorData.macd.macd.length > 0) {
      const macdPaneIdx = nextPaneIndex++;
      const macdHist = chart.addSeries(
        HistogramSeries,
        {
          priceLineVisible: false,
          lastValueVisible: false,
        },
        macdPaneIdx
      );
      macdHist.setData(
        indicatorData.macd.histogram.map((p) => ({
          time: p.time as Time,
          value: p.value,
          color: p.color,
        }))
      );

      const macdLineSeries = chart.addSeries(
        LineSeries,
        {
          color: '#2563eb',
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: true,
          title: 'MACD',
        },
        macdPaneIdx
      );
      macdLineSeries.setData(
        indicatorData.macd.macd.map((p) => ({ time: p.time as Time, value: p.value }))
      );

      const signalLineSeries = chart.addSeries(
        LineSeries,
        {
          color: '#f59e0b',
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          title: 'Sig',
        },
        macdPaneIdx
      );
      signalLineSeries.setData(
        indicatorData.macd.signal.map((p) => ({ time: p.time as Time, value: p.value }))
      );
      panesToStretch.push({ index: macdPaneIdx, factor: 0.26 });
    }

    // Wave 2 Backtest Equity & Benchmark Sub-Pane
    if (!compact && equityCurve && equityCurve.length > 0) {
      const visibleEquity = equityCurve.filter((p) => barsByTime.has(p.time));
      if (visibleEquity.length > 0) {
        const eqPaneIdx = nextPaneIndex++;
        const eqSeries = chart.addSeries(
          AreaSeries,
          {
            lineColor: '#2563eb',
            topColor: 'rgba(37, 99, 235, 0.20)',
            bottomColor: 'rgba(37, 99, 235, 0.01)',
            lineWidth: 2,
            priceLineVisible: false,
            lastValueVisible: true,
            title: 'Equity',
          },
          eqPaneIdx
        );
        eqSeries.setData(visibleEquity.map((p) => ({ time: p.time as Time, value: p.value })));

        if (benchmarkCurve && benchmarkCurve.length > 0) {
          const visibleBench = benchmarkCurve.filter((p) => barsByTime.has(p.time));
          if (visibleBench.length > 0) {
            const benchSeries = chart.addSeries(
              LineSeries,
              {
                color: '#94a3b8',
                lineWidth: 1,
                lineStyle: LineStyle.Dashed,
                priceLineVisible: false,
                lastValueVisible: false,
                title: 'B&H',
              },
              eqPaneIdx
            );
            benchSeries.setData(
              visibleBench.map((p) => ({ time: p.time as Time, value: p.value }))
            );
          }
        }
        panesToStretch.push({ index: eqPaneIdx, factor: 0.34 });
      }
    }

    // Wave 2 Backtest Drawdown % Sub-Pane
    if (!compact && drawdownCurve && drawdownCurve.length > 0) {
      const visibleDd = drawdownCurve.filter((p) => barsByTime.has(p.time));
      if (visibleDd.length > 0) {
        const ddPaneIdx = nextPaneIndex++;
        const ddSeries = chart.addSeries(
          AreaSeries,
          {
            lineColor: '#e11d48',
            topColor: 'rgba(225, 29, 72, 0.02)',
            bottomColor: 'rgba(225, 29, 72, 0.24)',
            lineWidth: 1,
            priceLineVisible: false,
            lastValueVisible: true,
            title: 'DD %',
          },
          ddPaneIdx
        );
        ddSeries.setData(visibleDd.map((p) => ({ time: p.time as Time, value: p.value })));
        panesToStretch.push({ index: ddPaneIdx, factor: 0.22 });
      }
    }

    // Configure pane heights / stretch factors via LWC v5 panes() API
    const allPanes = chart.panes();
    if (allPanes.length > 1) {
      allPanes[0]?.setStretchFactor(1.0);
      for (const p of panesToStretch) {
        allPanes[p.index]?.setStretchFactor(p.factor);
      }
    }

    syncPriceLinesAndAutoscale(
      mainSeries,
      visibleBars,
      symbolAlertsRef.current,
      averageCostLineRef.current,
      currencySymbol
    );

    chart.timeScale().fitContent();

    // Initialize HUD to latest bar
    const lastIdx = visibleBars.length - 1;
    setHud(buildHudForBar(visibleBars[lastIdx], lastIdx));
    latestHoveredPriceRef.current = visibleBars[lastIdx].close;

    // Resolve bar + snapped price from mouse event
    const resolvePointFromEvent = (param: MouseEventParams<Time>): ChartDrawingPoint | null => {
      if (!param.time || typeof param.time !== 'string' || !param.point) return null;
      const rawPrice = mainSeries.coordinateToPrice(param.point.y);
      if (rawPrice === null || !Number.isFinite(rawPrice) || rawPrice <= 0) return null;
      const barEntry = barsByTime.get(param.time);
      const snappedPrice = snapPriceToBar(rawPrice, barEntry?.bar, magnetRef.current);
      return { time: param.time, price: snappedPrice };
    };

    const handleCrosshairMove = (param: MouseEventParams<Time>) => {
      if (!param.time || typeof param.time !== 'string') {
        const latest = visibleBars[visibleBars.length - 1];
        if (latest) {
          setHud(buildHudForBar(latest, visibleBars.length - 1));
          latestHoveredPriceRef.current = latest.close;
        }
        return;
      }

      const entry = barsByTime.get(param.time);
      if (entry) {
        setHud(buildHudForBar(entry.bar, entry.index));
        latestHoveredPriceRef.current = entry.bar.close;
      }

      if (compact) return;

      const pt = resolvePointFromEvent(param);
      if (!pt) return;

      // Live preview for Delta Measure
      if (measureAnchorRef.current && (activeToolRef.current === 'measure' || shiftDraggingRef.current)) {
        const span = computeBarAndDaySpan(visibleBars, measureAnchorRef.current.time, pt.time);
        measurePluginRef.current?.setMeasurement({
          start: measureAnchorRef.current,
          end: pt,
          ...span,
        });
      }

      // Live preview for 2-point drawings (trendline / rectangle)
      if (
        draftAnchorRef.current &&
        (activeToolRef.current === 'trendline' || activeToolRef.current === 'rectangle')
      ) {
        drawingPluginRef.current?.setPreview({
          id: 'preview',
          type: activeToolRef.current,
          p1: draftAnchorRef.current,
          p2: pt,
          color: activeToolRef.current === 'rectangle' ? '#10b981' : '#2563eb',
        });
      }
    };

    const handleClick = (param: MouseEventParams<Time>) => {
      if (compact || !param.point) return;
      const tool = activeToolRef.current;
      const shiftPressed = Boolean(param.sourceEvent?.shiftKey);
      const pt = resolvePointFromEvent(param);

      // Shift+Click or Measure Tool mode
      if (tool === 'measure' || shiftPressed) {
        if (!pt) return;
        if (!measureAnchorRef.current) {
          measureAnchorRef.current = pt;
          measurePluginRef.current?.setMeasurement({
            start: pt,
            end: pt,
            barCount: 0,
            calendarDays: 0,
          });
        } else {
          const span = computeBarAndDaySpan(visibleBars, measureAnchorRef.current.time, pt.time);
          measurePluginRef.current?.setMeasurement({
            start: measureAnchorRef.current,
            end: pt,
            ...span,
          });
          measureAnchorRef.current = null;
        }
        return;
      }

      // Select / hit-test existing drawings
      if (tool === 'select') {
        const hitId = drawingPluginRef.current?.findDrawingAtPoint(param.point.x, param.point.y) ?? null;
        setSelectedDrawingId(hitId);
        return;
      }

      if (!pt) return;

      // Vertical Event Line (single click)
      if (tool === 'vertical') {
        if (drawingsRef.current.length >= MAX_DRAWINGS_PER_LAYOUT) return;
        const nextDrawing: ChartDrawingObject = {
          id: `drw_${Date.now().toString(36)}`,
          type: 'vertical',
          p1: pt,
          color: '#f59e0b',
          label: pt.time,
        };
        setDrawings((prev) => [...prev.slice(-(MAX_DRAWINGS_PER_LAYOUT - 1)), nextDrawing]);
        setSelectedDrawingId(nextDrawing.id);
        setActiveTool('select');
        return;
      }

      // 2-Point Drawings (Trendline / Rectangle)
      if (tool === 'trendline' || tool === 'rectangle') {
        if (!draftAnchorRef.current) {
          draftAnchorRef.current = pt;
          drawingPluginRef.current?.setPreview({
            id: 'preview',
            type: tool,
            p1: pt,
            p2: pt,
            color: tool === 'rectangle' ? '#10b981' : '#2563eb',
          });
        } else {
          if (drawingsRef.current.length < MAX_DRAWINGS_PER_LAYOUT) {
            const nextDrawing: ChartDrawingObject = {
              id: `drw_${Date.now().toString(36)}`,
              type: tool,
              p1: draftAnchorRef.current,
              p2: pt,
              color: tool === 'rectangle' ? '#10b981' : '#2563eb',
            };
            setDrawings((prev) => [...prev.slice(-(MAX_DRAWINGS_PER_LAYOUT - 1)), nextDrawing]);
            setSelectedDrawingId(nextDrawing.id);
          }
          draftAnchorRef.current = null;
          drawingPluginRef.current?.setPreview(null);
          setActiveTool('select');
        }
      }
    };

    // Support Shift+Drag delta measurement directly on container pointer events
    const handlePointerDown = (e: PointerEvent) => {
      if (compact || !e.shiftKey) return;
      const rect = container.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const timeVal = chart.timeScale().coordinateToTime(x);
      const priceVal = mainSeries.coordinateToPrice(y);
      if (typeof timeVal === 'string' && priceVal !== null && priceVal > 0) {
        shiftDraggingRef.current = true;
        const barEntry = barsByTime.get(timeVal);
        const pt: ChartDrawingPoint = {
          time: timeVal,
          price: snapPriceToBar(priceVal, barEntry?.bar, magnetRef.current),
        };
        measureAnchorRef.current = pt;
        measurePluginRef.current?.setMeasurement({
          start: pt,
          end: pt,
          barCount: 0,
          calendarDays: 0,
        });
      }
    };

    const handlePointerUp = () => {
      if (shiftDraggingRef.current) {
        shiftDraggingRef.current = false;
        measureAnchorRef.current = null;
      }
    };

    chart.subscribeCrosshairMove(handleCrosshairMove);
    chart.subscribeClick(handleClick);
    container.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('pointerup', handlePointerUp);

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.floor(entry.contentRect.width);
        const h = Math.max(computedHeight, Math.floor(entry.contentRect.height) || computedHeight);
        if (w > 0) {
          chart.applyOptions({ width: w, height: h });
        }
      }
    });
    resizeObserver.observe(container);

    return () => {
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
      chart.unsubscribeClick(handleClick);
      container.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('pointerup', handlePointerUp);
      resizeObserver.disconnect();
      if (measurePluginRef.current) {
        try {
          mainSeries.detachPrimitive(measurePluginRef.current);
        } catch {
          // ignore already removed
        }
      }
      if (drawingPluginRef.current) {
        try {
          mainSeries.detachPrimitive(drawingPluginRef.current);
        } catch {
          // ignore already removed
        }
      }
      if (markersApiRef.current) {
        try {
          markersApiRef.current.detach();
        } catch {
          // ignore already detached
        }
        markersApiRef.current = null;
      }
      chart.remove();
      chartRef.current = null;
      primarySeriesRef.current = null;
      priceLinesRef.current = [];
      measurePluginRef.current = null;
      drawingPluginRef.current = null;
    };
  }, [
    isCompare,
    visibleBars,
    visibleCompareSeries,
    effectiveSeriesType,
    scaleMode,
    hasVolume,
    indicators,
    indicatorData,
    compact,
    computedHeight,
    currencySymbol,
    barsByTime,
    buildHudForBar,
    equityCurve,
    benchmarkCurve,
    drawdownCurve,
    syncMarkersOverlay,
    syncPriceLinesAndAutoscale,
  ]);

  // Incrementally update alert & cost price lines without tearing down chart canvas
  useEffect(() => {
    if (isCompare || !primarySeriesRef.current || visibleBars.length === 0) return;
    syncPriceLinesAndAutoscale(
      primarySeriesRef.current,
      visibleBars,
      symbolAlerts,
      averageCostLine,
      currencySymbol
    );
  }, [
    isCompare,
    symbolAlerts,
    averageCostLine,
    currencySymbol,
    visibleBars,
    syncPriceLinesAndAutoscale,
  ]);

  // Incrementally update trade & SIP transaction markers without tearing down chart canvas
  useEffect(() => {
    if (isCompare || !primarySeriesRef.current || visibleBars.length === 0) return;
    syncMarkersOverlay(
      primarySeriesRef.current,
      visibleBars,
      barsByTime,
      backtestMarkers,
      transactionMarkers
    );
  }, [
    isCompare,
    backtestMarkers,
    transactionMarkers,
    visibleBars,
    barsByTime,
    syncMarkersOverlay,
  ]);

  const handleToggleIndicator = useCallback((key: keyof ChartIndicatorToggles) => {
    setIndicators((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleResetView = useCallback(() => {
    measurePluginRef.current?.clear();
    measureAnchorRef.current = null;
    draftAnchorRef.current = null;
    drawingPluginRef.current?.setPreview(null);
    chartRef.current?.timeScale().fitContent();
  }, []);

  const handleSaveLayout = useCallback(async () => {
    const session = loadStoredAuthSession();
    if (!session?.token) {
      setSaveStatus('auth_required');
      setSaveMessage('Sign in to save chart layouts across sessions.');
      return;
    }

    const validation = validateChartLayoutInput({
      symbol,
      seriesType: effectiveSeriesType,
      scaleMode,
      timeframe,
      indicators,
      drawings,
    });
    if (!validation.valid) {
      setSaveStatus('error');
      setSaveMessage(validation.error || 'Layout validation failed.');
      return;
    }

    setSaveStatus('saving');
    setSaveMessage(null);
    try {
      const res = await apiFetch('/api/chart-layouts', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify(validation.sanitized),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        setSaveStatus(res.status === 401 ? 'auth_required' : 'error');
        setSaveMessage(errBody.error || 'Could not save layout.');
        return;
      }
      setSaveStatus('saved');
      setSaveMessage(`Layout saved for ${symbol.toUpperCase()}`);
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        setSaveStatus((cur) => (cur === 'saved' ? 'idle' : cur));
      }, 2600);
    } catch {
      setSaveStatus('error');
      setSaveMessage('Network error while saving chart layout.');
    }
  }, [symbol, effectiveSeriesType, scaleMode, timeframe, indicators, drawings]);

  const handleCreateAlert = useCallback(() => {
    if (!onRequestCreateAlert) return;
    const price =
      latestHoveredPriceRef.current ??
      visibleBars[visibleBars.length - 1]?.close ??
      100;
    onRequestCreateAlert(Number(price.toFixed(2)));
  }, [onRequestCreateAlert, visibleBars]);

  const handleSelectTool = useCallback((tool: ActiveChartTool) => {
    draftAnchorRef.current = null;
    measureAnchorRef.current = null;
    drawingPluginRef.current?.setPreview(null);
    if (tool !== 'measure') {
      measurePluginRef.current?.clear();
    }
    setActiveTool(tool);
  }, []);

  return (
    <div
      data-testid={isCompare ? 'financia-compare-pro-chart' : 'financia-pro-chart'}
      className={`rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] overflow-hidden ${className}`}
    >
      {!compact && (
        <ChartToolbar
          timeframe={timeframe}
          onTimeframeChange={setTimeframe}
          seriesType={effectiveSeriesType}
          onSeriesTypeChange={setSeriesType}
          scaleMode={scaleMode}
          onScaleModeChange={setScaleMode}
          indicators={indicators}
          onToggleIndicator={handleToggleIndicator}
          isNavOnly={isNavOnly}
          hasVolume={hasVolume}
          showDrawingRail={showDrawingRail}
          onToggleDrawingRail={() => setShowDrawingRail((prev) => !prev)}
          activeTool={activeTool}
          onSelectTool={handleSelectTool}
          magnetEnabled={magnetEnabled}
          onToggleMagnet={() => setMagnetEnabled((prev) => !prev)}
          drawingsCount={drawings.length}
          selectedDrawingId={selectedDrawingId}
          onDeleteSelectedDrawing={() => {
            if (!selectedDrawingId) return;
            setDrawings((prev) => prev.filter((d) => d.id !== selectedDrawingId));
            setSelectedDrawingId(null);
          }}
          onClearDrawings={() => {
            setDrawings([]);
            setSelectedDrawingId(null);
          }}
          onResetView={handleResetView}
          onSaveLayout={enableLayoutPersistence ? handleSaveLayout : undefined}
          saveStatus={saveStatus}
          saveMessage={saveMessage}
          onRequestCreateAlert={onRequestCreateAlert ? handleCreateAlert : undefined}
          activeAlertsCount={symbolAlerts.length}
          compareMode={isCompare}
        />
      )}

      {/* Main Canvas Container with Floating Top-Left HUD Legend */}
      <div className="relative w-full">
        {/* Single-Instrument Floating OHLCV + Indicator HUD Legend */}
        {!isCompare && hud && (
          <div
            data-testid="financia-chart-hud"
            className="pointer-events-none absolute top-2.5 left-3 z-20 flex flex-col gap-0.5 max-w-[calc(100%-84px)] bg-white/85 dark:bg-[#0b1220]/85 backdrop-blur-sm px-2.5 py-1.5 rounded-lg border border-slate-200/70 dark:border-slate-800/80"
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] tabular-nums">
              <span className="font-bold text-slate-900 dark:text-slate-100">
                {symbol}
              </span>
              {instrumentName && !compact && (
                <span className="text-slate-500 dark:text-slate-400 truncate max-w-[200px] hidden sm:inline">
                  {instrumentName}
                </span>
              )}
              <span className="text-slate-400 font-medium">{hud.time}</span>
              {isNavOnly ? (
                <span className="text-slate-700 dark:text-slate-200 font-semibold">
                  NAV <span className="text-slate-900 dark:text-white">{formatPriceNum(hud.close, currencySymbol)}</span>
                </span>
              ) : (
                <>
                  <span className="text-slate-500 dark:text-slate-400">
                    O <strong className="text-slate-900 dark:text-slate-100">{formatPriceNum(hud.open, currencySymbol)}</strong>
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">
                    H <strong className="text-slate-900 dark:text-slate-100">{formatPriceNum(hud.high, currencySymbol)}</strong>
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">
                    L <strong className="text-slate-900 dark:text-slate-100">{formatPriceNum(hud.low, currencySymbol)}</strong>
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">
                    C <strong className="text-slate-900 dark:text-slate-100">{formatPriceNum(hud.close, currencySymbol)}</strong>
                  </span>
                  {hud.volume !== null && (
                    <span className="text-slate-500 dark:text-slate-400">
                      Vol <strong className="text-slate-900 dark:text-slate-100">{formatVolumeNum(hud.volume)}</strong>
                    </span>
                  )}
                </>
              )}
              <span
                className={`font-semibold ${
                  hud.changePct >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {hud.changePct >= 0 ? '+' : ''}
                {hud.changePct.toFixed(2)}%
              </span>
            </div>

            {!compact &&
              (hud.ema20 !== undefined ||
                hud.ema50 !== undefined ||
                hud.ema200 !== undefined ||
                hud.bbUpper !== undefined ||
                hud.rsi !== undefined ||
                hud.macd !== undefined) && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] tabular-nums font-medium">
                  {hud.ema20 !== undefined && (
                    <span className="text-amber-600 dark:text-amber-400">
                      EMA20 {formatPriceNum(hud.ema20, currencySymbol)}
                    </span>
                  )}
                  {hud.ema50 !== undefined && (
                    <span className="text-violet-600 dark:text-violet-400">
                      EMA50 {formatPriceNum(hud.ema50, currencySymbol)}
                    </span>
                  )}
                  {hud.ema200 !== undefined && (
                    <span className="text-sky-600 dark:text-sky-400">
                      EMA200 {formatPriceNum(hud.ema200, currencySymbol)}
                    </span>
                  )}
                  {hud.bbUpper !== undefined && hud.bbLower !== undefined && (
                    <span className="text-slate-500 dark:text-slate-400">
                      BB {formatPriceNum(hud.bbLower, currencySymbol)}–{formatPriceNum(hud.bbUpper, currencySymbol)}
                    </span>
                  )}
                  {hud.rsi !== undefined && (
                    <span className="text-purple-600 dark:text-purple-400">
                      RSI(14) {hud.rsi.toFixed(1)}
                    </span>
                  )}
                  {hud.macd !== undefined && (
                    <span className="text-blue-600 dark:text-blue-400">
                      MACD {hud.macd.toFixed(2)}
                      {hud.macdSignal !== undefined ? ` / Sig ${hud.macdSignal.toFixed(2)}` : ''}
                    </span>
                  )}
                </div>
              )}
          </div>
        )}

        {/* Compare Mode Color-Coded Legend */}
        {isCompare && visibleCompareSeries.length > 0 && (
          <div
            data-testid="financia-compare-legend"
            className="pointer-events-none absolute top-2.5 left-3 z-20 flex flex-wrap items-center gap-x-3 gap-y-1 max-w-[calc(100%-84px)] bg-white/88 dark:bg-[#0b1220]/88 backdrop-blur-sm px-2.5 py-1.5 rounded-lg border border-slate-200/70 dark:border-slate-800/80 text-[11px] tabular-nums"
          >
            <span className="font-semibold text-slate-400">
              {compareHover?.time || 'Indexed = 100'}
            </span>
            {visibleCompareSeries.map((item) => {
              const pt = compareHover?.values[item.symbol];
              return (
                <span key={item.symbol} className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: item.color }}
                  />
                  <span>{item.symbol}</span>
                  {pt && (
                    <span
                      className={
                        pt.pct >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }
                    >
                      {pt.indexed.toFixed(1)} ({pt.pct >= 0 ? '+' : ''}
                      {pt.pct.toFixed(1)}%)
                    </span>
                  )}
                </span>
              );
            })}
          </div>
        )}

        {/* Canvas Mount Point */}
        <div
          ref={containerRef}
          style={{ height: `${computedHeight}px` }}
          className={`w-full relative ${
            activeTool !== 'select' ? 'cursor-crosshair' : 'cursor-default'
          }`}
        />
      </div>

      {/* Institutional Status Footer + Apache-2.0 Attribution */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-t border-slate-200/80 dark:border-slate-800/80 bg-slate-50/70 dark:bg-slate-900/50 text-[10px] text-slate-500 dark:text-slate-400">
        <div className="flex flex-wrap items-center gap-3">
          {!isCompare && (
            <span className="tabular-nums font-medium">
              {isNavOnly ? 'Daily AMFI NAV Series (OHLCV gated)' : 'Exchange OHLCV Canvas Engine'}
            </span>
          )}
          {!compact && !isCompare && (
            <span className="hidden sm:inline">
              Shift+Drag to measure % return • Delete removes selected drawing
            </span>
          )}
          {saveMessage && (
            <span
              data-testid="chart-save-feedback"
              className={`font-semibold ${
                saveStatus === 'saved'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-amber-600 dark:text-amber-400'
              }`}
            >
              {saveMessage}
            </span>
          )}
        </div>

        <a
          href="https://www.tradingview.com/lightweight-charts/"
          target="_blank"
          rel="noopener noreferrer"
          className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors whitespace-nowrap"
        >
          Powered by TradingView Lightweight Charts (Apache-2.0)
        </a>
      </div>
    </div>
  );
};
