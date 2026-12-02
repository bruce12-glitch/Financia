import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  BellPlus,
  BookmarkCheck,
  BookmarkPlus,
  CandlestickChart,
  Check,
  ChevronDown,
  Layers,
  Magnet,
  Minus,
  MousePointer2,
  Pencil,
  RotateCcw,
  Ruler,
  Square,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import type { ChartTimeframeKey } from '../../utils/chartDataAdapter.ts';
import type {
  ChartDrawingToolType,
  ChartIndicatorToggles,
  ChartScaleModeKey,
  ChartSeriesType,
} from '../../utils/chartLayoutEngine.ts';

export type ActiveChartTool = 'select' | 'measure' | ChartDrawingToolType;

export interface ChartToolbarProps {
  timeframe: ChartTimeframeKey;
  onTimeframeChange: (tf: ChartTimeframeKey) => void;
  seriesType: ChartSeriesType;
  onSeriesTypeChange: (type: ChartSeriesType) => void;
  scaleMode: ChartScaleModeKey;
  onScaleModeChange: (mode: ChartScaleModeKey) => void;
  indicators: ChartIndicatorToggles;
  onToggleIndicator: (key: keyof ChartIndicatorToggles) => void;
  isNavOnly: boolean;
  hasVolume: boolean;
  showDrawingRail: boolean;
  onToggleDrawingRail: () => void;
  activeTool: ActiveChartTool;
  onSelectTool: (tool: ActiveChartTool) => void;
  magnetEnabled: boolean;
  onToggleMagnet: () => void;
  drawingsCount: number;
  selectedDrawingId: string | null;
  onDeleteSelectedDrawing: () => void;
  onClearDrawings: () => void;
  onResetView: () => void;
  onSaveLayout?: () => void;
  saveStatus?: 'idle' | 'saving' | 'saved' | 'auth_required' | 'error';
  saveMessage?: string | null;
  onRequestCreateAlert?: () => void;
  activeAlertsCount?: number;
  compareMode?: boolean;
}

const TIMEFRAMES: ChartTimeframeKey[] = ['1M', '3M', '6M', '1Y', '3Y', '5Y', 'MAX'];

const SCALE_OPTIONS: Array<{ id: ChartScaleModeKey; label: string; short: string }> = [
  { id: 'normal', label: 'Linear', short: 'Lin' },
  { id: 'logarithmic', label: 'Logarithmic', short: 'Log' },
  { id: 'percentage', label: 'Percentage', short: '%' },
  { id: 'indexed100', label: 'Indexed 100', short: '100' },
];

