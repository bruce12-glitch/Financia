import React, { useMemo, useState } from 'react';
import { ArrowUpDown, Compass, ShieldCheck } from 'lucide-react';
import {
  computeCaptureQuadrantComparison,
  type CaptureQuadrantLabel,
  type FundCaptureRatioResult,
} from '../utils/captureRatioEngine.ts';
import type { DailyNavPoint } from '../utils/rollingReturnsEngine.ts';
import { buildExtendedDailySeries } from '../utils/chartDataAdapter.ts';
import { SCREENER_FUNDS, type ScreenerFundRecord } from '../utils/screenerEngine.ts';

export interface CaptureQuadrantChartProps {
  funds: ScreenerFundRecord[];
}

const DOT_PALETTE = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#0891b2', '#e11d48'];

const BENCHMARK_CHOICES = [
  { symbol: 'NIFTYBEES', name: 'Nifty 50 Proxy (NIFTYBEES)', spot: 274.5, ret: 14.2, vol: 14.8 },
  { symbol: 'GOLDBEES', name: 'Gold ETF Proxy (GOLDBEES)', spot: 68.4, ret: 13.4, vol: 11.2 },
  { symbol: 'SPY', name: 'S&P 500 Proxy (SPY)', spot: 585.0, ret: 13.8, vol: 15.6 },
  { symbol: 'SBIGILT', name: 'Sovereign Gilt Proxy (SBIGILT)', spot: 43.8, ret: 7.8, vol: 4.5 },
];

type SortKey = 'captureRatio' | 'upsideCapturePct' | 'downsideCapturePct';

function quadrantBadgeStyle(quadrant: CaptureQuadrantLabel): string {
  switch (quadrant) {
    case 'Defensive Compounder':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400';
    case 'Aggressive Outperformer':
      return 'border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-400';
    case 'Capital Preserver':
      return 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400';
    case 'Lagging / High-Risk':
      return 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-400';
    default:
      return 'border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400';
  }
}

