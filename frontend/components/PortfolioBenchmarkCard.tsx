import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Scale,
  SlidersHorizontal,
  TrendingUp,
} from 'lucide-react';
import {
  type PortfolioAssetClass,
  type PortfolioLedgerEvaluation,
  type PortfolioTransaction,
} from '../utils/portfolioLedgerEngine.ts';
import {
  computeShadowBenchmark,
  computeTwrr,
  type BenchmarkNavPoint,
} from '../utils/xirrEngine.ts';
import { computePortfolioRebalancePlan } from '../utils/rebalanceEngine.ts';
import { SCREENER_FUNDS, type ScreenerFundRecord } from '../utils/screenerEngine.ts';
import {
  adaptKlinesPayload,
  adaptNavHistoryPayload,
  buildExtendedDailySeries,
  type NormalizedChartBar,
} from '../utils/chartDataAdapter.ts';
import {
  FinanciaProChart,
  type CompareChartSeriesInput,
} from './charts/FinanciaProChart.tsx';
import { apiFetch, isJsonResponse } from '../services/financiaApiClient';

interface PortfolioBenchmarkCardProps {
  transactions: PortfolioTransaction[];
  evaluation: PortfolioLedgerEvaluation;
  valuationDateIso: string;
}

interface BenchmarkOption {
  symbol: string;
  name: string;
  amfiCode?: string;
  isGold?: boolean;
  spotPrice: number;
  annualReturnPct: number;
  volatilityPct: number;
}

const BENCHMARK_OPTIONS: BenchmarkOption[] = [
  {
    symbol: 'NIFTYBEES',
    name: 'Nifty 50 Index (NIFTYBEES)',
    spotPrice: 274.5,
    annualReturnPct: 14.2,
    volatilityPct: 14.8,
  },
  {
    symbol: 'GOLDBEES',
    name: 'Physical Gold ETF (GOLDBEES)',
    isGold: true,
    spotPrice: 68.4,
    annualReturnPct: 13.4,
    volatilityPct: 11.2,
  },
  {
    symbol: 'PPFAS',
    name: 'Flexi Cap Direct Proxy (PPFAS)',
    amfiCode: '122639',
    spotPrice: 84.2,
    annualReturnPct: 18.6,
    volatilityPct: 13.5,
  },
  {
    symbol: 'SBIGILT',
    name: 'Sovereign Gilt Index (SBIGILT)',
    amfiCode: '119707',
    spotPrice: 43.8,
    annualReturnPct: 7.8,
    volatilityPct: 4.5,
  },
];

type TargetPresetKey = 'core_growth' | 'all_weather' | 'capital_preservation' | 'custom';

const REBALANCE_TARGET_PRESETS: Record<
  Exclude<TargetPresetKey, 'custom'>,
  { label: string; shortLabel: string; weights: Record<'EQUITY' | 'GOLD' | 'DEBT' | 'HYBRID', number> }
> = {
  core_growth: {
    label: 'Core Growth (60/15/15/10)',
    shortLabel: 'Core Growth',
    weights: { EQUITY: 60, GOLD: 15, DEBT: 15, HYBRID: 10 },
  },
  all_weather: {
    label: 'All-Weather (40/25/25/10)',
    shortLabel: 'All-Weather',
    weights: { EQUITY: 40, GOLD: 25, DEBT: 25, HYBRID: 10 },
  },
  capital_preservation: {
    label: 'Defensive (20/20/50/10)',
    shortLabel: 'Defensive',
    weights: { EQUITY: 20, GOLD: 20, DEBT: 50, HYBRID: 10 },
  },
};

