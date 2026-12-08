import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { flexRender, type SortingState } from '@tanstack/react-table';
import {
  getCoreRowModel,
  getSortedRowModel,
  legacyCreateColumnHelper,
  useLegacyTable,
} from '@tanstack/react-table/legacy';
import {
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Database,
  ExternalLink,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import {
  refreshV1FundNav,
  searchV1FundsPaginated,
  type V1SearchFundItem,
} from '../services/financiaApiClient';
import { AdminHygieneGatewayPanel } from './AdminHygieneGatewayPanel';

export interface FullUniverseScreenerTableProps {
  onInspectDossier: (row: V1SearchFundItem) => void;
  onOpenTerminal?: (schemeCode: string) => void;
}

const columnHelper = legacyCreateColumnHelper<V1SearchFundItem>();

const SEBI_CATEGORY_FILTERS = [
  'ALL',
  'Flexi Cap',
  'Large Cap',
  'Mid Cap',
  'Small Cap',
  'ELSS',
  'Index',
  'Corporate Bond',
  'Liquid',
  'Gilt',
  'Hybrid',
  'Gold',
] as const;

/**
 * Institutional Full-Universe Screener Table powered by @tanstack/react-table.
 * Streams server-paginated results directly from the hydrated 11,500+ AMFI SQLite FTS5 catalog.
 * Strictly non-advisory: factual AMFI NAV, AUM, TER, and SEBI category data only.
 */
export const FullUniverseScreenerTable: React.FC<FullUniverseScreenerTableProps> = ({
  onInspectDossier,
  onOpenTerminal,
}) => {
  const [query, setQuery] = useState<string>('');
  const [planType, setPlanType] = useState<'ALL' | 'Direct' | 'Regular'>('Direct');
  const [instrumentType, setInstrumentType] = useState<'ALL' | 'Mutual Fund' | 'ETF'>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [pageSize, setPageSize] = useState<number>(20);
  const [pageIndex, setPageIndex] = useState<number>(0);

  const [rows, setRows] = useState<V1SearchFundItem[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [sorting, setSorting] = useState<SortingState>([]);
  const [refreshingCode, setRefreshingCode] = useState<string | null>(null);
  const [navFeedback, setNavFeedback] = useState<Record<string, string>>({});

  const fetchPage = useCallback(async () => {
    setLoading(true);
    try {
      const res = await searchV1FundsPaginated({
        q: query.trim() || undefined,
        category: categoryFilter !== 'ALL' ? categoryFilter : undefined,
        planType,
        instrumentType,
        limit: pageSize,
        offset: pageIndex * pageSize,
      });
      setRows(res.items);
      setTotalCount(res.total);
    } finally {
      setLoading(false);
    }
  }, [query, planType, instrumentType, categoryFilter, pageSize, pageIndex]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchPage();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [fetchPage]);

  const handleRefreshLiveNav = useCallback(async (schemeCode: string) => {
    setRefreshingCode(schemeCode);
    try {
      const res = await refreshV1FundNav(schemeCode);
      if (res && res.nav && res.nav > 0) {
        setRows((prev) =>
          prev.map((r) =>
            r.scheme_code === schemeCode
              ? {
                  ...r,
                  nav: res.nav!,
                  nav_date: res.navDate ?? r.nav_date,
                }
              : r
          )
        );
        setNavFeedback((prev) => ({
          ...prev,
          [schemeCode]: res.updated ? 'Live MFAPI' : 'SQLite Cache',
        }));
      } else {
        setNavFeedback((prev) => ({ ...prev, [schemeCode]: 'Cached' }));
      }
    } finally {
      setRefreshingCode(null);
    }
  }, []);

  const columns = useMemo(
    () => [
      columnHelper.accessor('scheme_name', {
        header: 'Scheme & AMFI Code',
        cell: (info) => {
          const r = info.row.original;
          return (
            <div className="min-w-[190px] max-w-[270px]">
              <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {r.scheme_name}
              </div>
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate tabular-nums">
                {r.amc} · {r.scheme_code}
                {r.isin ? ` · ${r.isin}` : ''}
              </div>
            </div>
          );
        },
      }),
      columnHelper.accessor('sub_category', {
        header: 'SEBI Category',
        cell: (info) => (
          <span
            title={info.getValue() || info.row.original.asset_class}
            className="block max-w-[155px] truncate text-slate-700 dark:text-slate-300"
          >
            {info.getValue() || info.row.original.asset_class}
          </span>
        ),
      }),
      columnHelper.accessor('plan_type', {
        header: 'Plan',
        cell: (info) => (
          <span className="font-mono text-[11.5px] text-slate-600 dark:text-slate-300 whitespace-nowrap">
            {info.getValue()}
          </span>
        ),
      }),
      columnHelper.accessor('nav', {
        header: 'Latest NAV (₹)',
        cell: (info) => {
          const r = info.row.original;
          const badge = navFeedback[r.scheme_code];
          return (
            <div className="text-right font-mono tabular-nums whitespace-nowrap">
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                {r.nav > 0 ? `₹${r.nav.toFixed(4)}` : '—'}
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                {badge || r.nav_date || 'Pending sync'}
              </div>
            </div>
          );
        },
      }),
      columnHelper.accessor('fund_aum_cr', {
        header: 'AUM (₹ Cr)',
        cell: (info) => {
          const v = info.getValue();
          return (
            <div className="text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
              {typeof v === 'number' && v > 0 ? `₹${Math.round(v).toLocaleString('en-IN')}` : '—'}
            </div>
          );
        },
      }),
      columnHelper.accessor('ter_direct', {
        header: 'Direct TER',
        cell: (info) => {
          const v = info.getValue();
          return (
            <div className="text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
              {typeof v === 'number' && v > 0 ? `${v.toFixed(2)}%` : '—'}
            </div>
          );
        },
      }),
      columnHelper.display({
        id: 'actions',
        header: 'Research',
        cell: (info) => {
          const r = info.row.original;
          const isRefreshing = refreshingCode === r.scheme_code;
          return (
            <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
              <button
                type="button"
                title="Refresh live NAV from MFAPI"
                disabled={isRefreshing}
                onClick={() => void handleRefreshLiveNav(r.scheme_code)}
                className="p-1.5 rounded-[6px] border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => onInspectDossier(r)}
                className="px-2.5 py-1 rounded-[6px] border border-slate-300 dark:border-slate-700 text-[11.5px] font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Dossier
              </button>
              {onOpenTerminal && (
                <button
                  type="button"
                  onClick={() => onOpenTerminal(r.scheme_code)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[6px] bg-slate-900 dark:bg-blue-600 text-white text-[11.5px] font-medium hover:bg-slate-800 dark:hover:bg-blue-500 cursor-pointer"
                >
                  <span>Terminal</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}
            </div>
          );
        },
      }),
    ],
    [handleRefreshLiveNav, navFeedback, onInspectDossier, onOpenTerminal, refreshingCode]
  );

  const table = useLegacyTable({
    data: rows,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    columns: columns as any,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const startRow = totalCount === 0 ? 0 : pageIndex * pageSize + 1;
  const endRow = Math.min(totalCount, (pageIndex + 1) * pageSize);

  return (
    <section
      data-testid="full-universe-screener-table"
      aria-label="Full AMFI 11,500+ Scheme Registry Table"
      className="rounded-[12px] border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] overflow-hidden"
    >
      {/* Top Toolbar */}
      <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Complete AMFI Mutual Fund &amp; ETF Registry
              </h3>
              <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                · {totalCount.toLocaleString('en-IN')} schemes matching
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Powered by SQLite FTS5 &amp; TanStack Table · Strictly factual AMFI registry, zero buy/sell recommendations.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-[8px] border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 p-0.5 text-xs">
              {(['Direct', 'Regular', 'ALL'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => {
                    setPlanType(p);
                    setPageIndex(0);
                  }}
                  className={`px-2.5 py-1 rounded-[6px] font-medium cursor-pointer transition-colors ${
                    planType === p
                      ? 'bg-slate-900 dark:bg-blue-600 text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {p === 'ALL' ? 'All Plans' : p}
                </button>
              ))}
            </div>

            <div className="inline-flex rounded-[8px] border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 p-0.5 text-xs">
              {(['ALL', 'Mutual Fund', 'ETF'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    setInstrumentType(t);
                    setPageIndex(0);
                  }}
                  className={`px-2.5 py-1 rounded-[6px] font-medium cursor-pointer transition-colors ${
                    instrumentType === t
                      ? 'bg-slate-900 dark:bg-blue-600 text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {t === 'ALL' ? 'All' : t === 'Mutual Fund' ? 'MFs' : 'ETFs'}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Search + Category Selector */}
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPageIndex(0);
              }}
              data-testid="full-universe-search-input"
              placeholder="Instant FTS5 search across 11,500+ AMFI schemes (AMC, scheme name, ISIN, or 6-digit code)..."
              className="w-full h-9 pl-9 pr-3 rounded-[8px] border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
            />
          </div>

          <select
            aria-label="Filter by neutral SEBI category"
            value={categoryFilter}
            onChange={(e) => {
              setCategoryFilter(e.target.value);
              setPageIndex(0);
            }}
            className="h-9 px-3 rounded-[8px] border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs font-medium text-slate-800 dark:text-slate-200 focus:outline-none focus:border-blue-500"
          >
            {SEBI_CATEGORY_FILTERS.map((cat) => (
              <option key={cat} value={cat}>
                {cat === 'ALL' ? 'All SEBI Categories' : cat}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* TanStack React Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            {table.getHeaderGroups().map((hg) => (
              <tr
                key={hg.id}
                className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/80 text-[10.5px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400"
              >
                {hg.headers.map((header) => {
                  const canSort = header.column.getCanSort();
                  return (
                    <th
                      key={header.id}
                      onClick={canSort ? header.column.getToggleSortingHandler() : undefined}
                      className={`py-2.5 px-2.5 font-semibold whitespace-nowrap ${
                        canSort ? 'cursor-pointer select-none hover:text-slate-900 dark:hover:text-slate-200' : ''
                      } ${
                        ['nav', 'fund_aum_cr', 'ter_direct', 'actions'].includes(header.column.id)
                          ? 'text-right'
                          : ''
                      }`}
                    >
                      <span className="inline-flex items-center gap-1">
                        {flexRender(header.column.columnDef.header, header.getContext())}
                        {canSort && <ArrowUpDown className="w-3 h-3 opacity-60" />}
                      </span>
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {loading ? (
              <tr>
                <td colSpan={columns.length} className="py-10 text-center text-slate-500 dark:text-slate-400">
                  <span className="inline-flex items-center gap-2">
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    Querying SQLite AMFI FTS5 catalog...
                  </span>
                </td>
              </tr>
            ) : table.getRowModel().rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="py-10 text-center text-slate-500 dark:text-slate-400">
                  No schemes matched the current filters.
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row) => (
                <tr
                  key={row.id}
                  className="hover:bg-slate-50/90 dark:hover:bg-slate-800/40 transition-colors"
                >
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id} className="py-2.5 px-2.5">
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Server-Side Pagination + Compliance Footer */}
      <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2 text-slate-600 dark:text-slate-400 font-mono tabular-nums">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <span>
            Showing {startRow.toLocaleString('en-IN')}–{endRow.toLocaleString('en-IN')} of{' '}
            {totalCount.toLocaleString('en-IN')} AMFI schemes
          </span>
        </div>

        <div className="flex items-center gap-2">
          <select
            aria-label="Rows per page"
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPageIndex(0);
            }}
            className="h-8 px-2 rounded-[6px] border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-slate-700 dark:text-slate-300"
          >
            <option value={20}>20 / page</option>
            <option value={50}>50 / page</option>
            <option value={100}>100 / page</option>
          </select>

          <button
            type="button"
            disabled={pageIndex === 0}
            onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
            className="h-8 px-2.5 rounded-[6px] border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            Prev
          </button>

          <span className="font-mono text-xs text-slate-600 dark:text-slate-300 tabular-nums px-1">
            {pageIndex + 1} / {totalPages.toLocaleString('en-IN')}
          </span>

          <button
            type="button"
            disabled={pageIndex + 1 >= totalPages}
            onClick={() => setPageIndex((p) => Math.min(totalPages - 1, p + 1))}
            className="h-8 px-2.5 rounded-[6px] border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
          >
            Next
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <AdminHygieneGatewayPanel onWhitelistChanged={() => void fetchPage()} />
    </section>
  );
};
