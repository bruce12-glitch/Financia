import React, { useMemo, useState } from 'react';
import { Calendar, TrendingDown, TrendingUp } from 'lucide-react';
import type { NormalizedChartBar } from '../utils/chartDataAdapter';
import {
  computeSeasonalityMatrix,
  MONTH_LABELS,
  type SeasonalityCell,
} from '../utils/seasonalityEngine';

export interface SeasonalityHeatmapProps {
  symbol: string;
  instrumentName?: string;
  bars: ReadonlyArray<NormalizedChartBar>;
  currencySymbol?: string;
}

function getHeatmapCellStyle(returnPct: number | null): string {
  if (returnPct === null) {
    return 'bg-slate-50 dark:bg-slate-900/40 text-slate-400 dark:text-slate-600';
  }
  if (returnPct >= 6) {
    return 'bg-emerald-600/20 dark:bg-emerald-500/25 text-emerald-900 dark:text-emerald-200 font-semibold';
  }
  if (returnPct >= 2.5) {
    return 'bg-emerald-500/15 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300';
  }
  if (returnPct > 0) {
    return 'bg-emerald-500/8 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
  }
  if (returnPct <= -6) {
    return 'bg-rose-600/20 dark:bg-rose-500/25 text-rose-900 dark:text-rose-200 font-semibold';
  }
  if (returnPct <= -2.5) {
    return 'bg-rose-500/15 dark:bg-rose-500/15 text-rose-800 dark:text-rose-300';
  }
  if (returnPct < 0) {
    return 'bg-rose-500/8 dark:bg-rose-500/10 text-rose-700 dark:text-rose-300';
  }
  return 'bg-slate-100/80 dark:bg-slate-800/60 text-slate-700 dark:text-slate-300';
}

function formatSignedPct(val: number | null): string {
  if (val === null) return '—';
  return `${val > 0 ? '+' : ''}${val.toFixed(1)}%`;
}

