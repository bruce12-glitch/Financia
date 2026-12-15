import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  Info,
  ShieldCheck,
  TrendingUp,
} from 'lucide-react';
import {
  calculateRollingReturns,
  type DailyNavPoint,
  type RollingWindowKey,
} from '../utils/rollingReturnsEngine.ts';
import {
  calculateMultiPeriodInformationRatio,
  type IrWindowKey,
} from '../utils/informationRatioEngine.ts';
import {
  adaptNavHistoryPayload,
  buildExtendedDailySeries,
  type NormalizedChartBar,
} from '../utils/chartDataAdapter.ts';
import { SCREENER_FUNDS } from '../utils/screenerEngine.ts';
import {
  FinanciaProChart,
  type CompareChartSeriesInput,
} from './charts/FinanciaProChart.tsx';
import { apiFetch, isJsonResponse } from '../services/financiaApiClient';

export interface RollingReturnsPanelProps {
  symbol: string;
  instrumentName: string;
  assetClass?: string;
  amfiSchemeCode?: string;
  spotPrice: number;
  annualReturnPct?: number;
  volatilityPct?: number;
}

interface BenchmarkConfig {
  symbol: string;
  label: string;
  amfiCode?: string;
  spotPrice: number;
  annualReturnPct: number;
  volatilityPct: number;
}

const BENCHMARK_CONFIGS: BenchmarkConfig[] = [
  {
    symbol: 'NIFTYBEES',
    label: 'Nifty 50 TRI Proxy (NIFTYBEES)',
    spotPrice: 274.5,
    annualReturnPct: 14.2,
    volatilityPct: 14.8,
  },
  {
    symbol: 'JUNIORBEES',
    label: 'Nifty Next 50 Proxy (JUNIORBEES)',
    spotPrice: 710.0,
    annualReturnPct: 16.4,
    volatilityPct: 18.2,
  },
  {
    symbol: 'GOLDBEES',
    label: 'Physical Gold Proxy (GOLDBEES)',
    spotPrice: 68.4,
    annualReturnPct: 13.4,
    volatilityPct: 11.2,
  },
  {
    symbol: 'SBIGILT',
    label: 'Sovereign Gilt Index (SBIGILT)',
    amfiCode: '119707',
    spotPrice: 43.8,
    annualReturnPct: 7.8,
    volatilityPct: 4.6,
  },
];

const BUCKET_COLORS = [
  '#e11d48', // < 0%
  '#f59e0b', // 0-5%
  '#64748b', // 5-10%
  '#3b82f6', // 10-15%
  '#10b981', // 15-20%
  '#047857', // > 20%
];

function fmtPct(v: number | null, showPlus = true): string {
  if (v === null || !Number.isFinite(v)) return '—';
  return `${showPlus && v > 0 ? '+' : ''}${v.toFixed(2)}%`;
}

