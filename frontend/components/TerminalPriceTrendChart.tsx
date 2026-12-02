import React, { useMemo, useState } from 'react';
import { TrendingUp, TrendingDown } from 'lucide-react';
import { StockQuote } from '../types/financia';
import {
  buildThirtyDayPerformanceSeries,
  formatCurrency,
  summarizeThirtyDayPerformance,
} from '../utils/stockEngine';
import { normalizeChartSeries } from '../utils/chartDataAdapter.ts';
import { FinanciaProChart } from './charts/FinanciaProChart.tsx';

export type PriceTrendChartType = 'area' | 'line';

interface TerminalPriceTrendChartProps {
  stock: StockQuote;
}

export const TerminalPriceTrendChart: React.FC<TerminalPriceTrendChartProps> = ({ stock }) => {
  const [chartType, setChartType] = useState<PriceTrendChartType>('area');
  const currency: 'USD' | 'INR' = stock.currencyUnit || 'USD';
  const currencySymbol = currency === 'INR' ? '₹' : '$';

  const series = useMemo(
    () =>
      buildThirtyDayPerformanceSeries(
        stock.report.financial_charts.stock_price_4m,
        stock.price,
        stock.ticker
      ),
    [stock.report.financial_charts.stock_price_4m, stock.price, stock.ticker]
  );

  const summary = useMemo(() => summarizeThirtyDayPerformance(series), [series]);
  const isPositiveReturn = summary.returnPct >= 0;

  const compactDataset = useMemo(
    () =>
      normalizeChartSeries(
        series.map((pt) => ({
          time: pt.isoDate,
          open: pt.price,
          high: pt.high,
          low: pt.low,
          close: pt.price,
          volume: pt.volume * 1_000_000,
        })),
        { forceNavOnly: true }
      ),
    [series]
  );

  return (
    <div
      data-testid="terminal-30d-chart-card"
      data-chart-type={chartType}
      data-ticker={stock.ticker}
      className="glass-card-light rounded-[12px] border border-[#e3e8ee] dark:border-slate-800 dark:bg-[#0b1220] p-5"
    >
      {/* Header Row: Title, 30D Return KPI, Area / Baseline Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 mb-4 border-b border-[#F3F4F6] dark:border-slate-800">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-display font-semibold text-[#131722] dark:text-slate-100">
              {stock.ticker} · 30-Day NAV / Spot Trend
            </h3>
            <span
              data-testid="terminal-30d-return"
              className={`inline-flex items-center gap-1 text-xs font-mono font-semibold tabular-nums ${
                isPositiveReturn ? 'text-[#089981]' : 'text-[#F23645]'
              }`}
            >
              {isPositiveReturn ? (
                <TrendingUp className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <TrendingDown className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {isPositiveReturn ? '+' : ''}
              {summary.returnPct.toFixed(2)}% (30D)
            </span>
          </div>
          <p className="text-xs text-[#6B7280] dark:text-slate-400 mt-0.5">
            60 FPS Canvas closing trajectory across the trailing 30 sessions anchored to {stock.ticker}
          </p>
        </div>

        {/* Interactive Graph Type Toggle: Area vs Baseline */}
        <div
          role="group"
          aria-label="30-Day Chart Graph Type"
          className="inline-flex items-center p-1 rounded-lg bg-[#F4F5F7] dark:bg-slate-900 border border-[#E5E7EB] dark:border-slate-800 shrink-0 self-start sm:self-auto"
        >
          <button
            type="button"
            data-testid="trend-mode-area"
            aria-pressed={chartType === 'area'}
            onClick={() => setChartType('area')}
            className={`px-3 py-1 rounded-md text-xs font-mono transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              chartType === 'area'
                ? 'bg-[#131722] dark:bg-slate-100 text-white dark:text-slate-950 font-semibold'
                : 'text-[#4B5563] dark:text-slate-400 hover:text-[#131722] dark:hover:text-white'
            }`}
          >
            Area
          </button>
          <button
            type="button"
            data-testid="trend-mode-line"
            aria-pressed={chartType === 'line'}
            onClick={() => setChartType('line')}
            className={`px-3 py-1 rounded-md text-xs font-mono transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              chartType === 'line'
                ? 'bg-[#131722] dark:bg-slate-100 text-white dark:text-slate-950 font-semibold'
                : 'text-[#4B5563] dark:text-slate-400 hover:text-[#131722] dark:hover:text-white'
            }`}
          >
            Baseline
          </button>
        </div>
      </div>

      {/* 60 FPS Lightweight Charts v5 Canvas Trend */}
      <FinanciaProChart
        key={`${stock.ticker}-${chartType}`}
        mode="single"
        symbol={stock.ticker}
        currencySymbol={currencySymbol}
        dataset={compactDataset}
        timeframe="MAX"
        compact={true}
        defaultSeriesType={chartType === 'area' ? 'area' : 'baseline'}
        height={240}
      />

      {/* 30-Day Period Telemetry Footer */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-4 mt-4 border-t border-[#F3F4F6] dark:border-slate-800">
        <div>
          <div className="text-[11px] text-[#6B7280] dark:text-slate-400">30D Entry Close</div>
          <div className="text-sm font-mono font-semibold text-[#131722] dark:text-slate-100 tabular-nums mt-0.5">
            {formatCurrency(summary.startPrice, 2, currency)}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-[#6B7280] dark:text-slate-400">30D Period High</div>
          <div className="text-sm font-mono font-semibold text-[#089981] tabular-nums mt-0.5">
            {formatCurrency(summary.periodHigh, 2, currency)}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-[#6B7280] dark:text-slate-400">30D Period Low</div>
          <div className="text-sm font-mono font-semibold text-[#F23645] tabular-nums mt-0.5">
            {formatCurrency(summary.periodLow, 2, currency)}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-[#6B7280] dark:text-slate-400">30D Avg Volume</div>
          <div className="text-sm font-mono font-semibold text-[#131722] dark:text-slate-100 tabular-nums mt-0.5">
            {summary.avgVolume.toFixed(1)}M
          </div>
        </div>
      </div>
    </div>
  );
};