export const ChartToolbar: React.FC<ChartToolbarProps> = ({
  timeframe,
  onTimeframeChange,
  seriesType,
  onSeriesTypeChange,
  scaleMode,
  onScaleModeChange,
  indicators,
  onToggleIndicator,
  isNavOnly,
  hasVolume,
  showDrawingRail,
  onToggleDrawingRail,
  activeTool,
  onSelectTool,
  magnetEnabled,
  onToggleMagnet,
  drawingsCount,
  selectedDrawingId,
  onDeleteSelectedDrawing,
  onClearDrawings,
  onResetView,
  onSaveLayout,
  saveStatus = 'idle',
  saveMessage = null,
  onRequestCreateAlert,
  activeAlertsCount = 0,
  compareMode = false,
}) => {
  const [indMenuOpen, setIndMenuOpen] = useState(false);
  const indMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!indMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (indMenuRef.current && !indMenuRef.current.contains(e.target as Node)) {
        setIndMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [indMenuOpen]);

  const activeIndicatorCount =
    (indicators.ema20 ? 1 : 0) +
    (indicators.ema50 ? 1 : 0) +
    (indicators.ema200 ? 1 : 0) +
    (indicators.bollinger ? 1 : 0) +
    (!isNavOnly && hasVolume && indicators.volume ? 1 : 0) +
    (indicators.rsi ? 1 : 0) +
    (indicators.macd ? 1 : 0);

  return (
    <div
      data-testid="financia-chart-toolbar"
      className="flex flex-col border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-50/70 dark:bg-slate-900/60"
    >
      {/* Primary single-line control bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        {/* Left group: Timeframes + Series type + Scale mode */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Timeframe Selector */}
          <div
            role="group"
            aria-label="Chart timeframe"
            className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-0.5"
          >
            {TIMEFRAMES.map((tf) => {
              const active = timeframe === tf;
              return (
                <button
                  key={tf}
                  type="button"
                  data-testid={`chart-tf-${tf}`}
                  onClick={() => onTimeframeChange(tf)}
                  className={`px-2 py-1 text-[11px] font-semibold tracking-tight tabular-nums rounded-md transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-950'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {tf}
                </button>
              );
            })}
          </div>

          {!compareMode && (
            <>
              <div className="h-4 w-px bg-slate-200 dark:bg-slate-800 hidden sm:block" />

              {/* Series Type Selector with NAV-only gating */}
              <div
                role="group"
                aria-label="Series style"
                className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-0.5"
              >
                <button
                  type="button"
                  data-testid="chart-series-area"
                  onClick={() => onSeriesTypeChange('area')}
                  className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap flex items-center gap-1 ${
                    seriesType === 'area'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                  title="Area series"
                >
                  <TrendingUp className="w-3 h-3" />
                  Area
                </button>
                <button
                  type="button"
                  data-testid="chart-series-baseline"
                  onClick={() => onSeriesTypeChange('baseline')}
                  className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap flex items-center gap-1 ${
                    seriesType === 'baseline'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                  title="Baseline above/below reference series"
                >
                  <Activity className="w-3 h-3" />
                  Baseline
                </button>
                <button
                  type="button"
                  data-testid="chart-series-candlestick"
                  disabled={isNavOnly}
                  onClick={() => !isNavOnly && onSeriesTypeChange('candlestick')}
                  className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap flex items-center gap-1 ${
                    isNavOnly
                      ? 'text-slate-300 dark:text-slate-700 cursor-not-allowed'
                      : seriesType === 'candlestick'
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                  title={
                    isNavOnly
                      ? 'Candlesticks require OHLC exchange bars (Daily NAV mutual funds use Area or Baseline)'
                      : 'OHLC Candlestick series'
                  }
                >
                  <CandlestickChart className="w-3 h-3" />
                  Candles
                </button>
              </div>
            </>
          )}

          {/* Price Scale Mode */}
          <div
            role="group"
            aria-label="Price scale mode"
            className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-0.5"
          >
            {(compareMode
              ? SCALE_OPTIONS.filter((s) => s.id === 'indexed100' || s.id === 'percentage')
              : SCALE_OPTIONS
            ).map((opt) => {
              const active = scaleMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`chart-scale-${opt.id}`}
                  onClick={() => onScaleModeChange(opt.id)}
                  title={`${opt.label} price scale`}
                  className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-950'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {opt.short}
                </button>
              );
            })}
          </div>
        </div>

        {/* Right group: Indicators, Drawing Rail, Alert, Reset View, Save Layout */}
        <div className="flex flex-wrap items-center gap-1.5">
          {!compareMode && (
            <>
              {/* Indicators Popover */}
              <div className="relative" ref={indMenuRef}>
                <button
                  type="button"
                  data-testid="chart-indicators-btn"
                  aria-expanded={indMenuOpen}
                  onClick={() => setIndMenuOpen((prev) => !prev)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    indMenuOpen || activeIndicatorCount > 0
                      ? 'border-blue-500/40 bg-blue-50/80 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Indicators</span>
                  <span className="tabular-nums text-[10px] font-bold opacity-80">
                    ({activeIndicatorCount})
                  </span>
                  <ChevronDown className="w-3 h-3 opacity-70" />
                </button>

                {indMenuOpen && (
                  <div
                    data-testid="chart-indicators-popover"
                    className="absolute right-0 mt-1.5 w-60 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 shadow-xl z-40 p-2 space-y-1"
                  >
                    <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Price Overlays
                    </div>
                    {(
                      [
                        { key: 'ema20', label: 'EMA 20', swatch: '#f59e0b' },
                        { key: 'ema50', label: 'EMA 50', swatch: '#8b5cf6' },
                        { key: 'ema200', label: 'EMA 200', swatch: '#0ea5e9' },
                        { key: 'bollinger', label: 'Bollinger Bands (20, 2)', swatch: '#64748b' },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        data-testid={`chart-ind-${item.key}`}
                        onClick={() => onToggleIndicator(item.key)}
                        className="w-full flex items-center justify-between px-2 py-1.5 rounded-lg text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-900 transition-colors"
                      >
                        <span className="flex items-center gap-2">
                          <span
                            className="w-2.5 h-0.5 rounded-full"
                            style={{ backgroundColor: item.swatch }}
                          />
                          {item.label}
                        </span>
                        <span
                          className={`w-4 h-4 rounded border flex items-center justify-center ${
                            indicators[item.key]
                              ? 'bg-blue-600 border-blue-600 text-white'
                              : 'border-slate-300 dark:border-slate-700'
                          }`}
                        >
                          {indicators[item.key] && <Check className="w-2.5 h-2.5" />}
                        </span>
                      </button>
                    ))}

                    <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                    <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Sub-Panes (LWC v5)
                    </div>

                    <button
                      type="button"
                      data-testid="chart-ind-volume"
                      disabled={isNavOnly || !hasVolume}
                      onClick={() => !isNavOnly && hasVolume && onToggleIndicator('volume')}
                      className={`w-full flex items-center justify-between px-2 py-1.5 rounded-lg text-xs transition-colors ${
                        isNavOnly || !hasVolume
                          ? 'text-slate-400 dark:text-slate-600 cursor-not-allowed'
                          : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-900'
                      }`}
                      title={
                        isNavOnly || !hasVolume
                          ? 'Volume pane is only available for OHLCV ETFs and commodities'
                          : 'Toggle Volume histogram sub-pane'
                      }
                    >
                      <span>Volume Histogram</span>
                      <span
                        className={`w-4 h-4 rounded border flex items-center justify-center ${
                          !isNavOnly && hasVolume && indicators.volume
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'border-slate-300 dark:border-slate-700'
                        }`}
                      >
                        {!isNavOnly && hasVolume && indicators.volume && <Check className="w-2.5 h-2.5" />}
                      </span>
                    </button>

                    <button
                      type="button"
                      data-testid="chart-ind-rsi"
                      onClick={() => onToggleIndicator('rsi')}
                      className="w-full flex items-center justify-between px-2 py-1.5 rounded-lg text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-900 transition-colors"
                    >
                      <span>RSI (14) Oscillator</span>
                      <span
                        className={`w-4 h-4 rounded border flex items-center justify-center ${
                          indicators.rsi
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'border-slate-300 dark:border-slate-700'
                        }`}
                      >
                        {indicators.rsi && <Check className="w-2.5 h-2.5" />}
                      </span>
                    </button>

                    <button
                      type="button"
                      data-testid="chart-ind-macd"
                      onClick={() => onToggleIndicator('macd')}
                      className="w-full flex items-center justify-between px-2 py-1.5 rounded-lg text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-900 transition-colors"
                    >
                      <span>MACD (12, 26, 9)</span>
                      <span
                        className={`w-4 h-4 rounded border flex items-center justify-center ${
                          indicators.macd
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'border-slate-300 dark:border-slate-700'
                        }`}
                      >
                        {indicators.macd && <Check className="w-2.5 h-2.5" />}
                      </span>
                    </button>
                  </div>
                )}
              </div>

              {/* Drawing Rail Toggle */}
              <button
                type="button"
                data-testid="chart-drawing-rail-toggle"
                onClick={onToggleDrawingRail}
                title="Toggle annotation & measurement tools"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold transition-colors whitespace-nowrap ${
                  showDrawingRail || activeTool !== 'select'
                    ? 'border-blue-500/40 bg-blue-50/80 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900'
                }`}
              >
                <Pencil className="w-3.5 h-3.5" />
                <span className="hidden md:inline">Draw</span>
                {drawingsCount > 0 && (
                  <span className="tabular-nums text-[10px] font-bold">({drawingsCount})</span>
                )}
              </button>

              {/* Quick Alert Button */}
              {onRequestCreateAlert && (
                <button
                  type="button"
                  data-testid="chart-create-alert-btn"
                  onClick={onRequestCreateAlert}
                  title="Create price/NAV alert at current level"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-[11px] font-semibold text-slate-700 dark:text-slate-300 hover:border-amber-500/50 hover:text-amber-600 dark:hover:text-amber-400 transition-colors whitespace-nowrap"
                >
                  <BellPlus className="w-3.5 h-3.5" />
                  <span className="hidden lg:inline">Alert</span>
                  {activeAlertsCount > 0 && (
                    <span className="tabular-nums text-[10px] font-bold text-amber-600 dark:text-amber-400">
                      {activeAlertsCount}
                    </span>
                  )}
                </button>
              )}
            </>
          )}

          {/* Reset View */}
          <button
            type="button"
            data-testid="chart-reset-view-btn"
            onClick={onResetView}
            title="Fit content and reset zoom"
            aria-label="Reset chart view"
            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">Reset</span>
          </button>

          {/* Save Layout */}
          {!compareMode && onSaveLayout && (
            <button
              type="button"
              data-testid="chart-save-layout-btn"
              onClick={onSaveLayout}
              disabled={saveStatus === 'saving'}
              title={saveMessage || 'Save indicators, scale mode, timeframe & drawings to your account'}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold transition-colors whitespace-nowrap ${
                saveStatus === 'saved'
                  ? 'border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                  : saveStatus === 'error' || saveStatus === 'auth_required'
                    ? 'border-amber-500/40 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                    : 'border-slate-900 dark:border-slate-100 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 hover:opacity-90'
              }`}
            >
              {saveStatus === 'saved' ? (
                <BookmarkCheck className="w-3.5 h-3.5" />
              ) : (
                <BookmarkPlus className="w-3.5 h-3.5" />
              )}
              <span>
                {saveStatus === 'saving'
                  ? 'Saving…'
                  : saveStatus === 'saved'
                    ? 'Saved'
                    : saveStatus === 'auth_required'
                      ? 'Sign In'
                      : 'Save Layout'}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Drawing & Measurement Rail */}
      {!compareMode && showDrawingRail && (
        <div
          data-testid="chart-drawing-rail"
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-t border-slate-200/70 dark:border-slate-800/70 bg-white/80 dark:bg-slate-950/70 text-[11px]"
        >
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { id: 'select', label: 'Pointer', icon: MousePointer2 },
                { id: 'measure', label: 'Delta Measure (Shift+Drag)', icon: Ruler },
                { id: 'trendline', label: 'Trendline', icon: TrendingUp },
                { id: 'rectangle', label: 'S/R Zone', icon: Square },
                { id: 'vertical', label: 'Event Line', icon: Minus },
              ] as const
            ).map((tool) => {
              const Icon = tool.icon;
              const active = activeTool === tool.id;
              return (
                <button
                  key={tool.id}
                  type="button"
                  data-testid={`chart-tool-${tool.id}`}
                  onClick={() => onSelectTool(tool.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-semibold transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-900 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  <Icon className={`w-3.5 h-3.5 ${tool.id === 'vertical' ? 'rotate-90' : ''}`} />
                  <span>{tool.label}</span>
                </button>
              );
            })}

            <div className="h-4 w-px bg-slate-200 dark:bg-slate-800 mx-1" />

            <button
              type="button"
              data-testid="chart-tool-magnet"
              onClick={onToggleMagnet}
              title="Snap drawing points to nearest bar OHLC"
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md font-semibold transition-colors whitespace-nowrap ${
                magnetEnabled
                  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30'
                  : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-900'
              }`}
            >
              <Magnet className="w-3.5 h-3.5" />
              <span>Magnet</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            {selectedDrawingId && (
              <button
                type="button"
                data-testid="chart-delete-selected-drawing"
                onClick={onDeleteSelectedDrawing}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 font-semibold whitespace-nowrap"
              >
                <Trash2 className="w-3 h-3" />
                Delete Selected
              </button>
            )}
            {drawingsCount > 0 && (
              <button
                type="button"
                data-testid="chart-clear-drawings"
                onClick={onClearDrawings}
                className="text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 font-medium px-1.5 py-1 whitespace-nowrap"
              >
                Clear ({drawingsCount})
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
