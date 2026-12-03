import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Code2,
  Copy,
  Download,
  Play,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import type { NormalizedChartDataset } from '../utils/chartDataAdapter';
import {
  DEFAULT_BACKTEST_CONFIG,
  runBacktestParameterSweep,
  runZeroLookaheadBacktest,
  type BacktestAllocationMode,
  type BacktestStrategyConfig,
  type BacktestStrategyId,
  type ParameterSweepResult,
} from '../utils/backtestEngine';
import type { BacktestWorkerRequest, BacktestWorkerResponse } from '../utils/backtestWorker';
import { generatePineScriptV5 } from '../utils/pineExporter';
import { FinanciaProChart } from './charts/FinanciaProChart';
import { SeasonalityHeatmap } from './SeasonalityHeatmap';

export interface TerminalBacktestTabProps {
  symbol: string;
  instrumentName: string;
  dataset: NormalizedChartDataset;
  currencySymbol?: string;
}

const STRATEGY_OPTIONS: Array<{ id: BacktestStrategyId; label: string; subtitle: string }> = [
  { id: 'ema_crossover', label: 'EMA Crossover', subtitle: 'Fast/Slow EMA trend following' },
  { id: 'rsi_mean_reversion', label: 'RSI Mean Reversion', subtitle: 'Oversold entry / overbought exit' },
  { id: 'bollinger_breakout', label: 'Bollinger Mean/Breakout', subtitle: 'Lower band entry / upper exit' },
  { id: 'macd_trend', label: 'MACD Signal Cross', subtitle: '12/26/9 momentum regime' },
  { id: 'buy_and_hold', label: 'Buy & Hold', subtitle: 'Passive benchmark allocation' },
];

function formatMoney(val: number, currencySymbol: string): string {
  if (!Number.isFinite(val)) return '—';
  const sign = val < 0 ? '-' : '';
  const abs = Math.abs(val);
  return `${sign}${currencySymbol}${abs.toLocaleString('en-IN', {
    maximumFractionDigits: 0,
  })}`;
}

function formatPct(val: number, signed = true): string {
  if (!Number.isFinite(val)) return '—';
  return `${signed && val > 0 ? '+' : ''}${val.toFixed(2)}%`;
}

