import React, { useEffect, useMemo, useState } from 'react';
import { Bell, Search, X } from 'lucide-react';
import {
  Area,
  AreaChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ALL_SEARCHABLE_SYMBOLS,
  FOREX_PERFORMANCE_PAIRS,
} from '../data/tradingViewData';
import {
  filterSymbolsByQuery,
  formatSignedPercent,
} from '../utils/marketCalculations';
import { parseFormattedPrice, PriceAlert } from '../utils/alertEngine';
import {
  AlertAudioPreferences,
  DEFAULT_ALERT_AUDIO_PREFS,
} from '../utils/alertSoundEngine';
import { AuthMode, AuthSession } from '../utils/authEngine';
import { CommunityIdeaItem, MarketSymbolRow, WireNewsItem } from '../types/markets';
import { ShortcutAction } from '../utils/keyboardShortcuts';
import { SCREENER_FUNDS } from '../utils/screenerEngine';
import { getFundIntelligence } from '../utils/fundIntelligenceEngine';
import { AlertTargetAsset, SetAlertModal } from './SetAlertModal';
import { KeyboardShortcutsModal } from './KeyboardShortcutsModal';
import { AuthPageModal } from '../../landing/AuthPageModal';
import { apiFetch, isJsonResponse } from '../services/financiaApiClient';

interface GlobalModalsProps {
  searchOpen?: boolean;
  onCloseSearch?: () => void;
  signupOpen: boolean;
  authInitialMode?: AuthMode;
  onCloseSignup: () => void;
  onAuthenticated?: (session: AuthSession) => void;
  fxRatesOpen: boolean;
  onCloseFxRates: () => void;
  selectedSymbol: MarketSymbolRow | null;
  onSelectSymbol: (row: MarketSymbolRow | null) => void;
  selectedNews: WireNewsItem | null;
  onSelectNews: (item: WireNewsItem | null) => void;
  selectedIdea: CommunityIdeaItem | null;
  onSelectIdea: (idea: CommunityIdeaItem | null) => void;
  onOpenInTerminal?: (ticker: string) => void;
  preferDirectTerminal?: boolean;
  alertTarget?: AlertTargetAsset | null;
  onOpenAlertTarget?: (target: AlertTargetAsset | null) => void;
  alerts?: PriceAlert[];
  audioPrefs?: AlertAudioPreferences;
  onUpdateAudioPrefs?: (next: AlertAudioPreferences) => void;
  onSaveAlert?: (alert: Omit<PriceAlert, 'id' | 'createdAt'>) => void;
  onDeleteAlert?: (id: string) => void;
  onToggleAlertNotification?: (id: string) => void;
  shortcutsOpen?: boolean;
  onCloseShortcuts?: () => void;
  onTriggerShortcut?: (action: ShortcutAction) => void;
}