function formatInr(value: number, decimals = 0): string {
  const abs = Math.abs(value);
  const formatted = abs.toLocaleString('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return `${value < 0 ? '-' : ''}₹${formatted}`;
}

function buildBucketFundRecord(
  symbol: 'EQUITY' | 'GOLD' | 'DEBT' | 'HYBRID',
  name: string,
  baseTemplate: ScreenerFundRecord
): ScreenerFundRecord {
  return {
    ...baseTemplate,
    id: symbol,
    symbol,
    name,
    currency: 'INR',
    price: 100,
    instrumentType: 'Mutual Fund',
  };
}

export const PortfolioBenchmarkCard: React.FC<PortfolioBenchmarkCardProps> = ({
  transactions,
  evaluation,
  valuationDateIso,
}) => {
  const [selectedBenchSymbol, setSelectedBenchSymbol] = useState<string>('NIFTYBEES');
  const [liveBenchSeries, setLiveBenchSeries] = useState<Record<string, BenchmarkNavPoint[]>>({});
  const [presetKey, setPresetKey] = useState<TargetPresetKey>('core_growth');
  const [targetWeights, setTargetWeights] = useState<Record<'EQUITY' | 'GOLD' | 'DEBT' | 'HYBRID', number>>(
    REBALANCE_TARGET_PRESETS.core_growth.weights
  );
  const [driftTolerancePct, setDriftTolerancePct] = useState<number>(5);

  const selectedBench = useMemo(
    () => BENCHMARK_OPTIONS.find((b) => b.symbol === selectedBenchSymbol) ?? BENCHMARK_OPTIONS[0],
    [selectedBenchSymbol]
  );

  // Hydrate live AMFI or Gold klines series when available; falls back cleanly to deterministic series
  useEffect(() => {
    let cancelled = false;
    if (liveBenchSeries[selectedBench.symbol]) return;

    if (selectedBench.amfiCode) {
      apiFetch(`/api/v1/nav/history/${encodeURIComponent(selectedBench.amfiCode)}`)
        .then((res) => (res.ok && isJsonResponse(res) ? res.json() : null))
        .then((payload) => {
          if (cancelled || !payload) return;
          const adapted = adaptNavHistoryPayload(payload);
          if (adapted.bars.length >= 20) {
            setLiveBenchSeries((prev) => ({
              ...prev,
              [selectedBench.symbol]: adapted.bars.map((b) => ({ time: b.time, close: b.close })),
            }));
          }
        })
        .catch(() => {
          // Graceful deterministic fallback below
        });
    } else if (selectedBench.isGold) {
      apiFetch('/api/gold/klines?interval=1d&limit=730')
        .then((res) => (res.ok && isJsonResponse(res) ? res.json() : null))
        .then((payload) => {
          if (cancelled || !payload) return;
          const adapted = adaptKlinesPayload(payload);
          if (adapted.bars.length >= 30) {
            setLiveBenchSeries((prev) => ({
              ...prev,
              [selectedBench.symbol]: adapted.bars.map((b) => ({ time: b.time, close: b.close })),
            }));
          }
        })
        .catch(() => {
          // Graceful deterministic fallback below
        });
    }

    return () => {
      cancelled = true;
    };
  }, [selectedBench, liveBenchSeries]);

  const benchmarkNavSeries = useMemo<BenchmarkNavPoint[]>(() => {
    const live = liveBenchSeries[selectedBench.symbol];
    if (live && live.length >= 20) return live;
    const match = SCREENER_FUNDS.find(
      (f) => f.symbol.toUpperCase() === selectedBench.symbol.toUpperCase()
    );
    const dataset = buildExtendedDailySeries({
      symbol: selectedBench.symbol,
      spotPrice: match?.price ?? selectedBench.spotPrice,
      annualReturnPct: selectedBench.annualReturnPct,
      volatilityPct: selectedBench.volatilityPct,
      navOnly: true,
      totalDays: 1100,
    });
    return dataset.bars.map((b) => ({ time: b.time, close: b.close }));
  }, [selectedBench, liveBenchSeries]);

  const shadowResult = useMemo(
    () =>
      computeShadowBenchmark({
        transactions,
        portfolioCurrentValueInr: evaluation.totals.totalCurrentValueInr,
        valuationDateIso,
        benchmarkSymbol: selectedBench.symbol,
        benchmarkName: selectedBench.name,
        benchmarkNavSeries,
      }),
    [transactions, evaluation.totals.totalCurrentValueInr, valuationDateIso, selectedBench, benchmarkNavSeries]
  );

  const twrrResult = useMemo(
    () =>
      computeTwrr({
        transactions,
        portfolioCurrentValueInr: evaluation.totals.totalCurrentValueInr,
        valuationDateIso,
      }),
    [transactions, evaluation.totals.totalCurrentValueInr, valuationDateIso]
  );

  // Build CompareChartSeriesInput for lightweight-charts v5 FinanciaProChart
  const compareSeries = useMemo<CompareChartSeriesInput[]>(() => {
    const validCurve = shadowResult.curve.filter(
      (pt) => pt.portfolioValue > 0 && pt.benchmarkValue > 0
    );
    if (validCurve.length < 2) return [];

    const toBar = (time: string, value: number): NormalizedChartBar => ({
      time,
      open: value,
      high: value,
      low: value,
      close: value,
      value,
      volume: null,
    });

    return [
      {
        symbol: 'MY PORTFOLIO',
        name: 'My Portfolio (Cashflow-Weighted)',
        color: '#2563eb',
        bars: validCurve.map((pt) => toBar(pt.time, pt.portfolioValue)),
      },
      {
        symbol: selectedBench.symbol,
        name: `Shadow ${selectedBench.name}`,
        color: '#64748b',
        bars: validCurve.map((pt) => toBar(pt.time, pt.benchmarkValue)),
      },
    ];
  }, [shadowResult.curve, selectedBench]);

  // Wire live portfolio asset weights directly into existing rebalanceEngine.ts
  const rebalancePlan = useMemo(() => {
    const alloc: Record<PortfolioAssetClass, number> = evaluation.assetAllocationInr;
    const currentValues: Record<string, number> = {
      EQUITY: Number(((alloc.Equity ?? 0) + (alloc.International ?? 0)).toFixed(2)),
      GOLD: Number(((alloc.Gold ?? 0) + (alloc.Commodity ?? 0)).toFixed(2)),
      DEBT: Number((alloc.Debt ?? 0).toFixed(2)),
      HYBRID: Number((alloc.Hybrid ?? 0).toFixed(2)),
    };

    const baseTemplate = SCREENER_FUNDS[0];
    const bucketFunds: ScreenerFundRecord[] = [
      buildBucketFundRecord('EQUITY', 'Equity & International MFs / ETFs', baseTemplate),
      buildBucketFundRecord('GOLD', 'Physical Gold & Commodities', baseTemplate),
      buildBucketFundRecord('DEBT', 'Sovereign Gilt & Debt MFs', baseTemplate),
      buildBucketFundRecord('HYBRID', 'Hybrid & Multi-Asset Funds', baseTemplate),
    ];

    return computePortfolioRebalancePlan({
      funds: bucketFunds,
      currentValues,
      targetWeights,
      tolerancePct: driftTolerancePct,
    });
  }, [evaluation.assetAllocationInr, targetWeights, driftTolerancePct]);

  const handleWeightChange = (bucket: 'EQUITY' | 'GOLD' | 'DEBT' | 'HYBRID', nextVal: number) => {
    setPresetKey('custom');
    setTargetWeights((prev) => ({
      ...prev,
      [bucket]: Math.max(0, Math.min(100, Math.round(nextVal))),
    }));
  };

  const alphaPositive = (shadowResult.alphaPct ?? 0) >= 0;
  const maxDriftRow = useMemo(() => {
    if (rebalancePlan.rows.length === 0) return null;
    return [...rebalancePlan.rows].sort((a, b) => Math.abs(b.driftPct) - Math.abs(a.driftPct))[0];
  }, [rebalancePlan.rows]);

  return (
    <div
      data-testid="portfolio-benchmark-card"
      className="grid grid-cols-1 xl:grid-cols-12 gap-5"
    >
      {/* Left 7 Columns: Shadow Benchmark & Alpha Curve */}
      <div className="xl:col-span-7 rounded-[12px] border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-4 sm:p-5 flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-[0.06em] text-blue-600 dark:text-blue-400 font-semibold">
              <TrendingUp className="w-3.5 h-3.5" />
              <span>Shadow Benchmark Replay</span>
            </div>
            <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
              My Portfolio vs. Same-Date Benchmark SIPs
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Replays your exact historical ₹ cashflow dates and amounts into the selected benchmark.
            </p>
          </div>

          <div className="shrink-0">
            <label htmlFor="shadow-benchmark-select" className="sr-only">
              Select shadow benchmark
            </label>
            <select
              id="shadow-benchmark-select"
              data-testid="shadow-benchmark-select"
              value={selectedBenchSymbol}
              onChange={(e) => setSelectedBenchSymbol(e.target.value)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:border-blue-500"
            >
              {BENCHMARK_OPTIONS.map((opt) => (
                <option key={opt.symbol} value={opt.symbol}>
                  {opt.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Benchmark Comparison Metrics */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 tabular-nums">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              My Portfolio XIRR
            </div>
            <div className="text-base font-mono font-bold text-slate-900 dark:text-white mt-0.5">
              {shadowResult.portfolioXirr.xirrPct !== null
                ? `${shadowResult.portfolioXirr.xirrPct >= 0 ? '+' : ''}${shadowResult.portfolioXirr.xirrPct.toFixed(2)}%`
                : `${shadowResult.portfolioXirr.absoluteReturnPct >= 0 ? '+' : ''}${shadowResult.portfolioXirr.absoluteReturnPct.toFixed(2)}%`}
            </div>
            <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
              {shadowResult.portfolioXirr.xirrPct !== null
                ? formatInr(shadowResult.portfolioFinalValueInr)
                : shadowResult.portfolioXirr.note ?? 'Abs. return'}
            </div>
            {twrrResult.method === 'twrr_chain' && (
              <div
                data-testid="portfolio-twrr-value"
                className="mt-1.5 pt-1.5 border-t border-slate-200/70 dark:border-slate-800 text-[10.5px] font-mono text-indigo-700 dark:text-indigo-300"
              >
                TWRR:{' '}
                <strong>
                  {twrrResult.annualizedTwrrPct !== null
                    ? `${twrrResult.annualizedTwrrPct >= 0 ? '+' : ''}${twrrResult.annualizedTwrrPct.toFixed(2)}% p.a.`
                    : `${(twrrResult.cumulativeTwrrPct ?? 0) >= 0 ? '+' : ''}${(twrrResult.cumulativeTwrrPct ?? 0).toFixed(2)}% cum`}
                </strong>{' '}
                <span className="text-slate-500 dark:text-slate-400">({twrrResult.subPeriodCount}P)</span>
              </div>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {selectedBench.symbol} XIRR
            </div>
            <div className="text-base font-mono font-bold text-slate-700 dark:text-slate-200 mt-0.5">
              {shadowResult.benchmarkXirr.xirrPct !== null
                ? `${shadowResult.benchmarkXirr.xirrPct >= 0 ? '+' : ''}${shadowResult.benchmarkXirr.xirrPct.toFixed(2)}%`
                : `${shadowResult.benchmarkXirr.absoluteReturnPct >= 0 ? '+' : ''}${shadowResult.benchmarkXirr.absoluteReturnPct.toFixed(2)}%`}
            </div>
            <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
              {formatInr(shadowResult.benchmarkFinalValueInr)}
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Alpha vs Benchmark
            </div>
            <div
              data-testid="shadow-benchmark-alpha"
              className={`text-base font-mono font-bold mt-0.5 ${
                shadowResult.alphaPct === null
                  ? 'text-slate-500 dark:text-slate-400'
                  : alphaPositive
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {shadowResult.alphaPct !== null
                ? `${shadowResult.alphaPct >= 0 ? '+' : ''}${shadowResult.alphaPct.toFixed(2)}%`
                : '—'}
            </div>
            <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
              {shadowResult.alphaBps !== null
                ? `${shadowResult.alphaBps >= 0 ? '+' : ''}${shadowResult.alphaBps} bps`
                : 'Requires >= 30d'}
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Value Spread
            </div>
            <div
              className={`text-base font-mono font-bold mt-0.5 ${
                shadowResult.portfolioFinalValueInr >= shadowResult.benchmarkFinalValueInr
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatInr(shadowResult.portfolioFinalValueInr - shadowResult.benchmarkFinalValueInr)}
            </div>
            <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
              Portfolio − Shadow
            </div>
          </div>
        </div>

        {/* Lightweight Charts v5 Indexed Comparison Curve */}
        {compareSeries.length === 2 ? (
          <div className="rounded-lg overflow-hidden border border-slate-200 dark:border-slate-800">
            <FinanciaProChart
              mode="compare"
              symbol="PORTFOLIO_VS_BENCHMARK"
              instrumentName={`My Portfolio vs ${selectedBench.name}`}
              currencySymbol="₹"
              compareSeries={compareSeries}
              compact
              enableLayoutPersistence={false}
              height={260}
            />
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            Log at least one purchase transaction to plot your cashflow-matched Shadow Benchmark equity curve.
          </div>
        )}
      </div>

      {/* Right 5 Columns: Allocation Drift Alerts & Read-Only Rebalance Targets */}
      <div className="xl:col-span-5 rounded-[12px] border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-4 sm:p-5 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-[0.06em] text-indigo-600 dark:text-indigo-400 font-semibold">
              <Scale className="w-3.5 h-3.5" />
              <span>Rebalance Intelligence</span>
            </div>
            <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
              Allocation Drift &amp; Target Weights
            </h3>
          </div>
          <span
            data-testid="rebalance-drift-status"
            className={`px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold border whitespace-nowrap ${
              rebalancePlan.status === 'Balanced'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                : rebalancePlan.status === 'Minor Drift'
                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-400'
            }`}
          >
            {rebalancePlan.status}
          </span>
        </div>

        {/* Preset Selector + Tolerance Threshold */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              Object.entries(REBALANCE_TARGET_PRESETS) as Array<
                [Exclude<TargetPresetKey, 'custom'>, (typeof REBALANCE_TARGET_PRESETS)['core_growth']]
              >
            ).map(([key, item]) => (
                <button
                  key={key}
                  type="button"
                  title={item.label}
                  onClick={() => {
                    setPresetKey(key);
                    setTargetWeights(item.weights);
                  }}
                  className={`px-2 py-1 rounded-md border text-[11px] font-semibold transition-colors cursor-pointer ${
                    presetKey === key
                      ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {item.shortLabel}
                </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-1.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
            <SlidersHorizontal className="w-3 h-3" />
            <span>Band ±</span>
            <input
              type="number"
              min={1}
              max={15}
              step={1}
              value={driftTolerancePct}
              onChange={(e) => setDriftTolerancePct(Math.max(1, Math.min(15, Number(e.target.value) || 5)))}
              aria-label="Drift alert threshold percent"
              className="w-11 px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 text-right tabular-nums"
            />
            <span>%</span>
          </label>
        </div>

        {/* Drift Alert Banner */}
        {evaluation.totals.totalCurrentValueInr > 0 && maxDriftRow && (
          <div
            data-testid="allocation-drift-banner"
            className={`rounded-lg border p-3 flex items-start gap-2.5 text-xs ${
              rebalancePlan.maxAbsDriftPct > driftTolerancePct
                ? 'border-amber-300 dark:border-amber-700/70 bg-amber-50/80 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
                : 'border-emerald-300 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/25 text-emerald-900 dark:text-emerald-200'
            }`}
          >
            {rebalancePlan.maxAbsDriftPct > driftTolerancePct ? (
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            )}
            <div className="leading-relaxed">
              {rebalancePlan.maxAbsDriftPct > driftTolerancePct ? (
                <>
                  <span className="font-semibold">Allocation Drift Alert:</span> Your{' '}
                  <span className="font-semibold">{maxDriftRow.symbol}</span> weight drifted to{' '}
                  <span className="font-mono font-semibold tabular-nums">
                    {maxDriftRow.currentWeightPct.toFixed(1)}%
                  </span>{' '}
                  vs.{' '}
                  <span className="font-mono font-semibold tabular-nums">
                    {maxDriftRow.targetWeightPct.toFixed(1)}%
                  </span>{' '}
                  target (
                  <span className="font-mono font-semibold tabular-nums">
                    {maxDriftRow.driftPct >= 0 ? '+' : ''}
                    {maxDriftRow.driftPct.toFixed(1)}%
                  </span>
                  ).
                </>
              ) : (
                <>
                  <span className="font-semibold">Within Target Band:</span> Max asset drift is{' '}
                  <span className="font-mono font-semibold tabular-nums">
                    {rebalancePlan.maxAbsDriftPct.toFixed(1)}%
                  </span>{' '}
                  (tolerance ±{driftTolerancePct}%).
                </>
              )}
            </div>
          </div>
        )}

        {/* Read-Only Rebalance Targets Table */}
        <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
          <table className="w-full text-left border-collapse text-xs tabular-nums">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-slate-800 text-[10px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <th className="py-2 px-2.5">Asset Class</th>
                <th className="py-2 px-2 text-right">Actual</th>
                <th className="py-2 px-2 text-right">Target %</th>
                <th className="py-2 px-2 text-right">Drift</th>
                <th className="py-2 px-2.5 text-right">Rebalance ₹</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {rebalancePlan.rows.map((row) => {
                const key = row.symbol as 'EQUITY' | 'GOLD' | 'DEBT' | 'HYBRID';
                return (
                  <tr key={row.symbol} className="hover:bg-slate-50/60 dark:hover:bg-slate-900/40">
                    <td className="py-2 px-2.5">
                      <div className="font-semibold text-slate-800 dark:text-slate-100">{row.symbol}</div>
                      <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                        {formatInr(row.currentValue)}
                      </div>
                    </td>
                    <td className="py-2 px-2 text-right font-mono font-semibold text-slate-700 dark:text-slate-200">
                      {row.currentWeightPct.toFixed(1)}%
                    </td>
                    <td className="py-2 px-2 text-right">
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step={5}
                        aria-label={`${row.symbol} target weight percent`}
                        value={targetWeights[key]}
                        onChange={(e) => handleWeightChange(key, Number(e.target.value))}
                        className="w-12 px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-right text-slate-900 dark:text-slate-100"
                      />
                    </td>
                    <td
                      className={`py-2 px-2 text-right font-mono font-semibold ${
                        Math.abs(row.driftPct) > driftTolerancePct
                          ? row.driftPct > 0
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-blue-600 dark:text-blue-400'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {row.driftPct >= 0 ? '+' : ''}
                      {row.driftPct.toFixed(1)}%
                    </td>
                    <td className="py-2 px-2.5 text-right font-mono">
                      {row.action === 'HOLD' ? (
                        <span className="text-[11px] text-slate-400 dark:text-slate-500">On target</span>
                      ) : (
                        <span
                          className={`font-semibold ${
                            row.action === 'BUY'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {row.action === 'BUY' ? 'Add ' : 'Trim '}
                          {formatInr(Math.abs(row.tradeAmount))}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
          Analytical target-weight guidance only — Financia does not execute broker orders or modify AMC folios.
        </p>
      </div>
    </div>
  );
};
