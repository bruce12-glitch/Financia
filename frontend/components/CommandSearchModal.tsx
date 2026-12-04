import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Clock,
  CornerDownLeft,
  Database,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  fetchTerminalCatalogStats,
  searchV1FundsPaginated,
  type TerminalDbStats,
  type V1SearchFundItem,
} from '../services/financiaApiClient';

interface CommandSearchModalProps {
  open: boolean;
  onClose: () => void;
  onSelectScheme: (schemeCode: string, mode?: 'individual' | 'compare') => void;
}

const RECENT_STORAGE_KEY = 'financia_recent_scheme_searches_v1';

interface RecentSchemeEntry {
  scheme_code: string;
  scheme_name: string;
  amc: string;
  sub_category: string;
}

const NEUTRAL_QUICK_CATEGORIES = [
  { label: 'Flexi Cap', q: 'Flexi Cap' },
  { label: 'Large Cap', q: 'Large Cap' },
  { label: 'Mid Cap', q: 'Mid Cap' },
  { label: 'Small Cap', q: 'Small Cap' },
  { label: 'Corporate Bond', q: 'Corporate Bond' },
  { label: 'Liquid', q: 'Liquid' },
  { label: 'Hybrid', q: 'Hybrid' },
  { label: 'Gold / Bullion', q: 'Gold' },
] as const;

function loadRecentSchemes(): RecentSchemeEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as RecentSchemeEntry[]).slice(0, 6) : [];
  } catch {
    return [];
  }
}