export const SeasonalityHeatmap: React.FC<SeasonalityHeatmapProps> = ({
  symbol,
  instrumentName,
  bars,
  currencySymbol = '₹',
}) => {
  const matrix = useMemo(() => computeSeasonalityMatrix(bars), [bars]);
  const [selectedCell, setSelectedCell] = useState<SeasonalityCell | null>(null);

  if (matrix.years.length === 0) {
    return (
      <div
        data-testid="seasonality-heatmap"
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-6 text-center text-xs text-slate-500 dark:text-slate-400"
      >
        Insufficient historical bars to compute calendar seasonality for {symbol}.
      </div>
    );
  }

  return (
    <section
      data-testid="seasonality-heatmap"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-4 sm:p-5 space-y-4"
    >
      {/* Header & Key Seasonality KPIs */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 tracking-tight">
              Monthly &amp; Annual Seasonality Matrix
            </h3>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
              {symbol}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {instrumentName ? `${instrumentName} · ` : ''}
            Calendar-month compounded return distribution across {matrix.years.length} year
            {matrix.years.length === 1 ? '' : 's'}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {matrix.bestMonth && (
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/30">
              <TrendingUp className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span className="text-slate-600 dark:text-slate-300">Best:</span>
              <span className="font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                {matrix.bestMonth.label} ({formatSignedPct(matrix.bestMonth.avgReturnPct)})
              </span>
            </div>
          )}
          {matrix.worstMonth && (
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-rose-200 dark:border-rose-800/70 bg-rose-50/70 dark:bg-rose-950/30">
              <TrendingDown className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
              <span className="text-slate-600 dark:text-slate-300">Weakest:</span>
              <span className="font-mono font-semibold tabular-nums text-rose-700 dark:text-rose-300">
                {matrix.worstMonth.label} ({formatSignedPct(matrix.worstMonth.avgReturnPct)})
              </span>
            </div>
          )}
          {matrix.overallWinRatePct !== null && (
            <div className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900">
              <span className="text-slate-500 dark:text-slate-400">Positive Months: </span>
              <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {matrix.overallWinRatePct.toFixed(1)}%
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Heatmap Matrix Table */}
      <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
        <table className="w-full border-collapse text-xs font-mono tabular-nums">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/80 text-[10.5px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <th className="py-2 px-3 text-left font-semibold sticky left-0 bg-slate-50 dark:bg-slate-900/95">
                Year
              </th>
              {MONTH_LABELS.map((m) => (
                <th key={m} className="py-2 px-2 text-right font-semibold min-w-[54px]">
                  {m}
                </th>
              ))}
              <th className="py-2 px-3 text-right font-semibold border-l border-slate-200 dark:border-slate-800 min-w-[68px]">
                Annual
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {matrix.years.map((year) => {
              const cells = matrix.cellsByYear[year] ?? [];
              const annual = matrix.yearlyTotalsPct[year] ?? null;
              return (
                <tr key={year}>
                  <td className="py-2 px-3 font-semibold text-slate-800 dark:text-slate-200 bg-white dark:bg-[#0b1220] sticky left-0">
                    {year}
                  </td>
                  {cells.map((cell) => {
                    const isSelected =
                      selectedCell?.year === cell.year && selectedCell?.month === cell.month;
                    return (
                      <td key={`${cell.year}-${cell.month}`} className="p-0.5">
                        <button
                          type="button"
                          onClick={() => setSelectedCell(cell.returnPct !== null ? cell : null)}
                          className={`w-full py-1.5 px-1.5 rounded text-right text-[11px] transition-all cursor-pointer ${getHeatmapCellStyle(
                            cell.returnPct
                          )} ${
                            isSelected
                              ? 'ring-2 ring-blue-500 dark:ring-blue-400'
                              : 'hover:opacity-85'
                          }`}
                          title={
                            cell.returnPct !== null
                              ? `${MONTH_LABELS[cell.month]} ${cell.year}: ${formatSignedPct(
                                  cell.returnPct
                                )} (${cell.observations} sessions)`
                              : 'No data'
                          }
                        >
                          {formatSignedPct(cell.returnPct)}
                        </button>
                      </td>
                    );
                  })}
                  <td className="py-2 px-3 text-right font-semibold border-l border-slate-200 dark:border-slate-800">
                    <span
                      className={
                        annual === null
                          ? 'text-slate-400'
                          : annual >= 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-700 dark:text-rose-400'
                      }
                    >
                      {formatSignedPct(annual)}
                    </span>
                  </td>
                </tr>
              );
            })}

            {/* Monthly Average Row */}
            <tr className="border-t-2 border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-900/70 font-semibold">
              <td className="py-2 px-3 text-slate-700 dark:text-slate-300 sticky left-0 bg-slate-50 dark:bg-slate-900">
                Avg
              </td>
              {matrix.monthlyStats.map((stat) => (
                <td
                  key={`avg-${stat.month}`}
                  className={`py-2 px-2 text-right text-[11px] ${
                    stat.avgReturnPct === null
                      ? 'text-slate-400'
                      : stat.avgReturnPct >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-rose-700 dark:text-rose-400'
                  }`}
                >
                  {formatSignedPct(stat.avgReturnPct)}
                </td>
              ))}
              <td className="py-2 px-3 text-right border-l border-slate-200 dark:border-slate-800 text-slate-500">
                —
              </td>
            </tr>

            {/* Monthly Win Rate Row */}
            <tr className="bg-slate-50/40 dark:bg-slate-900/40">
              <td className="py-2 px-3 text-slate-500 dark:text-slate-400 sticky left-0 bg-slate-50/90 dark:bg-slate-900/90">
                Win %
              </td>
              {matrix.monthlyStats.map((stat) => (
                <td
                  key={`win-${stat.month}`}
                  className="py-2 px-2 text-right text-[11px] text-slate-600 dark:text-slate-300"
                >
                  {stat.winRatePct !== null ? `${Math.round(stat.winRatePct)}%` : '—'}
                </td>
              ))}
              <td className="py-2 px-3 text-right border-l border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 font-semibold">
                {matrix.overallWinRatePct !== null ? `${Math.round(matrix.overallWinRatePct)}%` : '—'}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Selected Cell Inspector */}
      {selectedCell && selectedCell.returnPct !== null && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-200/80 dark:border-blue-900/60 bg-blue-50/50 dark:bg-blue-950/20 px-3 py-2 text-xs">
          <div className="font-medium text-slate-800 dark:text-slate-200">
            {MONTH_LABELS[selectedCell.month]} {selectedCell.year} Inspection:
            <span
              className={`ml-2 font-mono font-semibold tabular-nums ${
                selectedCell.returnPct >= 0
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-rose-700 dark:text-rose-400'
              }`}
            >
              {formatSignedPct(selectedCell.returnPct)}
            </span>
          </div>
          <div className="font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300">
            Base {currencySymbol}
            {selectedCell.startClose?.toFixed(2) ?? '—'} → Close {currencySymbol}
            {selectedCell.endClose?.toFixed(2) ?? '—'} · {selectedCell.observations} sessions
          </div>
        </div>
      )}
    </section>
  );
};