export const CaptureQuadrantChart: React.FC<CaptureQuadrantChartProps> = ({ funds }) => {
  const [benchSymbol, setBenchSymbol] = useState<string>('NIFTYBEES');
  const [hoveredSymbol, setHoveredSymbol] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>('captureRatio');
  const [sortDesc, setSortDesc] = useState<boolean>(true);

  const selectedBench = useMemo(
    () => BENCHMARK_CHOICES.find((b) => b.symbol === benchSymbol) ?? BENCHMARK_CHOICES[0],
    [benchSymbol]
  );

  const report = useMemo(() => {
    const benchFund = SCREENER_FUNDS.find(
      (f) => f.symbol.toUpperCase() === selectedBench.symbol.toUpperCase()
    );
    const benchDataset = buildExtendedDailySeries({
      symbol: selectedBench.symbol,
      spotPrice: benchFund?.price ?? selectedBench.spot,
      annualReturnPct: selectedBench.ret,
      volatilityPct: selectedBench.vol,
      navOnly: true,
      totalDays: 1200,
    });
    const benchSeries: DailyNavPoint[] = benchDataset.bars.map((b) => ({
      time: b.time,
      close: b.close,
    }));

    const fundInputs = funds.slice(0, 6).map((f) => {
      if (f.symbol.toUpperCase() === selectedBench.symbol.toUpperCase()) {
        return {
          symbol: f.symbol,
          name: f.name,
          series: benchSeries,
        };
      }
      const vol = Math.max(5, Math.min(28, Math.abs(f.keyStats?.maxDrawdown3YPct ?? 15) * 0.85));
      const ann = f.returnsTotal?.['1Y'] ?? 13.5;
      const ds = buildExtendedDailySeries({
        symbol: f.symbol,
        spotPrice: Math.max(1, f.price),
        annualReturnPct: ann,
        volatilityPct: vol,
        navOnly: true,
        totalDays: 1200,
      });
      return {
        symbol: f.symbol,
        name: f.name,
        series: ds.bars.map((b) => ({ time: b.time, close: b.close })),
      };
    });

    return computeCaptureQuadrantComparison({
      benchmarkSymbol: selectedBench.symbol,
      benchmarkName: selectedBench.name,
      benchmarkSeries: benchSeries,
      funds: fundInputs,
    });
  }, [funds, selectedBench]);

  const sortedRows = useMemo(() => {
    const copy = [...report.funds];
    copy.sort((a, b) => {
      const va = a[sortKey] ?? -999;
      const vb = b[sortKey] ?? -999;
      return sortDesc ? vb - va : va - vb;
    });
    return copy;
  }, [report.funds, sortKey, sortDesc]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDesc((prev) => !prev);
    else {
      setSortKey(key);
      setSortDesc(key !== 'downsideCapturePct');
    }
  };

  // Compute responsive SVG coordinate bounds centered cleanly around (100, 100)
  const validPoints = report.funds.filter(
    (f) => f.upsideCapturePct !== null && f.downsideCapturePct !== null
  );
  const allX = validPoints.map((f) => f.downsideCapturePct!);
  const allY = validPoints.map((f) => f.upsideCapturePct!);
  const minBound = Math.min(50, ...allX, ...allY, 80) - 10;
  const maxBound = Math.max(140, ...allX, ...allY, 120) + 10;
  const span = Math.max(40, maxBound - minBound);

  const W = 560;
  const H = 340;
  const PAD = { top: 24, right: 24, bottom: 42, left: 52 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const scaleX = (v: number) => PAD.left + ((v - minBound) / span) * plotW;
  const scaleY = (v: number) => PAD.top + plotH - ((v - minBound) / span) * plotH;

  const crossX = scaleX(100);
  const crossY = scaleY(100);

  const hoveredFund: FundCaptureRatioResult | null = useMemo(
    () => report.funds.find((f) => f.symbol === hoveredSymbol) ?? null,
    [report.funds, hoveredSymbol]
  );

  return (
    <div
      data-testid="capture-quadrant-chart"
      className="p-5 space-y-5 bg-white dark:bg-[#0b1220]"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-[0.07em] text-blue-600 dark:text-blue-400 font-semibold">
            <Compass className="w-3.5 h-3.5" />
            <span>Asymmetric Market Capture Matrix</span>
          </div>
          <h4 className="text-base font-display font-bold text-slate-900 dark:text-white mt-0.5">
            4-Quadrant Upside vs. Downside Capture ({report.funds.length} Compared Schemes)
          </h4>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Monthly compounded capture vs. {selectedBench.name}. Top-left (Up ≥ 100%, Down &lt; 100%) highlights Defensive Compounders.
          </p>
        </div>

        <select
          aria-label="Capture ratio benchmark"
          data-testid="capture-benchmark-select"
          value={benchSymbol}
          onChange={(e) => setBenchSymbol(e.target.value)}
          className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-100 self-start sm:self-auto"
        >
          {BENCHMARK_CHOICES.map((b) => (
            <option key={b.symbol} value={b.symbol}>
              {b.name}
            </option>
          ))}
        </select>
      </div>

      {/* Scatter Plot + Active Hover Callout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-7 rounded-[12px] border border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-900/40 p-3 relative">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="w-full h-auto select-none"
            role="img"
            aria-label="Upside vs Downside Capture 4-Quadrant Scatter Plot"
          >
            {/* Shaded Hero Top-Left Quadrant: Defensive Compounder (Down < 100, Up >= 100) */}
            <rect
              x={PAD.left}
              y={PAD.top}
              width={Math.max(0, crossX - PAD.left)}
              height={Math.max(0, crossY - PAD.top)}
              fill="rgba(16, 185, 129, 0.11)"
            />

            {/* Plot Frame */}
            <rect
              x={PAD.left}
              y={PAD.top}
              width={plotW}
              height={plotH}
              fill="none"
              stroke="currentColor"
              className="text-slate-300 dark:text-slate-700"
              strokeWidth={1}
            />

            {/* 45-degree Parity Line (Up = Down) */}
            <line
              x1={scaleX(minBound)}
              y1={scaleY(minBound)}
              x2={scaleX(maxBound)}
              y2={scaleY(maxBound)}
              stroke="#94a3b8"
              strokeWidth={1}
              strokeDasharray="4 4"
            />

            {/* Benchmark Crosshairs at (100%, 100%) */}
            <line
              x1={crossX}
              y1={PAD.top}
              x2={crossX}
              y2={PAD.top + plotH}
              stroke="#64748b"
              strokeWidth={1.2}
              strokeDasharray="3 3"
            />
            <line
              x1={PAD.left}
              y1={crossY}
              x2={PAD.left + plotW}
              y2={crossY}
              stroke="#64748b"
              strokeWidth={1.2}
              strokeDasharray="3 3"
            />

            {/* Quadrant Corner Labels */}
            <text
              x={PAD.left + 8}
              y={PAD.top + 15}
              className="fill-emerald-700 dark:fill-emerald-400 text-[10px] font-mono font-semibold"
            >
              DEFENSIVE COMPOUNDER (HERO)
            </text>
            <text
              x={PAD.left + plotW - 8}
              y={PAD.top + 15}
              textAnchor="end"
              className="fill-blue-700 dark:fill-blue-400 text-[10px] font-mono font-semibold"
            >
              AGGRESSIVE OUTPERFORMER
            </text>
            <text
              x={PAD.left + 8}
              y={PAD.top + plotH - 8}
              className="fill-amber-700 dark:fill-amber-400 text-[10px] font-mono font-semibold"
            >
              CAPITAL PRESERVER
            </text>
            <text
              x={PAD.left + plotW - 8}
              y={PAD.top + plotH - 8}
              textAnchor="end"
              className="fill-rose-700 dark:fill-rose-400 text-[10px] font-mono font-semibold"
            >
              LAGGING / HIGH-RISK
            </text>

            {/* Benchmark Center Marker */}
            <circle cx={crossX} cy={crossY} r={4} fill="#475569" />
            <text
              x={crossX > PAD.left + plotW - 115 ? crossX - 8 : crossX + 7}
              y={crossY - 6}
              textAnchor={crossX > PAD.left + plotW - 115 ? 'end' : 'start'}
              className="fill-slate-600 dark:fill-slate-400 text-[9.5px] font-mono"
            >
              100/100 Benchmark
            </text>

            {/* Fund Scatter Points */}
            {report.funds.map((fund, idx) => {
              if (fund.downsideCapturePct === null || fund.upsideCapturePct === null) return null;
              const cx = scaleX(fund.downsideCapturePct);
              const cy = scaleY(fund.upsideCapturePct);
              const color = DOT_PALETTE[idx % DOT_PALETTE.length];
              const active = hoveredSymbol === fund.symbol;

              return (
                <g
                  key={fund.symbol}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredSymbol(fund.symbol)}
                  onMouseLeave={() => setHoveredSymbol(null)}
                >
                  <circle
                    cx={cx}
                    cy={cy}
                    r={active ? 9 : 6.5}
                    fill={color}
                    fillOpacity={active ? 0.95 : 0.85}
                    stroke="#ffffff"
                    strokeWidth={2}
                  />
                  <text
                    x={cx}
                    y={cy - 10}
                    textAnchor="middle"
                    className="fill-slate-900 dark:fill-slate-100 text-[10px] font-mono font-bold"
                  >
                    {fund.symbol}
                  </text>
                </g>
              );
            })}

            {/* Axis Labels */}
            <text
              x={PAD.left + plotW / 2}
              y={H - 8}
              textAnchor="middle"
              className="fill-slate-500 dark:fill-slate-400 text-[10.5px] font-mono"
            >
              Downside Capture % (Lower is Better → Left)
            </text>
            <text
              x={15}
              y={PAD.top + plotH / 2}
              textAnchor="middle"
              transform={`rotate(-90 15 ${PAD.top + plotH / 2})`}
              className="fill-slate-500 dark:fill-slate-400 text-[10.5px] font-mono"
            >
              Upside Capture % (Higher is Better ↑)
            </text>
          </svg>

          {/* Compact Hover Readout */}
          {hoveredFund && (
            <div className="mt-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2 tabular-nums">
              <span className="font-semibold text-slate-900 dark:text-white">
                {hoveredFund.symbol} · {hoveredFund.name}
              </span>
              <span className="font-mono text-slate-600 dark:text-slate-300">
                Up {hoveredFund.upsideCapturePct?.toFixed(1) ?? '—'}% · Down{' '}
                {hoveredFund.downsideCapturePct?.toFixed(1) ?? '—'}% · Ratio{' '}
                <strong>{hoveredFund.captureRatio?.toFixed(2) ?? '—'}x</strong>
              </span>
            </div>
          )}
        </div>

        {/* Right 5 Columns: Compact Sortable Summary Table */}
        <div className="lg:col-span-5 rounded-[12px] border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
              Capture Ratio Summary
            </span>
            <span className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
              Click headers to sort
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs tabular-nums">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[10px] font-mono uppercase text-slate-500 dark:text-slate-400">
                  <th className="py-2 px-2.5">Fund</th>
                  <th className="py-2 px-2 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('upsideCapturePct')}
                      className="inline-flex items-center gap-0.5 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                    >
                      <span>Up%</span>
                      <ArrowUpDown className="w-2.5 h-2.5" />
                    </button>
                  </th>
                  <th className="py-2 px-2 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('downsideCapturePct')}
                      className="inline-flex items-center gap-0.5 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                    >
                      <span>Down%</span>
                      <ArrowUpDown className="w-2.5 h-2.5" />
                    </button>
                  </th>
                  <th className="py-2 px-2 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('captureRatio')}
                      className="inline-flex items-center gap-0.5 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                    >
                      <span>Ratio</span>
                      <ArrowUpDown className="w-2.5 h-2.5" />
                    </button>
                  </th>
                  <th className="py-2 px-2.5">Quadrant</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {sortedRows.map((row) => {
                  const origIdx = report.funds.findIndex((f) => f.symbol === row.symbol);
                  const dotColor = DOT_PALETTE[Math.max(0, origIdx) % DOT_PALETTE.length];
                  return (
                    <tr
                      key={row.symbol}
                      onMouseEnter={() => setHoveredSymbol(row.symbol)}
                      onMouseLeave={() => setHoveredSymbol(null)}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-900/50"
                    >
                      <td className="py-2 px-2.5 font-mono font-semibold text-slate-900 dark:text-white">
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: dotColor }}
                          />
                          {row.symbol}
                        </span>
                      </td>
                      <td className="py-2 px-2 text-right font-mono text-emerald-700 dark:text-emerald-400">
                        {row.upsideCapturePct !== null ? `${row.upsideCapturePct.toFixed(1)}%` : '—'}
                      </td>
                      <td className="py-2 px-2 text-right font-mono text-slate-700 dark:text-slate-300">
                        {row.downsideCapturePct !== null ? `${row.downsideCapturePct.toFixed(1)}%` : '—'}
                      </td>
                      <td className="py-2 px-2 text-right font-mono font-bold text-slate-900 dark:text-white">
                        {row.captureRatio !== null ? `${row.captureRatio.toFixed(2)}x` : '—'}
                      </td>
                      <td className="py-2 px-2.5">
                        <span
                          className={`inline-block px-1.5 py-0.5 rounded border text-[10px] font-semibold whitespace-nowrap ${quadrantBadgeStyle(
                            row.quadrant
                          )}`}
                        >
                          {row.quadrant}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="px-3.5 py-2 bg-slate-50/60 dark:bg-slate-900/60 border-t border-slate-200 dark:border-slate-800 text-[10.5px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-slate-400" />
            <span>Capture Ratio &gt; 1.0x indicates stronger upside participation than downside drawdown.</span>
          </div>
        </div>
      </div>
    </div>
  );
};