export const RollingReturnsPanel: React.FC<RollingReturnsPanelProps> = ({
  symbol,
  instrumentName,
  assetClass = 'Equity',
  amfiSchemeCode,
  spotPrice,
  annualReturnPct = 15.2,
  volatilityPct = 14.5,
}) => {
  const [windowKey, setWindowKey] = useState<RollingWindowKey>('3Y');
  const [benchSymbol, setBenchSymbol] = useState<string>(() => {
    const lower = assetClass.toLowerCase();
    if (lower.includes('gold') || lower.includes('commod')) return 'GOLDBEES';
    if (lower.includes('debt') || lower.includes('gilt') || lower.includes('bond')) return 'SBIGILT';
    return 'NIFTYBEES';
  });
  const [liveFundSeries, setLiveFundSeries] = useState<DailyNavPoint[] | null>(null);
  const [showTooltip, setShowTooltip] = useState<boolean>(false);

  const selectedBench = useMemo(
    () => BENCHMARK_CONFIGS.find((b) => b.symbol === benchSymbol) ?? BENCHMARK_CONFIGS[0],
    [benchSymbol]
  );

  // Attempt live AMFI NAV hydration (uses 6Y synthetic deterministic fallback if < 400 live points)
  useEffect(() => {
    let cancelled = false;
    setLiveFundSeries(null);
    if (!amfiSchemeCode || !/^\d{5,7}$/.test(amfiSchemeCode.trim())) return;

    apiFetch(`/api/v1/nav/history/${encodeURIComponent(amfiSchemeCode.trim())}`)
      .then((res) => (res.ok && isJsonResponse(res) ? res.json() : null))
      .then((payload) => {
        if (cancelled || !payload) return;
        const adapted = adaptNavHistoryPayload(payload);
        if (adapted.bars.length >= 400) {
          setLiveFundSeries(adapted.bars.map((b) => ({ time: b.time, close: b.close })));
        }
      })
      .catch(() => {
        // Keep deterministic 6Y series cleanly
      });

    return () => {
      cancelled = true;
    };
  }, [amfiSchemeCode, symbol]);

  // 6-year daily NAV history (2200 days) so 1Y, 3Y, and 5Y rolling windows all populate cleanly
  const fundSeries = useMemo<DailyNavPoint[]>(() => {
    if (liveFundSeries && liveFundSeries.length >= 400) return liveFundSeries;
    const dataset = buildExtendedDailySeries({
      symbol,
      spotPrice: Math.max(1, spotPrice),
      annualReturnPct,
      volatilityPct,
      navOnly: true,
      totalDays: 2250,
    });
    return dataset.bars.map((b) => ({ time: b.time, close: b.close }));
  }, [liveFundSeries, symbol, spotPrice, annualReturnPct, volatilityPct]);

  const benchmarkSeries = useMemo<DailyNavPoint[]>(() => {
    const match = SCREENER_FUNDS.find(
      (f) => f.symbol.toUpperCase() === selectedBench.symbol.toUpperCase()
    );
    const dataset = buildExtendedDailySeries({
      symbol: selectedBench.symbol,
      spotPrice: match?.price ?? selectedBench.spotPrice,
      annualReturnPct: selectedBench.annualReturnPct,
      volatilityPct: selectedBench.volatilityPct,
      navOnly: true,
      totalDays: 2250,
    });
    return dataset.bars.map((b) => ({ time: b.time, close: b.close }));
  }, [selectedBench]);

  const rolling = useMemo(
    () =>
      calculateRollingReturns({
        fundSeries,
        benchmarkSeries,
        window: windowKey,
      }),
    [fundSeries, benchmarkSeries, windowKey]
  );

  const irReport = useMemo(
    () =>
      calculateMultiPeriodInformationRatio({
        fundSeries,
        benchmarkSeries,
        assetClass,
      }),
    [fundSeries, benchmarkSeries, assetClass]
  );

  const activeIrWindow: IrWindowKey = windowKey;
  const activeIr = irReport.byWindow[activeIrWindow];

  // Build rolling CAGR comparison curve for lightweight-charts v5 FinanciaProChart
  // Shift values by +100 as an index proxy (or plot exact rolling % curve via single/compare)
  // Note: compare mode in FinanciaProChart normalizes to base 100, so for rolling CAGR % curves
  // we render fund rolling CAGR as primary single series (Area/Baseline) + benchmark overlay on compare!
  // Better yet: FinanciaProChart supports `equityCurve` + `benchmarkCurve` OR `compareSeries` —
  // let's pass exact rolling CAGR % bars into `dataset` (single mode, BaselineSeries around 0%)
  // so the Y-axis reads exact rolling CAGR %!
  const rollingDataset = useMemo(() => {
    const bars: NormalizedChartBar[] = rolling.rollingSeries.map((pt) => ({
      time: pt.time,
      open: pt.fundCagr,
      high: pt.fundCagr,
      low: pt.fundCagr,
      close: pt.fundCagr,
      value: pt.fundCagr,
      volume: null,
    }));
    return {
      symbol: `${symbol}_${windowKey}_ROLLING`,
      kind: 'nav_only' as const,
      hasVolume: false,
      bars,
      startDate: bars[0]?.time ?? '',
      endDate: bars[bars.length - 1]?.time ?? '',
    };
  }, [rolling.rollingSeries, symbol, windowKey]);

  const compareSeries = useMemo<CompareChartSeriesInput[] | undefined>(() => {
    const validBench = rolling.rollingSeries.filter((pt) => pt.benchmarkCagr !== null);
    if (validBench.length < 10) return undefined;
    const toPosIndex = (cagr: number) => Number((100 + cagr).toFixed(2));
    return [
      {
        symbol: `${symbol} (${windowKey})`,
        name: `${symbol} Rolling ${windowKey} CAGR`,
        color: '#2563eb',
        bars: validBench.map((pt) => {
          const v = toPosIndex(pt.fundCagr);
          return { time: pt.time, open: v, high: v, low: v, close: v, value: v, volume: null };
        }),
      },
      {
        symbol: `${selectedBench.symbol} (${windowKey})`,
        name: `${selectedBench.symbol} Rolling ${windowKey} CAGR`,
        color: '#64748b',
        bars: validBench.map((pt) => {
          const v = toPosIndex(pt.benchmarkCagr ?? 0);
          return { time: pt.time, open: v, high: v, low: v, close: v, value: v, volume: null };
        }),
      },
    ];
  }, [rolling.rollingSeries, symbol, windowKey, selectedBench.symbol]);

  const [chartViewMode, setChartViewMode] = useState<'cagr_curve' | 'vs_benchmark'>('cagr_curve');
  const maxBucketPct = Math.max(...rolling.buckets.map((b) => b.pct), 1);

  return (
    <section
      id="ind-rolling-returns"
      data-testid="rolling-returns-panel"
      className="rounded-[14px] bg-white dark:bg-[#0b1220] border border-slate-200 dark:border-slate-800 p-5 shadow-xs space-y-5"
    >
      {/* Header Row */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-[0.07em] text-blue-600 dark:text-blue-400 font-semibold">
            <TrendingUp className="w-3.5 h-3.5" />
            <span>Rolling Return Consistency &amp; SEBI Information Ratio</span>
          </div>
          <h3 className="text-base font-display font-bold text-slate-900 dark:text-white mt-0.5">
            {symbol} Daily Rolling {windowKey} CAGR vs. {selectedBench.symbol}
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {instrumentName} · {rolling.windowCount.toLocaleString('en-IN')} rolling {windowKey} windows evaluated
            (7-day holiday tolerance) · {irReport.circularRef}
          </p>
        </div>

        {/* Window & Benchmark Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Rolling return window"
            className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
          >
            {(['1Y', '3Y', '5Y'] as RollingWindowKey[]).map((w) => (
              <button
                key={w}
                type="button"
                data-testid={`rolling-window-${w}`}
                onClick={() => setWindowKey(w)}
                className={`px-3 py-1 rounded-md text-xs font-mono font-semibold cursor-pointer transition-colors ${
                  windowKey === w
                    ? 'bg-slate-900 dark:bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {w}
              </button>
            ))}
          </div>

          <select
            aria-label="Select Tier 1 benchmark"
            data-testid="rolling-benchmark-select"
            value={benchSymbol}
            onChange={(e) => setBenchSymbol(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:border-blue-500"
          >
            {BENCHMARK_CONFIGS.map((b) => (
              <option key={b.symbol} value={b.symbol}>
                {b.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            data-testid="sebi-ir-methodology-toggle"
            onClick={() => setShowTooltip((prev) => !prev)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:border-blue-500 cursor-pointer"
          >
            <Info className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>SEBI IR Spec</span>
          </button>
        </div>
      </div>

      {showTooltip && (
        <div
          data-testid="sebi-ir-methodology-box"
          className="rounded-lg border border-blue-200 dark:border-blue-800/70 bg-blue-50/70 dark:bg-blue-950/30 p-3 text-xs text-slate-700 dark:text-slate-200 leading-relaxed flex items-start gap-2.5"
        >
          <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold text-slate-900 dark:text-white mb-0.5">
              SEBI Circular {irReport.circularRef} — Information Ratio Parity
            </div>
            <p>{irReport.methodologyTooltip}</p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
              {irReport.scopeNote}
            </p>
          </div>
        </div>
      )}

      {/* 6 Institutional KPI Cards */}
      <div
        data-testid="rolling-kpi-strip"
        className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 tabular-nums"
      >
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3">
          <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
            Avg Rolling {windowKey}
          </div>
          <div
            data-testid="rolling-kpi-mean"
            className="text-base font-mono font-bold text-slate-900 dark:text-white mt-0.5"
          >
            {fmtPct(rolling.mean)}
          </div>
          <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
            Median {fmtPct(rolling.median)}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3">
          <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
            Min / Max CAGR
          </div>
          <div className="text-sm font-mono font-bold text-slate-900 dark:text-white mt-1">
            <span
              className={
                rolling.min !== null && rolling.min < 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-slate-700 dark:text-slate-200'
              }
            >
              {fmtPct(rolling.min)}
            </span>
            <span className="text-slate-400 mx-1">/</span>
            <span className="text-emerald-600 dark:text-emerald-400">{fmtPct(rolling.max)}</span>
          </div>
          <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
            σ {rolling.stdDev !== null ? `${rolling.stdDev.toFixed(2)}%` : '—'}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3">
          <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
            % Positive Windows
          </div>
          <div
            data-testid="rolling-kpi-positive"
            className="text-base font-mono font-bold text-emerald-600 dark:text-emerald-400 mt-0.5"
          >
            {rolling.positiveWindowsPct !== null ? `${rolling.positiveWindowsPct.toFixed(1)}%` : '—'}
          </div>
          <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
            {rolling.windowCount} windows
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3">
          <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
            % Beat {selectedBench.symbol}
          </div>
          <div
            data-testid="rolling-kpi-beat-rate"
            className="text-base font-mono font-bold text-blue-600 dark:text-blue-400 mt-0.5"
          >
            {rolling.benchmarkBeatRatePct !== null
              ? `${rolling.benchmarkBeatRatePct.toFixed(1)}%`
              : '—'}
          </div>
          <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
            Avg Spread {fmtPct(rolling.avgExcessCagr)}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3">
          <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
            SEBI Info Ratio ({windowKey})
          </div>
          <div
            data-testid="rolling-kpi-sebi-ir"
            className={`text-base font-mono font-bold mt-0.5 ${
              activeIr.informationRatio === null
                ? 'text-slate-500 dark:text-slate-400'
                : activeIr.informationRatio >= 0.5
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : activeIr.informationRatio >= 0
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {activeIr.informationRatio !== null ? activeIr.informationRatio.toFixed(2) : '—'}
          </div>
          <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5 truncate">
            {activeIr.signalFlag ?? `Active ${fmtPct(activeIr.annualizedActiveReturnPct)}`}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3">
          <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
            Tracking Error ({windowKey})
          </div>
          <div
            data-testid="rolling-kpi-te"
            className="text-base font-mono font-bold text-slate-900 dark:text-white mt-0.5"
          >
            {activeIr.trackingErrorPct !== null ? `${activeIr.trackingErrorPct.toFixed(2)}%` : '—'}
          </div>
          <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
            {activeIr.overlappingTradingDays} aligned days
          </div>
        </div>
      </div>

      {/* Main Split: Rolling Curve Canvas (7 cols) + Return Distribution Buckets & Multi-Period IR Table (5 cols) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div className="xl:col-span-7 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span>
                {chartViewMode === 'cagr_curve'
                  ? `Rolling ${windowKey} Annualized CAGR (%) Trajectory`
                  : `Indexed Rolling ${windowKey} Trajectory vs ${selectedBench.symbol}`}
              </span>
            </span>
            {compareSeries && (
              <div className="inline-flex items-center p-0.5 rounded-md bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px]">
                <button
                  type="button"
                  onClick={() => setChartViewMode('cagr_curve')}
                  className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                    chartViewMode === 'cagr_curve'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  Fund CAGR %
                </button>
                <button
                  type="button"
                  onClick={() => setChartViewMode('vs_benchmark')}
                  className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                    chartViewMode === 'vs_benchmark'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  vs Benchmark
                </button>
              </div>
            )}
          </div>

          {rolling.insufficientHistory ? (
            <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              {rolling.note}
            </div>
          ) : (
            <div className="rounded-lg overflow-hidden border border-slate-200 dark:border-slate-800">
              {chartViewMode === 'vs_benchmark' && compareSeries ? (
                <FinanciaProChart
                  mode="compare"
                  symbol={`${symbol}_ROLL_${windowKey}`}
                  instrumentName={`${symbol} vs ${selectedBench.symbol} (${windowKey} Rolling)`}
                  currencySymbol=""
                  compareSeries={compareSeries}
                  compact
                  enableLayoutPersistence={false}
                  height={270}
                />
              ) : (
                <FinanciaProChart
                  mode="single"
                  symbol={`${symbol}_ROLL_${windowKey}`}
                  instrumentName={`${symbol} Rolling ${windowKey} CAGR (%)`}
                  currencySymbol=""
                  dataset={rollingDataset}
                  defaultSeriesType="baseline"
                  compact
                  enableLayoutPersistence={false}
                  height={270}
                />
              )}
            </div>
          )}
        </div>

        {/* Right 5 Columns: Horizontal Distribution Buckets + Multi-Period SEBI IR Matrix */}
        <div className="xl:col-span-5 flex flex-col gap-4">
          {/* Distribution Buckets */}
          <div
            data-testid="rolling-distribution-buckets"
            className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50 p-3.5 space-y-2.5"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5">
                <BarChart3 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>Return Distribution Buckets ({windowKey})</span>
              </span>
              <span className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                % of rolling windows
              </span>
            </div>

            <div className="space-y-2 tabular-nums">
              {rolling.buckets.map((bucket, idx) => (
                <div key={bucket.id} className="grid grid-cols-12 items-center gap-2 text-xs">
                  <div className="col-span-3 font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                    {bucket.label}
                  </div>
                  <div className="col-span-6 h-2.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${bucket.pct > 0 ? Math.max(3, (bucket.pct / maxBucketPct) * 100) : 0}%`,
                        backgroundColor: BUCKET_COLORS[idx],
                      }}
                    />
                  </div>
                  <div className="col-span-3 text-right font-mono text-[11px] font-semibold text-slate-900 dark:text-slate-100">
                    {bucket.pct.toFixed(1)}%
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Multi-Period SEBI Information Ratio Breakdown */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-3 py-2 bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <span className="text-[11px] font-mono uppercase tracking-wider font-semibold text-slate-700 dark:text-slate-300">
                SEBI IR Horizon Matrix
              </span>
              <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                252d Annualized
              </span>
            </div>
            <table className="w-full text-left border-collapse text-[11px] font-mono tabular-nums">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[10px] text-slate-500 dark:text-slate-400">
                  <th className="py-1.5 px-2.5">Window</th>
                  <th className="py-1.5 px-2 text-right">Active Ret</th>
                  <th className="py-1.5 px-2 text-right">Track Err</th>
                  <th className="py-1.5 px-2.5 text-right">Info Ratio</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {(['1Y', '3Y', '5Y', 'INCEPTION'] as IrWindowKey[]).map((wk) => {
                  const row = irReport.byWindow[wk];
                  return (
                    <tr key={wk} className="hover:bg-slate-50/60 dark:hover:bg-slate-900/40">
                      <td className="py-1.5 px-2.5 font-semibold text-slate-800 dark:text-slate-200">
                        {wk === 'INCEPTION' ? 'Max' : wk}
                        {row.lowSignal && (
                          <span className="ml-1 text-[9px] text-amber-600 dark:text-amber-400">
                            (&lt;1Y)
                          </span>
                        )}
                      </td>
                      <td className="py-1.5 px-2 text-right text-slate-700 dark:text-slate-300">
                        {fmtPct(row.annualizedActiveReturnPct)}
                      </td>
                      <td className="py-1.5 px-2 text-right text-slate-600 dark:text-slate-400">
                        {row.trackingErrorPct !== null ? `${row.trackingErrorPct.toFixed(2)}%` : '—'}
                      </td>
                      <td
                        className={`py-1.5 px-2.5 text-right font-bold ${
                          row.informationRatio === null
                            ? 'text-slate-400'
                            : row.informationRatio >= 0.5
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : row.informationRatio >= 0
                                ? 'text-blue-600 dark:text-blue-400'
                                : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {row.informationRatio !== null ? row.informationRatio.toFixed(2) : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
};
