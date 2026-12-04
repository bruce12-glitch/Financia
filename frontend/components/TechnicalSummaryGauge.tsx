import React, { useMemo, useState } from 'react';
import { Activity, Info, Lock, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import type { NormalizedChartDataset } from '../utils/chartDataAdapter';
import {
  evaluateTechnicalSummary,
  type TechnicalGroupSummary,
  type TechnicalIndicatorSignal,
  type TechnicalSummaryVerdict,
} from '../utils/taIndicatorsEngine';

export interface TechnicalSummaryGaugeProps {
  symbol: string;
  instrumentName?: string;
  dataset: NormalizedChartDataset;
  currencySymbol?: string;
  onOpenBacktest?: () => void;
}

function getVerdictStyles(verdict: TechnicalSummaryVerdict): {
  text: string;
  bg: string;
  border: string;
  accent: string;
} {
  switch (verdict) {
    case 'Strong Upward':
      return {
        text: 'text-emerald-700 dark:text-emerald-400',
        bg: 'bg-emerald-50 dark:bg-emerald-950/40',
        border: 'border-emerald-200 dark:border-emerald-800/70',
        accent: '#059669',
      };
    case 'Upward':
      return {
        text: 'text-teal-700 dark:text-teal-400',
        bg: 'bg-teal-50 dark:bg-teal-950/40',
        border: 'border-teal-200 dark:border-teal-800/70',
        accent: '#0d9488',
      };
    case 'Downward':
      return {
        text: 'text-orange-700 dark:text-orange-400',
        bg: 'bg-orange-50 dark:bg-orange-950/40',
        border: 'border-orange-200 dark:border-orange-800/70',
        accent: '#ea580c',
      };
    case 'Strong Downward':
      return {
        text: 'text-rose-700 dark:text-rose-400',
        bg: 'bg-rose-50 dark:bg-rose-950/40',
        border: 'border-rose-200 dark:border-rose-800/70',
        accent: '#e11d48',
      };
    default:
      return {
        text: 'text-slate-700 dark:text-slate-300',
        bg: 'bg-slate-100 dark:bg-slate-800/70',
        border: 'border-slate-200 dark:border-slate-700',
        accent: '#64748b',
      };
  }
}

function getActionBadgeClass(action: TechnicalIndicatorSignal['action']): string {
  if (action === 'Upward') {
    return 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800/60';
  }
  if (action === 'Downward') {
    return 'text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800/60';
  }
  if (action === 'Disabled') {
    return 'text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700';
  }
  return 'text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700';
}

interface RadialDialProps {
  label: string;
  summary: TechnicalGroupSummary;
  primary?: boolean;
}

const RadialDial: React.FC<RadialDialProps> = ({ label, summary, primary = false }) => {
  // Map score [-100, +100] to needle angle [-82deg, +82deg]
  const clamped = Math.max(-100, Math.min(100, summary.score));
  const angleDeg = (clamped / 100) * 82;
  const styles = getVerdictStyles(summary.verdict);

  return (
    <div
      className={`rounded-xl border p-4 flex flex-col items-center justify-between transition-colors ${
        primary
          ? 'border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/70'
          : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0f172a]'
      }`}
    >
      <div className="w-full flex items-center justify-between mb-1">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          {label}
        </span>
        <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
          {summary.score > 0 ? `+${summary.score}` : summary.score}
        </span>
      </div>

      <div className="relative w-full max-w-[190px] flex flex-col items-center">
        <svg
          viewBox="0 0 200 112"
          className="w-full h-auto overflow-visible"
          role="img"
          aria-label={`${label} gauge: ${summary.verdict}, score ${summary.score}`}
        >
          {/* 5 institutional arc zones */}
          <path
            d="M 20 100 A 80 80 0 0 1 43.4 43.4"
            fill="none"
            stroke="#e11d48"
            strokeWidth="10"
            strokeLinecap="butt"
            opacity="0.85"
          />
          <path
            d="M 46.2 40.8 A 80 80 0 0 1 83 21.8"
            fill="none"
            stroke="#f97316"
            strokeWidth="10"
            strokeLinecap="butt"
            opacity="0.82"
          />
          <path
            d="M 86.8 21.1 A 80 80 0 0 1 113.2 21.1"
            fill="none"
            stroke="#94a3b8"
            strokeWidth="10"
            strokeLinecap="butt"
            opacity="0.75"
          />
          <path
            d="M 117 21.8 A 80 80 0 0 1 153.8 40.8"
            fill="none"
            stroke="#14b8a6"
            strokeWidth="10"
            strokeLinecap="butt"
            opacity="0.82"
          />
          <path
            d="M 156.6 43.4 A 80 80 0 0 1 180 100"
            fill="none"
            stroke="#059669"
            strokeWidth="10"
            strokeLinecap="butt"
            opacity="0.9"
          />

          {/* Needle */}
          <g
            transform={`rotate(${angleDeg} 100 100)`}
            style={{ transition: 'transform 380ms cubic-bezier(0.22, 1, 0.36, 1)' }}
          >
            <line
              x1="100"
              y1="100"
              x2="100"
              y2="34"
              stroke="currentColor"
              className="text-slate-900 dark:text-slate-100"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
            <circle cx="100" cy="34" r="3" fill={styles.accent} />
          </g>
          <circle
            cx="100"
            cy="100"
            r="5.5"
            className="fill-slate-900 dark:fill-slate-100"
          />
        </svg>

        <div
          className={`-mt-1 px-2.5 py-0.5 rounded-md border text-xs font-semibold tracking-tight ${styles.text} ${styles.bg} ${styles.border}`}
        >
          {summary.verdict}
        </div>
      </div>

      <div className="w-full grid grid-cols-3 gap-1.5 mt-3 pt-2.5 border-t border-slate-200/80 dark:border-slate-800 text-center">
        <div>
          <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">Downward</div>
          <div className="text-xs font-mono font-semibold tabular-nums text-rose-600 dark:text-rose-400">
            {summary.sell}
          </div>
        </div>
        <div>
          <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">Neutral</div>
          <div className="text-xs font-mono font-semibold tabular-nums text-slate-600 dark:text-slate-300">
            {summary.neutral}
          </div>
        </div>
        <div>
          <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">Upward</div>
          <div className="text-xs font-mono font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
            {summary.buy}
          </div>
        </div>
      </div>
    </div>
  );
};

export const TechnicalSummaryGauge: React.FC<TechnicalSummaryGaugeProps> = ({
  symbol,
  instrumentName,
  dataset,
  currencySymbol = '₹',
  onOpenBacktest,
}) => {
  const [groupFilter, setGroupFilter] = useState<'all' | 'oscillator' | 'moving_average'>('all');
  const [showTable, setShowTable] = useState<boolean>(true);

  const report = useMemo(() => evaluateTechnicalSummary(dataset), [dataset]);

  const filteredIndicators = useMemo(() => {
    if (groupFilter === 'all') return report.indicators;
    return report.indicators.filter((i) => i.group === groupFilter);
  }, [report.indicators, groupFilter]);

  const disabledCount = report.overall.disabled;
  const isNavOnly = report.dataMode === 'nav_only';

  return (
    <section
      data-testid="technical-summary-gauge"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-4 sm:p-5 space-y-4"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Activity className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 tracking-tight">
              Technical Momentum Suite
            </h3>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300">
              {symbol}
            </span>
            <span
              data-testid="ta-datamode-badge"
              className={`inline-flex items-center gap-1 text-[11px] font-mono px-2 py-0.5 rounded border ${
                isNavOnly
                  ? 'border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                  : 'border-emerald-200 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
              }`}
            >
              {isNavOnly ? <Lock className="w-3 h-3" /> : <ShieldCheck className="w-3 h-3" />}
              {isNavOnly ? 'NAV-Only Mode (MF)' : 'Full OHLCV Mode (ETF/Commodity)'}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {instrumentName ? `${instrumentName} · ` : ''}
            {report.barCount.toLocaleString('en-IN')} daily bars evaluated
            {report.latestTime ? ` through ${report.latestTime}` : ''}
            {report.latestClose !== null
              ? ` · Last ${currencySymbol}${report.latestClose.toFixed(2)}`
              : ''}
            {' · '}Statistical indicator consensus only — not investment advice.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {onOpenBacktest && (
            <button
              type="button"
              onClick={onOpenBacktest}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 text-xs font-medium text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors cursor-pointer"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Backtest Signals
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowTable((v) => !v)}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            {showTable ? 'Hide Matrix' : 'Show Matrix'}
          </button>
        </div>
      </div>

      {/* Asset-Class Gating Notice for NAV-only Mutual Funds */}
      {isNavOnly && disabledCount > 0 && (
        <div
          data-testid="ta-nav-gating-notice"
          className="flex items-start gap-2 rounded-lg border border-amber-200/80 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/25 px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
        >
          <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
          <span>
            Strict AMFI NAV integrity active: {disabledCount} OHLCV/volume-dependent indicators
            (Stochastic, CCI, ADX, Williams %R, Awesome Osc, VWMA) are intentionally gated rather
            than fabricated from daily NAV closes.
          </span>
        </div>
      )}

      {/* 3 Radial Gauges */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <RadialDial label="Oscillators" summary={report.oscillators} />
        <RadialDial label="Overall Summary" summary={report.overall} primary />
        <RadialDial label="Moving Averages" summary={report.movingAverages} />
      </div>

      {/* Detailed Indicator Matrix */}
      {showTable && (
        <div className="space-y-2.5 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 p-0.5">
              {(
                [
                  { id: 'all', label: `All (${report.indicators.length})` },
                  {
                    id: 'oscillator',
                    label: `Oscillators (${report.indicators.filter((i) => i.group === 'oscillator').length})`,
                  },
                  {
                    id: 'moving_average',
                    label: `Moving Averages (${report.indicators.filter((i) => i.group === 'moving_average').length})`,
                  },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setGroupFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    groupFilter === tab.id
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              Active Signals: {report.indicators.length - disabledCount} / {report.indicators.length}
            </span>
          </div>

          <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/80 text-[10.5px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-2 pl-3 pr-2 font-semibold">Indicator</th>
                  <th className="py-2 px-2 font-semibold">Family</th>
                  <th className="py-2 px-2 font-semibold text-right">Value</th>
                  <th className="py-2 pl-2 pr-3 font-semibold text-right">Regime</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {filteredIndicators.map((ind) => (
                  <tr
                    key={ind.id}
                    className={
                      ind.action === 'Disabled'
                        ? 'opacity-65 bg-slate-50/40 dark:bg-slate-900/30'
                        : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/40'
                    }
                  >
                    <td className="py-2 pl-3 pr-2 font-medium text-slate-800 dark:text-slate-200">
                      <div>{ind.name}</div>
                      {ind.disabledReason && (
                        <div className="text-[10.5px] font-normal text-slate-500 dark:text-slate-400">
                          {ind.disabledReason}
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-2 text-[11px] font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {ind.group === 'oscillator' ? 'Oscillator' : 'Moving Avg'}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                      {ind.formattedValue}
                    </td>
                    <td className="py-2 pl-2 pr-3 text-right whitespace-nowrap">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded border text-[11px] font-medium ${getActionBadgeClass(
                          ind.action
                        )}`}
                      >
                        {ind.action === 'Disabled' ? 'Gated' : ind.action}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
};