export const GlobalModals: React.FC<GlobalModalsProps> = ({
  searchOpen = false,
  onCloseSearch,
  signupOpen,
  authInitialMode = 'signup',
  onCloseSignup,
  onAuthenticated,
  fxRatesOpen,
  onCloseFxRates,
  selectedSymbol,
  onSelectSymbol,
  selectedNews,
  onSelectNews,
  selectedIdea,
  onSelectIdea,
  onOpenInTerminal,
  preferDirectTerminal = false,
  alertTarget = null,
  onOpenAlertTarget,
  alerts = [],
  audioPrefs = DEFAULT_ALERT_AUDIO_PREFS,
  onUpdateAudioPrefs,
  onSaveAlert,
  onDeleteAlert,
  onToggleAlertNotification,
  shortcutsOpen = false,
  onCloseShortcuts,
  onTriggerShortcut,
}) => {
  const [query, setQuery] = useState('');
  const [catFilter, setCatFilter] = useState<'all' | MarketSymbolRow['category']>('all');
  const [amfiResults, setAmfiResults] = useState<Array<{ schemeCode: number; schemeName: string }>>([]);
  const [amfiLoading, setAmfiLoading] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseSearch?.();
        onCloseSignup();
        onCloseFxRates();
        onCloseShortcuts?.();
        onOpenAlertTarget?.(null);
        onSelectSymbol(null);
        onSelectNews(null);
        onSelectIdea(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    onCloseSearch,
    onCloseSignup,
    onCloseFxRates,
    onCloseShortcuts,
    onOpenAlertTarget,
    onSelectSymbol,
    onSelectNews,
    onSelectIdea,
  ]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!searchOpen || trimmed.length < 3 || (catFilter !== 'all' && catFilter !== 'mutual_funds')) {
      setAmfiResults([]);
      setAmfiLoading(false);
      return;
    }
    let cancelled = false;
    setAmfiLoading(true);
    const timer = window.setTimeout(() => {
      apiFetch(`/api/mf/search?q=${encodeURIComponent(trimmed)}`)
        .then((res) => (res.ok && isJsonResponse(res) ? res.json() : null))
        .then((data: { results?: Array<{ schemeCode: number; schemeName: string }> } | null) => {
          if (cancelled) return;
          setAmfiResults((data?.results || []).slice(0, 6));
          setAmfiLoading(false);
        })
        .catch(() => {
          if (cancelled) return;
          setAmfiResults([]);
          setAmfiLoading(false);
        });
    }, 240);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, searchOpen, catFilter]);

  const filteredSymbols = useMemo(() => {
    return filterSymbolsByQuery(
      ALL_SEARCHABLE_SYMBOLS,
      query,
      catFilter === 'all' ? undefined : catFilter
    ).slice(0, 14);
  }, [query, catFilter]);

  return (
    <>
      {/* 1. Ctrl+K Global Symbol Search Modal */}
      {searchOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Global Market Symbol Search"
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-start justify-center pt-16 px-4"
        >
          <div className="w-full max-w-2xl rounded-2xl bg-white text-[#131722] shadow-2xl border border-[#E0E3EB] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E0E3EB] flex items-center gap-3">
              <Search className="w-5 h-5 text-[#787B86] shrink-0" />
              <input
                type="text"
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search mutual fund, gold, debt fund, ETF, FX, or AMFI code (e.g. PPFAS, GOLDBEES, SBIGILT, 125497)..."
                className="flex-1 text-sm text-[#131722] placeholder-[#9598A1] focus:outline-none"
              />
              <button
                type="button"
                onClick={onCloseSearch}
                aria-label="Close search"
                className="p-1.5 rounded-lg hover:bg-[#F0F3FA] text-[#787B86] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-4 py-2 border-b border-[#F0F3FA] flex flex-wrap gap-1.5 bg-[#F8F9FD]">
              {(['all', 'mutual_funds', 'gold', 'debt_funds', 'etfs', 'indices', 'forex'] as const).map(
                (cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCatFilter(cat)}
                    className={`px-2.5 py-1 rounded-md text-xs font-semibold capitalize transition-colors cursor-pointer ${
                      catFilter === cat
                        ? 'bg-[#131722] text-white'
                        : 'text-[#434651] hover:bg-[#E0E3EB]'
                    }`}
                  >
                    {cat.replace('_', ' ')}
                  </button>
                )
              )}
            </div>

            <div className="max-h-80 overflow-y-auto divide-y divide-[#F0F3FA]">
              {filteredSymbols.length === 0 && amfiResults.length === 0 && !amfiLoading ? (
                <div className="p-8 text-center text-sm text-[#787B86]">
                  No symbols matched &ldquo;{query}&rdquo;. Try GOLDBEES, PPFAS, SBIGILT, NIFTYBEES, or enter a numeric AMFI code.
                </div>
              ) : (
                <>
                  {filteredSymbols.map((row) => (
                    <button
                      key={`${row.category}-${row.symbol}`}
                      type="button"
                      onClick={() => {
                        if (preferDirectTerminal && onOpenInTerminal) {
                          onOpenInTerminal(row.symbol);
                        } else {
                          onSelectSymbol(row);
                        }
                        onCloseSearch?.();
                      }}
                      className="w-full px-4 py-3 flex items-center justify-between hover:bg-[#F8F9FD] transition-colors text-left cursor-pointer"
                    >
                      <div className="flex items-center gap-3">
                        <span
                          className="w-8 h-8 rounded-full text-white text-[10px] font-bold flex items-center justify-center shrink-0"
                          style={{ backgroundColor: row.badgeColor }}
                        >
                          {row.badgeText}
                        </span>
                        <div>
                          <div className="text-sm font-bold text-[#131722]">{row.symbol}</div>
                          <div className="text-xs text-[#787B86]">{row.name}</div>
                        </div>
                      </div>
                      <div className="text-right tabular-nums">
                        <div className="text-sm font-semibold text-[#131722]">{row.price}</div>
                        <div
                          className={`text-xs font-semibold ${
                            row.changePercent >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                          }`}
                        >
                          {formatSignedPercent(row.changePercent)}
                        </div>
                      </div>
                    </button>
                  ))}

                  {(amfiLoading || amfiResults.length > 0) && (
                    <div className="bg-[#F8F9FD] px-4 py-2 text-[11px] font-mono uppercase tracking-wide text-[#2962FF] font-semibold">
                      {amfiLoading ? 'Searching live AMFI scheme registry...' : 'Live AMFI Mutual Fund Schemes'}
                    </div>
                  )}

                  {amfiResults.map((scheme) => (
                    <button
                      key={`amfi-${scheme.schemeCode}`}
                      type="button"
                      onClick={() => {
                        onOpenInTerminal?.(String(scheme.schemeCode));
                        onCloseSearch?.();
                      }}
                      className="w-full px-4 py-2.5 flex items-center justify-between hover:bg-[#EFF6FF] transition-colors text-left cursor-pointer"
                    >
                      <div className="min-w-0 pr-3">
                        <div className="text-xs font-bold text-[#131722] truncate">{scheme.schemeName}</div>
                        <div className="text-[11px] font-mono text-[#787B86]">AMFI {scheme.schemeCode}</div>
                      </div>
                      <span className="text-xs font-mono font-semibold text-[#2962FF] shrink-0">
                        Open NAV ›
                      </span>
                    </button>
                  ))}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 2. Interactive Institutional Symbol Quote Inspector Modal (Public Landing / Preview) */}
      {selectedSymbol && (() => {
        const matchedFund = SCREENER_FUNDS.find(
          (f) => f.symbol.toUpperCase() === selectedSymbol.symbol.toUpperCase()
        );
        const matchedIntel = matchedFund ? getFundIntelligence(matchedFund) : null;
        const positive = selectedSymbol.changePercent >= 0;
        const chartColor = positive ? '#089981' : '#F23645';
        const chartSeries = selectedSymbol.sparkline.map((val, idx) => ({
          label: `P${idx + 1}`,
          value: Number(val.toFixed(2)),
        }));
        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`${selectedSymbol.symbol} Quote Summary`}
            className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center px-4"
          >
            <div className="w-full max-w-2xl rounded-2xl bg-white dark:bg-[#0b1220] text-[#131722] dark:text-slate-100 p-6 shadow-2xl border border-[#E0E3EB] dark:border-slate-800 max-h-[90vh] overflow-y-auto">
              <div className="flex items-start justify-between gap-4 mb-4">
                <div className="flex items-center gap-3">
                  <span
                    className="w-10 h-10 rounded-full text-white text-xs font-bold flex items-center justify-center shrink-0"
                    style={{ backgroundColor: selectedSymbol.badgeColor }}
                  >
                    {selectedSymbol.badgeText}
                  </span>
                  <div>
                    <h3 className="text-lg font-bold text-[#131722] dark:text-white">
                      {selectedSymbol.name} ({selectedSymbol.symbol})
                    </h3>
                    <div className="text-xs text-[#787B86] dark:text-slate-400 uppercase">
                      {matchedFund
                        ? `${matchedFund.instrumentType} · ${matchedFund.exchange} · ${matchedFund.category}`
                        : selectedSymbol.category.replace('_', ' ')}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onSelectSymbol(null)}
                  aria-label="Close quote modal"
                  className="p-1.5 rounded-lg hover:bg-[#F0F3FA] dark:hover:bg-slate-800 text-[#787B86] dark:text-slate-400 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex items-baseline gap-2 mb-4 tabular-nums">
                <span className="text-3xl font-bold text-[#131722] dark:text-white">{selectedSymbol.price}</span>
                <span className="text-xs text-[#787B86] dark:text-slate-400">{selectedSymbol.unit}</span>
                <span
                  className={`text-sm font-bold ${
                    positive ? 'text-[#089981]' : 'text-[#F23645]'
                  }`}
                >
                  {formatSignedPercent(selectedSymbol.changePercent)}
                </span>
              </div>

              {/* Interactive Recharts Price Curve */}
              <div className="w-full h-44 mb-4 bg-[#F8F9FD] dark:bg-slate-900 rounded-xl p-3 border border-[#E0E3EB] dark:border-slate-800">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartSeries} margin={{ top: 6, right: 12, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="modalQuoteGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={chartColor} stopOpacity={0.28} />
                        <stop offset="95%" stopColor={chartColor} stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
                    <YAxis domain={['auto', 'auto']} width={48} tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        border: '1px solid #334155',
                        borderRadius: '8px',
                        color: '#ffffff',
                        fontSize: '12px',
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="value"
                      stroke={chartColor}
                      strokeWidth={2.2}
                      fill="url(#modalQuoteGrad)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>

              {/* 8-Metric Institutional Dossier Grid when matched in 20-fund catalog */}
              {matchedFund && matchedIntel && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mb-5 text-xs">
                  <div className="rounded-lg bg-[#F8FAFC] dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 p-2.5">
                    <div className="text-[10.5px] text-[#64748B] dark:text-slate-400">Expense Ratio</div>
                    <div className="font-mono font-bold text-[#0F172A] dark:text-slate-100 mt-0.5 tabular-nums">
                      {matchedFund.about.expenseRatioPct.toFixed(2)}%
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#F8FAFC] dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 p-2.5">
                    <div className="text-[10.5px] text-[#64748B] dark:text-slate-400">AUM</div>
                    <div className="font-mono font-bold text-[#0F172A] dark:text-slate-100 mt-0.5 tabular-nums">
                      {matchedFund.keyStats.aumLabel}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#F8FAFC] dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 p-2.5">
                    <div className="text-[10.5px] text-[#64748B] dark:text-slate-400">3Y Avg Return</div>
                    <div className="font-mono font-bold text-[#059669] dark:text-emerald-400 mt-0.5 tabular-nums">
                      +{matchedIntel.returnOnAverage.avgAnnualReturn3Y.toFixed(1)}% / yr
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#F8FAFC] dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 p-2.5">
                    <div className="text-[10.5px] text-[#64748B] dark:text-slate-400">3Y Max Drawdown</div>
                    <div className="font-mono font-bold text-[#DC2626] dark:text-rose-400 mt-0.5 tabular-nums">
                      {matchedFund.keyStats.maxDrawdown3YPct.toFixed(1)}%
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#F8FAFC] dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 p-2.5 col-span-2">
                    <div className="text-[10.5px] text-[#64748B] dark:text-slate-400">Sharpe · Sortino · Treynor (3Y)</div>
                    <div className="font-mono font-bold text-[#0F172A] dark:text-slate-100 mt-0.5 tabular-nums">
                      {matchedFund.keyStats.sharpe3Y.toFixed(2)} · {matchedIntel.ratios.sortino3Y.toFixed(2)} · {matchedIntel.ratios.treynorRatio.toFixed(1)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#F8FAFC] dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 p-2.5">
                    <div className="text-[10.5px] text-[#64748B] dark:text-slate-400">Lead Manager</div>
                    <div className="font-semibold text-[#0F172A] dark:text-slate-100 mt-0.5 truncate">
                      {matchedIntel.manager.leadManager}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#F8FAFC] dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 p-2.5">
                    <div className="text-[10.5px] text-[#64748B] dark:text-slate-400">Bull / Bear 12M</div>
                    <div className="font-mono font-bold mt-0.5 tabular-nums">
                      <span className="text-[#059669] dark:text-emerald-400">{matchedIntel.bullCase.headlineMetricValue}</span>
                      <span className="text-[#94A3B8] mx-1">/</span>
                      <span className="text-[#DC2626] dark:text-rose-400">{matchedIntel.bearCase.headlineMetricValue}</span>
                    </div>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2">
                {onOpenAlertTarget && (
                  <button
                    type="button"
                    onClick={() => {
                      const sym = selectedSymbol;
                      onSelectSymbol(null);
                      onOpenAlertTarget({
                        ticker: sym.symbol,
                        name: sym.name,
                        currentPrice: parseFormattedPrice(sym.price),
                        unit: sym.unit,
                      });
                    }}
                    className="px-4 py-2 rounded-lg border border-[#E0E3EB] text-[#131722] text-xs font-semibold hover:bg-[#F8F9FD] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Bell className="w-3.5 h-3.5 text-[#2962FF]" />
                    <span>Set Alert</span>
                  </button>
                )}
                {onOpenInTerminal && (
                  <button
                    type="button"
                    onClick={() => {
                      const sym = selectedSymbol.symbol;
                      onSelectSymbol(null);
                      onOpenInTerminal(sym);
                    }}
                    className="px-4 py-2 rounded-lg bg-[#2962FF] text-white text-xs font-semibold hover:bg-[#1E53E5] cursor-pointer"
                  >
                    Open Live Comparison Terminal
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onSelectSymbol(null)}
                  className="px-4 py-2 rounded-lg bg-[#131722] text-white text-xs font-semibold hover:bg-[#2A2E39] cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 3. Wire News Reader Modal */}
      {selectedNews && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Market News Briefing"
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center px-4"
        >
          <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-[#0b1220] text-[#131722] dark:text-slate-100 p-6 shadow-2xl border border-[#E0E3EB] dark:border-slate-800">
            <div className="flex items-start justify-between gap-4 mb-3">
              <div className="text-xs font-medium text-[#787B86] dark:text-slate-400">
                {selectedNews.timeAgo} · {selectedNews.source}
              </div>
              <button
                type="button"
                onClick={() => onSelectNews(null)}
                aria-label="Close news modal"
                className="p-1.5 rounded-lg hover:bg-[#F0F3FA] dark:hover:bg-slate-800 text-[#787B86] dark:text-slate-400 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <h3 className="text-lg font-bold text-[#131722] dark:text-white mb-3 leading-snug">
              {selectedNews.headline}
            </h3>
            <p className="text-sm text-[#434651] dark:text-slate-300 leading-relaxed mb-4">{selectedNews.summary}</p>
            <div className="flex flex-wrap gap-1.5 mb-5">
              {selectedNews.tickers.map((t) => (
                <span
                  key={t}
                  className="px-2 py-0.5 rounded bg-[#F0F3FA] dark:bg-slate-800 text-xs font-mono font-semibold text-[#131722] dark:text-slate-200"
                >
                  {t}
                </span>
              ))}
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => onSelectNews(null)}
                className="px-4 py-2 rounded-lg bg-[#2962FF] text-white text-xs font-semibold hover:bg-[#1E53E5] cursor-pointer"
              >
                Close Article
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 4. Community Idea Detail Modal */}
      {selectedIdea && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Community Trade Idea"
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center px-4"
        >
          <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-[#0b1220] text-[#131722] dark:text-slate-100 p-6 shadow-2xl border border-[#E0E3EB] dark:border-slate-800">
            <div className="flex items-start justify-between gap-4 mb-2">
              <span className="text-xs font-mono font-bold text-[#2962FF] dark:text-blue-400">{selectedIdea.symbol}</span>
              <button
                type="button"
                onClick={() => onSelectIdea(null)}
                aria-label="Close idea modal"
                className="p-1.5 rounded-lg hover:bg-[#F0F3FA] dark:hover:bg-slate-800 text-[#787B86] dark:text-slate-400 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <h3 className="text-lg font-bold text-[#131722] dark:text-white mb-2">{selectedIdea.title}</h3>
            <p className="text-sm text-[#434651] dark:text-slate-300 leading-relaxed mb-4">{selectedIdea.description}</p>
            <div className="text-xs text-[#787B86] dark:text-slate-400 flex items-center justify-between pt-3 border-t border-[#F0F3FA] dark:border-slate-800">
              <span>Author: {selectedIdea.author} · {selectedIdea.timeLabel}</span>
              <button
                type="button"
                onClick={() => onSelectIdea(null)}
                className="px-4 py-1.5 rounded-lg bg-[#131722] text-white text-xs font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 5. Full Forex Rates Modal ("See all rates >") */}
      {fxRatesOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="All Major Forex Spot Rates"
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center px-4"
        >
          <div className="w-full max-w-xl rounded-2xl bg-white dark:bg-[#0b1220] text-[#131722] dark:text-slate-100 p-6 shadow-2xl border border-[#E0E3EB] dark:border-slate-800">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-[#131722] dark:text-white">Global Forex Spot Rates</h3>
              <button
                type="button"
                onClick={onCloseFxRates}
                aria-label="Close forex rates modal"
                className="p-1.5 rounded-lg hover:bg-[#F0F3FA] dark:hover:bg-slate-800 text-[#787B86] dark:text-slate-400 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="divide-y divide-[#F0F3FA] dark:divide-slate-800 text-sm tabular-nums">
              {FOREX_PERFORMANCE_PAIRS.map((fx) => (
                <div key={fx.pair} className="py-2.5 flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <span>
                      {fx.baseFlag}
                      {fx.quoteFlag}
                    </span>
                    <span className="font-mono font-bold text-[#131722] dark:text-slate-100">{fx.pair}</span>
                  </div>
                  <div className="flex items-center gap-6">
                    <span className="font-mono text-[#131722] dark:text-slate-200">{fx.spotRate}</span>
                    <span
                      className={`font-mono font-semibold w-16 text-right ${
                        fx.returns['1D'] >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                      }`}
                    >
                      {formatSignedPercent(fx.returns['1D'])}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 6. Split-Pane Authentication Page (Sign up / Log in) */}
      <AuthPageModal
        open={signupOpen}
        initialMode={authInitialMode}
        onClose={onCloseSignup}
        onAuthenticated={(session) => onAuthenticated?.(session)}
      />

      {/* 7. Target Price Set Alert Modal */}
      {onOpenAlertTarget && onSaveAlert && onDeleteAlert && onToggleAlertNotification && (
        <SetAlertModal
          target={alertTarget}
          alerts={alerts}
          audioPrefs={audioPrefs}
          onUpdateAudioPrefs={(next) => onUpdateAudioPrefs?.(next)}
          onClose={() => onOpenAlertTarget(null)}
          onSaveAlert={onSaveAlert}
          onDeleteAlert={onDeleteAlert}
          onToggleAlertNotification={onToggleAlertNotification}
        />
      )}

      {/* 8. Keyboard Shortcuts Help Modal */}
      <KeyboardShortcutsModal
        open={shortcutsOpen}
        onClose={() => onCloseShortcuts?.()}
        onTriggerShortcut={onTriggerShortcut}
      />
    </>
  );
};
