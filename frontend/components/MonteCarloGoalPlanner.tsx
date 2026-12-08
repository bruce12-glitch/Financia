import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, AlertTriangle, RefreshCw, ShieldCheck, TrendingUp } from 'lucide-react';
import {
  DEFAULT_MONTE_CARLO_CONFIG,
  runMonteCarloSimulation,
  type MonteCarloConfig,
  type MonteCarloMode,
  type MonteCarloResult,
} from '../utils/monteCarloEngine';
import type {
  MonteCarloWorkerRequest,
  MonteCarloWorkerResponse,
} from '../utils/monteCarloWorker';

export interface MonteCarloGoalPlannerProps {
  onResultUpdate?: (result: MonteCarloResult | null, config: MonteCarloConfig) => void;
}

function formatCompactInr(val: number): string {
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 10_000_000) return `${sign}₹${(abs / 10_000_000).toFixed(2)} Cr`;
  if (abs >= 100_000) return `${sign}₹${(abs / 100_000).toFixed(1)} L`;
  return `${sign}₹${Math.round(abs).toLocaleString('en-IN')}`;
}

export const MonteCarloGoalPlanner: React.FC<MonteCarloGoalPlannerProps> = ({
  onResultUpdate,
}) => {
  const [config, setConfig] = useState<MonteCarloConfig>(DEFAULT_MONTE_CARLO_CONFIG);
  const [result, setResult] = useState<MonteCarloResult | null>(null);
  const [computing, setComputing] = useState<boolean>(false);
  const [durationMs, setDurationMs] = useState<number>(0);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const workerRef = useRef<Worker | null>(null);
  const requestIdRef = useRef<number>(0);
  const configRef = useRef<MonteCarloConfig>(config);
  configRef.current = config;
  const onResultUpdateRef = useRef(onResultUpdate);
  onResultUpdateRef.current = onResultUpdate;

  // Initialize Vite module Web Worker once
  useEffect(() => {
    if (typeof Worker === 'undefined') return;
    try {
      const worker = new Worker(
        new URL('../utils/monteCarloWorker.ts', import.meta.url),
        { type: 'module' }
      );
      worker.onmessage = (event: MessageEvent<MonteCarloWorkerResponse>) => {
        const msg = event.data;
        if (msg.requestId !== requestIdRef.current) return;
        if (msg.result) {
          setResult(msg.result);
          setDurationMs(msg.durationMs);
        } else if (msg.error) {
          const started = performance.now();
          setResult(runMonteCarloSimulation(configRef.current));
          setDurationMs(Math.round(performance.now() - started));
        }
        setComputing(false);
      };
      worker.onerror = () => {
        // Fallback cleanly to synchronous execution if worker fails in restricted environments
        workerRef.current = null;
        const started = performance.now();
        setResult(runMonteCarloSimulation(configRef.current));
        setDurationMs(Math.round(performance.now() - started));
        setComputing(false);
      };
      workerRef.current = worker;
      return () => {
        worker.terminate();
        workerRef.current = null;
      };
    } catch {
      workerRef.current = null;
    }
  }, []);

  // Run simulation via Web Worker (or sync fallback) on debounced config changes
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const reqId = ++requestIdRef.current;
      setComputing(true);
      if (workerRef.current) {
        const payload: MonteCarloWorkerRequest = { requestId: reqId, config };
        workerRef.current.postMessage(payload);
      } else {
        const started = performance.now();
        const syncRes = runMonteCarloSimulation(config);
        setResult(syncRes);
        setDurationMs(Math.round(performance.now() - started));
        setComputing(false);
      }
    }, 90);
    return () => window.clearTimeout(timer);
  }, [config]);

  useEffect(() => {
    onResultUpdateRef.current?.(result, config);
  }, [result, config]);

  const setMode = (mode: MonteCarloMode) => {
    setConfig((prev) => ({
      ...prev,
      mode,
      horizonYears: mode === 'swp' ? Math.max(10, Math.min(40, prev.horizonYears < 10 ? 25 : prev.horizonYears)) : prev.horizonYears,
      initialCorpusInr: mode === 'swp' && prev.initialCorpusInr < 5_000_000 ? 20_000_000 : prev.initialCorpusInr,
    }));
  };

  const applyAllocationPreset = (eq: number, debt: number, gold: number) => {
    setConfig((prev) => ({
      ...prev,
      equity: { ...prev.equity, weightPct: eq },
      debt: { ...prev.debt, weightPct: debt },
      gold: { ...prev.gold, weightPct: gold },
    }));
  };

  // SVG Fan Chart Geometry
  const chartGeometry = useMemo(() => {
    const width = 760;
    const height = 280;
    const pad = { top: 18, right: 20, bottom: 34, left: 74 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    if (!result || result.series.length < 2) {
      return null;
    }
    const series = result.series;
    const maxValRaw = Math.max(
      1,
      ...series.map((s) => s.p90),
      config.mode === 'accumulation' ? config.targetGoalInr ?? 0 : 0
    );
    const maxY = maxValRaw * 1.06;
    const maxMonth = series[series.length - 1].month || 1;

    const xOf = (month: number) => pad.left + (month / maxMonth) * plotW;
    const yOf = (val: number) => pad.top + plotH - (Math.max(0, val) / maxY) * plotH;

    const buildBandPath = (upperKey: 'p90' | 'p75', lowerKey: 'p10' | 'p25') => {
      const topPts = series.map((s) => `${xOf(s.month).toFixed(1)},${yOf(s[upperKey]).toFixed(1)}`);
      const botPts = [...series]
        .reverse()
        .map((s) => `${xOf(s.month).toFixed(1)},${yOf(s[lowerKey]).toFixed(1)}`);
      return `M ${topPts.join(' L ')} L ${botPts.join(' L ')} Z`;
    };

    const buildLinePath = (key: 'p10' | 'p50' | 'p90') =>
      `M ${series.map((s) => `${xOf(s.month).toFixed(1)},${yOf(s[key]).toFixed(1)}`).join(' L ')}`;

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
      val: maxY * frac,
      y: yOf(maxY * frac),
    }));

    const xTickYears: number[] = [];
    const step = config.horizonYears <= 10 ? 2 : config.horizonYears <= 25 ? 5 : 10;
    for (let yr = 0; yr <= config.horizonYears; yr += step) {
      xTickYears.push(yr);
    }
    if (xTickYears[xTickYears.length - 1] !== config.horizonYears) {
      xTickYears.push(config.horizonYears);
    }

    return {
      width,
      height,
      pad,
      plotW,
      plotH,
      maxY,
      maxMonth,
      xOf,
      yOf,
      bandOuter: buildBandPath('p90', 'p10'),
      bandInner: buildBandPath('p75', 'p25'),
      lineMedian: buildLinePath('p50'),
      lineP10: buildLinePath('p10'),
      yTicks,
      xTickYears,
      goalLineY:
        config.mode === 'accumulation' && (config.targetGoalInr ?? 0) > 0
          ? yOf(config.targetGoalInr ?? 0)
          : null,
    };
  }, [result, config.mode, config.targetGoalInr, config.horizonYears]);

  const activePoint =
    result && hoverIdx !== null && result.series[hoverIdx]
      ? result.series[hoverIdx]
      : result?.series[result.series.length - 1] ?? null;

  const primaryProb =
    config.mode === 'accumulation'
      ? result?.goalSuccessProbabilityPct ?? 0
      : result?.survivalProbabilityPct ?? 0;

  const probTone =
    primaryProb >= 80
      ? 'text-emerald-700 dark:text-emerald-400'
      : primaryProb >= 60
        ? 'text-amber-700 dark:text-amber-400'
        : 'text-rose-700 dark:text-rose-400';

  return (
    <div data-testid="monte-carlo-planner" className="space-y-6">
      {/* Header + Mode & Simulation Settings */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3.5">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <TrendingUp className="w-4 h-4 text-slate-700 dark:text-slate-300" />
              <span>Stochastic Monte Carlo Goal &amp; SWP Stress-Test Lab</span>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              Correlated 3-Asset Cholesky Simulation (Equity · Debt · Gold)
              <span className="mx-2">·</span>
              {config.pathsCount.toLocaleString('en-IN')} paths off-main-thread
              {durationMs > 0 && ` (${durationMs}ms)`}
            </p>
          </div>

          {/* Mode Toggle */}
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setMode('accumulation')}
              className={`rounded-md px-3 py-1.5 font-semibold transition-colors ${
                config.mode === 'accumulation'
                  ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Accumulation (SIP)
            </button>
            <button
              type="button"
              onClick={() => setMode('swp')}
              className={`rounded-md px-3 py-1.5 font-semibold transition-colors ${
                config.mode === 'swp'
                  ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Retirement / SWP
            </button>
          </div>
        </div>

        {/* Inputs Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <label className="space-y-1">
            <span className="font-medium text-slate-600 dark:text-slate-400">
              Initial Corpus (₹)
            </span>
            <input
              type="number"
              min={0}
              step={100_000}
              value={config.initialCorpusInr}
              onChange={(e) =>
                setConfig((p) => ({ ...p, initialCorpusInr: Math.max(0, Number(e.target.value || 0)) }))
              }
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-medium tabular-nums text-slate-900 dark:text-slate-100"
            />
          </label>

          {config.mode === 'accumulation' ? (
            <>
              <label className="space-y-1">
                <span className="font-medium text-slate-600 dark:text-slate-400">
                  Monthly SIP (₹)
                </span>
                <input
                  type="number"
                  min={0}
                  step={5000}
                  value={config.monthlySipInr ?? 0}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, monthlySipInr: Math.max(0, Number(e.target.value || 0)) }))
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-medium tabular-nums text-slate-900 dark:text-slate-100"
                />
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-600 dark:text-slate-400">
                  Annual Step-Up (%)
                </span>
                <input
                  type="number"
                  min={0}
                  max={30}
                  step={1}
                  value={config.annualStepUpPct ?? 0}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, annualStepUpPct: Math.max(0, Number(e.target.value || 0)) }))
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-medium tabular-nums text-slate-900 dark:text-slate-100"
                />
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-600 dark:text-slate-400">
                  Target Goal ({config.realTerms ? "Today's ₹" : 'Nominal ₹'})
                </span>
                <input
                  type="number"
                  min={0}
                  step={500_000}
                  value={config.targetGoalInr ?? 0}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, targetGoalInr: Math.max(0, Number(e.target.value || 0)) }))
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-medium tabular-nums text-slate-900 dark:text-slate-100"
                />
              </label>
            </>
          ) : (
            <>
              <label className="space-y-1">
                <span className="font-medium text-slate-600 dark:text-slate-400">
                  Monthly SWP Withdrawal (₹)
                </span>
                <input
                  type="number"
                  min={0}
                  step={5000}
                  value={config.monthlyWithdrawalInr ?? 0}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      monthlyWithdrawalInr: Math.max(0, Number(e.target.value || 0)),
                    }))
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-medium tabular-nums text-slate-900 dark:text-slate-100"
                />
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-600 dark:text-slate-400">
                  Withdrawal Horizon (Years)
                </span>
                <input
                  type="number"
                  min={10}
                  max={40}
                  value={config.horizonYears}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      horizonYears: Math.min(40, Math.max(10, Number(e.target.value || 25))),
                    }))
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-medium tabular-nums text-slate-900 dark:text-slate-100"
                />
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-600 dark:text-slate-400">
                  Inflation Escalation (%)
                </span>
                <input
                  type="number"
                  min={0}
                  max={15}
                  step={0.5}
                  value={config.inflationRatePct}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      inflationRatePct: Math.max(0, Number(e.target.value || 6)),
                    }))
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-medium tabular-nums text-slate-900 dark:text-slate-100"
                />
              </label>
            </>
          )}
        </div>

        {/* Secondary Controls Row: Horizon/Inflation (Accumulation), Asset Mix, Toggles */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 dark:border-slate-800 pt-4 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            {config.mode === 'accumulation' && (
              <>
                <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
                  <span>Horizon</span>
                  <input
                    type="number"
                    min={1}
                    max={40}
                    value={config.horizonYears}
                    onChange={(e) =>
                      setConfig((p) => ({
                        ...p,
                        horizonYears: Math.min(40, Math.max(1, Number(e.target.value || 15))),
                      }))
                    }
                    className="w-16 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-right tabular-nums text-slate-900 dark:text-slate-100"
                  />
                  <span>yrs</span>
                </label>
                <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
                  <span>Inflation</span>
                  <input
                    type="number"
                    min={0}
                    max={15}
                    step={0.5}
                    value={config.inflationRatePct}
                    onChange={(e) =>
                      setConfig((p) => ({
                        ...p,
                        inflationRatePct: Math.max(0, Number(e.target.value || 6)),
                      }))
                    }
                    className="w-16 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-right tabular-nums text-slate-900 dark:text-slate-100"
                  />
                  <span>%</span>
                </label>
              </>
            )}

            <div className="flex items-center gap-1.5">
              <span className="text-slate-500 dark:text-slate-400">Mix:</span>
              <button
                type="button"
                onClick={() => applyAllocationPreset(70, 20, 10)}
                className="rounded border border-slate-200 dark:border-slate-700 px-2 py-1 hover:bg-slate-50 dark:hover:bg-slate-800 tabular-nums"
              >
                70/20/10
              </button>
              <button
                type="button"
                onClick={() => applyAllocationPreset(55, 35, 10)}
                className="rounded border border-slate-200 dark:border-slate-700 px-2 py-1 hover:bg-slate-50 dark:hover:bg-slate-800 tabular-nums"
              >
                55/35/10
              </button>
              <button
                type="button"
                onClick={() => applyAllocationPreset(35, 55, 10)}
                className="rounded border border-slate-200 dark:border-slate-700 px-2 py-1 hover:bg-slate-50 dark:hover:bg-slate-800 tabular-nums"
              >
                35/55/10
              </button>
              <span className="text-slate-400 tabular-nums ml-1">
                ({config.equity.weightPct}% Eq · {config.debt.weightPct}% Debt ·{' '}
                {config.gold.weightPct}% Gold)
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
              <span>Paths</span>
              <select
                value={config.pathsCount}
                onChange={(e) =>
                  setConfig((p) => ({ ...p, pathsCount: Number(e.target.value) }))
                }
                className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 tabular-nums text-slate-900 dark:text-slate-100"
              >
                <option value={1000}>1,000</option>
                <option value={2000}>2,000</option>
                <option value={5000}>5,000</option>
              </select>
            </label>

            <button
              type="button"
              onClick={() => setConfig((p) => ({ ...p, realTerms: !p.realTerms }))}
              className={`rounded-lg border px-2.5 py-1 font-medium transition-colors ${
                config.realTerms
                  ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
              }`}
            >
              {config.realTerms ? "Today's ₹ (Real)" : 'Nominal ₹'}
            </button>

            <button
              type="button"
              onClick={() =>
                setConfig((p) => ({ ...p, enableCrashStress: !p.enableCrashStress }))
              }
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 font-medium transition-colors ${
                config.enableCrashStress
                  ? 'border-rose-600 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>Year-1 Crash (-25%)</span>
            </button>
          </div>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {config.mode === 'accumulation'
              ? 'Goal Success Probability'
              : 'Corpus Survival Probability'}
          </div>
          <div className={`mt-1.5 text-2xl font-bold tabular-nums ${probTone}`}>
            {computing && !result ? '…' : `${primaryProb.toFixed(1)}%`}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {config.enableCrashStress ? 'Includes Year-1 -25% equity shock' : 'Baseline correlated regime'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Median Outcome (P50)
          </div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">
            {result ? formatCompactInr(result.terminal.p50) : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {config.realTerms ? `Deflated at ${config.inflationRatePct}% p.a.` : 'Nominal end-of-horizon value'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Downside Tail (P10) · Upside (P90)
          </div>
          <div className="mt-1.5 text-lg font-bold text-slate-900 dark:text-slate-100 tabular-nums">
            {result
              ? `${formatCompactInr(result.terminal.p10)} – ${formatCompactInr(result.terminal.p90)}`
              : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            Expected μ {result?.portfolioExpectedReturnPct.toFixed(1) ?? '—'}% · σ{' '}
            {result?.portfolioAnnualVolPct.toFixed(1) ?? '—'}%
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {config.mode === 'swp'
              ? 'Safe Monthly SWP (90% Conf.)'
              : 'Total Capital Contributed'}
          </div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">
            {config.mode === 'swp'
              ? result?.safeMonthlyWithdrawal90PctInr !== null &&
                result?.safeMonthlyWithdrawal90PctInr !== undefined
                ? `₹${result.safeMonthlyWithdrawal90PctInr.toLocaleString('en-IN')}/mo`
                : '—'
              : result
                ? formatCompactInr(result.totalContributedOrWithdrawnInr)
                : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {config.mode === 'swp'
              ? result?.medianDepletionYear
                ? `Median depletion: Year ${result.medianDepletionYear}`
                : `Survives full ${config.horizonYears}Y median path`
              : `Over ${config.horizonYears} years with ${config.annualStepUpPct ?? 0}% step-up`}
          </div>
        </div>
      </div>

      {/* Interactive SVG Percentile Fan Chart */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Wealth Percentile Fan Trajectory (P10 · P25 · P50 · P75 · P90)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Hover across the horizon to inspect exact stochastic percentile bands
            </p>
          </div>
          <div className="flex items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400">
            {computing && (
              <span className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400">
                <RefreshCw className="w-3 h-3 animate-spin" />
                Simulating…
              </span>
            )}
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-4 rounded-sm bg-blue-500/20 border border-blue-500/30" />
              P10–P90
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-4 rounded-sm bg-blue-500/40" />
              P25–P75
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-4 bg-blue-600 dark:bg-blue-400" />
              P50 Median
            </span>
          </div>
        </div>

        {/* Active Crosshair Readout Strip */}
        {activePoint && (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 px-3.5 py-2 text-xs tabular-nums">
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              Year {activePoint.year.toFixed(1)}
            </span>
            <span className="text-rose-700 dark:text-rose-400">
              P10: {formatCompactInr(activePoint.p10)}
            </span>
            <span className="text-slate-600 dark:text-slate-300">
              P25: {formatCompactInr(activePoint.p25)}
            </span>
            <span className="font-semibold text-blue-700 dark:text-blue-400">
              P50: {formatCompactInr(activePoint.p50)}
            </span>
            <span className="text-slate-600 dark:text-slate-300">
              P75: {formatCompactInr(activePoint.p75)}
            </span>
            <span className="text-emerald-700 dark:text-emerald-400">
              P90: {formatCompactInr(activePoint.p90)}
            </span>
          </div>
        )}

        {chartGeometry && result ? (
          <div className="w-full overflow-x-auto">
            <svg
              viewBox={`0 0 ${chartGeometry.width} ${chartGeometry.height}`}
              className="w-full h-auto max-h-[310px] select-none"
              onMouseLeave={() => setHoverIdx(null)}
              onMouseMove={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const relX =
                  ((e.clientX - rect.left) / rect.width) * chartGeometry.width;
                const frac = Math.min(
                  1,
                  Math.max(0, (relX - chartGeometry.pad.left) / chartGeometry.plotW)
                );
                const idx = Math.round(frac * (result.series.length - 1));
                setHoverIdx(idx);
              }}
            >
              {/* Horizontal Y Gridlines */}
              {chartGeometry.yTicks.map((tick, i) => (
                <g key={i}>
                  <line
                    x1={chartGeometry.pad.left}
                    y1={tick.y}
                    x2={chartGeometry.width - chartGeometry.pad.right}
                    y2={tick.y}
                    className="stroke-slate-200 dark:stroke-slate-800"
                    strokeWidth={1}
                  />
                  <text
                    x={chartGeometry.pad.left - 8}
                    y={tick.y + 4}
                    textAnchor="end"
                    className="fill-slate-500 dark:fill-slate-400 text-[10px]"
                  >
                    {formatCompactInr(tick.val)}
                  </text>
                </g>
              ))}

              {/* X Axis Labels */}
              {chartGeometry.xTickYears.map((yr) => {
                const x = chartGeometry.xOf(yr * 12);
                return (
                  <text
                    key={yr}
                    x={x}
                    y={chartGeometry.height - 10}
                    textAnchor="middle"
                    className="fill-slate-500 dark:fill-slate-400 text-[10px]"
                  >
                    Yr {yr}
                  </text>
                );
              })}

              {/* Outer P10-P90 Fan Band */}
              <path d={chartGeometry.bandOuter} fill="rgba(37, 99, 235, 0.14)" />
              {/* Inner P25-P75 Fan Band */}
              <path d={chartGeometry.bandInner} fill="rgba(37, 99, 235, 0.28)" />
              {/* Downside P10 Line */}
              <path
                d={chartGeometry.lineP10}
                fill="none"
                stroke="#e11d48"
                strokeWidth={1.25}
                strokeDasharray="4 3"
              />
              {/* Median P50 Curve */}
              <path
                d={chartGeometry.lineMedian}
                fill="none"
                stroke="#2563eb"
                strokeWidth={2.5}
              />

              {/* Target Goal Horizontal Reference Line */}
              {chartGeometry.goalLineY !== null && (
                <g>
                  <line
                    x1={chartGeometry.pad.left}
                    y1={chartGeometry.goalLineY}
                    x2={chartGeometry.width - chartGeometry.pad.right}
                    y2={chartGeometry.goalLineY}
                    stroke="#059669"
                    strokeWidth={1.25}
                    strokeDasharray="5 4"
                  />
                  <text
                    x={chartGeometry.width - chartGeometry.pad.right - 4}
                    y={chartGeometry.goalLineY - 5}
                    textAnchor="end"
                    className="fill-emerald-600 dark:fill-emerald-400 text-[10px] font-semibold"
                  >
                    Target: {formatCompactInr(config.targetGoalInr ?? 0)}
                  </text>
                </g>
              )}

              {/* Hover Vertical Crosshair */}
              {hoverIdx !== null && result.series[hoverIdx] && (
                <g>
                  <line
                    x1={chartGeometry.xOf(result.series[hoverIdx].month)}
                    y1={chartGeometry.pad.top}
                    x2={chartGeometry.xOf(result.series[hoverIdx].month)}
                    y2={chartGeometry.height - chartGeometry.pad.bottom}
                    className="stroke-slate-400 dark:stroke-slate-500"
                    strokeWidth={1}
                    strokeDasharray="3 3"
                  />
                  <circle
                    cx={chartGeometry.xOf(result.series[hoverIdx].month)}
                    cy={chartGeometry.yOf(result.series[hoverIdx].p50)}
                    r={4}
                    fill="#2563eb"
                  />
                </g>
              )}
            </svg>
          </div>
        ) : (
          <div className="flex items-center justify-center h-48 text-xs text-slate-400">
            <Activity className="w-4 h-4 mr-2 animate-pulse" />
            Running Monte Carlo paths…
          </div>
        )}
      </div>

      {/* Footer Simulation Disclaimer */}
      <div className="flex items-start gap-2 text-[11px] text-slate-500 dark:text-slate-400">
        <ShieldCheck className="w-3.5 h-3.5 shrink-0 mt-0.5 text-slate-400" />
        <span>
          Monte Carlo projections are stochastic simulations using correlated log-normal asset-class distributions (seed #{config.seed}). Past market parameters and simulated survival probabilities do not guarantee future returns and do not constitute SEBI-registered investment advice.
        </span>
      </div>
    </div>
  );
};
