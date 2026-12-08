import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
  GitCompare,
  Layers,
  Loader2,
  Plus,
  Search,
  Table2,
} from 'lucide-react';
import {
  SCREENER_FUNDS,
  ScreenerFundRecord,
  ScreenerInstrumentType,
} from '../utils/screenerEngine';
import {
  buildBulkDataCsv,
  buildBulkInstrumentRows,
  BulkSortField,
  computeAggregatedBasketSummary,
  sortBulkInstrumentRows,
} from '../utils/portfolioAllocatorEngine';
import {
  searchV1FundsPaginated,
  V1SearchFundItem,
} from '../services/financiaApiClient';

export interface TerminalBulkDataPanelProps {
  primarySymbol: string;
  comparisonTickers: string[];
  extraFunds?: ScreenerFundRecord[];
  onSelectPrimary: (symbol: string) => void;
  onChangeComparisonTickers: (next: string[]) => void;
  onJumpToCompare: () => void;
  onJumpToAllocator: () => void;
}

const REGISTRY_PAGE_SIZE = 20;

export const TerminalBulkDataPanel: React.FC<TerminalBulkDataPanelProps> = ({
  primarySymbol,
  comparisonTickers,
  extraFunds = [],
  onSelectPrimary,
  onChangeComparisonTickers,
  onJumpToCompare,
  onJumpToAllocator,
}) => {
  const [catalogMode, setCatalogMode] = useState<'amfi' | 'ratios'>('amfi');

  // Ratio Basket Ledger state
  const [scope, setScope] = useState<'all' | 'selected'>('all');
  const [typeFilter, setTypeFilter] = useState<'ALL' | ScreenerInstrumentType>('ALL');
  const [search, setSearch] = useState<string>('');
  const [sortField, setSortField] = useState<BulkSortField>('validationScore');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  // Live AMFI SQLite Registry state
  const [amfiQuery, setAmfiQuery] = useState<string>('');
  const [amfiPlanFilter, setAmfiPlanFilter] = useState<'ALL' | 'Direct' | 'Regular'>('Direct');
  const [amfiTypeFilter, setAmfiTypeFilter] = useState<'ALL' | 'Mutual Fund' | 'ETF' | 'Index Fund'>('ALL');
  const [amfiOffset, setAmfiOffset] = useState<number>(0);
  const [amfiResults, setAmfiResults] = useState<V1SearchFundItem[]>([]);
  const [amfiTotal, setAmfiTotal] = useState<number>(0);
  const [amfiLoading, setAmfiLoading] = useState<boolean>(false);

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

  const selectedSet = useMemo(
    () => new Set([primarySymbol.toUpperCase(), ...comparisonTickers.map((s) => s.toUpperCase())]),
    [primarySymbol, comparisonTickers]
  );

  const basketFunds = useMemo(() => {
    const matched = Array.from(selectedSet)
      .map((sym) => fundUniverse.find((f) => f.symbol.toUpperCase() === sym))
      .filter((f): f is NonNullable<typeof f> => Boolean(f));
    return matched.length > 0 ? matched : SCREENER_FUNDS.slice(0, 3);
  }, [selectedSet, fundUniverse]);

  const basketSummary = useMemo(
    () => computeAggregatedBasketSummary(basketFunds),
    [basketFunds]
  );

  // Live AMFI SQLite query with debounce
  useEffect(() => {
    if (catalogMode !== 'amfi') return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setAmfiLoading(true);
      try {
        const res = await searchV1FundsPaginated({
          q: amfiQuery.trim() || undefined,
          instrumentType:
            amfiTypeFilter === 'Index Fund'
              ? 'Mutual Fund'
              : amfiTypeFilter !== 'ALL'
                ? amfiTypeFilter
                : undefined,
          category: amfiTypeFilter === 'Index Fund' ? 'Index' : undefined,
          planType: amfiPlanFilter !== 'ALL' ? amfiPlanFilter : undefined,
          activeOnly: true,
          limit: REGISTRY_PAGE_SIZE,
          offset: amfiOffset,
        });
        if (!cancelled) {
          setAmfiResults(res.items);
          setAmfiTotal(res.total);
        }
      } catch {
        if (!cancelled) {
          setAmfiResults([]);
          setAmfiTotal(0);
        }
      } finally {
        if (!cancelled) setAmfiLoading(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [catalogMode, amfiQuery, amfiPlanFilter, amfiTypeFilter, amfiOffset]);

  const rows = useMemo(() => {
    const source = scope === 'selected' ? basketFunds : fundUniverse;
    const allRows = buildBulkInstrumentRows(source);
    const q = search.trim().toLowerCase();
    const filtered = allRows.filter((row) => {
      if (typeFilter !== 'ALL' && row.instrumentType !== typeFilter) return false;
      if (!q) return true;
      return (
        row.symbol.toLowerCase().includes(q) ||
        row.name.toLowerCase().includes(q) ||
        row.category.toLowerCase().includes(q) ||
        row.leadManager.toLowerCase().includes(q)
      );
    });
    return sortBulkInstrumentRows(filtered, sortField, sortDir);
  }, [scope, basketFunds, fundUniverse, typeFilter, search, sortField, sortDir]);

  const handleSort = (field: BulkSortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      const ascDefault: BulkSortField[] = ['symbol', 'expenseRatioPct', 'var95MonthlyPct', 'maxDrawdown3YPct'];
      setSortDir(ascDefault.includes(field) ? 'asc' : 'desc');
    }
  };

  const handleToggleBasket = (symbol: string) => {
    const up = symbol.toUpperCase();
    if (up === primarySymbol.toUpperCase()) return;
    if (comparisonTickers.some((s) => s.toUpperCase() === up)) {
      onChangeComparisonTickers(comparisonTickers.filter((s) => s.toUpperCase() !== up));
    } else {
      onChangeComparisonTickers([...comparisonTickers.slice(-4), symbol]);
    }
  };

  const handleExportCsv = () => {
    const csv = buildBulkDataCsv(rows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `financia-bulk-funds-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const renderSortIcon = (field: BulkSortField) => {
    if (sortField !== field) {
      return <ArrowUpDown className="w-3 h-3 text-slate-400 dark:text-slate-500 inline-block ml-1" />;
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-blue-600 dark:text-blue-400 inline-block ml-1" />
    ) : (
      <ArrowDown className="w-3 h-3 text-blue-600 dark:text-blue-400 inline-block ml-1" />
    );
  };

  const totalPages = Math.max(1, Math.ceil(amfiTotal / REGISTRY_PAGE_SIZE));
  const currentPage = Math.floor(amfiOffset / REGISTRY_PAGE_SIZE) + 1;

  return (
    <div data-testid="terminal-bulk-data-panel" className="space-y-5">
      {/* Aggregated Basket Metrics Strip */}
      <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-xs">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 mb-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-[0.07em] text-blue-600 dark:text-blue-400 font-semibold">
              <Database className="w-3.5 h-3.5" />
              <span>
                AMFI Master Catalog &amp; Ratio Ledger ·{' '}
                {amfiTotal > 0 ? `${amfiTotal.toLocaleString('en-IN')} Matching AMFI Schemes` : `${fundUniverse.length} Core Benchmarks`}
              </span>
            </div>
            <h3 className="text-base font-display font-semibold text-slate-900 dark:text-white mt-0.5">
              AMFI Scheme Registry, Quantitative Ratios &amp; Basket Builder
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Query the full SQLite FTS5 AMFI catalog to inspect or compare any Indian mutual fund / ETF, or screen core benchmark ratios ({basketFunds.length} in active basket).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
              <button
                type="button"
                data-testid="catalog-mode-amfi"
                onClick={() => setCatalogMode('amfi')}
                className={`px-2.5 py-1.5 rounded-md text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5 transition-colors ${
                  catalogMode === 'amfi'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Database className="w-3.5 h-3.5" />
                <span>Live AMFI Registry</span>
              </button>
              <button
                type="button"
                data-testid="catalog-mode-ratios"
                onClick={() => setCatalogMode('ratios')}
                className={`px-2.5 py-1.5 rounded-md text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5 transition-colors ${
                  catalogMode === 'ratios'
                    ? 'bg-slate-900 dark:bg-slate-700 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Table2 className="w-3.5 h-3.5" />
                <span>Ratio Ledger ({fundUniverse.length})</span>
              </button>
            </div>
            <button
              type="button"
              onClick={onJumpToCompare}
              className="h-9 px-3.5 rounded-lg bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer border border-slate-800 dark:border-slate-700"
            >
              <GitCompare className="w-3.5 h-3.5 text-sky-400" />
              <span>Compare ({basketFunds.length})</span>
            </button>
            <button
              type="button"
              onClick={onJumpToAllocator}
              className="h-9 px-3.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Allocate %</span>
            </button>
            {catalogMode === 'ratios' && (
              <button
                type="button"
                data-testid="terminal-bulk-export-csv"
                onClick={handleExportCsv}
                className="h-9 px-3.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>Export CSV ({rows.length})</span>
              </button>
            )}
          </div>
        </div>

        {/* Aggregated Active Basket Strip */}
        <div
          data-testid="terminal-bulk-basket-summary"
          className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3"
        >
          <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-3">
            <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
              Active Basket
            </div>
            <div className="text-base font-mono font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
              {basketSummary.count} funds
            </div>
            <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
              {basketSummary.mfCount} MF · {basketSummary.etfCount} ETF
            </div>
          </div>
          <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-3">
            <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
              Avg 1Y Return
            </div>
            <div className="text-base font-mono font-bold text-emerald-600 dark:text-emerald-400 tabular-nums mt-0.5">
              {basketSummary.avgReturn1YPct >= 0 ? '+' : ''}
              {basketSummary.avgReturn1YPct.toFixed(2)}%
            </div>
            <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
              3Y avg: {basketSummary.avgReturn3YPct.toFixed(1)}%
            </div>
          </div>
          <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-3">
            <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
              Avg Expense TER
            </div>
            <div className="text-base font-mono font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
              {basketSummary.avgExpenseRatioPct.toFixed(2)}%
            </div>
            <div className="text-[10.5px] text-slate-500 dark:text-slate-400">Direct plan drag</div>
          </div>
          <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-3">
            <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
              Avg Sharpe 3Y
            </div>
            <div className="text-base font-mono font-bold text-blue-600 dark:text-blue-400 tabular-nums mt-0.5">
              {basketSummary.avgSharpe3Y.toFixed(2)}
            </div>
            <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
              Score {basketSummary.avgValidationScore.toFixed(0)}/100
            </div>
          </div>
          <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-3">
            <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
              Avg 1M VaR 95%
            </div>
            <div className="text-base font-mono font-bold text-rose-600 dark:text-rose-400 tabular-nums mt-0.5">
              {basketSummary.avgVar95MonthlyPct.toFixed(2)}%
            </div>
            <div className="text-[10.5px] text-slate-500 dark:text-slate-400">Monthly tail loss</div>
          </div>
          <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-3">
            <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
              Avg 3Y Max DD
            </div>
            <div className="text-base font-mono font-bold text-rose-600 dark:text-rose-400 tabular-nums mt-0.5">
              {basketSummary.avgMaxDrawdown3YPct.toFixed(1)}%
            </div>
            <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
              Avg Calmar: {basketSummary.avgCalmarRatio.toFixed(2)}
            </div>
          </div>
        </div>
      </div>

      {/* MODE 1: LIVE AMFI SQLITE REGISTRY (11,500+ SCHEMES) */}
      {catalogMode === 'amfi' && (
        <div
          data-testid="amfi-live-registry-table"
          className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden shadow-xs"
        >
          <div className="px-4 py-3 bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <label htmlFor="amfi-registry-search" className="sr-only">
                  Search live AMFI scheme registry
                </label>
                <input
                  id="amfi-registry-search"
                  data-testid="amfi-registry-search"
                  type="text"
                  value={amfiQuery}
                  onChange={(e) => {
                    setAmfiQuery(e.target.value);
                    setAmfiOffset(0);
                  }}
                  placeholder="Search 11,500+ AMFI schemes, AMC, ISIN, code..."
                  className="h-8 pl-8 pr-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-500 w-72"
                />
              </div>

              <div className="inline-flex items-center p-0.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700">
                {(['ALL', 'Direct', 'Regular'] as const).map((plan) => (
                  <button
                    key={plan}
                    type="button"
                    onClick={() => {
                      setAmfiPlanFilter(plan);
                      setAmfiOffset(0);
                    }}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                      amfiPlanFilter === plan
                        ? 'bg-slate-900 dark:bg-slate-700 text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {plan === 'ALL' ? 'All Plans' : plan}
                  </button>
                ))}
              </div>

              <div className="inline-flex items-center p-0.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700">
                {(['ALL', 'Mutual Fund', 'ETF', 'Index Fund'] as const).map((tp) => (
                  <button
                    key={tp}
                    type="button"
                    onClick={() => {
                      setAmfiTypeFilter(tp);
                      setAmfiOffset(0);
                    }}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                      amfiTypeFilter === tp
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {tp === 'ALL' ? 'All Types' : tp === 'Mutual Fund' ? 'MFs' : tp}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
              {amfiLoading && <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500" />}
              <span>
                {amfiTotal.toLocaleString('en-IN')} active schemes · Page {currentPage} of {totalPages}
              </span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[960px]">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[10.5px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pl-4 pr-2 font-semibold">Code</th>
                  <th className="py-2.5 px-2 font-semibold">Scheme &amp; AMC</th>
                  <th className="py-2.5 px-2 font-semibold">Category</th>
                  <th className="py-2.5 px-2 font-semibold">Plan</th>
                  <th className="py-2.5 px-2 font-semibold text-right">Latest NAV</th>
                  <th className="py-2.5 px-2 font-semibold text-right">TER</th>
                  <th className="py-2.5 px-2 font-semibold text-right">1Y / 3Y CAGR</th>
                  <th className="py-2.5 pl-2 pr-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
                {amfiResults.length === 0 && !amfiLoading ? (
                  <tr>
                    <td
                      colSpan={8}
                      className="py-10 text-center text-slate-500 dark:text-slate-400"
                    >
                      No matching AMFI schemes found for &ldquo;{amfiQuery}&rdquo;. Try searching by AMC name (e.g., HDFC, Parag Parikh, SBI, Nippon) or 6-digit scheme code.
                    </td>
                  </tr>
                ) : (
                  amfiResults.map((item) => {
                    const isPrimary = item.scheme_code === primarySymbol;
                    const inBasket = selectedSet.has(item.scheme_code.toUpperCase());
                    return (
                      <tr
                        key={item.scheme_code}
                        data-testid={`amfi-catalog-row-${item.scheme_code}`}
                        className={`transition-colors ${
                          isPrimary
                            ? 'bg-blue-50/70 dark:bg-blue-950/30'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="py-2.5 pl-4 pr-2 font-mono font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          #{item.scheme_code}
                        </td>
                        <td className="py-2.5 px-2 max-w-[320px]">
                          <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {item.scheme_name}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {item.amc}
                            {item.isin ? ` · ${item.isin}` : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-2 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {item.sub_category || item.asset_class}
                        </td>
                        <td className="py-2.5 px-2 whitespace-nowrap">
                          <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                            {item.plan_type} · {item.option_type}
                          </span>
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                          <div className="font-semibold text-slate-900 dark:text-white">
                            ₹{Number(item.nav || 0).toFixed(4)}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">
                            {item.nav_date}
                          </div>
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {typeof item.ter_direct === 'number'
                            ? `${item.ter_direct.toFixed(2)}%`
                            : typeof item.ter_regular === 'number'
                              ? `${item.ter_regular.toFixed(2)}%`
                              : '—'}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                          <span
                            className={
                              typeof item.cagr_1y === 'number' && item.cagr_1y >= 0
                                ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                                : typeof item.cagr_1y === 'number'
                                  ? 'text-rose-600 dark:text-rose-400 font-semibold'
                                  : 'text-slate-400'
                            }
                          >
                            {typeof item.cagr_1y === 'number' ? `${item.cagr_1y.toFixed(1)}%` : '—'}
                          </span>
                          <span className="text-slate-400 mx-1">/</span>
                          <span className="text-slate-700 dark:text-slate-300">
                            {typeof item.cagr_3y === 'number' ? `${item.cagr_3y.toFixed(1)}%` : '—'}
                          </span>
                        </td>
                        <td className="py-2.5 pl-2 pr-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onSelectPrimary(item.scheme_code)}
                              className={`h-7 px-2.5 rounded-md text-[11px] font-semibold cursor-pointer border transition-colors ${
                                isPrimary
                                  ? 'bg-blue-600 text-white border-blue-600'
                                  : 'bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500 hover:text-blue-600 dark:hover:text-blue-400'
                              }`}
                            >
                              {isPrimary ? 'Active' : 'Open'}
                            </button>
                            <button
                              type="button"
                              disabled={isPrimary}
                              onClick={() => handleToggleBasket(item.scheme_code)}
                              className={`h-7 px-2 rounded-md text-[11px] font-semibold cursor-pointer border inline-flex items-center gap-1 disabled:opacity-50 ${
                                inBasket && !isPrimary
                                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-blue-500'
                              }`}
                            >
                              <Plus className="w-3 h-3" />
                              <span>{inBasket && !isPrimary ? 'Added' : 'Compare'}</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer */}
          <div className="px-4 py-3 bg-slate-50 dark:bg-slate-950/60 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
              Showing {amfiTotal === 0 ? 0 : amfiOffset + 1}–{Math.min(amfiTotal, amfiOffset + amfiResults.length)} of{' '}
              {amfiTotal.toLocaleString('en-IN')}
            </span>
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                disabled={amfiOffset === 0 || amfiLoading}
                onClick={() => setAmfiOffset((o) => Math.max(0, o - REGISTRY_PAGE_SIZE))}
                className="h-7 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Prev</span>
              </button>
              <button
                type="button"
                disabled={amfiOffset + REGISTRY_PAGE_SIZE >= amfiTotal || amfiLoading}
                onClick={() => setAmfiOffset((o) => o + REGISTRY_PAGE_SIZE)}
                className="h-7 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODE 2: RATIO BASKET LEDGER (Sortable Core Benchmarks + Hydrated Schemes) */}
      {catalogMode === 'ratios' && (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden shadow-xs">
          <div className="px-4 py-3 bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <label htmlFor="terminal-bulk-search" className="sr-only">
                  Filter bulk fund dataset
                </label>
                <input
                  id="terminal-bulk-search"
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter symbol, manager, category..."
                  className="h-8 pl-8 pr-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-500 w-56"
                />
              </div>

              <div className="inline-flex items-center p-0.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700">
                {(['all', 'selected'] as const).map((sc) => (
                  <button
                    key={sc}
                    type="button"
                    onClick={() => setScope(sc)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                      scope === sc
                        ? 'bg-slate-900 dark:bg-slate-700 text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {sc === 'all' ? `All (${fundUniverse.length})` : `Basket (${basketFunds.length})`}
                  </button>
                ))}
              </div>

              <div className="inline-flex items-center p-0.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700">
                {(['ALL', 'Mutual Fund', 'ETF'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTypeFilter(t)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                      typeFilter === t
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {t === 'ALL' ? 'All Types' : t === 'Mutual Fund' ? 'MFs' : 'ETFs'}
                  </button>
                ))}
              </div>
            </div>

            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              Showing {rows.length} rows · Click any column header to sort
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[1140px]">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[10.5px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pl-4 pr-2 font-semibold w-10">Pick</th>
                  <th className="py-2.5 px-2 font-semibold">
                    <button type="button" onClick={() => handleSort('symbol')} className="inline-flex items-center cursor-pointer hover:text-slate-900 dark:hover:text-white">
                      Instrument {renderSortIcon('symbol')}
                    </button>
                  </th>
                  <th className="py-2.5 px-2 font-semibold">Manager</th>
                  <th className="py-2.5 px-2 font-semibold text-right">
                    <button type="button" onClick={() => handleSort('price')} className="inline-flex items-center justify-end cursor-pointer hover:text-slate-900 dark:hover:text-white">
                      Price/NAV {renderSortIcon('price')}
                    </button>
                  </th>
                  <th className="py-2.5 px-2 font-semibold text-right">
                    <button type="button" onClick={() => handleSort('aumSortUsdB')} className="inline-flex items-center justify-end cursor-pointer hover:text-slate-900 dark:hover:text-white">
                      AUM {renderSortIcon('aumSortUsdB')}
                    </button>
                  </th>
                  <th className="py-2.5 px-2 font-semibold text-right">
                    <button type="button" onClick={() => handleSort('expenseRatioPct')} className="inline-flex items-center justify-end cursor-pointer hover:text-slate-900 dark:hover:text-white">
                      TER {renderSortIcon('expenseRatioPct')}
                    </button>
                  </th>
                  <th className="py-2.5 px-2 font-semibold text-right">
                    <button type="button" onClick={() => handleSort('return1YPct')} className="inline-flex items-center justify-end cursor-pointer hover:text-slate-900 dark:hover:text-white">
                      1Y % {renderSortIcon('return1YPct')}
                    </button>
                  </th>
                  <th className="py-2.5 px-2 font-semibold text-right">
                    <button type="button" onClick={() => handleSort('return3YPct')} className="inline-flex items-center justify-end cursor-pointer hover:text-slate-900 dark:hover:text-white">
                      3Y % {renderSortIcon('return3YPct')}
                    </button>
                  </th>
                  <th className="py-2.5 px-2 font-semibold text-right">
                    <button type="button" onClick={() => handleSort('sharpe3Y')} className="inline-flex items-center justify-end cursor-pointer hover:text-slate-900 dark:hover:text-white">
                      Sharpe {renderSortIcon('sharpe3Y')}
                    </button>
                  </th>
                  <th className="py-2.5 px-2 font-semibold text-right">
                    <button type="button" onClick={() => handleSort('sortino3Y')} className="inline-flex items-center justify-end cursor-pointer hover:text-slate-900 dark:hover:text-white">
                      Sortino {renderSortIcon('sortino3Y')}
                    </button>
                  </th>
                  <th className="py-2.5 px-2 font-semibold text-right">
                    <button type="button" onClick={() => handleSort('var95MonthlyPct')} className="inline-flex items-center justify-end cursor-pointer hover:text-slate-900 dark:hover:text-white">
                      VaR 95% {renderSortIcon('var95MonthlyPct')}
                    </button>
                  </th>
                  <th className="py-2.5 px-2 font-semibold text-right">
                    <button type="button" onClick={() => handleSort('maxDrawdown3YPct')} className="inline-flex items-center justify-end cursor-pointer hover:text-slate-900 dark:hover:text-white">
                      Max DD {renderSortIcon('maxDrawdown3YPct')}
                    </button>
                  </th>
                  <th className="py-2.5 px-2 font-semibold text-right">
                    <button type="button" onClick={() => handleSort('validationScore')} className="inline-flex items-center justify-end cursor-pointer hover:text-slate-900 dark:hover:text-white">
                      Score {renderSortIcon('validationScore')}
                    </button>
                  </th>
                  <th className="py-2.5 pl-2 pr-4 font-semibold text-right">Focus</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
                {rows.map((row) => {
                  const isPrimary = row.symbol.toUpperCase() === primarySymbol.toUpperCase();
                  const inBasket = selectedSet.has(row.symbol.toUpperCase());
                  return (
                    <tr
                      key={row.symbol}
                      data-testid={`terminal-bulk-row-${row.symbol}`}
                      className={`transition-colors ${
                        isPrimary
                          ? 'bg-blue-50/70 dark:bg-blue-950/30'
                          : inBasket
                            ? 'bg-slate-50/70 dark:bg-slate-800/30'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="py-2.5 pl-4 pr-2">
                        <input
                          type="checkbox"
                          checked={inBasket}
                          disabled={isPrimary}
                          onChange={() => handleToggleBasket(row.symbol)}
                          aria-label={`Include ${row.symbol} in active comparison basket`}
                          className="w-3.5 h-3.5 accent-blue-600 cursor-pointer disabled:opacity-60"
                        />
                      </td>
                      <td className="py-2.5 px-2">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                            {row.symbol}
                          </span>
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                            {row.instrumentType === 'Mutual Fund' ? 'MF' : 'ETF'}
                          </span>
                          {isPrimary && (
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-blue-600 text-white">
                              PRIMARY
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[205px]">
                          {row.name}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-slate-700 dark:text-slate-300 truncate max-w-[130px]">
                        {row.leadManager}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {row.currency === 'INR' ? '₹' : '$'}
                          {row.price.toFixed(2)}
                        </div>
                        <div
                          className={`text-[10.5px] ${
                            row.changePct >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {row.changePct >= 0 ? '+' : ''}
                          {row.changePct.toFixed(2)}%
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {row.aumLabel}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {row.expenseRatioPct.toFixed(2)}%
                      </td>
                      <td
                        className={`py-2.5 px-2 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                          row.return1YPct >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {row.return1YPct >= 0 ? '+' : ''}
                        {row.return1YPct.toFixed(1)}%
                      </td>
                      <td
                        className={`py-2.5 px-2 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                          row.return3YPct >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {row.return3YPct >= 0 ? '+' : ''}
                        {row.return3YPct.toFixed(1)}%
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono font-semibold tabular-nums text-blue-600 dark:text-blue-400 whitespace-nowrap">
                        {row.sharpe3Y.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {row.sortino3Y.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono font-semibold tabular-nums text-rose-600 dark:text-rose-400 whitespace-nowrap">
                        {row.var95MonthlyPct.toFixed(2)}%
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono font-semibold tabular-nums text-rose-600 dark:text-rose-400 whitespace-nowrap">
                        {row.maxDrawdown3YPct.toFixed(1)}%
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono font-bold tabular-nums text-slate-900 dark:text-white whitespace-nowrap">
                        {row.validationScore}
                      </td>
                      <td className="py-2.5 pl-2 pr-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onSelectPrimary(row.symbol)}
                          className="h-7 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-blue-500 hover:text-blue-600 dark:hover:text-blue-400 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                        >
                          {isPrimary ? 'Active' : 'Set Primary'}
                        </button>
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
  );
};