export const TerminalBacktestTab: React.FC<TerminalBacktestTabProps> = ({
  symbol,
  instrumentName,
  dataset,
  currencySymbol = '₹',
}) => {
  const isNavOnly = dataset.kind === 'nav_only';

  const [config, setConfig] = useState<BacktestStrategyConfig>(() => ({
    ...DEFAULT_BACKTEST_CONFIG,
  }));
  const [subView, setSubView] = useState<'backtest' | 'seasonality'>('backtest');
  const [showCostControls, setShowCostControls] = useState<boolean>(false);

  // Web Worker parameter sweep state
  const [sweepRunning, setSweepRunning] = useState<boolean>(false);
  const [sweepResult, setSweepResult] = useState<ParameterSweepResult | null>(null);
  const [sweepError, setSweepError] = useState<string | null>(null);
  const workerRef = useRef<Worker | null>(null);

  // Pine Script v5 Export Modal state
  const [pineModalOpen, setPineModalOpen] = useState<boolean>(false);
  const [pineCopied, setPineCopied] = useState<boolean>(false);

  useEffect(() => {
    return () => {
      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
      }
    };
  }, []);

  // Reset sweep when symbol changes
  useEffect(() => {
    setSweepResult(null);
    setSweepError(null);
  }, [symbol]);

  const result = useMemo(
    () => runZeroLookaheadBacktest(dataset, config),
    [dataset, config]
  );

  const pineCode = useMemo(
    () =>
      generatePineScriptV5({
        symbol,
        instrumentName,
        dataMode: dataset.kind,
        config,
      }),
    [symbol, instrumentName, dataset.kind, config]
  );

  const updateConfig = useCallback(
    <K extends keyof BacktestStrategyConfig>(key: K, value: BacktestStrategyConfig[K]) => {
      setConfig((prev) => ({ ...prev, [key]: value }));
    },
    []
  );

  const handleRunSweep = useCallback(() => {
    setSweepRunning(true);
    setSweepError(null);

    const requestId = `${symbol}-${Date.now()}`;
    try {
      if (typeof Worker !== 'undefined') {
        if (workerRef.current) {
          workerRef.current.terminate();
        }
        const worker = new Worker(
          new URL('../utils/backtestWorker.ts', import.meta.url),
          { type: 'module' }
        );
        workerRef.current = worker;

        worker.onmessage = (ev: MessageEvent<BacktestWorkerResponse>) => {
          if (ev.data.requestId !== requestId) return;
          if (ev.data.error) {
            setSweepError(ev.data.error);
          } else if (ev.data.result) {
            setSweepResult(ev.data.result);
          }
          setSweepRunning(false);
          worker.terminate();
          workerRef.current = null;
        };

        worker.onerror = () => {
          // Graceful main-thread fallback if browser/CSP restricts module workers
          worker.terminate();
          workerRef.current = null;
          const fallback = runBacktestParameterSweep(dataset, config);
          setSweepResult(fallback);
          setSweepRunning(false);
        };

        const payload: BacktestWorkerRequest = {
          requestId,
          dataset,
          baseConfig: config,
        };
        worker.postMessage(payload);
        return;
      }
    } catch {
      // Fall through to synchronous computation
    }

    const fallback = runBacktestParameterSweep(dataset, config);
    setSweepResult(fallback);
    setSweepRunning(false);
  }, [symbol, dataset, config]);

  const handleApplyBestSweep = useCallback(() => {
    if (!sweepResult?.best) return;
    if (sweepResult.strategyId === 'rsi_mean_reversion') {
      setConfig((prev) => ({
        ...prev,
        strategyId: 'rsi_mean_reversion',
        rsiOversold: sweepResult.best!.paramA,
        rsiOverbought: sweepResult.best!.paramB,
      }));
    } else {
      setConfig((prev) => ({
        ...prev,
        strategyId: 'ema_crossover',
        fastEmaPeriod: sweepResult.best!.paramA,
        slowEmaPeriod: sweepResult.best!.paramB,
      }));
    }
  }, [sweepResult]);

  const handleCopyPine = async () => {
    try {
      await navigator.clipboard.writeText(pineCode);
      setPineCopied(true);
      setTimeout(() => setPineCopied(false), 1800);
    } catch {
      // Clipboard blocked in non-secure context
    }
  };

  const handleDownloadPine = () => {
    const blob = new Blob([pineCode], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `financia_${symbol.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}_${config.strategyId}.pine`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const m = result.metrics;
  const totalCostDrag = m.totalFeesPaid + m.totalExitLoadPaid + m.totalTerDragPaid;

  return (
    <div data-testid="terminal-backtest-tab" className="space-y-4">
      {/* Top Institutional Banner */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Activity className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 tracking-tight">
              Zero-Lookahead Quantitative Backtester &amp; Seasonality Lab
            </h2>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
              {symbol}
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-mono px-2 py-0.5 rounded border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300">
              <ShieldCheck className="w-3 h-3" />
              Strict T+1 Execution · Decimal.js HALF_EVEN
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {instrumentName} ·{' '}
            {isNavOnly
              ? 'AMFI Mutual Fund NAV Series (Exit-Load Window + Annual TER Drag)'
              : 'NSE/Exchange OHLCV Series (Brokerage + STT + Stamp Duty + Slippage)'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 p-0.5">
            <button
              type="button"
              onClick={() => setSubView('backtest')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                subView === 'backtest'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Backtester &amp; Equity
            </button>
            <button
              type="button"
              data-testid="backtest-seasonality-subtab"
              onClick={() => setSubView('seasonality')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                subView === 'seasonality'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Seasonality Matrix
            </button>
          </div>

          <button
            type="button"
            data-testid="export-pine-btn"
            onClick={() => setPineModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <Code2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            Export Pine v5
          </button>
        </div>
      </div>

      {subView === 'seasonality' ? (
        <SeasonalityHeatmap
          symbol={symbol}
          instrumentName={instrumentName}
          bars={dataset.bars}
          currencySymbol={currencySymbol}
        />
      ) : (
        <>
          {/* Strategy & Allocation Controls */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {/* Strategy Selector */}
              <label className="block space-y-1">
                <span className="text-[11px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Strategy
                </span>
                <select
                  aria-label="Backtest Strategy"
                  value={config.strategyId}
                  onChange={(e) =>
                    updateConfig('strategyId', e.target.value as BacktestStrategyId)
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-900 dark:text-slate-100"
                >
                  {STRATEGY_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              {/* Allocation Mode */}
              <div className="space-y-1">
                <span className="block text-[11px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Allocation Mode
                </span>
                <div className="grid grid-cols-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 p-0.5">
                  {(['lump_sum', 'sip'] as BacktestAllocationMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => updateConfig('allocationMode', mode)}
                      className={`py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                        config.allocationMode === mode
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {mode === 'lump_sum' ? 'Lump Sum' : 'Monthly SIP'}
                    </button>
                  ))}
                </div>
              </div>

              {/* Initial Capital */}
              <label className="block space-y-1">
                <span className="text-[11px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Initial Capital ({currencySymbol})
                </span>
                <input
                  type="number"
                  min={1000}
                  step={10000}
                  value={config.initialCapital}
                  onChange={(e) =>
                    updateConfig('initialCapital', Math.max(1000, Number(e.target.value) || 100000))
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100"
                />
              </label>

              {/* Conditional Parameter 1 / SIP */}
              {config.allocationMode === 'sip' ? (
                <label className="block space-y-1">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Monthly SIP ({currencySymbol})
                  </span>
                  <input
                    type="number"
                    min={500}
                    step={1000}
                    value={config.monthlySipAmount}
                    onChange={(e) =>
                      updateConfig('monthlySipAmount', Math.max(500, Number(e.target.value) || 5000))
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100"
                  />
                </label>
              ) : config.strategyId === 'ema_crossover' ? (
                <label className="block space-y-1">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Fast / Slow EMA
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="number"
                      min={2}
                      max={100}
                      aria-label="Fast EMA Period"
                      value={config.fastEmaPeriod}
                      onChange={(e) =>
                        updateConfig('fastEmaPeriod', Math.max(2, Number(e.target.value) || 20))
                      }
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100"
                    />
                    <input
                      type="number"
                      min={5}
                      max={250}
                      aria-label="Slow EMA Period"
                      value={config.slowEmaPeriod}
                      onChange={(e) =>
                        updateConfig('slowEmaPeriod', Math.max(5, Number(e.target.value) || 50))
                      }
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </label>
              ) : config.strategyId === 'rsi_mean_reversion' ? (
                <label className="block space-y-1">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    RSI OS / OB
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="number"
                      min={10}
                      max={45}
                      aria-label="RSI Oversold"
                      value={config.rsiOversold}
                      onChange={(e) =>
                        updateConfig('rsiOversold', Math.max(10, Number(e.target.value) || 32))
                      }
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100"
                    />
                    <input
                      type="number"
                      min={55}
                      max={90}
                      aria-label="RSI Overbought"
                      value={config.rsiOverbought}
                      onChange={(e) =>
                        updateConfig('rsiOverbought', Math.max(55, Number(e.target.value) || 70))
                      }
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </label>
              ) : (
                <label className="block space-y-1">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    BB Period / StdDev
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="number"
                      min={5}
                      max={60}
                      value={config.bbPeriod}
                      onChange={(e) =>
                        updateConfig('bbPeriod', Math.max(5, Number(e.target.value) || 20))
                      }
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100"
                    />
                    <input
                      type="number"
                      min={1}
                      max={4}
                      step={0.5}
                      value={config.bbStdDev}
                      onChange={(e) =>
                        updateConfig('bbStdDev', Math.max(1, Number(e.target.value) || 2))
                      }
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </label>
              )}

              {/* Actions */}
              <div className="flex items-end gap-1.5">
                <button
                  type="button"
                  data-testid="run-parameter-sweep-btn"
                  onClick={handleRunSweep}
                  disabled={sweepRunning}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-medium transition-colors cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  {sweepRunning ? 'Sweeping…' : 'Sweep Grid'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowCostControls((v) => !v)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  title="Configure Indian Regulatory Fees & Slippage"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Expandable Indian Cost Parity Controls */}
            {showCostControls && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-4 gap-3">
                {isNavOnly ? (
                  <>
                    <label className="block space-y-1">
                      <span className="text-[10.5px] font-mono uppercase text-slate-500">
                        Annual TER (%)
                      </span>
                      <input
                        type="number"
                        step={0.05}
                        min={0}
                        max={3}
                        value={config.terAnnualPct}
                        onChange={(e) =>
                          updateConfig('terAnnualPct', Math.max(0, Number(e.target.value) || 0))
                        }
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-mono tabular-nums"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[10.5px] font-mono uppercase text-slate-500">
                        Exit Load (%)
                      </span>
                      <input
                        type="number"
                        step={0.25}
                        min={0}
                        max={5}
                        value={config.exitLoadPct}
                        onChange={(e) =>
                          updateConfig('exitLoadPct', Math.max(0, Number(e.target.value) || 0))
                        }
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-mono tabular-nums"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[10.5px] font-mono uppercase text-slate-500">
                        Exit Window (Days)
                      </span>
                      <input
                        type="number"
                        step={30}
                        min={0}
                        max={1095}
                        value={config.exitLoadWindowDays}
                        onChange={(e) =>
                          updateConfig(
                            'exitLoadWindowDays',
                            Math.max(0, Number(e.target.value) || 0)
                          )
                        }
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-mono tabular-nums"
                      />
                    </label>
                  </>
                ) : (
                  <>
                    <label className="block space-y-1">
                      <span className="text-[10.5px] font-mono uppercase text-slate-500">
                        Brokerage (bps)
                      </span>
                      <input
                        type="number"
                        step={1}
                        min={0}
                        value={config.brokerageBps}
                        onChange={(e) =>
                          updateConfig('brokerageBps', Math.max(0, Number(e.target.value) || 0))
                        }
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-mono tabular-nums"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[10.5px] font-mono uppercase text-slate-500">
                        STT (bps)
                      </span>
                      <input
                        type="number"
                        step={1}
                        min={0}
                        value={config.sttBps}
                        onChange={(e) =>
                          updateConfig('sttBps', Math.max(0, Number(e.target.value) || 0))
                        }
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-mono tabular-nums"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[10.5px] font-mono uppercase text-slate-500">
                        Stamp Duty (bps)
                      </span>
                      <input
                        type="number"
                        step={0.5}
                        min={0}
                        value={config.stampDutyBps}
                        onChange={(e) =>
                          updateConfig('stampDutyBps', Math.max(0, Number(e.target.value) || 0))
                        }
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-mono tabular-nums"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[10.5px] font-mono uppercase text-slate-500">
                        Slippage (bps)
                      </span>
                      <input
                        type="number"
                        step={1}
                        min={0}
                        value={config.slippageBps}
                        onChange={(e) =>
                          updateConfig('slippageBps', Math.max(0, Number(e.target.value) || 0))
                        }
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-mono tabular-nums"
                      />
                    </label>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Institutional KPI Strip */}
          <div
            data-testid="backtest-kpi-strip"
            className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5"
          >
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-3">
              <div className="text-[10.5px] font-mono uppercase text-slate-500">Final Equity</div>
              <div className="text-base font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                {formatMoney(m.finalEquity, currencySymbol)}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500">
                Invested {formatMoney(m.totalInvested, currencySymbol)}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-3">
              <div className="text-[10.5px] font-mono uppercase text-slate-500">Strategy CAGR</div>
              <div
                className={`text-base font-mono font-bold tabular-nums mt-0.5 ${
                  m.cagrPct >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {formatPct(m.cagrPct)}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500">
                B&amp;H {formatPct(m.benchmarkCagrPct)} · α {formatPct(m.alphaPct)}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-3">
              <div className="text-[10.5px] font-mono uppercase text-slate-500">Max Drawdown</div>
              <div className="text-base font-mono font-bold tabular-nums text-rose-600 dark:text-rose-400 mt-0.5">
                -{Math.abs(m.maxDrawdownPct).toFixed(2)}%
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500">
                Calmar {m.calmarRatio.toFixed(2)}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-3">
              <div className="text-[10.5px] font-mono uppercase text-slate-500">Sharpe / Sortino</div>
              <div className="text-base font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                {m.sharpeRatio.toFixed(2)} <span className="text-slate-400">/</span>{' '}
                {m.sortinoRatio.toFixed(2)}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500">
                Net Ret {formatPct(m.totalReturnPct)}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-3">
              <div className="text-[10.5px] font-mono uppercase text-slate-500">Win Rate / PF</div>
              <div className="text-base font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                {m.winRatePct.toFixed(1)}% <span className="text-slate-400">·</span>{' '}
                {m.profitFactor.toFixed(2)}x
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500">
                {m.totalTrades} fills ({m.roundTrips} round-trips)
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-3">
              <div className="text-[10.5px] font-mono uppercase text-slate-500">Indian Cost Drag</div>
              <div className="text-base font-mono font-bold tabular-nums text-amber-700 dark:text-amber-400 mt-0.5">
                {formatMoney(totalCostDrag, currencySymbol)}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500">
                {isNavOnly
                  ? `TER ${formatMoney(m.totalTerDragPaid, currencySymbol)} · Load ${formatMoney(m.totalExitLoadPaid, currencySymbol)}`
                  : `Fees ${formatMoney(m.totalFeesPaid, currencySymbol)}`}
              </div>
            </div>
          </div>

          {/* FinanciaProChart with v5 Markers + Equity / Drawdown Panes */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] overflow-hidden">
            <FinanciaProChart
              mode="single"
              symbol={symbol}
              instrumentName={`${instrumentName} · Backtest T+1 Execution`}
              currencySymbol={currencySymbol}
              dataset={dataset}
              timeframe="MAX"
              height={460}
              enableLayoutPersistence={false}
              backtestMarkers={result.markers}
              equityCurve={result.equityCurve}
              benchmarkCurve={result.benchmarkCurve}
              drawdownCurve={result.drawdownCurve}
            />
          </div>

          {/* Web Worker Parameter Sweep Grid */}
          {(sweepResult || sweepError) && (
            <div
              data-testid="parameter-sweep-panel"
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-800 dark:text-slate-200">
                    Parameter Sensitivity Grid ({sweepResult?.paramALabel} ×{' '}
                    {sweepResult?.paramBLabel})
                  </h3>
                </div>
                {sweepResult?.best && (
                  <button
                    type="button"
                    onClick={handleApplyBestSweep}
                    className="px-2.5 py-1 rounded-md border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 transition-colors cursor-pointer"
                  >
                    Apply Optimal ({sweepResult.best.paramA}/{sweepResult.best.paramB} · Sharpe{' '}
                    {sweepResult.best.sharpeRatio.toFixed(2)})
                  </button>
                )}
              </div>

              {sweepError && (
                <div className="text-xs text-rose-600 dark:text-rose-400">{sweepError}</div>
              )}

              {sweepResult && (
                <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                  <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-[10.5px] uppercase text-slate-500">
                        <th className="py-2 px-3">{sweepResult.paramALabel}</th>
                        <th className="py-2 px-3">{sweepResult.paramBLabel}</th>
                        <th className="py-2 px-3 text-right">CAGR</th>
                        <th className="py-2 px-3 text-right">Sharpe</th>
                        <th className="py-2 px-3 text-right">Max DD</th>
                        <th className="py-2 px-3 text-right">Trades</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {[...sweepResult.grid]
                        .sort((a, b) => b.sharpeRatio - a.sharpeRatio)
                        .slice(0, 8)
                        .map((pt, idx) => (
                          <tr
                            key={`${pt.paramA}-${pt.paramB}`}
                            className={
                              idx === 0
                                ? 'bg-emerald-50/60 dark:bg-emerald-950/20 font-semibold'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                            }
                          >
                            <td className="py-1.5 px-3">{pt.paramA}</td>
                            <td className="py-1.5 px-3">{pt.paramB}</td>
                            <td
                              className={`py-1.5 px-3 text-right ${
                                pt.cagrPct >= 0
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {formatPct(pt.cagrPct)}
                            </td>
                            <td className="py-1.5 px-3 text-right">{pt.sharpeRatio.toFixed(2)}</td>
                            <td className="py-1.5 px-3 text-right text-rose-600 dark:text-rose-400">
                              -{Math.abs(pt.maxDrawdownPct).toFixed(1)}%
                            </td>
                            <td className="py-1.5 px-3 text-right">{pt.roundTrips}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Zero-Lookahead Trade Ledger */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-300">
                Execution Audit Ledger ({result.trades.length} Orders)
              </h3>
              <span className="text-[11px] font-mono text-slate-500">
                Signal Close (t) → Next Session Fill (t+1)
              </span>
            </div>

            {result.trades.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-500">
                No strategy orders triggered under the active parameters.
              </div>
            ) : (
              <div className="overflow-x-auto max-h-64 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                  <thead className="sticky top-0 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 text-[10.5px] uppercase text-slate-500">
                    <tr>
                      <th className="py-2 px-3">Side</th>
                      <th className="py-2 px-2">Signal (t)</th>
                      <th className="py-2 px-2">Fill (t+1)</th>
                      <th className="py-2 px-2 text-right">Fill Price</th>
                      <th className="py-2 px-2 text-right">Units</th>
                      <th className="py-2 px-2 text-right">Fees/Load</th>
                      <th className="py-2 px-3 text-right">Realized PnL</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {result.trades.slice(0, 60).map((t) => (
                      <tr key={t.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                        <td className="py-1.5 px-3">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10.5px] font-semibold ${
                              t.side === 'BUY'
                                ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-400'
                                : 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-400'
                            }`}
                          >
                            {t.side}
                          </span>
                        </td>
                        <td className="py-1.5 px-2 text-slate-500">{t.signalTime}</td>
                        <td className="py-1.5 px-2 text-slate-800 dark:text-slate-200 font-medium">
                          {t.executionTime}
                        </td>
                        <td className="py-1.5 px-2 text-right">
                          {currencySymbol}
                          {t.executionPrice.toFixed(2)}
                        </td>
                        <td className="py-1.5 px-2 text-right">{t.units.toFixed(3)}</td>
                        <td className="py-1.5 px-2 text-right text-amber-700 dark:text-amber-400">
                          {currencySymbol}
                          {(t.feesPaid + t.exitLoadPaid).toFixed(2)}
                        </td>
                        <td className="py-1.5 px-3 text-right">
                          {t.realizedPnl === null ? (
                            <span className="text-slate-400">—</span>
                          ) : (
                            <span
                              className={
                                t.realizedPnl >= 0
                                  ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                                  : 'text-rose-600 dark:text-rose-400 font-semibold'
                              }
                            >
                              {t.realizedPnl >= 0 ? '+' : ''}
                              {formatMoney(t.realizedPnl, currencySymbol)}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* Pine Script v5 Export Modal */}
      {pineModalOpen && (
        <div
          data-testid="pine-export-modal"
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0b1220] shadow-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Code2 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  TradingView Pine Script v5 Export
                </h3>
              </div>
              <button
                type="button"
                aria-label="Close Pine Script export modal"
                onClick={() => setPineModalOpen(false)}
                className="p-1 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Generated with <code className="font-mono">process_orders_on_close=false</code> for
                strict zero-lookahead T+1 parity and matching Indian fee/slippage inputs.
              </p>
              <pre className="max-h-80 overflow-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-950 text-slate-100 p-3 text-[11.5px] font-mono leading-relaxed">
                {pineCode}
              </pre>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={handleCopyPine}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {pineCopied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy Script
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadPine}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download .pine
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
