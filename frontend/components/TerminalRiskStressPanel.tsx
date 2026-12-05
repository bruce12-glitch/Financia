import React, { useMemo } from 'react';
import { Activity, AlertTriangle, ShieldAlert, ShieldCheck } from 'lucide-react';
import { SCREENER_FUNDS, ScreenerFundRecord } from '../utils/screenerEngine';
import { getFundIntelligence } from '../utils/fundIntelligenceEngine';
import {
  buildStressTestScenarios,
  computeInstrumentRiskProfile,
} from '../utils/riskAnalyticsEngine';

interface TerminalRiskStressPanelProps {
  primarySymbol: string;
  comparisonTickers: string[];
  extraFunds?: ScreenerFundRecord[];
  analysisMode: 'single' | 'multi';
  onSelectInstrument?: (symbol: string) => void;
}

export const TerminalRiskStressPanel: React.FC<TerminalRiskStressPanelProps> = ({
  primarySymbol,
  comparisonTickers,
  extraFunds = [],
  analysisMode,
  onSelectInstrument,
}) => {
  const fundUniverse = useMemo(() => {
    const map = new Map<string, ScreenerFundRecord>();
    for (const f of SCREENER_FUNDS) {
      map.set(f.symbol.toUpperCase(), f);
    }
    for (const f of extraFunds) {
      map.set(f.symbol.toUpperCase(), f);
    }
    return Array.from(map.values());
  }, [extraFunds]);

  const primaryFund: ScreenerFundRecord = useMemo(() => {
    const up = primarySymbol.trim().toUpperCase();
    return (
      fundUniverse.find((f) => f.symbol.toUpperCase() === up || f.id.toUpperCase() === up) ||
      SCREENER_FUNDS[0]
    );
  }, [primarySymbol, fundUniverse]);

  const primaryIntel = useMemo(() => getFundIntelligence(primaryFund), [primaryFund]);
  const primaryRisk = useMemo(
    () => computeInstrumentRiskProfile(primaryFund, primaryIntel),
    [primaryFund, primaryIntel]
  );
  const stressScenarios = useMemo(
    () => buildStressTestScenarios(primaryFund, primaryIntel),
    [primaryFund, primaryIntel]
  );

  const basketRiskRows = useMemo(() => {
    if (analysisMode !== 'multi') return [];
    const seen = new Set<string>([primaryFund.symbol.toUpperCase()]);
    const list: ScreenerFundRecord[] = [primaryFund];
    for (const raw of comparisonTickers) {
      const up = raw.trim().toUpperCase();
      if (seen.has(up)) continue;
      const found = fundUniverse.find((f) => f.symbol.toUpperCase() === up || f.id.toUpperCase() === up);
      if (found) {
        list.push(found);
        seen.add(found.symbol.toUpperCase());
      }
    }
    return list.map((f) => ({
      fund: f,
      risk: computeInstrumentRiskProfile(f),
    }));
  }, [analysisMode, primaryFund, comparisonTickers, fundUniverse]);

  const currencyPrefix = primaryFund.currency === 'INR' ? '₹' : '$';

  const tierStyle = (tier: string) => {
    if (tier === 'Low Tail Risk') {
      return 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70';
    }
    if (tier === 'Moderate') {
      return 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/70';
    }
    if (tier === 'Elevated') {
      return 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/70';
    }
    return 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/70';
  };

  const resilienceStyle = (rating: string) => {
    if (rating === 'Defensive') {
      return 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70';
    }
    if (rating === 'Resilient') {
      return 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/70';
    }
    if (rating === 'Moderate Impact') {
      return 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/70';
    }
    return 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/70';
  };

  return (
    <div
      data-testid="terminal-risk-panel"
      className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden shadow-xs"
    >
      {/* Header */}
      <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[11px] font-mono uppercase tracking-[0.08em] text-blue-600 dark:text-blue-400 font-semibold">
            Institutional Tail-Risk &amp; Macro Stress Engine
          </div>
          <h3 className="text-lg font-display font-bold text-slate-900 dark:text-white mt-0.5">
            Value-at-Risk (VaR), Drawdown &amp; Stress Tests — {primaryFund.symbol}
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Blended parametric + empirical historical tail risk calibrated on {primaryFund.name} ({primaryFund.category})
          </p>
        </div>
        <span
          className={`px-3 py-1 rounded-lg border text-xs font-mono font-semibold ${tierStyle(
            primaryRisk.riskTier
          )}`}
        >
          {primaryRisk.riskTier}
        </span>
      </div>

      <div className="p-5 md:p-6 space-y-6">
        {/* 5-Metric Tail-Risk Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
          <div className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 p-4">
            <div className="text-[10.5px] font-mono uppercase text-rose-800 dark:text-rose-300">
              1M VaR (95%)
            </div>
            <div
              data-testid="risk-tab-var95"
              className="text-2xl font-mono font-bold text-rose-600 dark:text-rose-400 tabular-nums mt-1"
            >
              {primaryRisk.var95MonthlyPct.toFixed(2)}%
            </div>
            <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-1 font-mono tabular-nums">
              Loss on 100k: -{currencyPrefix}
              {primaryRisk.worstMonthLossOn100k.toLocaleString('en-US')}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-4">
            <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
              1M CVaR (Expected Shortfall)
            </div>
            <div
              data-testid="risk-tab-cvar95"
              className="text-2xl font-mono font-bold text-rose-700 dark:text-rose-400 tabular-nums mt-1"
            >
              {primaryRisk.cvar95MonthlyPct.toFixed(2)}%
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
              Avg loss in worst 5% tail
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-4">
            <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
              1M VaR (99%)
            </div>
            <div className="text-2xl font-mono font-bold text-rose-800 dark:text-rose-400 tabular-nums mt-1">
              {primaryRisk.var99MonthlyPct.toFixed(2)}%
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
              Annual 95% VaR: {primaryRisk.var95AnnualPct.toFixed(1)}%
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-4">
            <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
              3Y Max Drawdown
            </div>
            <div
              data-testid="risk-tab-maxdd"
              className="text-2xl font-mono font-bold text-rose-600 dark:text-rose-400 tabular-nums mt-1"
            >
              {primaryRisk.maxDrawdown3YPct.toFixed(1)}%
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
              Worst obs. month: {primaryRisk.worstObservedMonthPct.toFixed(1)}%
            </div>
          </div>

          <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 p-4 col-span-2 lg:col-span-1">
            <div className="text-[10.5px] font-mono uppercase text-blue-700 dark:text-blue-300">
              Calmar Ratio
            </div>
            <div
              data-testid="risk-tab-calmar"
              className="text-2xl font-mono font-bold text-blue-700 dark:text-blue-400 tabular-nums mt-1"
            >
              {primaryRisk.calmarRatio.toFixed(2)}
            </div>
            <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-1 font-mono tabular-nums">
              Vol {primaryRisk.volatility3YPct.toFixed(1)}% · Beta {primaryFund.keyStats.beta3Y.toFixed(2)}
            </div>
          </div>
        </div>

        {/* Basket VaR & Drawdown Side-by-Side Comparison when in Multi-Instrument Mode */}
        {basketRiskRows.length > 1 && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <span className="text-xs font-display font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                Active Comparison Basket Tail-Risk Benchmark
              </span>
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                Click any symbol to stress-test it
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
                    <th className="py-2 px-4">Instrument</th>
                    <th className="py-2 px-3 text-right">1M VaR (95%)</th>
                    <th className="py-2 px-3 text-right">1M CVaR (95%)</th>
                    <th className="py-2 px-3 text-right">3Y Max DD</th>
                    <th className="py-2 px-3 text-right">Calmar</th>
                    <th className="py-2 px-4 text-right">Risk Tier</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 font-mono tabular-nums">
                  {basketRiskRows.map(({ fund, risk }) => (
                    <tr
                      key={fund.symbol}
                      className={
                        fund.symbol === primaryFund.symbol
                          ? 'bg-blue-50/70 dark:bg-blue-950/30'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }
                    >
                      <td className="py-2.5 px-4 font-sans">
                        <button
                          type="button"
                          onClick={() => onSelectInstrument?.(fund.symbol)}
                          className="font-mono font-bold text-slate-900 dark:text-slate-100 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer"
                        >
                          {fund.symbol}
                        </button>
                        <span className="text-slate-500 dark:text-slate-400 text-[11px] ml-2">
                          {fund.category}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right font-semibold text-rose-600 dark:text-rose-400">
                        {risk.var95MonthlyPct.toFixed(2)}%
                      </td>
                      <td className="py-2.5 px-3 text-right text-rose-700 dark:text-rose-300">
                        {risk.cvar95MonthlyPct.toFixed(2)}%
                      </td>
                      <td className="py-2.5 px-3 text-right font-semibold text-rose-600 dark:text-rose-400">
                        {risk.maxDrawdown3YPct.toFixed(1)}%
                      </td>
                      <td className="py-2.5 px-3 text-right font-semibold text-blue-700 dark:text-blue-400">
                        {risk.calmarRatio.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-sans">
                        <span
                          className={`px-2 py-0.5 rounded border text-[10.5px] font-semibold ${tierStyle(
                            risk.riskTier
                          )}`}
                        >
                          {risk.riskTier}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 4 Calibrated Macro Stress Test Scenarios */}
        <div>
          <div className="flex items-center justify-between mb-3">
            <h4 className="text-sm font-display font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>Calibrated Macro Stress Test Scenarios ({primaryFund.symbol})</span>
            </h4>
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              Estimated impact on {currencyPrefix}100,000 invested
            </span>
          </div>

          <div
            data-testid="stress-test-grid"
            className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3.5"
          >
            {stressScenarios.map((sc) => {
              const positive = sc.estimatedImpactPct >= 0;
              return (
                <div
                  key={sc.id}
                  data-testid={`stress-card-${sc.id}`}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-4 flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <span className="text-[10.5px] font-mono font-semibold text-slate-500 dark:text-slate-400 uppercase">
                        {sc.regime}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${resilienceStyle(
                          sc.resilienceRating
                        )}`}
                      >
                        {sc.resilienceRating}
                      </span>
                    </div>
                    <div className="text-sm font-display font-bold text-slate-900 dark:text-white">
                      {sc.name}
                    </div>
                    <p className="text-[11.5px] text-slate-600 dark:text-slate-400 leading-relaxed mt-1.5">
                      {sc.shockDescription}
                    </p>
                  </div>

                  <div className="mt-4 pt-3 border-t border-slate-200 dark:border-slate-800 flex items-end justify-between font-mono tabular-nums">
                    <div>
                      <div className="text-[10px] uppercase text-slate-500 dark:text-slate-400">
                        Est. Shock
                      </div>
                      <div
                        className={`text-xl font-bold ${
                          positive
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {positive ? '+' : ''}
                        {sc.estimatedImpactPct.toFixed(1)}%
                      </div>
                    </div>
                    <div className="text-right">
                      <div
                        className={`text-xs font-semibold ${
                          positive
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        {positive ? '+' : '-'}
                        {currencyPrefix}
                        {Math.abs(sc.estimatedLossOn100k).toLocaleString('en-US')}
                      </div>
                      <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                        {sc.recoveryMonthsEst === 0
                          ? 'Hedge gain'
                          : `~${sc.recoveryMonthsEst}m recovery`}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Institutional Methodology Footnote */}
        <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 px-4 py-2.5 flex items-center gap-2 text-[11.5px] text-slate-600 dark:text-slate-300">
          {primaryRisk.calmarRatio >= 1.2 ? (
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
          )}
          <span>
            <strong className="text-slate-900 dark:text-white">Risk Summary:</strong> {primaryFund.symbol} posts a Calmar Ratio of{' '}
            <strong className="font-mono text-slate-900 dark:text-white">{primaryRisk.calmarRatio.toFixed(2)}</strong> with 1M 95% VaR of{' '}
            <strong className="font-mono text-slate-900 dark:text-white">{primaryRisk.var95MonthlyPct.toFixed(2)}%</strong> and 3Y Maximum Drawdown of{' '}
            <strong className="font-mono text-slate-900 dark:text-white">{primaryRisk.maxDrawdown3YPct.toFixed(1)}%</strong>.
          </span>
        </div>
      </div>
    </div>
  );
};
