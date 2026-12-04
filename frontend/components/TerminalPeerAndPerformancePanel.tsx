import React from 'react';
import {
  ArrowUpRight,
  BarChart3,
  GitCompare,
  Layers,
  Percent,
  Scale,
} from 'lucide-react';
import type { V1FundAnalyticsResponse } from '../services/financiaApiClient';

interface TerminalPeerAndPerformancePanelProps {
  analytics: V1FundAnalyticsResponse | null;
  loading: boolean;
  activeSymbol: string;
  currencyPrefix: string;
  mode?: 'performance' | 'peers' | 'both';
  onInspectPeer: (schemeCode: string) => void;
  onComparePeer: (schemeCode: string) => void;
}

function fmtPct(val: number | null | undefined, signed = true): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const sign = signed && val > 0 ? '+' : '';
  return `${sign}${val.toFixed(2)}%`;
}

function fmtNum(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return val.toFixed(digits);
}

function fmtAumCr(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val) || val <= 0) return '—';
  if (val >= 1000) return `₹${(val / 1000).toFixed(1)}k Cr`;
  return `₹${Math.round(val).toLocaleString('en-IN')} Cr`;
}

function fmtInrCompact(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  if (val >= 100_000) return `₹${(val / 100_000).toFixed(2)} L`;
  return `₹${Math.round(val).toLocaleString('en-IN')}`;
}