function saveRecentScheme(entry: RecentSchemeEntry): RecentSchemeEntry[] {
  const existing = loadRecentSchemes().filter((e) => e.scheme_code !== entry.scheme_code);
  const next = [entry, ...existing].slice(0, 6);
  try {
    window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
  return next;
}

/**
 * Global TradingView-grade Ctrl+K / Cmd+K Command Palette.
 * Searches all 11,500+ AMFI schemes via SQLite FTS5 (<5ms backend).
 * Strictly SEBI non-advisory: never pre-promotes or recommends individual funds.
 */
export const CommandSearchModal: React.FC<CommandSearchModalProps> = ({
  open,
  onClose,
  onSelectScheme,
}) => {
  const [query, setQuery] = useState('');
  const [planType, setPlanType] = useState<'ALL' | 'Direct' | 'Regular'>('Direct');
  const [instrumentType, setInstrumentType] = useState<'ALL' | 'Mutual Fund' | 'ETF'>('ALL');
  const [items, setItems] = useState<V1SearchFundItem[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(false);
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [stats, setStats] = useState<TerminalDbStats | null>(null);
  const [recent, setRecent] = useState<RecentSchemeEntry[]>([]);

  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setRecent(loadRecentSchemes());
    setActiveIndex(0);
    const t = window.setTimeout(() => inputRef.current?.focus(), 20);
    fetchTerminalCatalogStats().then((s) => {
      if (s) setStats(s);
    });
    return () => window.clearTimeout(t);
  }, [open]);

  const runSearch = useCallback(
    async (qText: string, plan: 'ALL' | 'Direct' | 'Regular', inst: 'ALL' | 'Mutual Fund' | 'ETF') => {
      const trimmed = qText.trim();
      if (!trimmed && inst === 'ALL') {
        setItems([]);
        setTotal(0);
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const res = await searchV1FundsPaginated({
          q: trimmed,
          planType: plan,
          instrumentType: inst,
          limit: 20,
          offset: 0,
        });
        setItems(res.items);
        setTotal(res.total);
        setActiveIndex(0);
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      void runSearch(query, planType, instrumentType);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [open, query, planType, instrumentType, runSearch]);

  const handleChoose = useCallback(
    (item: { scheme_code: string; scheme_name: string; amc: string; sub_category: string }, mode: 'individual' | 'compare' = 'individual') => {
      const nextRecent = saveRecentScheme({
        scheme_code: item.scheme_code,
        scheme_name: item.scheme_name,
        amc: item.amc,
        sub_category: item.sub_category,
      });
      setRecent(nextRecent);
      onSelectScheme(item.scheme_code, mode);
      onClose();
    },
    [onSelectScheme, onClose]
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (items.length === 0) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % items.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + items.length) % items.length);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const target = items[activeIndex];
        if (target) handleChoose(target, 'individual');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, items, activeIndex, handleChoose, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Global AMFI Scheme Command Search"
      data-testid="command-search-modal"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-start justify-center pt-[8vh] px-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[740px] rounded-[12px] bg-white dark:bg-[#0b1220] border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden text-slate-900 dark:text-slate-100"
      >
        {/* Top Search Input Row */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-slate-200 dark:border-slate-800">
          <Search className="w-4.5 h-4.5 text-blue-600 dark:text-blue-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            data-testid="command-search-input"
            placeholder={`Search ${stats ? stats.totalSchemes.toLocaleString('en-IN') : '11,500+'} AMFI schemes by name, AMC, ISIN, or 6-digit code...`}
            className="flex-1 bg-transparent text-[14.5px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
          />
          {loading && <RefreshCw className="w-4 h-4 text-slate-400 animate-spin shrink-0" />}
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search query"
              className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
          <kbd className="text-[11px] font-mono px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400">
            ESC
          </kbd>
        </div>

        {/* Filter Controls Strip */}
        <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5">
            {(['Direct', 'Regular', 'ALL'] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPlanType(p)}
                className={`px-2.5 py-1 rounded-[6px] font-medium transition-colors cursor-pointer ${
                  planType === p
                    ? 'bg-slate-900 dark:bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                }`}
              >
                {p === 'ALL' ? 'All Plans' : p}
              </button>
            ))}
            <span className="text-slate-300 dark:text-slate-700 mx-1">|</span>
            {(['ALL', 'Mutual Fund', 'ETF'] as const).map((inst) => (
              <button
                key={inst}
                type="button"
                onClick={() => setInstrumentType(inst)}
                className={`px-2.5 py-1 rounded-[6px] font-medium transition-colors cursor-pointer ${
                  instrumentType === inst
                    ? 'bg-slate-900 dark:bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                }`}
              >
                {inst === 'ALL' ? 'All Types' : inst}
              </button>
            ))}
          </div>

          <div className="inline-flex items-center gap-1.5 font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            <Database className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>
              {query.trim() || instrumentType !== 'ALL'
                ? `${total.toLocaleString('en-IN')} matches`
                : `${stats ? stats.totalSchemes.toLocaleString('en-IN') : '11,501'} indexed`}
            </span>
          </div>
        </div>

        {/* Results / Neutral Category Discovery Area */}
        <div className="max-h-[54vh] overflow-y-auto">
          {!query.trim() && instrumentType === 'ALL' ? (
            <div className="p-4 space-y-5">
              {/* Neutral SEBI Categories (Zero Promoted Individual Funds) */}
              <div>
                <div className="text-[11px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
                  Filter by Neutral SEBI Category
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {NEUTRAL_QUICK_CATEGORIES.map((cat) => (
                    <button
                      key={cat.label}
                      type="button"
                      onClick={() => setQuery(cat.q)}
                      className="px-3 py-2 rounded-[8px] border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 hover:border-blue-400 dark:hover:border-blue-500 text-left text-xs font-medium text-slate-800 dark:text-slate-200 transition-colors cursor-pointer"
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* User's Own Recent Lookups */}
              {recent.length > 0 && (
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      <Clock className="w-3 h-3" />
                      Your Recent Inspections
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setRecent([]);
                        window.localStorage.removeItem(RECENT_STORAGE_KEY);
                      }}
                      className="text-[11px] text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800/80 border border-slate-200 dark:border-slate-800 rounded-[8px] overflow-hidden">
                    {recent.map((r) => (
                      <button
                        key={r.scheme_code}
                        type="button"
                        onClick={() => handleChoose(r, 'individual')}
                        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {r.scheme_name}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                            {r.amc} · {r.scheme_code} · {r.sub_category}
                          </div>
                        </div>
                        <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : items.length === 0 && !loading ? (
            <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
              No AMFI schemes matched “{query.trim()}”. Try an AMC name, ISIN, or 6-digit scheme code.
            </div>
          ) : (
            <ul
              role="listbox"
              data-testid="command-search-results"
              className="divide-y divide-slate-100 dark:divide-slate-800/80"
            >
              {items.map((item, idx) => {
                const isActive = idx === activeIndex;
                return (
                  <li
                    key={item.scheme_code}
                    role="option"
                    aria-selected={isActive}
                    onMouseEnter={() => setActiveIndex(idx)}
                    className={`px-4 py-3 flex items-center justify-between gap-4 transition-colors ${
                      isActive
                        ? 'bg-blue-50/80 dark:bg-blue-950/35'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleChoose(item, 'individual')}
                      className="flex-1 min-w-0 text-left cursor-pointer"
                    >
                      <div className="text-[13.5px] font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {item.scheme_name}
                      </div>
                      <div className="text-[11.5px] font-mono text-slate-500 dark:text-slate-400 mt-0.5 truncate tabular-nums">
                        {item.amc} · Code {item.scheme_code}
                        {item.isin ? ` · ${item.isin}` : ''} · {item.sub_category} · {item.plan_type}
                      </div>
                    </button>

                    <div className="flex items-center gap-4 shrink-0">
                      <div className="text-right font-mono tabular-nums">
                        <div className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                          {item.nav > 0 ? `₹${item.nav.toFixed(4)}` : '—'}
                        </div>
                        <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                          {item.fund_aum_cr && item.fund_aum_cr > 0
                            ? `₹${Math.round(item.fund_aum_cr).toLocaleString('en-IN')} Cr`
                            : item.instrument_type}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleChoose(item, 'compare')}
                        className="px-2 py-1 rounded-[6px] border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                      >
                        Compare
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Footer Bar */}
        <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
          <div className="inline-flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>Factual AMFI registry · Strictly non-advisory</span>
          </div>
          <div className="hidden sm:flex items-center gap-3 font-mono">
            <span>↑↓ Navigate</span>
            <span className="inline-flex items-center gap-1">
              <CornerDownLeft className="w-3 h-3" /> Open Terminal
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