export const TerminalPeerAndPerformancePanel: React.FC<TerminalPeerAndPerformancePanelProps> = ({
  analytics,
  loading,
  activeSymbol,
  currencyPrefix,
  mode = 'both',
  onInspectPeer,
  onComparePeer,
}) => {
  if (loading && !analytics) {
    return (
      <div
        data-testid="terminal-analytics-skeleton"
        className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 animate-pulse"
      >
        <div className="h-4 w-56 rounded bg-slate-200 dark:bg-slate-800" />
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          {Array.from({ length: 5 }).map((_, idx) => (
            <div key={idx} className="h-16 rounded-lg bg-slate-100 dark:bg-slate-800/70" />
          ))}
        </div>
      </div>
    );
  }

  if (!analytics) {
    return null;
  }

  const { trailingReturns, riskMetrics, costAnalysis, peerBenchmark } = analytics;

  const sourceLabel =
    analytics.historySource === 'mfapi_live'
      ? 'MFAPI Live NAV Series'
      : analytics.historySource === 'sqlite_nav_master'
      ? 'SQLite nav_master Series'
      : 'AMFI Catalog Snapshot';

  const trailingItems: Array<{ label: string; value: number | null; isCagr?: boolean }> = [
    { label: '1D', value: trailingReturns.d1Pct },
    { label: '1W', value: trailingReturns.w1Pct },
    { label: '1M', value: trailingReturns.m1Pct },
    { label: '3M', value: trailingReturns.m3Pct },
    { label: '6M', value: trailingReturns.m6Pct },
    { label: 'YTD', value: trailingReturns.ytdPct },
    { label: '1Y', value: trailingReturns.y1Pct },
    { label: '3Y CAGR', value: trailingReturns.y3CagrPct, isCagr: true },
    { label: '5Y CAGR', value: trailingReturns.y5CagrPct, isCagr: true },
    { label: 'Inception', value: trailingReturns.inceptionCagrPct, isCagr: true },
  ];

  const showPerformance = mode === 'performance' || mode === 'both';
  const showPeers = mode === 'peers' || mode === 'both';

  return (
    <div className="space-y-5">
      {showPerformance && (
        <section
          data-testid="terminal-trailing-returns-card"
          className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden"
        >
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>Verified Trailing Returns &amp; Realized Risk Profile</span>
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Computed directly from historical NAV observations ({riskMetrics.observationCount.toLocaleString('en-IN')} sessions
                {riskMetrics.startDate && riskMetrics.endDate
                  ? ` · ${riskMetrics.startDate} to ${riskMetrics.endDate}`
                  : ''}
                )
              </p>
            </div>
            <span className="text-[11px] font-mono text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2.5 py-1 rounded-md">
              {sourceLabel}
            </span>
          </div>

          {/* Trailing Returns Horizon Grid */}
          <div className="p-5 space-y-5">
            <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-10 gap-2">
              {trailingItems.map((item) => {
                const isPos = item.value !== null && item.value > 0;
                const isNeg = item.value !== null && item.value < 0;
                return (
                  <div
                    key={item.label}
                    className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 px-2.5 py-2.5 text-center"
                  >
                    <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      {item.label}
                    </div>
                    <div
                      className={`mt-1 text-sm font-mono font-bold tabular-nums ${
                        item.value === null
                          ? 'text-slate-400 dark:text-slate-600'
                          : isPos
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : isNeg
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      {fmtPct(item.value)}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Realized Risk Telemetry Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 pt-1">
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 bg-white dark:bg-slate-900">
                <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
                  Annualized Vol
                </div>
                <div className="mt-1 text-base font-mono font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                  {riskMetrics.annualizedVolatilityPct !== null
                    ? `${riskMetrics.annualizedVolatilityPct.toFixed(2)}%`
                    : '—'}
                </div>
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                  252-day σ
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 bg-white dark:bg-slate-900">
                <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
                  Sharpe Ratio
                </div>
                <div className="mt-1 text-base font-mono font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                  {fmtNum(riskMetrics.sharpeRatio)}
                </div>
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Rf {riskMetrics.riskFreeRatePct.toFixed(1)}% T-Bill
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 bg-white dark:bg-slate-900">
                <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
                  Sortino Ratio
                </div>
                <div className="mt-1 text-base font-mono font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                  {fmtNum(riskMetrics.sortinoRatio)}
                </div>
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Downside risk-adj
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 bg-white dark:bg-slate-900">
                <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
                  Max Drawdown
                </div>
                <div className="mt-1 text-base font-mono font-bold text-rose-600 dark:text-rose-400 tabular-nums">
                  {fmtPct(riskMetrics.maxDrawdownPct, false)}
                </div>
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                  {riskMetrics.maxDrawdownPeakDate && riskMetrics.maxDrawdownTroughDate
                    ? `${riskMetrics.maxDrawdownPeakDate.slice(0, 7)} → ${riskMetrics.maxDrawdownTroughDate.slice(0, 7)}`
                    : 'Peak-to-trough'}
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 bg-white dark:bg-slate-900">
                <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
                  Monthly VaR (95%)
                </div>
                <div className="mt-1 text-base font-mono font-bold text-amber-600 dark:text-amber-400 tabular-nums">
                  {fmtPct(riskMetrics.var95MonthlyPct, false)}
                </div>
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                  21D 5th percentile
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 bg-white dark:bg-slate-900">
                <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
                  Calmar / Win Days
                </div>
                <div className="mt-1 text-base font-mono font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                  {fmtNum(riskMetrics.calmarRatio)}
                  {riskMetrics.positiveDaysPct !== null && (
                    <span className="text-xs font-normal text-slate-500 dark:text-slate-400 ml-1.5">
                      · {riskMetrics.positiveDaysPct.toFixed(0)}%
                    </span>
                  )}
                </div>
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                  CAGR / |MaxDD|
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {showPeers && (
        <section
          data-testid="terminal-peer-benchmark-card"
          className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden"
        >
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Scale className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>
                  Category Peer Cohort &amp; Cost Benchmarking — {peerBenchmark.subCategory}
                </span>
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Factual cross-sectional comparison against {peerBenchmark.cohortSize.toLocaleString('en-IN')}{' '}
                active AMFI schemes in {peerBenchmark.subCategory}. Neutral quantitative data — not investment advice.
              </p>
            </div>

            {costAnalysis.spreadBps !== null && (
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/70 text-xs font-mono tabular-nums">
                <Percent className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span className="text-slate-700 dark:text-slate-200">
                  Direct vs Regular Spread:{' '}
                  <strong className="text-blue-700 dark:text-blue-300">
                    {costAnalysis.spreadBps} bps
                  </strong>
                  {costAnalysis.estimated10YrFeeDiffOn10LInr !== null && (
                    <span className="text-slate-500 dark:text-slate-400">
                      {' '}
                      (~{fmtInrCompact(costAnalysis.estimated10YrFeeDiffOn10LInr)} / ₹10L over 10Y)
                    </span>
                  )}
                </span>
              </div>
            )}
          </div>

          <div className="p-5 space-y-5">
            {/* Scheme vs Category Median Comparison Strip */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {[
                {
                  title: 'Expense Ratio (TER)',
                  schemeVal:
                    costAnalysis.terDirectPct !== null
                      ? `${costAnalysis.terDirectPct.toFixed(2)}%`
                      : costAnalysis.terRegularPct !== null
                      ? `${costAnalysis.terRegularPct.toFixed(2)}%`
                      : '—',
                  medianVal:
                    peerBenchmark.medianTerPct !== null
                      ? `${peerBenchmark.medianTerPct.toFixed(2)}%`
                      : '—',
                  percentile: peerBenchmark.terCostPercentile,
                  percentileLabel: 'Cost efficiency vs peers',
                  barColor: 'bg-emerald-500',
                },
                {
                  title: '3Y Trailing CAGR',
                  schemeVal: fmtPct(trailingReturns.y3CagrPct),
                  medianVal: fmtPct(peerBenchmark.median3yPct),
                  percentile: peerBenchmark.cagr3yPercentile,
                  percentileLabel: '3Y return percentile in category',
                  barColor: 'bg-blue-600',
                },
                {
                  title: 'Sharpe Ratio (Risk-Adj)',
                  schemeVal: fmtNum(riskMetrics.sharpeRatio),
                  medianVal: fmtNum(peerBenchmark.medianSharpe),
                  percentile: peerBenchmark.sharpePercentile,
                  percentileLabel: 'Risk-adjusted standing in category',
                  barColor: 'bg-indigo-500',
                },
              ].map((card) => (
                <div
                  key={card.title}
                  className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-2.5"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">
                      {card.title}
                    </span>
                    {card.percentile !== null && (
                      <span className="font-mono text-[11px] font-semibold text-blue-600 dark:text-blue-400 tabular-nums">
                        P{card.percentile}
                      </span>
                    )}
                  </div>

                  <div className="flex items-baseline justify-between gap-2 font-mono tabular-nums">
                    <div>
                      <div className="text-[10px] uppercase text-slate-500 dark:text-slate-400">
                        This Scheme
                      </div>
                      <div className="text-lg font-bold text-slate-900 dark:text-white">
                        {card.schemeVal}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-[10px] uppercase text-slate-500 dark:text-slate-400">
                        Category Median
                      </div>
                      <div className="text-sm font-semibold text-slate-600 dark:text-slate-300">
                        {card.medianVal}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full rounded-full ${card.barColor}`}
                        style={{
                          width: `${card.percentile !== null ? Math.max(6, Math.min(100, card.percentile)) : 0}%`,
                        }}
                      />
                    </div>
                    <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                      {card.percentile !== null
                        ? `${card.percentileLabel} (${card.percentile}th percentile)`
                        : 'Insufficient peer disclosures for percentile rank'}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Same-Category Peer Schemes Table */}
            {peerBenchmark.peers.length > 0 && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-950/70 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                    <span>Same-Category Schemes in {peerBenchmark.subCategory} (Ordered by Scale)</span>
                  </span>
                  <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    Click Inspect or Compare
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400 bg-white dark:bg-slate-900">
                        <th className="py-2.5 px-3.5">Scheme</th>
                        <th className="py-2.5 px-3 text-right">NAV</th>
                        <th className="py-2.5 px-3 text-right">AUM</th>
                        <th className="py-2.5 px-3 text-right">TER</th>
                        <th className="py-2.5 px-3 text-right">1Y</th>
                        <th className="py-2.5 px-3 text-right">3Y CAGR</th>
                        <th className="py-2.5 px-3 text-right">Sharpe</th>
                        <th className="py-2.5 px-3.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {peerBenchmark.peers.map((peer) => {
                        const isSame = peer.schemeCode.toUpperCase() === activeSymbol.toUpperCase();
                        return (
                          <tr
                            key={peer.schemeCode}
                            className={`transition-colors ${
                              isSame
                                ? 'bg-blue-50/50 dark:bg-blue-950/30'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                            }`}
                          >
                            <td className="py-2.5 px-3.5 max-w-[290px]">
                              <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                                {peer.schemeName}
                              </div>
                              <div className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400 truncate">
                                #{peer.schemeCode} · {peer.amc} · {peer.planType}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums whitespace-nowrap">
                              {currencyPrefix}
                              {peer.nav.toFixed(2)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                              {fmtAumCr(peer.aumCr)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono text-slate-700 dark:text-slate-200 tabular-nums whitespace-nowrap">
                              {peer.terPct !== null ? `${peer.terPct.toFixed(2)}%` : '—'}
                            </td>
                            <td
                              className={`py-2.5 px-3 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                                peer.cagr1y === null
                                  ? 'text-slate-400'
                                  : peer.cagr1y >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {fmtPct(peer.cagr1y)}
                            </td>
                            <td
                              className={`py-2.5 px-3 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                                peer.cagr3y === null
                                  ? 'text-slate-400'
                                  : peer.cagr3y >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {fmtPct(peer.cagr3y)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono text-slate-700 dark:text-slate-200 tabular-nums whitespace-nowrap">
                              {fmtNum(peer.sharpe)}
                            </td>
                            <td className="py-2.5 px-3.5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  data-testid={`peer-inspect-${peer.schemeCode}`}
                                  onClick={() => onInspectPeer(peer.schemeCode)}
                                  className="h-7 px-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-blue-500 text-[11px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <span>Inspect</span>
                                  <ArrowUpRight className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  data-testid={`peer-compare-${peer.schemeCode}`}
                                  onClick={() => onComparePeer(peer.schemeCode)}
                                  className="h-7 px-2 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <GitCompare className="w-3 h-3" />
                                  <span>Compare</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
};
