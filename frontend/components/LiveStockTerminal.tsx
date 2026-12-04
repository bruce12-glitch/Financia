import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Search,
  TrendingUp,
  TrendingDown,
  FileText,
  CheckCircle2,
  AlertTriangle,
  ExternalLink,
  Activity,
  ChevronRight,
  Clock,
  Bell,
  Download,
  GitCompare,
  LayoutGrid,
  List,
  ShieldAlert,
  PieChart,
  BarChart3,
  ArrowLeft,
  Layers,
  Table2,
  Bookmark,
  BookmarkCheck,
  Database,
  Plus,
  X,
  RefreshCw,
  Copy,
  Check,
} from 'lucide-react';
import { StockQuote } from '../types/financia';
import { PriceAlert } from '../utils/alertEngine';
import { formatCurrency, validateTickerInput } from '../utils/stockEngine';
import { build24hSparklineSeries, buildWatchlistCsv } from '../utils/sparkline24h';
import { TickerSparklineSvg } from './TickerSparklineSvg';
import { TerminalMainChartCard } from './TerminalMainChartCard';
import { TerminalPriceTrendChart } from './TerminalPriceTrendChart';
import { LiveQuarterlyLedgerCard } from './LiveQuarterlyLedgerCard';
import { TerminalRiskStressPanel } from './TerminalRiskStressPanel';
import { TerminalPortfolioAllocator } from './TerminalPortfolioAllocator';
import { TerminalBulkDataPanel } from './TerminalBulkDataPanel';
import { TerminalIndividualAnalysisPanel } from './TerminalIndividualAnalysisPanel';
import { TerminalCrossFundComparePanel } from './TerminalCrossFundComparePanel';
import { TerminalCorrelationMatrix90d } from './TerminalCorrelationMatrix90d';
import { TerminalPeerAndPerformancePanel } from './TerminalPeerAndPerformancePanel';
import { SCREENER_FUNDS, ScreenerFundRecord } from '../utils/screenerEngine';
import { getFundIntelligence, selectPeerComparisonSymbols } from '../utils/fundIntelligenceEngine';
import { synthesizeScreenerFundFromQuote } from '../utils/rebalanceEngine';
import {
  buildScreenerFundFromNavDbDetail,
  buildScreenerFundFromV1Dossier,
  buildTerminalSuggestions,
  NavDbSchemeDetail,
  NavDbSchemeSummary,
  TerminalSuggestionFilter,
  TerminalSuggestionItem,
} from '../utils/terminalSearchEngine';
import {
  fetchTerminalCatalogStats,
  fetchV1FundAnalytics,
  fetchV1FundDossier,
  refreshV1FundNav,
  searchV1Funds,
  TerminalDbStats,
  V1FundAnalyticsResponse,
  V1SearchFundItem,
  V1UniformFundDossier,
} from '../services/financiaApiClient';
import { DataHealthBadge } from './DataHealthBadge';
import { MlDatasetExportModal } from './MlDatasetExportModal';
import { buildExtendedDailySeries, isNavOnlyInstrument } from '../utils/chartDataAdapter';
import { TerminalBacktestTab } from './TerminalBacktestTab';
import { loadStoredAuthSession } from '../utils/authEngine';
import {
  evaluatePortfolioLedger,
  type PortfolioTransaction,
} from '../utils/portfolioLedgerEngine';
import { evaluateSchemeTaxAndExitLoad } from '../utils/taxAndExitLoadEngine';

export type TerminalTabId =
  | 'individual'
  | 'compare'
  | 'allocator'
  | 'backtest'
  | 'bulk'
  | 'chart'
  | 'risk';

interface LiveStockTerminalProps {
  stocks: StockQuote[];
  selectedTicker: string;
  onSelectTicker: (ticker: string) => void;
  onAnalyzeCustomTicker: (ticker: string, agentMode: 'antigravity' | 'perseus') => void;
  liveFeedActive: boolean;
  onToggleLiveFeed: () => void;
  alerts?: PriceAlert[];
  comparisonTickers?: string[];
  onComparisonTickersChange?: (nextTickers: string[]) => void;
  onOpenSetAlert?: (stock: StockQuote) => void;
  initialTab?: TerminalTabId;
  tabRequestNonce?: number;
  onBackToWorkspace?: () => void;
}

export const LiveStockTerminal: React.FC<LiveStockTerminalProps> = ({
  stocks,
  selectedTicker,
  onSelectTicker,
  onAnalyzeCustomTicker,
  liveFeedActive,
  onToggleLiveFeed,
  alerts = [],
  comparisonTickers,
  onComparisonTickersChange,
  onOpenSetAlert,
  initialTab = 'individual',
  tabRequestNonce = 0,
  onBackToWorkspace,
}) => {
  const [tickerInput, setTickerInput] = useState<string>('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [agentMode] = useState<'antigravity' | 'perseus'>('perseus');
  const [activeCaseTab, setActiveCaseTab] = useState<'all' | 'bull' | 'bear' | 'base'>('all');
  const [insightCategory, setInsightCategory] = useState<string>('All');
  const [analysisMode, setAnalysisMode] = useState<'single' | 'multi'>('multi');
  const [terminalTab, setTerminalTab] = useState<TerminalTabId>(initialTab);
  const [showWatchlistDrawer, setShowWatchlistDrawer] = useState<boolean>(false);
  const [mlExportModalOpen, setMlExportModalOpen] = useState<boolean>(false);
  const [portfolioTxs, setPortfolioTxs] = useState<PortfolioTransaction[]>([]);

  // Live Backend Terminal Analytics (/api/v1/funds/:code/analytics) + Live NAV Sync state
  const [activeAnalytics, setActiveAnalytics] = useState<V1FundAnalyticsResponse | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState<boolean>(false);
  const [refreshingNav, setRefreshingNav] = useState<boolean>(false);
  const [liveNavNote, setLiveNavNote] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Live Database Autocomplete & SQLite 14k AMFI + nav_master Hydration State
  const [navDbSchemes, setNavDbSchemes] = useState<NavDbSchemeSummary[]>([]);
  const [terminalDbStats, setTerminalDbStats] = useState<TerminalDbStats | null>(null);
  const [v1SearchResults, setV1SearchResults] = useState<V1SearchFundItem[]>([]);
  const [v1SearchLoading, setV1SearchLoading] = useState<boolean>(false);
  const [hydratedFundsBySymbol, setHydratedFundsBySymbol] = useState<
    Record<string, ScreenerFundRecord>
  >({});
  const [hydratedDossiersBySymbol, setHydratedDossiersBySymbol] = useState<
    Record<string, V1UniformFundDossier>
  >({});
  const [suggestionsOpen, setSuggestionsOpen] = useState<boolean>(false);
  const [suggestionFilter, setSuggestionFilter] = useState<TerminalSuggestionFilter>('ALL');
  const [highlightedSuggestionIdx, setHighlightedSuggestionIdx] = useState<number>(0);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);

  // Research Pinboard (Quick-Switch & 1-Click Multi-Compare)
  const [pinnedSymbols, setPinnedSymbols] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem('financia_terminal_pins_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.slice(0, 6).map((s) => String(s).toUpperCase());
        }
      }
    } catch {
      // ignore storage errors
    }
    return ['122639', 'GOLDBEES', 'NIFTYBEES', 'HDFCMID'];
  });

  useEffect(() => {
    try {
      window.localStorage.setItem('financia_terminal_pins_v1', JSON.stringify(pinnedSymbols));
    } catch {
      // ignore storage errors
    }
  }, [pinnedSymbols]);

  // Preload SQLite nav_master schemes + 14k AMFI SQLite database stats on mount
  useEffect(() => {
    let cancelled = false;
    fetch('/api/nav-master/schemes?limit=100')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { schemes?: NavDbSchemeSummary[] } | null) => {
        if (!cancelled && data && Array.isArray(data.schemes)) {
          setNavDbSchemes(data.schemes);
        }
      })
      .catch(() => {
        // Offline graceful fallback to Core Catalog
      });

    fetchTerminalCatalogStats()
      .then((stats) => {
        if (!cancelled && stats) setTerminalDbStats(stats);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, []);

  // Dynamic live database autocomplete lookup across all 14,481 AMFI schemes as user types
  useEffect(() => {
    if (!suggestionsOpen && !tickerInput.trim()) return;
    let cancelled = false;
    setV1SearchLoading(true);
    const timer = window.setTimeout(() => {
      const instParam =
        suggestionFilter === 'ETF'
          ? 'ETF'
          : suggestionFilter === 'Mutual Fund'
            ? 'MUTUAL_FUND'
            : 'ALL';
      searchV1Funds({
        q: tickerInput,
        instrumentType: instParam,
        activeOnly: false,
        limit: 16,
      })
        .then((items) => {
          if (!cancelled) {
            setV1SearchResults(items);
            setV1SearchLoading(false);
          }
        })
        .catch(() => {
          if (!cancelled) setV1SearchLoading(false);
        });
    }, tickerInput.trim() ? 120 : 10);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [tickerInput, suggestionFilter, suggestionsOpen]);

  const hydrateSchemeByCode = async (schemeCode: string): Promise<ScreenerFundRecord | null> => {
    const sym = schemeCode.trim().toUpperCase();
    if (!sym) return null;
    if (hydratedFundsBySymbol[sym]) return hydratedFundsBySymbol[sym];
    const catalogHit = SCREENER_FUNDS.find((f) => f.symbol.toUpperCase() === sym);
    if (catalogHit) return catalogHit;

    const v1Dossier = await fetchV1FundDossier(sym);
    if (v1Dossier) {
      const record = buildScreenerFundFromV1Dossier(v1Dossier);
      setHydratedDossiersBySymbol((prev) => ({ ...prev, [sym]: v1Dossier }));
      setHydratedFundsBySymbol((prev) => ({ ...prev, [sym]: record }));
      return record;
    }

    try {
      const [fundRes, navRes] = await Promise.all([
        fetch(`/api/nav-master/fund/${encodeURIComponent(sym)}`).then((r) =>
          r.ok ? r.json() : null
        ),
        fetch(`/api/nav-master/nav/${encodeURIComponent(sym)}?page=1&page_size=60`).then((r) =>
          r.ok ? r.json() : null
        ),
      ]);
      if (fundRes?.payload) {
        const record = buildScreenerFundFromNavDbDetail(
          fundRes.payload as NavDbSchemeDetail,
          (navRes as { payload?: { data?: Array<{ nav_date: string; nav: number; day_change_pct: number | null }> } } | null)?.payload?.data
        );
        setHydratedFundsBySymbol((prev) => ({ ...prev, [sym]: record }));
        return record;
      }
    } catch {
      // Fallback handled cleanly
    }
    return null;
  };

  // Dismiss autocomplete suggestions dropdown when clicking outside or pressing Escape
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setSuggestionsOpen(false);
      }
    };
    const handleEscapeKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSuggestionsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleEscapeKey);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleEscapeKey);
    };
  }, []);

  const totalDbUniverseCount =
    (terminalDbStats?.totalSchemes || 0) + SCREENER_FUNDS.length + navDbSchemes.length;

  const searchSuggestions: TerminalSuggestionItem[] = useMemo(
    () =>
      buildTerminalSuggestions({
        query: tickerInput,
        catalogFunds: SCREENER_FUNDS,
        navDbSchemes,
        v1CatalogItems: v1SearchResults,
        filter: suggestionFilter,
        limit: 18,
      }),
    [tickerInput, navDbSchemes, v1SearchResults, suggestionFilter]
  );

  useEffect(() => {
    setHighlightedSuggestionIdx(0);
  }, [tickerInput, suggestionFilter]);

  const handleTogglePin = (symbol: string) => {
    const up = symbol.trim().toUpperCase();
    if (!up) return;
    setPinnedSymbols((prev) =>
      prev.includes(up) ? prev.filter((s) => s !== up) : [up, ...prev].slice(0, 6)
    );
  };

  useEffect(() => {
    setTerminalTab(initialTab);
  }, [initialTab, tabRequestNonce]);

  // Watchlist controls & live 24h tick history buffer for sparklines
  const [watchlistView, setWatchlistView] = useState<'rows' | 'cards'>('rows');
  const [assetClassFilter, setAssetClassFilter] = useState<'all' | 'mf' | 'gold' | 'debt'>('all');
  const [watchlistSort, setWatchlistSort] = useState<
    'default' | 'gainers' | 'losers' | 'rating'
  >('default');
  const [tickHistoryByTicker, setTickHistoryByTicker] = useState<Record<string, number[]>>({});

  // Data loading indicator state
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);

  // Append incoming live prices to each ticker's rolling sparkline tail
  useEffect(() => {
    setTickHistoryByTicker((prev) => {
      let changed = false;
      const next: Record<string, number[]> = { ...prev };
      for (const s of stocks) {
        const list = prev[s.ticker] || [];
        if (list[list.length - 1] !== s.price) {
          next[s.ticker] = [...list.slice(-7), s.price];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [stocks]);

  const activeStock = useMemo(() => {
    return stocks.find((s) => s.ticker === selectedTicker) || stocks[0];
  }, [stocks, selectedTicker]);

  // Hydrate authenticated user's Portfolio Ledger so held schemes overlay Avg Cost NAV & SIP markers
  useEffect(() => {
    let cancelled = false;
    const session = loadStoredAuthSession();
    if (!session?.token) {
      setPortfolioTxs([]);
      return;
    }
    fetch('/api/portfolio-ledger', {
      headers: { Authorization: `Bearer ${session.token}` },
      credentials: 'include',
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: { transactions?: PortfolioTransaction[] } | null) => {
        if (cancelled || !payload || !Array.isArray(payload.transactions)) return;
        setPortfolioTxs(payload.transactions);
      })
      .catch(() => {
        // Non-blocking enrichment
      });
    return () => {
      cancelled = true;
    };
  }, [activeStock.ticker]);

  // Match active terminal ticker or AMFI scheme code against user's FIFO portfolio holdings
  const activeHeldPosition = useMemo(() => {
    if (portfolioTxs.length === 0) return null;
    const activeSym = activeStock.ticker.trim().toUpperCase();
    const matchedFund =
      hydratedFundsBySymbol[activeSym] ||
      SCREENER_FUNDS.find((f) => f.symbol.toUpperCase() === activeSym);
    const amfiCode =
      hydratedDossiersBySymbol[activeSym]?.scheme_code?.trim().toUpperCase() ||
      matchedFund?.amfiCode?.trim().toUpperCase() ||
      '';

    const candidateCodes = new Set<string>([activeSym]);
    if (amfiCode) candidateCodes.add(amfiCode);

    const matchingTxs = portfolioTxs.filter((tx) =>
      candidateCodes.has(tx.schemeCode.trim().toUpperCase())
    );
    if (matchingTxs.length === 0) return null;

    // Normalize all matching transactions under activeSym so FIFO aggregates seamlessly
    const normalizedTxs = matchingTxs.map((tx) => ({
      ...tx,
      schemeCode: activeSym,
    }));
    const evalRes = evaluatePortfolioLedger(normalizedTxs, {
      [activeSym]: activeStock.price,
    });
    if (!evalRes.valid || evalRes.holdings.length === 0) return null;

    const holding = evalRes.holdings[0];
    const todayIso = new Date().toISOString().slice(0, 10);
    const isEtf = matchedFund?.instrumentType === 'ETF';
    const tax = evaluateSchemeTaxAndExitLoad(holding, todayIso, {
      exitLoadDaysByScheme: isEtf ? { [activeSym]: 0 } : undefined,
    });

    const markers = holding.transactions.map((tx) => {
      const isSell = tx.type === 'redemption';
      return {
        time: tx.date,
        position: (isSell ? 'aboveBar' : 'belowBar') as 'aboveBar' | 'belowBar',
        shape: (isSell ? 'arrowDown' : 'arrowUp') as 'arrowDown' | 'arrowUp',
        color: isSell ? '#d97706' : '#059669',
        text: isSell
          ? `Redeem ${tx.units.toFixed(1)}u`
          : `${tx.type === 'sip' ? 'SIP' : 'Buy'} ₹${Math.round(tx.amountInr).toLocaleString('en-IN')}`,
      };
    });

    return {
      holding,
      tax,
      averageCostLine: {
        price: holding.weightedAvgCostNav,
        label: `Avg Cost ₹${holding.weightedAvgCostNav.toFixed(2)}`,
      },
      transactionMarkers: markers,
    };
  }, [portfolioTxs, activeStock.ticker, activeStock.price, hydratedFundsBySymbol, hydratedDossiersBySymbol]);

  const activeDossier = hydratedDossiersBySymbol[activeStock.ticker.toUpperCase()];

  const activeMlPayload = useMemo(() => {
    const sym = activeStock.ticker.trim().toUpperCase();
    const matchedFund: ScreenerFundRecord =
      hydratedFundsBySymbol[sym] ||
      SCREENER_FUNDS.find((f) => f.symbol.toUpperCase() === sym) ||
      synthesizeScreenerFundFromQuote(activeStock);

    const navOnly = isNavOnlyInstrument({
      instrumentType: matchedFund.instrumentType,
      assetClass: matchedFund.category,
      sector: activeStock.sector,
      amfiSchemeCode: matchedFund.amfiCode,
    });

    const volatilityPct = Math.max(
      4,
      Math.min(
        28,
        Math.abs(Number(matchedFund.keyStats?.maxDrawdown3YPct ?? (navOnly ? 16 : 20))) * 0.72
      )
    );
    const dataset = buildExtendedDailySeries({
      symbol: sym,
      spotPrice: activeStock.price > 0 ? activeStock.price : matchedFund.price,
      annualReturnPct: matchedFund.returnsTotal?.['1Y'] ?? 13.2,
      volatilityPct,
      navOnly,
      totalDays: 420,
    });

    return {
      dataset,
      metadata: {
        schemeCode: matchedFund.amfiCode || matchedFund.symbol || sym,
        schemeName: matchedFund.name || activeStock.name,
        amc: matchedFund.about?.issuer || activeDossier?.amc || 'Financia Catalog',
        category: matchedFund.category || activeStock.sector,
        instrumentType: matchedFund.instrumentType || (navOnly ? 'Mutual Fund' : 'ETF'),
        dataMode: dataset.kind,
      },
    };
  }, [activeStock, hydratedFundsBySymbol, activeDossier]);

  // Hydrate full ScreenerFundRecord from 14k AMFI SQLite DB or SQLite nav_master whenever activeStock changes
  useEffect(() => {
    const sym = activeStock.ticker.trim().toUpperCase();
    if (!sym) return;
    if (SCREENER_FUNDS.some((f) => f.symbol.toUpperCase() === sym)) return;
    if (hydratedFundsBySymbol[sym]) return;

    let cancelled = false;
    void (async () => {
      const v1Dossier = await fetchV1FundDossier(sym);
      if (!cancelled && v1Dossier) {
        setHydratedDossiersBySymbol((prev) => ({ ...prev, [sym]: v1Dossier }));
        setHydratedFundsBySymbol((prev) => ({
          ...prev,
          [sym]: buildScreenerFundFromV1Dossier(v1Dossier),
        }));
        return;
      }

      try {
        const [fundRes, navRes] = await Promise.all([
          fetch(`/api/nav-master/fund/${encodeURIComponent(sym)}`).then((r) =>
            r.ok ? r.json() : null
          ),
          fetch(`/api/nav-master/nav/${encodeURIComponent(sym)}?page=1&page_size=60`).then((r) =>
            r.ok ? r.json() : null
          ),
        ]);
        if (cancelled || !fundRes?.payload) return;
        const record = buildScreenerFundFromNavDbDetail(
          fundRes.payload as NavDbSchemeDetail,
          (navRes as { payload?: { data?: Array<{ nav_date: string; nav: number; day_change_pct: number | null }> } } | null)?.payload?.data
        );
        setHydratedFundsBySymbol((prev) => ({ ...prev, [sym]: record }));
      } catch {
        // Non-SQLite custom symbol falls back cleanly to synthesizeScreenerFundFromQuote
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeStock.ticker, hydratedFundsBySymbol]);

  // Fetch backend institutional analytics (/api/v1/funds/:code/analytics): real NAV history,
  // trailing returns, realized risk ratios, Direct vs Regular cost drag, and category peer cohort.
  useEffect(() => {
    const sym = activeStock.ticker.trim().toUpperCase();
    if (!sym) return;
    const matchedScreener = SCREENER_FUNDS.find((f) => f.symbol.toUpperCase() === sym);
    const targetCode =
      activeDossier?.scheme_code || matchedScreener?.amfiCode || sym;

    let cancelled = false;
    setAnalyticsLoading(true);
    setLiveNavNote(null);

    void fetchV1FundAnalytics(targetCode)
      .then((res) => {
        if (!cancelled) {
          setActiveAnalytics(res);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setActiveAnalytics(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setAnalyticsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeStock.ticker, activeDossier?.scheme_code]);

  const displayedStocks = useMemo(() => {
    const matchesClass = (s: StockQuote) => {
      if (assetClassFilter === 'all') return true;
      const hay = `${s.sector} ${s.name} ${s.ticker}`.toLowerCase();
      if (assetClassFilter === 'gold') {
        return hay.includes('gold') || hay.includes('bullion') || hay.includes('paxg') || hay.includes('silver');
      }
      if (assetClassFilter === 'debt') {
        return hay.includes('gilt') || hay.includes('debt') || hay.includes('etf') || hay.includes('index') || hay.includes('bond');
      }
      return hay.includes('mutual') || hay.includes('flexi') || hay.includes('mid') || hay.includes('cap') || hay.includes('fund');
    };

    const filtered = stocks.filter(matchesClass);
    const list = filtered.length > 0 ? [...filtered] : [...stocks];
    if (watchlistSort === 'gainers') {
      list.sort((a, b) => b.changePercent - a.changePercent);
    } else if (watchlistSort === 'losers') {
      list.sort((a, b) => a.changePercent - b.changePercent);
    } else if (watchlistSort === 'rating') {
      list.sort((a, b) => b.convictionScore - a.convictionScore);
    }
    return list;
  }, [stocks, assetClassFilter, watchlistSort]);

  const handleToggleCompare = (ticker: string) => {
    if (!onComparisonTickersChange) return;
    if (ticker === activeStock.ticker) return;
    const current = comparisonTickers || [];
    if (current.includes(ticker)) {
      onComparisonTickersChange(current.filter((t) => t !== ticker));
    } else {
      onComparisonTickersChange([...current.slice(-2), ticker]);
    }
  };

  const handleExportWatchlistCsv = () => {
    const csv = buildWatchlistCsv(displayedStocks);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `financia-watchlist-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const report = activeStock.report;

  const filteredInsights = useMemo(() => {
    if (insightCategory === 'All') return report.deep_insights;
    return report.deep_insights.filter((item) => item.category === insightCategory);
  }, [report.deep_insights, insightCategory]);

  const handleCopyIdentifier = (key: string, value: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(value).catch(() => {});
    }
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1400);
  };

  const handleSyncLiveNav = async () => {
    const matchedScreener = SCREENER_FUNDS.find(
      (f) => f.symbol.toUpperCase() === activeStock.ticker.toUpperCase()
    );
    const targetCode =
      activeAnalytics?.schemeCode ||
      activeDossier?.scheme_code ||
      matchedScreener?.amfiCode ||
      activeStock.ticker;

    setRefreshingNav(true);
    setLiveNavNote(null);
    try {
      const res = await refreshV1FundNav(targetCode);
      if (res?.updated && res.nav) {
        setLiveNavNote(`Synced ₹${res.nav.toFixed(4)} (${res.navDate ?? 'AMFI'})`);
        const refreshedAnalytics = await fetchV1FundAnalytics(targetCode);
        if (refreshedAnalytics) setActiveAnalytics(refreshedAnalytics);
      } else if (res?.nav) {
        setLiveNavNote(`Verified ₹${res.nav.toFixed(4)}`);
      } else {
        setLiveNavNote('Using latest catalog NAV');
      }
    } finally {
      setRefreshingNav(false);
    }
  };

  const triggerAgentAnalysisRun = (targetTicker: string, mode: 'antigravity' | 'perseus') => {
    setIsAnalyzing(true);
    onAnalyzeCustomTicker(targetTicker, mode);
    window.setTimeout(() => {
      setIsAnalyzing(false);
    }, 180);
  };

  const handleSelectSuggestion = (item: TerminalSuggestionItem, mode: 'analyze' | 'compare') => {
    setSuggestionsOpen(false);
    setInputError(null);
    setTickerInput('');
    if (item.source === 'amfi-directory' || item.source === 'sqlite-nav-db') {
      void hydrateSchemeByCode(item.symbol);
    }
    if (mode === 'compare') {
      if (onComparisonTickersChange && item.symbol.toUpperCase() !== activeStock.ticker.toUpperCase()) {
        const current = comparisonTickers || [];
        const nextPeers = current.includes(item.symbol)
          ? current
          : [item.symbol, ...current.filter((t) => t !== item.symbol)].slice(0, 3);
        onComparisonTickersChange(nextPeers);
      }
      setAnalysisMode('multi');
      setTerminalTab('compare');
      return;
    }
    triggerAgentAnalysisRun(item.symbol, agentMode);
    setTerminalTab('individual');
  };

  const handleAnalyzeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateTickerInput(tickerInput);
    if (!validation.valid) {
      if (searchSuggestions.length > 0 && tickerInput.trim().length >= 2) {
        handleSelectSuggestion(searchSuggestions[0], 'analyze');
        return;
      }
      setInputError(validation.error || 'Enter a valid AMFI scheme code, fund name, or ETF symbol.');
      return;
    }
    setInputError(null);
    setSuggestionsOpen(false);
    const normalized = validation.normalized;
    setTickerInput('');
    triggerAgentAnalysisRun(normalized, agentMode);
    setTerminalTab('individual');
  };

  const handleCompareWithPeer = (peerCode: string) => {
    const clean = peerCode.trim().toUpperCase();
    if (!clean || clean === activeStock.ticker.toUpperCase()) return;
    if (onComparisonTickersChange) {
      const current = comparisonTickers || [];
      const nextPeers = current.includes(clean)
        ? current
        : [clean, ...current.filter((t) => t !== clean)].slice(0, 3);
      onComparisonTickersChange(nextPeers);
    }
    setAnalysisMode('multi');
    setTerminalTab('compare');
  };

  // Resolve display metrics for the Tier-2 Active Instrument Identity & KPI Ribbon
  const activeScreenerMatch = useMemo(
    () =>
      hydratedFundsBySymbol[activeStock.ticker.toUpperCase()] ||
      SCREENER_FUNDS.find((f) => f.symbol.toUpperCase() === activeStock.ticker.toUpperCase()) ||
      null,
    [activeStock.ticker, hydratedFundsBySymbol]
  );

  const headerCurrencyPrefix =
    (activeScreenerMatch?.currency || activeStock.currencyUnit || 'INR') === 'USD' ? '$' : '₹';
  const headerDisplayNav = activeAnalytics?.latestNav ?? activeStock.price;
  const headerDayChangePct = activeAnalytics?.dayChangePct ?? activeStock.changePercent;
  const headerDayChange = activeAnalytics?.dayChange ?? activeStock.change;
  const headerDisplayName =
    activeAnalytics?.schemeName || activeDossier?.scheme_name || activeStock.name;
  const headerSchemeCode =
    activeAnalytics?.schemeCode ||
    activeDossier?.scheme_code ||
    activeScreenerMatch?.amfiCode ||
    activeStock.ticker;
  const headerIsin =
    activeAnalytics?.isin || activeDossier?.isin || activeScreenerMatch?.about.isin || null;
  const headerSubCategory =
    activeAnalytics?.peerBenchmark?.subCategory ||
    activeAnalytics?.subCategory ||
    activeDossier?.sub_category ||
    activeScreenerMatch?.category ||
    activeStock.sector;
  const headerAssetClass =
    activeAnalytics?.assetClass ||
    activeDossier?.asset_class ||
    activeScreenerMatch?.about.assetClass ||
    'Fund';
  const headerAmc =
    activeAnalytics?.amc || activeDossier?.amc || activeScreenerMatch?.about.issuer || '';
  const headerTer =
    activeAnalytics?.costAnalysis.terDirectPct ??
    activeAnalytics?.costAnalysis.terRegularPct ??
    activeDossier?.expense_ratio ??
    activeScreenerMatch?.about.expenseRatioPct ??
    null;
  const header3yCagr =
    activeAnalytics?.trailingReturns.y3CagrPct ?? activeScreenerMatch?.returnsTotal?.['3Y'] ?? null;
  const headerSharpe =
    activeAnalytics?.riskMetrics.sharpeRatio ?? activeScreenerMatch?.keyStats.sharpe3Y ?? null;
  const headerMaxDd =
    activeAnalytics?.riskMetrics.maxDrawdownPct ??
    activeScreenerMatch?.keyStats.maxDrawdown3YPct ??
    null;
  const headerAumLabel =
    activeDossier?.aum_cr && activeDossier.aum_cr > 0
      ? activeDossier.aum_cr >= 1000
        ? `₹${(activeDossier.aum_cr / 1000).toFixed(1)}k Cr`
        : `₹${Math.round(activeDossier.aum_cr).toLocaleString('en-IN')} Cr`
      : activeScreenerMatch?.keyStats.aumLabel || '—';
  const isPinnedActive = pinnedSymbols.includes(activeStock.ticker.toUpperCase());

  return (
    <section
      id="live-terminal"
      aria-label="Financia Live Mutual Fund, Gold, Debt & ETF Terminal"
      className="relative w-full bg-[#f6f8fb] dark:bg-[#0b1120] text-slate-900 dark:text-slate-100 pt-5 pb-14 border-b border-slate-200 dark:border-slate-800 transition-colors"
    >
      <div className="max-w-[1360px] mx-auto px-4 md:px-6 space-y-4">
        {/* TIER 1: COMPACT INSTITUTIONAL COMMAND & SEARCH BAR */}
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              {onBackToWorkspace && (
                <button
                  type="button"
                  data-testid="terminal-back-to-workspace"
                  onClick={onBackToWorkspace}
                  className="h-8 px-2.5 rounded-lg bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  <span>Workspace</span>
                </button>
              )}
              <div className="flex items-baseline gap-2.5 min-w-0">
                <h1 className="text-base sm:text-lg font-display font-semibold text-slate-900 dark:text-white tracking-tight truncate">
                  Fund Research Terminal
                </h1>
                <span className="hidden md:inline text-[11px] font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                  {totalDbUniverseCount.toLocaleString('en-IN')} AMFI &amp; ETF Schemes · Non-Advisory
                </span>
              </div>
            </div>

            {/* Right Utility Strip (Watchlist, ML Export, Live Feed) */}
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                data-testid="toggle-watchlist-drawer"
                onClick={() => setShowWatchlistDrawer((prev) => !prev)}
                className={`h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap ${
                  showWatchlistDrawer
                    ? 'bg-slate-900 dark:bg-blue-600 text-white border-slate-900 dark:border-blue-600'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500'
                }`}
              >
                <List className="w-3.5 h-3.5" />
                <span>Watchlist ({stocks.length})</span>
              </button>

              <button
                type="button"
                data-testid="open-ml-export-modal-btn"
                onClick={() => setMlExportModalOpen(true)}
                className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-blue-500 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span className="hidden sm:inline">Export CSV</span>
              </button>

              <button
                type="button"
                onClick={onToggleLiveFeed}
                className={`h-8 px-2.5 rounded-lg text-[11px] font-mono border transition-colors whitespace-nowrap cursor-pointer ${
                  liveFeedActive
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70 font-semibold'
                    : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                }`}
              >
                {liveFeedActive ? 'Feed: LIVE' : 'Feed: PAUSED'}
              </button>
            </div>
          </div>

          {/* Unified FTS5 Search Input + Pinned Quick-Switch Row */}
          <form onSubmit={handleAnalyzeSubmit} noValidate>
            <div ref={searchBoxRef} className="relative">
              <div className="flex items-center gap-2 p-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 focus-within:border-blue-600 dark:focus-within:border-blue-500 shadow-2xs transition-colors">
                <div className="flex items-center gap-2.5 pl-2.5 flex-1 min-w-0">
                  <Search className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                  <label htmlFor="financia-ticker-input" className="sr-only">
                    Search ETF, Mutual Fund, ISIN, or AMFI Scheme Code
                  </label>
                  <input
                    id="financia-ticker-input"
                    type="text"
                    autoComplete="off"
                    role="combobox"
                    aria-expanded={suggestionsOpen}
                    aria-controls="terminal-db-suggestions"
                    aria-autocomplete="list"
                    value={tickerInput}
                    onFocus={() => setSuggestionsOpen(true)}
                    onChange={(e) => {
                      setTickerInput(e.target.value);
                      setSuggestionsOpen(true);
                      if (inputError) setInputError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setSuggestionsOpen(false);
                        return;
                      }
                      if (!suggestionsOpen) return;
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setHighlightedSuggestionIdx((prev) =>
                          searchSuggestions.length > 0 ? (prev + 1) % searchSuggestions.length : 0
                        );
                      } else if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setHighlightedSuggestionIdx((prev) =>
                          searchSuggestions.length > 0
                            ? (prev - 1 + searchSuggestions.length) % searchSuggestions.length
                            : 0
                        );
                      } else if (e.key === 'Enter' && searchSuggestions[highlightedSuggestionIdx]) {
                        e.preventDefault();
                        handleSelectSuggestion(searchSuggestions[highlightedSuggestionIdx], 'analyze');
                      }
                    }}
                    placeholder={`Search ${totalDbUniverseCount.toLocaleString('en-IN')} AMFI schemes, ETFs, ISINs, or AMC names (e.g., Parag Parikh, 122639, HDFC Mid-Cap, GOLDBEES)...`}
                    className="w-full py-1.5 bg-transparent text-slate-900 dark:text-slate-100 font-sans text-sm placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
                  />
                  {tickerInput && (
                    <button
                      type="button"
                      aria-label="Clear search query"
                      onClick={() => setTickerInput('')}
                      className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    data-testid="toggle-db-suggestions-btn"
                    onClick={() => setSuggestionsOpen((p) => !p)}
                    className="h-8 px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-mono font-medium transition-colors whitespace-nowrap cursor-pointer inline-flex items-center gap-1.5"
                  >
                    <Database className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                    <span className="hidden sm:inline">Catalog</span>
                  </button>
                  <button
                    type="submit"
                    disabled={isAnalyzing}
                    className="h-8 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold text-xs transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {isAnalyzing ? 'Loading…' : 'Open Scheme'}
                  </button>
                </div>
              </div>

              {/* Live Database Autocomplete Suggestions Dropdown */}
              {suggestionsOpen && (
                <div
                  id="terminal-db-suggestions"
                  data-testid="terminal-db-suggestions"
                  role="listbox"
                  className="absolute left-0 right-0 top-full mt-1.5 z-40 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden"
                >
                  <div className="px-4 py-2 bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          {
                            id: 'ALL' as const,
                            label: `All (${totalDbUniverseCount.toLocaleString('en-IN')})`,
                          },
                          {
                            id: 'Mutual Fund' as const,
                            label: `Mutual Funds`,
                          },
                          {
                            id: 'ETF' as const,
                            label: `ETFs`,
                          },
                          {
                            id: 'SQLITE_DB' as const,
                            label: `AMFI SQLite`,
                          },
                        ] as const
                      ).map((pill) => (
                        <button
                          key={pill.id}
                          type="button"
                          data-testid={`suggestion-filter-${pill.id.toLowerCase().replace(/\s+/g, '-')}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => setSuggestionFilter(pill.id)}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                            suggestionFilter === pill.id
                              ? 'bg-slate-900 dark:bg-blue-600 text-white'
                              : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-blue-500'
                          }`}
                        >
                          {pill.label}
                        </button>
                      ))}
                    </div>
                    <span className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                      {v1SearchLoading
                        ? 'Searching SQLite FTS5…'
                        : `${searchSuggestions.length} matches · ↑↓ Navigate · Enter Open`}
                    </span>
                  </div>

                  {searchSuggestions.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                      No exact match in local catalog for &ldquo;{tickerInput}&rdquo; — press{' '}
                      <strong className="text-slate-900 dark:text-slate-100">Open Scheme</strong> to
                      query live AMFI feeds.
                    </div>
                  ) : (
                    <div className="max-h-[340px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                      {searchSuggestions.map((item, idx) => {
                        const isHighlighted = idx === highlightedSuggestionIdx;
                        const prefix = item.currency === 'INR' ? '₹' : '$';
                        return (
                          <div
                            key={item.id}
                            role="option"
                            aria-selected={isHighlighted}
                            data-testid={`terminal-suggestion-row-${item.symbol}`}
                            onMouseEnter={() => setHighlightedSuggestionIdx(idx)}
                            className={`px-4 py-2.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 transition-colors ${
                              isHighlighted
                                ? 'bg-blue-50/80 dark:bg-blue-950/40'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                            }`}
                          >
                            <button
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => handleSelectSuggestion(item, 'analyze')}
                              className="flex-1 min-w-0 text-left cursor-pointer"
                            >
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono font-bold text-xs text-slate-900 dark:text-slate-100 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                                  {item.source === 'sqlite-nav-db' || item.source === 'amfi-directory'
                                    ? `#${item.symbol}`
                                    : item.symbol}
                                </span>
                                <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate max-w-[400px]">
                                  {item.name}
                                </span>
                                <DataHealthBadge
                                  compact
                                  status={item.hygieneStatus}
                                  reason={item.hygieneReason}
                                  latestNavDate={item.latestNavDate}
                                  businessDaysStale={item.businessDaysStale}
                                />
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-2 font-mono">
                                <span>{item.instrumentType}</span>
                                <span>· {item.category}</span>
                                {item.isin && <span>· {item.isin}</span>}
                              </div>
                            </button>

                            <div className="flex items-center gap-2 shrink-0">
                              <div className="text-right font-mono tabular-nums mr-1">
                                <div className="text-xs font-bold text-slate-900 dark:text-slate-100">
                                  {prefix}
                                  {item.price.toFixed(2)}
                                </div>
                                {item.changePct !== null && (
                                  <div
                                    className={`text-[10.5px] font-semibold ${
                                      item.changePct >= 0
                                        ? 'text-emerald-600 dark:text-emerald-400'
                                        : 'text-rose-600 dark:text-rose-400'
                                    }`}
                                  >
                                    {item.changePct >= 0 ? '+' : ''}
                                    {item.changePct.toFixed(2)}%
                                  </div>
                                )}
                              </div>

                              <button
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => handleSelectSuggestion(item, 'analyze')}
                                className="h-7 px-2.5 rounded-md bg-slate-900 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                              >
                                Open
                              </button>
                              <button
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => handleSelectSuggestion(item, 'compare')}
                                className="h-7 px-2 rounded-md bg-white dark:bg-slate-800 hover:border-blue-500 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                              >
                                <Plus className="w-3 h-3" />
                                <span>Compare</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {inputError && (
              <div
                role="alert"
                className="mt-2 px-3.5 py-2 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2"
              >
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{inputError}</span>
              </div>
            )}

            {/* Compact Pinned Quick-Switch Strip */}
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="inline-flex items-center gap-1 font-medium text-slate-500 dark:text-slate-400 mr-0.5">
                <Bookmark className="w-3 h-3 text-blue-600 dark:text-blue-400" />
                <span>Pinned:</span>
              </span>
              {pinnedSymbols.map((sym) => {
                const isActivePin = sym === activeStock.ticker.toUpperCase();
                return (
                  <span
                    key={sym}
                    data-testid={`pinned-chip-${sym}`}
                    className={`inline-flex items-center rounded-md border font-mono overflow-hidden transition-colors ${
                      isActivePin
                        ? 'bg-slate-900 dark:bg-blue-600 text-white border-slate-900 dark:border-blue-600'
                        : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        triggerAgentAnalysisRun(sym, agentMode);
                        setTerminalTab('individual');
                      }}
                      className="px-2 py-0.5 hover:opacity-80 cursor-pointer font-semibold"
                    >
                      {/^\d+$/.test(sym) ? `#${sym}` : sym}
                    </button>
                    <button
                      type="button"
                      aria-label={`Unpin ${sym}`}
                      onClick={() => handleTogglePin(sym)}
                      className={`px-1 py-0.5 border-l cursor-pointer ${
                        isActivePin
                          ? 'border-white/20 text-white/75 hover:text-white'
                          : 'border-slate-200 dark:border-slate-700 text-slate-400 hover:text-rose-500'
                      }`}
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </span>
                );
              })}

              {pinnedSymbols.length >= 2 && (
                <button
                  type="button"
                  data-testid="compare-pinned-btn"
                  onClick={() => {
                    onAnalyzeCustomTicker(pinnedSymbols[0], agentMode);
                    onComparisonTickersChange?.(pinnedSymbols.slice(1, 4));
                    setAnalysisMode('multi');
                    setTerminalTab('compare');
                  }}
                  className="px-2 py-0.5 rounded-md text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors"
                >
                  <GitCompare className="w-3 h-3" />
                  <span>Compare Pinned</span>
                </button>
              )}
            </div>
          </form>
        </div>

        {/* TIER 2: ACTIVE INSTRUMENT IDENTITY & KPI RIBBON */}
        <div
          data-testid="terminal-instrument-header"
          className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xs overflow-hidden"
        >
          <div className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            {/* Left Identity */}
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                <button
                  type="button"
                  onClick={() => handleCopyIdentifier('code', headerSchemeCode)}
                  title="Copy scheme code"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold text-slate-800 dark:text-slate-100 hover:border-blue-500 cursor-pointer"
                >
                  <span>{/^\d+$/.test(headerSchemeCode) ? `AMFI #${headerSchemeCode}` : headerSchemeCode}</span>
                  {copiedKey === 'code' ? (
                    <Check className="w-3 h-3 text-emerald-500" />
                  ) : (
                    <Copy className="w-3 h-3 text-slate-400" />
                  )}
                </button>

                {headerIsin && (
                  <button
                    type="button"
                    onClick={() => handleCopyIdentifier('isin', headerIsin)}
                    title="Copy ISIN"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-blue-500 cursor-pointer"
                  >
                    <span>{headerIsin}</span>
                    {copiedKey === 'isin' ? (
                      <Check className="w-3 h-3 text-emerald-500" />
                    ) : (
                      <Copy className="w-3 h-3 text-slate-400" />
                    )}
                  </button>
                )}

                <DataHealthBadge
                  compact
                  status={activeAnalytics?.hygiene.status ?? activeDossier?.hygiene_status ?? 'verified_live'}
                  reason={activeAnalytics?.hygiene.reason ?? activeDossier?.hygiene_reason}
                  latestNavDate={activeAnalytics?.latestNavDate ?? activeDossier?.nav_date}
                  businessDaysStale={activeAnalytics?.hygiene.businessDaysStale ?? activeDossier?.business_days_stale ?? 0}
                />

                {activeAnalytics?.sebi2026 && (
                  <span className="text-slate-500 dark:text-slate-400">
                    SEBI 2026: <strong className="text-slate-700 dark:text-slate-200">{activeAnalytics.sebi2026.primaryCategory}</strong>
                  </span>
                )}
              </div>

              <h2 className="text-lg sm:text-2xl font-display font-bold text-slate-900 dark:text-white tracking-tight leading-snug">
                {headerDisplayName}
              </h2>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                <span>{headerAssetClass}</span>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-slate-700 dark:text-slate-300">{headerSubCategory}</span>
                {headerAmc && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{headerAmc}</span>
                  </>
                )}
                {activeAnalytics?.planType && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {activeAnalytics.planType} · {activeAnalytics.optionType}
                    </span>
                  </>
                )}
              </div>
            </div>

            {/* Right NAV Quote & Direct Action Bar */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-4 shrink-0">
              <div className="sm:text-right">
                <div className="flex sm:justify-end items-baseline gap-2">
                  <span
                    data-testid="terminal-active-nav"
                    className="text-2xl sm:text-3xl font-display font-bold text-slate-900 dark:text-white tabular-nums"
                  >
                    {headerCurrencyPrefix}
                    {headerDisplayNav.toFixed(2)}
                  </span>
                  <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                    {headerCurrencyPrefix === '$' ? 'USD' : 'INR'}
                  </span>
                </div>
                <div className="flex sm:justify-end items-center gap-2 mt-0.5 text-xs font-mono tabular-nums">
                  <span
                    className={`inline-flex items-center gap-1 font-semibold ${
                      headerDayChangePct >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {headerDayChangePct >= 0 ? (
                      <TrendingUp className="w-3.5 h-3.5" />
                    ) : (
                      <TrendingDown className="w-3.5 h-3.5" />
                    )}
                    {headerDayChange >= 0 ? '+' : ''}
                    {headerDayChange.toFixed(2)} ({headerDayChangePct >= 0 ? '+' : ''}
                    {headerDayChangePct.toFixed(2)}%)
                  </span>
                  <span className="text-slate-400 dark:text-slate-500">
                    · {activeAnalytics?.latestNavDate || activeDossier?.nav_date || 'Latest NAV'}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 sm:pl-4 sm:border-l border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  data-testid="terminal-sync-nav-btn"
                  disabled={refreshingNav}
                  onClick={handleSyncLiveNav}
                  className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-emerald-500 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 ${refreshingNav ? 'animate-spin' : ''}`} />
                  <span>{liveNavNote ?? 'Sync NAV'}</span>
                </button>

                <button
                  type="button"
                  data-testid="terminal-pin-active-btn"
                  onClick={() => handleTogglePin(activeStock.ticker)}
                  className={`h-8 px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                    isPinnedActive
                      ? 'bg-blue-50 dark:bg-blue-950/50 border-blue-300 dark:border-blue-700 text-blue-700 dark:text-blue-300'
                      : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500'
                  }`}
                >
                  {isPinnedActive ? (
                    <BookmarkCheck className="w-3.5 h-3.5" />
                  ) : (
                    <Bookmark className="w-3.5 h-3.5" />
                  )}
                  <span>{isPinnedActive ? 'Pinned' : 'Pin'}</span>
                </button>

                {onOpenSetAlert && (
                  <button
                    type="button"
                    data-testid="terminal-alert-active-btn"
                    onClick={() => onOpenSetAlert(activeStock)}
                    className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-blue-500 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Bell className="w-3.5 h-3.5 text-amber-500" />
                    <span>Alert</span>
                  </button>
                )}

                <button
                  type="button"
                  data-testid="terminal-compare-active-btn"
                  onClick={() => {
                    setAnalysisMode('multi');
                    if (
                      onComparisonTickersChange &&
                      (!comparisonTickers || comparisonTickers.length === 0)
                    ) {
                      onComparisonTickersChange(
                        selectPeerComparisonSymbols(activeStock.ticker, SCREENER_FUNDS, 2)
                      );
                    }
                    setTerminalTab('compare');
                  }}
                  className="h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <GitCompare className="w-3.5 h-3.5" />
                  <span>Compare</span>
                </button>
              </div>
            </div>
          </div>

          {/* 5-Column Institutional KPI Ribbon */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 border-t border-slate-200 dark:border-slate-800 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800 bg-slate-50/70 dark:bg-slate-950/60">
            <div className="px-4 py-3">
              <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
                AUM / Category Cohort
              </div>
              <div className="mt-0.5 text-sm font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                {headerAumLabel}
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                {activeAnalytics?.peerBenchmark.cohortSize
                  ? `${activeAnalytics.peerBenchmark.cohortSize} schemes in category`
                  : headerSubCategory}
              </div>
            </div>

            <div className="px-4 py-3">
              <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
                Expense Ratio (TER)
              </div>
              <div className="mt-0.5 text-sm font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                {headerTer !== null ? `${headerTer.toFixed(2)}%` : '—'}
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400 tabular-nums">
                {activeAnalytics?.peerBenchmark.medianTerPct !== null &&
                activeAnalytics?.peerBenchmark.medianTerPct !== undefined
                  ? `Cat Median ${activeAnalytics.peerBenchmark.medianTerPct.toFixed(2)}%`
                  : 'Annual net fee'}
              </div>
            </div>

            <div className="px-4 py-3">
              <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
                3Y Trailing CAGR
              </div>
              <div
                className={`mt-0.5 text-sm font-mono font-bold tabular-nums ${
                  header3yCagr === null
                    ? 'text-slate-400'
                    : header3yCagr >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {header3yCagr !== null ? `${header3yCagr >= 0 ? '+' : ''}${header3yCagr.toFixed(2)}%` : '—'}
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400 tabular-nums">
                {activeAnalytics?.peerBenchmark.median3yPct !== null &&
                activeAnalytics?.peerBenchmark.median3yPct !== undefined
                  ? `Cat Median ${activeAnalytics.peerBenchmark.median3yPct >= 0 ? '+' : ''}${activeAnalytics.peerBenchmark.median3yPct.toFixed(2)}%`
                  : 'Annualized NAV return'}
              </div>
            </div>

            <div className="px-4 py-3">
              <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
                Sharpe / Volatility
              </div>
              <div className="mt-0.5 text-sm font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                {headerSharpe !== null ? headerSharpe.toFixed(2) : '—'}
                {activeAnalytics?.riskMetrics.annualizedVolatilityPct !== null &&
                  activeAnalytics?.riskMetrics.annualizedVolatilityPct !== undefined && (
                    <span className="text-xs font-normal text-slate-500 dark:text-slate-400 ml-1.5">
                      · σ {activeAnalytics.riskMetrics.annualizedVolatilityPct.toFixed(1)}%
                    </span>
                  )}
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400 tabular-nums">
                {activeAnalytics?.peerBenchmark.medianSharpe !== null &&
                activeAnalytics?.peerBenchmark.medianSharpe !== undefined
                  ? `Cat Median ${activeAnalytics.peerBenchmark.medianSharpe.toFixed(2)}`
                  : 'Risk-adjusted return'}
              </div>
            </div>

            <div className="px-4 py-3">
              <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
                Max Drawdown / Risk
              </div>
              <div className="mt-0.5 text-sm font-mono font-bold text-rose-600 dark:text-rose-400 tabular-nums">
                {headerMaxDd !== null ? `${headerMaxDd.toFixed(2)}%` : '—'}
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">
                {activeDossier?.riskometer || 'SEBI Riskometer'}
              </div>
            </div>
          </div>
        </div>

        {/* CLEAN SINGLE-ROW WORKSPACE TABS (Zero clipped tabs, zero badge clutter) */}
        <div
          data-testid="terminal-tab-bar"
          role="tablist"
          aria-label="Terminal workspace views"
          className="flex items-center gap-1 overflow-x-auto border-b border-slate-200 dark:border-slate-800 pb-0"
        >
          {(
            [
              { id: 'individual', label: 'Overview', icon: PieChart },
              { id: 'chart', label: 'Chart & Technicals', icon: BarChart3 },
              { id: 'compare', label: 'Compare & Overlap', icon: GitCompare },
              { id: 'allocator', label: 'Portfolio Allocator', icon: Layers },
              { id: 'backtest', label: 'Backtest Lab', icon: Activity },
              { id: 'risk', label: 'Risk & Disclosures', icon: ShieldAlert },
              { id: 'bulk', label: 'Catalog Data', icon: Table2 },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = terminalTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`terminal-tab-${tab.id}`}
                onClick={() => {
                  setTerminalTab(tab.id);
                  if (
                    tab.id === 'compare' &&
                    analysisMode === 'multi' &&
                    onComparisonTickersChange &&
                    (!comparisonTickers || comparisonTickers.length === 0)
                  ) {
                    onComparisonTickersChange(
                      selectPeerComparisonSymbols(activeStock.ticker, SCREENER_FUNDS, 2)
                    );
                  }
                }}
                className={`h-10 px-3.5 text-xs font-semibold inline-flex items-center gap-1.5 border-b-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 -mb-px ${
                  active
                    ? 'border-blue-600 text-blue-600 dark:text-blue-400 dark:border-blue-400'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Wave 4: Compact Held Position Summary Pill (Strictly Non-Trading, Only When Viewing a Held Scheme) */}
        {activeHeldPosition && (
          <div
            data-testid="held-position-summary-pill"
            className="mb-5 rounded-[10px] border border-blue-200 dark:border-blue-800/70 bg-blue-50/70 dark:bg-blue-950/30 px-3.5 py-2 flex flex-wrap items-center justify-between gap-3 text-xs tabular-nums"
          >
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-300">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Held Position</span>
              </span>
              <span className="font-mono text-slate-700 dark:text-slate-200">
                Units:{' '}
                <strong className="text-slate-950 dark:text-white">
                  {activeHeldPosition.holding.unitsHeld.toFixed(4)}
                </strong>
              </span>
              <span className="font-mono text-slate-700 dark:text-slate-200">
                Avg NAV:{' '}
                <strong className="text-slate-950 dark:text-white">
                  ₹{activeHeldPosition.holding.weightedAvgCostNav.toFixed(2)}
                </strong>
              </span>
              <span className="font-mono text-slate-700 dark:text-slate-200">
                Unrealized:{' '}
                <strong
                  className={
                    activeHeldPosition.holding.unrealizedPnlPct >= 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-rose-700 dark:text-rose-400'
                  }
                >
                  {activeHeldPosition.holding.unrealizedPnlPct >= 0 ? '+' : ''}
                  {activeHeldPosition.holding.unrealizedPnlPct.toFixed(2)}%
                </strong>
              </span>
              <span className="font-mono text-slate-700 dark:text-slate-200">
                Exit-Load Free:{' '}
                <strong className="text-slate-950 dark:text-white">
                  {activeHeldPosition.tax.exitLoadFreeUnits.toFixed(2)}u (
                  {activeHeldPosition.tax.exitLoadFreePct.toFixed(0)}%)
                </strong>
              </span>
            </div>
            {terminalTab !== 'chart' && (
              <button
                type="button"
                data-testid="held-pill-open-chart"
                onClick={() => setTerminalTab('chart')}
                className="text-[11px] font-semibold text-blue-700 dark:text-blue-300 hover:underline cursor-pointer whitespace-nowrap"
              >
                View Avg Cost &amp; SIP Markers on Chart →
              </button>
            )}
          </div>
        )}

        {/* Collapsible Live Watchlist Panel (All Hydrated Instruments with 24-Hour Sparklines) */}
        {showWatchlistDrawer && (
        <div
          data-testid="terminal-watchlist-panel"
          className="glass-card-light rounded-[12px] border border-[#e3e8ee] mb-7 overflow-hidden"
        >
          {/* Watchlist Toolbar */}
          <div className="px-4 py-3 bg-white/80 border-b border-[#e3e8ee] flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-display font-semibold text-[#0f172a] mr-1">
                Active Watchlist ({displayedStocks.length})
              </h3>
              <div
                role="group"
                aria-label="Filter watchlist by asset class"
                className="inline-flex items-center p-0.5 rounded-[7px] bg-[#f1f5f9] border border-[#e2e8f0]"
              >
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'mf', label: 'Mutual Funds' },
                    { id: 'gold', label: 'Gold' },
                    { id: 'debt', label: 'Debt & ETFs' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setAssetClassFilter(tab.id)}
                    className={`px-2.5 py-1 rounded-[5px] text-[11.5px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      assetClassFilter === tab.id
                        ? 'bg-[#0f172a] text-white font-semibold'
                        : 'text-[#475569] hover:text-[#0f172a]'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="watchlist-sort-select" className="sr-only">
                Sort watchlist
              </label>
              <select
                id="watchlist-sort-select"
                value={watchlistSort}
                onChange={(e) =>
                  setWatchlistSort(e.target.value as 'default' | 'gainers' | 'losers' | 'rating')
                }
                className="h-8 px-2.5 rounded-[7px] bg-white border border-[#cbd5e1] text-xs font-medium text-[#334155] focus:outline-none focus:border-[#2563eb] cursor-pointer"
              >
                <option value="default">Sort: Watchlist Order</option>
                <option value="gainers">24H Change: High → Low</option>
                <option value="losers">24H Change: Low → High</option>
                <option value="rating">Composite Rating</option>
              </select>

              <div
                role="group"
                aria-label="Watchlist layout view"
                className="inline-flex items-center p-0.5 rounded-[7px] bg-[#f1f5f9] border border-[#e2e8f0]"
              >
                <button
                  type="button"
                  data-testid="watchlist-view-rows"
                  aria-pressed={watchlistView === 'rows'}
                  onClick={() => setWatchlistView('rows')}
                  className={`px-2.5 py-1 rounded-[5px] text-xs font-medium inline-flex items-center gap-1 transition-colors cursor-pointer ${
                    watchlistView === 'rows'
                      ? 'bg-white text-[#0f172a] shadow-xs font-semibold'
                      : 'text-[#64748b] hover:text-[#0f172a]'
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                  <span>Rows</span>
                </button>
                <button
                  type="button"
                  data-testid="watchlist-view-cards"
                  aria-pressed={watchlistView === 'cards'}
                  onClick={() => setWatchlistView('cards')}
                  className={`px-2.5 py-1 rounded-[5px] text-xs font-medium inline-flex items-center gap-1 transition-colors cursor-pointer ${
                    watchlistView === 'cards'
                      ? 'bg-white text-[#0f172a] shadow-xs font-semibold'
                      : 'text-[#64748b] hover:text-[#0f172a]'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  <span>Cards</span>
                </button>
              </div>

              <button
                type="button"
                onClick={handleExportWatchlistCsv}
                data-testid="watchlist-export-csv"
                className="h-8 px-2.5 rounded-[7px] bg-white hover:bg-[#f8fafc] border border-[#cbd5e1] text-xs font-medium text-[#334155] hover:text-[#0f172a] inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 text-[#2563eb]" />
                <span>CSV</span>
              </button>
            </div>
          </div>

          {watchlistView === 'rows' ? (
            /* Institutional Watchlist Rows with Inline 24-Hour SVG Sparklines */
            <div data-testid="terminal-watchlist-rows" className="overflow-x-auto max-h-[380px] overflow-y-auto bg-white/95">
              <table className="w-full text-left border-collapse min-w-[820px]">
                <thead>
                  <tr className="border-b border-[#e2e8f0] bg-[#f8fafc] text-[11px] font-mono uppercase tracking-wider text-[#64748b]">
                    <th className="py-2.5 pl-4 pr-3 font-semibold">Instrument</th>
                    <th className="py-2.5 px-3 font-semibold">24H Trend</th>
                    <th className="py-2.5 px-3 font-semibold">24H Range</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Spot / NAV</th>
                    <th className="py-2.5 px-3 font-semibold text-right">24H Change</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Rating</th>
                    <th className="py-2.5 pl-3 pr-4 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f1f5f9]">
                  {displayedStocks.map((item) => {
                    const active = item.ticker === activeStock.ticker;
                    const alertCount = alerts.filter((a) => a.ticker === item.ticker).length;
                    const isCompared = (comparisonTickers || []).includes(item.ticker);
                    const sparkData = build24hSparklineSeries(
                      item,
                      tickHistoryByTicker[item.ticker] || []
                    );
                    const pos = sparkData.isPositive;

                    return (
                      <tr
                        key={item.ticker}
                        data-testid={`watchlist-row-${item.ticker}`}
                        className={`transition-colors ${
                          active ? 'bg-[#eff6ff]/70' : 'hover:bg-[#f8fafc]'
                        }`}
                      >
                        <td className="py-2.5 pl-4 pr-3">
                          <button
                            type="button"
                            onClick={() => onSelectTicker(item.ticker)}
                            className="text-left group cursor-pointer block w-full"
                          >
                            <div className="flex items-center gap-2">
                              <span
                                className={`w-1.5 h-5 rounded-full shrink-0 ${
                                  active ? 'bg-[#2563eb]' : 'bg-transparent group-hover:bg-[#cbd5e1]'
                                }`}
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono font-bold text-sm text-[#0f172a] group-hover:text-[#2563eb] transition-colors">
                                    {item.ticker}
                                  </span>
                                  <span className="text-[11px] text-[#64748b] truncate max-w-[140px]">
                                    {item.sector}
                                  </span>
                                  {alertCount > 0 && (
                                    <span
                                      className="inline-flex items-center gap-0.5 text-[10px] font-mono text-[#2563eb]"
                                      title={`${alertCount} active alert${alertCount > 1 ? 's' : ''}`}
                                    >
                                      <Bell className="w-2.5 h-2.5" />
                                      {alertCount}
                                    </span>
                                  )}
                                </div>
                                <div className="text-xs text-[#475569] truncate max-w-[230px]">
                                  {item.name}
                                </div>
                              </div>
                            </div>
                          </button>
                        </td>

                        {/* Performant Pure-SVG 24H Sparkline */}
                        <td className="py-2.5 px-3">
                          <TickerSparklineSvg
                            ticker={item.ticker}
                            values={sparkData.points}
                            isPositive={pos}
                            width={116}
                            height={30}
                          />
                        </td>

                        {/* 24H Low-High Range Indicator */}
                        <td className="py-2.5 px-3">
                          <div className="w-28">
                            <div className="flex items-center justify-between text-[10px] font-mono text-[#64748b] tabular-nums mb-1">
                              <span>{sparkData.min.toFixed(1)}</span>
                              <span>{sparkData.max.toFixed(1)}</span>
                            </div>
                            <div className="h-1.5 w-full rounded-full bg-[#e2e8f0] relative overflow-hidden">
                              <div
                                className="absolute top-0 bottom-0 left-0 rounded-full"
                                style={{
                                  width: `${Math.max(8, sparkData.rangePositionPct)}%`,
                                  backgroundColor: pos ? '#059669' : '#dc2626',
                                }}
                              />
                            </div>
                          </div>
                        </td>

                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-sm text-[#0f172a] tabular-nums whitespace-nowrap">
                          {formatCurrency(item.price, 2, item.currencyUnit || 'INR')}
                        </td>

                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <span
                            className={`inline-flex items-center justify-end gap-1 font-mono text-xs font-semibold tabular-nums ${
                              pos ? 'text-[#059669]' : 'text-[#dc2626]'
                            }`}
                          >
                            {pos ? (
                              <TrendingUp className="w-3.5 h-3.5" />
                            ) : (
                              <TrendingDown className="w-3.5 h-3.5" />
                            )}
                            {pos ? '+' : ''}
                            {item.changePercent.toFixed(2)}%
                          </span>
                        </td>

                        <td className="py-2.5 px-3 text-right font-mono text-xs font-semibold text-[#2563eb] tabular-nums whitespace-nowrap">
                          {item.convictionScore}
                          <span className="text-[#94a3b8] font-normal">/100</span>
                        </td>

                        <td className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {onComparisonTickersChange && (
                              <button
                                type="button"
                                disabled={active}
                                onClick={() => handleToggleCompare(item.ticker)}
                                aria-label={`Compare ${item.ticker} against ${activeStock.ticker}`}
                                title={
                                  active
                                    ? 'Primary chart instrument'
                                    : isCompared
                                      ? `Remove ${item.ticker} from comparison overlay`
                                      : `Overlay ${item.ticker} on chart`
                                }
                                className={`h-7 px-2 rounded-[6px] border text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-default ${
                                  isCompared
                                    ? 'bg-[#2563eb] text-white border-[#2563eb]'
                                    : 'bg-white text-[#475569] border-[#cbd5e1] hover:border-[#2563eb] hover:text-[#2563eb]'
                                }`}
                              >
                                <GitCompare className="w-3 h-3" />
                                <span>{isCompared ? 'Added' : 'Compare'}</span>
                              </button>
                            )}
                            {onOpenSetAlert && (
                              <button
                                type="button"
                                onClick={() => onOpenSetAlert(item)}
                                aria-label={`Set price alert for ${item.ticker}`}
                                title={`Set price alert for ${item.ticker}`}
                                className="h-7 w-7 rounded-[6px] bg-white hover:bg-[#eff6ff] border border-[#cbd5e1] hover:border-[#2563eb] text-[#475569] hover:text-[#2563eb] inline-flex items-center justify-center transition-colors cursor-pointer"
                              >
                                <Bell className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            /* Cards View — Also Embedding 24H SVG Sparklines */
            <div
              data-testid="terminal-watchlist-cards"
              className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 bg-[#f8fafc]/60"
            >
              {displayedStocks.map((item) => {
                const active = item.ticker === activeStock.ticker;
                const alertCount = alerts.filter((a) => a.ticker === item.ticker).length;
                const sparkData = build24hSparklineSeries(
                  item,
                  tickHistoryByTicker[item.ticker] || []
                );
                const pos = sparkData.isPositive;

                return (
                  <button
                    key={item.ticker}
                    type="button"
                    onClick={() => onSelectTicker(item.ticker)}
                    className={`p-4 rounded-[10px] bg-white border text-left transition-all cursor-pointer ${
                      active
                        ? 'border-[#2563eb] ring-1 ring-[#2563eb]/25'
                        : 'border-[#e2e8f0] hover:border-[#94a3b8]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-bold text-sm text-[#0f172a]">
                            {item.ticker}
                          </span>
                          {alertCount > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-mono text-[#2563eb]">
                              <Bell className="w-2.5 h-2.5" />
                              {alertCount}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[#64748b] truncate">{item.name}</div>
                      </div>
                      <span
                        className={`text-xs font-mono font-semibold tabular-nums flex items-center gap-0.5 shrink-0 ${
                          pos ? 'text-[#059669]' : 'text-[#dc2626]'
                        }`}
                      >
                        {pos ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                        {pos ? '+' : ''}
                        {item.changePercent.toFixed(2)}%
                      </span>
                    </div>

                    <div className="my-2.5 flex items-center justify-between gap-3">
                      <TickerSparklineSvg
                        ticker={item.ticker}
                        values={sparkData.points}
                        isPositive={pos}
                        width={156}
                        height={34}
                      />
                      <div className="text-right shrink-0">
                        <div className="font-mono font-semibold text-sm text-[#0f172a] tabular-nums">
                          {formatCurrency(item.price, 2, item.currencyUnit || 'INR')}
                        </div>
                        <div className="text-[11px] font-mono text-[#2563eb] tabular-nums">
                          Rating {item.convictionScore}/100
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        )}

        {/* TAB 1: CHART & TECHNICALS */}
        {terminalTab === 'chart' && (
          <>
            {/* Main High-Contrast Intelligence Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Left 8 Columns: Real-Time Interactive Price Chart + 4Q Financial Performance */}
              <div className="lg:col-span-8 flex flex-col gap-6">
            {/* Primary Interactive Price, Technicals, RSI Overlay & Multi-Ticker Comparison Card */}
            <TerminalMainChartCard
              activeStock={activeStock}
              stocks={stocks}
              alerts={alerts}
              comparisonTickers={analysisMode === 'single' ? [] : comparisonTickers}
              onComparisonTickersChange={(next) => {
                if (next.length > 0 && analysisMode === 'single') {
                  setAnalysisMode('multi');
                }
                onComparisonTickersChange?.(next);
              }}
              onOpenSetAlert={onOpenSetAlert}
              amfiSchemeCode={
                activeAnalytics?.schemeCode ||
                hydratedDossiersBySymbol[activeStock.ticker.toUpperCase()]?.scheme_code
              }
              analyticsNavHistory={activeAnalytics?.navHistory ?? null}
              liveNavOverride={
                activeAnalytics?.latestNav
                  ? {
                      nav: activeAnalytics.latestNav,
                      changeAbs: activeAnalytics.dayChange,
                      changePct: activeAnalytics.dayChangePct,
                      navDate: activeAnalytics.latestNavDate,
                    }
                  : null
              }
              averageCostLine={activeHeldPosition?.averageCostLine ?? null}
              transactionMarkers={activeHeldPosition?.transactionMarkers}
            />

            {/* Interactive 30-Day Historical Performance Chart (Lightweight Charts v5 Canvas) */}
            <TerminalPriceTrendChart stock={activeStock} />

            {/* Trailing 4-Quarter Authentic NAV Returns & Drawdown Ledger (Live AMFI / SQLite) */}
            <LiveQuarterlyLedgerCard activeStock={activeStock} />
          </div>

          {/* Right 4 Columns: Factual Scheme Mandate & Trailing Telemetry (Zero Synthetic Audio) */}
          <div className="lg:col-span-4 flex flex-col gap-5">
            <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 flex flex-col justify-between space-y-4">
              <div>
                <div className="flex items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-200 dark:border-slate-800">
                  <span className="text-[11px] font-mono font-semibold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                    Quantitative Scheme Snapshot
                  </span>
                  <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    Non-Advisory
                  </span>
                </div>

                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed mb-4">
                  {activeDossier?.objective || report.verdict.summary}
                </p>

                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-2.5">
                  Key Quantitative Facts
                </div>
                <ul className="space-y-2">
                  {report.verdict.key_takeaways.slice(0, 4).map((item, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {activeAnalytics?.costAnalysis.spreadBps !== null &&
                activeAnalytics?.costAnalysis.spreadBps !== undefined && (
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 p-3.5 space-y-1 text-xs">
                    <div className="font-mono text-[10.5px] uppercase text-slate-500 dark:text-slate-400">
                      Direct vs Regular Cost Spread
                    </div>
                    <div className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                      {activeAnalytics.costAnalysis.terDirectPct?.toFixed(2)}% Direct vs{' '}
                      {activeAnalytics.costAnalysis.terRegularPct?.toFixed(2)}% Regular (
                      {activeAnalytics.costAnalysis.spreadBps} bps)
                    </div>
                  </div>
                )}
            </div>

            {activeAnalytics && (
              <TerminalPeerAndPerformancePanel
                analytics={activeAnalytics}
                loading={analyticsLoading}
                activeSymbol={activeStock.ticker}
                currencyPrefix={headerCurrencyPrefix}
                mode="performance"
                onInspectPeer={(code) => triggerAgentAnalysisRun(code, agentMode)}
                onComparePeer={handleCompareWithPeer}
              />
            )}
          </div>
        </div>

            {/* 90-Day Recharts Statistical Correlation Matrix for Selected Comparison Tickers */}
            <div className="mt-6">
              <TerminalCorrelationMatrix90d
                primarySymbol={activeStock.ticker}
                comparisonTickers={comparisonTickers || []}
                stocks={stocks}
                onChangeComparisonTickers={onComparisonTickersChange}
              />
            </div>
          </>
        )}

        {/* SECTION 1: OVERVIEW & INSTITUTIONAL DOSSIER (Chart + Trailing Returns + Peer Cohort + Holdings + SEBI 2026) */}
        {terminalTab === 'individual' && (
          <TerminalIndividualAnalysisPanel
            activeStock={activeStock}
            hydratedFund={hydratedFundsBySymbol[activeStock.ticker.toUpperCase()] || null}
            hydratedDossier={hydratedDossiersBySymbol[activeStock.ticker.toUpperCase()] || null}
            analytics={activeAnalytics}
            analyticsLoading={analyticsLoading}
            navDbSchemes={navDbSchemes}
            isPinned={isPinnedActive}
            onTogglePin={handleTogglePin}
            onSelectInstrument={(sym) => onAnalyzeCustomTicker(sym, agentMode)}
            onCompareWithFund={(symA) => {
              onAnalyzeCustomTicker(symA, agentMode);
              setTerminalTab('compare');
            }}
            onComparePeer={handleCompareWithPeer}
            onOpenBacktest={() => setTerminalTab('backtest')}
            embeddedChart={
              <TerminalMainChartCard
                activeStock={activeStock}
                stocks={stocks}
                alerts={alerts}
                comparisonTickers={analysisMode === 'single' ? [] : comparisonTickers}
                onComparisonTickersChange={(next) => {
                  if (next.length > 0 && analysisMode === 'single') {
                    setAnalysisMode('multi');
                  }
                  onComparisonTickersChange?.(next);
                }}
                onOpenSetAlert={onOpenSetAlert}
                amfiSchemeCode={
                  activeAnalytics?.schemeCode ||
                  hydratedDossiersBySymbol[activeStock.ticker.toUpperCase()]?.scheme_code
                }
                analyticsNavHistory={activeAnalytics?.navHistory ?? null}
                liveNavOverride={
                  activeAnalytics?.latestNav
                    ? {
                        nav: activeAnalytics.latestNav,
                        changeAbs: activeAnalytics.dayChange,
                        changePct: activeAnalytics.dayChangePct,
                        navDate: activeAnalytics.latestNavDate,
                      }
                    : null
                }
                compactHeader
                averageCostLine={activeHeldPosition?.averageCostLine ?? null}
                transactionMarkers={activeHeldPosition?.transactionMarkers}
              />
            }
          />
        )}

        {/* SECTION 2: COMPARE ANY TWO OR UP TO FOUR FUNDS (SECTOR & TYPE INDEPENDENT) + 90D CORRELATION MATRIX */}
        {terminalTab === 'compare' && (
          <div className="space-y-6">
            <TerminalCrossFundComparePanel
              primarySymbol={activeStock.ticker}
              comparisonTickers={comparisonTickers || []}
              extraFunds={Object.values(hydratedFundsBySymbol)}
              analysisMode={analysisMode}
              onSwitchAnalysisMode={setAnalysisMode}
              onSelectPrimary={(sym) => onAnalyzeCustomTicker(sym, agentMode)}
              onChangeComparisonTickers={(next) => onComparisonTickersChange?.(next)}
              onHydrateSchemeCode={hydrateSchemeByCode}
            />

            <TerminalCorrelationMatrix90d
              primarySymbol={activeStock.ticker}
              comparisonTickers={comparisonTickers || []}
              stocks={stocks}
              onChangeComparisonTickers={onComparisonTickersChange}
            />
          </div>
        )}

        {/* TAB 3: CUSTOM % PORTFOLIO ALLOCATOR & HISTORICAL RETURN PROJECTION */}
        {terminalTab === 'allocator' && (
          <TerminalPortfolioAllocator
            initialSymbols={[activeStock.ticker, ...(comparisonTickers || [])]}
            onSyncSymbols={(syms) => {
              if (syms.length > 0 && syms[0] !== activeStock.ticker) {
                onAnalyzeCustomTicker(syms[0], agentMode);
              }
              if (syms.length > 1) {
                onComparisonTickersChange?.(syms.slice(1, 5));
              }
            }}
          />
        )}

        {/* TAB 4B: WAVE 2 ZERO-LOOKAHEAD QUANTITATIVE BACKTESTER & SEASONALITY LAB */}
        {terminalTab === 'backtest' && (
          <TerminalBacktestTab
            symbol={activeStock.ticker}
            instrumentName={activeMlPayload.metadata.schemeName || activeStock.name}
            dataset={activeMlPayload.dataset}
            currencySymbol={/NYSE|NASDAQ|US ETF|SPDR|Invesco|Vanguard|iShares/i.test(`${activeMlPayload.metadata.amc} ${activeStock.name}`) ? '$' : '₹'}
          />
        )}

        {/* TAB 4: FULL-UNIVERSE BULK DATA VIEW */}
        {terminalTab === 'bulk' && (
          <TerminalBulkDataPanel
            primarySymbol={activeStock.ticker}
            comparisonTickers={comparisonTickers || []}
            onSelectPrimary={(sym) => onAnalyzeCustomTicker(sym, agentMode)}
            onChangeComparisonTickers={(next) => onComparisonTickersChange?.(next)}
            onJumpToCompare={() => {
              setAnalysisMode('multi');
              setTerminalTab('compare');
            }}
            onJumpToAllocator={() => setTerminalTab('allocator')}
          />
        )}

        {/* TAB 3: RISK, VaR & SCENARIOS */}
        {terminalTab === 'risk' && (
          <div className="space-y-6">
            <TerminalRiskStressPanel
              primarySymbol={activeStock.ticker}
              comparisonTickers={comparisonTickers || []}
              analysisMode={analysisMode}
              onSelectInstrument={(sym) => onAnalyzeCustomTicker(sym, agentMode)}
            />

            {/* Upside, Downside & Base Scenarios */}
            <div className="glass-card-light rounded-[12px] border border-[#e3e8ee] p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 mb-6 border-b border-[#E5E7EB]">
            <div>
              <h3 className="text-lg font-display font-semibold text-[#131722]">
                Upside, Downside &amp; Base Scenarios — {activeStock.ticker}
              </h3>
              <p className="text-xs text-[#6B7280] mt-0.5">
                Structured Bull, Bear, and Base outlooks benchmarked against AMFI &amp; custodial disclosures
              </p>
            </div>
            <div
              role="group"
              aria-label="Filter scenario cases"
              className="inline-flex items-center p-1 rounded-lg bg-[#F4F5F7] border border-[#E5E7EB]"
            >
              {(['all', 'bull', 'bear', 'base'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setActiveCaseTab(tab)}
                  className={`px-3 py-1 rounded text-xs font-medium capitalize transition-colors cursor-pointer ${
                    activeCaseTab === tab
                      ? 'bg-[#131722] text-white font-semibold'
                      : 'text-[#4B5563] hover:text-[#131722]'
                  }`}
                >
                  {tab === 'all' ? 'All Scenarios' : `${tab} Case`}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {(activeCaseTab === 'all' || activeCaseTab === 'bull') && (
              <div className="rounded-xl bg-[#F9FAFB] border border-[#089981]/30 p-5">
                <div className="flex items-center gap-2 text-xs font-mono font-semibold text-[#089981] mb-4">
                  <TrendingUp className="w-4 h-4" />
                  <span>UPSIDE BULL CASE</span>
                </div>
                <div className="space-y-4">
                  {report.bull_case.map((c, idx) => (
                    <div key={idx}>
                      <div className="text-sm font-semibold text-[#131722] mb-1">{c.point}</div>
                      <p className="text-xs text-[#4B5563] leading-relaxed">{c.evidence}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(activeCaseTab === 'all' || activeCaseTab === 'bear') && (
              <div className="rounded-xl bg-[#FEF2F2]/50 border border-[#F23645]/30 p-5">
                <div className="flex items-center gap-2 text-xs font-mono font-semibold text-[#F23645] mb-4">
                  <TrendingDown className="w-4 h-4" />
                  <span>DOWNSIDE BEAR RISKS</span>
                </div>
                <div className="space-y-4">
                  {report.bear_case.map((c, idx) => (
                    <div key={idx}>
                      <div className="text-sm font-semibold text-[#131722] mb-1">{c.point}</div>
                      <p className="text-xs text-[#4B5563] leading-relaxed">{c.evidence}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(activeCaseTab === 'all' || activeCaseTab === 'base') && (
              <div className="rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] p-5">
                <div className="flex items-center gap-2 text-xs font-mono font-semibold text-[#374151] mb-4">
                  <Clock className="w-4 h-4" />
                  <span>BASE CASE OUTLOOK</span>
                </div>
                <div className="space-y-4">
                  {report.base_case.map((c, idx) => (
                    <div key={idx}>
                      <div className="text-sm font-semibold text-[#131722] mb-1">{c.point}</div>
                      <p className="text-xs text-[#4B5563] leading-relaxed">{c.evidence}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
          </div>
        )}

        {/* HOLDINGS, RESEARCH NOTES & SCHEME FILINGS (Mounted inside Risk, VaR & Filings Tab) */}
        {terminalTab === 'risk' && (
          <div data-testid="terminal-filings-panel" className="mt-6 space-y-6">
            {/* Top Holdings Breakdown for Active Screener Instrument */}
            {(() => {
              const matchedFund =
                hydratedFundsBySymbol[activeStock.ticker.toUpperCase()] ||
                SCREENER_FUNDS.find(
                  (f) => f.symbol.toUpperCase() === activeStock.ticker.toUpperCase()
                ) ||
                synthesizeScreenerFundFromQuote(activeStock);
              const intel = getFundIntelligence(matchedFund);
              return (
                <div className="rounded-[12px] bg-white border border-[#e2e8f0] p-6">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-4 mb-4 border-b border-[#e2e8f0]">
                    <div>
                      <h3 className="text-lg font-display font-semibold text-[#0f172a]">
                        Portfolio Holdings &amp; Mandate Concentration — {matchedFund.symbol}
                      </h3>
                      <p className="text-xs text-[#64748b] mt-0.5">
                        {matchedFund.name} · Lead Manager: {intel.manager.leadManager} ({intel.manager.tenureYears.toFixed(1)}Y tenure) · {matchedFund.keyStats.totalHoldings} Total Holdings
                      </p>
                    </div>
                    <span className="text-xs font-mono font-semibold text-[#2563eb] tabular-nums">
                      TER {matchedFund.about.expenseRatioPct.toFixed(2)}% · AUM {matchedFund.keyStats.aumLabel}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {intel.topHoldings.slice(0, 6).map((h) => (
                      <div
                        key={h.ticker}
                        className="rounded-[10px] border border-[#e2e8f0] bg-[#f8fafc] p-3.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-[#0f172a] truncate">{h.name}</span>
                          <span className="font-mono font-bold text-[#2563eb] tabular-nums shrink-0">
                            {h.weightPct.toFixed(1)}%
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-[#64748b] mt-0.5">
                          {h.ticker} · {h.sector}
                        </div>
                        <div className="mt-2 h-1.5 rounded-full bg-[#e2e8f0] overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#2563eb]"
                            style={{ width: `${Math.min(100, h.weightPct * 2.2)}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}

            {/* Key Research Notes & Scheme Filings Split */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Key Research Notes with Category Filter */}
          <div className="glass-card-light lg:col-span-7 rounded-[12px] border border-[#e3e8ee] p-6">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4 mb-5 border-b border-[#E5E7EB]">
              <h3 className="text-lg font-display font-semibold text-[#131722]">
                Key Research Notes
              </h3>
              <div className="flex flex-wrap items-center gap-1.5">
                {['All', 'Fund Flow', 'Yield & Duration', 'Factsheet & AMFI', 'Technical', 'Macro'].map(
                  (cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setInsightCategory(cat)}
                      className={`px-2.5 py-1 rounded text-xs transition-colors cursor-pointer ${
                        insightCategory === cat
                          ? 'bg-[#131722] text-white font-semibold'
                          : 'bg-[#F4F5F7] text-[#4B5563] hover:text-[#131722]'
                      }`}
                    >
                      {cat}
                    </button>
                  )
                )}
              </div>
            </div>

            {filteredInsights.length === 0 ? (
              <div className="p-8 text-center text-sm text-[#6B7280] bg-[#F9FAFB] rounded-lg border border-[#E5E7EB]">
                No notes in the &ldquo;{insightCategory}&rdquo; category for {activeStock.ticker}.{' '}
                <button
                  type="button"
                  onClick={() => setInsightCategory('All')}
                  className="text-[#2563eb] underline ml-1 cursor-pointer"
                >
                  Show all categories
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                {filteredInsights.map((ins, i) => (
                  <div
                    key={i}
                    className="p-4 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div>
                      <div className="text-xs font-mono font-medium text-[#2563eb] mb-1">
                        {ins.category} · Impact Score {ins.impact_score}/10
                      </div>
                      <h4 className="text-sm font-semibold text-[#131722] mb-1">{ins.title}</h4>
                      <p className="text-xs text-[#4B5563] leading-relaxed">{ins.description}</p>
                    </div>
                    <div className="shrink-0 text-right font-mono">
                      <span className="text-lg font-bold text-[#131722] tabular-nums">
                        {ins.impact_score}
                      </span>
                      <span className="text-xs text-[#9CA3AF]">/10</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Scheme Disclosures & Filings */}
          <div className="glass-card-light lg:col-span-5 rounded-[12px] border border-[#e3e8ee] p-6">
            <div className="flex items-center justify-between pb-4 mb-5 border-b border-[#E5E7EB]">
              <div>
                <h3 className="text-lg font-display font-semibold text-[#131722]">
                  Scheme Disclosures &amp; Filings
                </h3>
                <p className="text-xs text-[#6B7280] mt-0.5">
                  Direct extracts from AMFI mfapi.in, SIDs, and bullion audits
                </p>
              </div>
              <FileText className="w-5 h-5 text-[#2563eb]" />
            </div>

            <div className="space-y-4">
              {report.findings.map((finding, idx) => (
                <div
                  key={idx}
                  className="p-4 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB]"
                >
                  <div className="flex items-start justify-between gap-2 mb-3">
                    <div>
                      <div className="text-sm font-semibold text-[#131722]">{finding.documentType}</div>
                      <div className="text-xs font-mono text-[#6B7280] mt-0.5">
                        Updated: {finding.date}
                      </div>
                    </div>
                    <a
                      href={finding.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs font-mono text-[#2962FF] hover:underline inline-flex items-center gap-1 shrink-0"
                    >
                      <span>SOURCE</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                  <ul className="space-y-2">
                    {finding.keyInsights.map((ki, kIdx) => (
                      <li
                        key={kIdx}
                        className="flex items-start gap-2 text-xs text-[#374151] leading-relaxed"
                      >
                        <ChevronRight className="w-3.5 h-3.5 text-[#2962FF] shrink-0 mt-0.5" />
                        <span>{ki}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </div>
          </div>
        )}
      </div>

      {/* Wave 3 1-Click ML Feature Dataset Export Modal */}
      <MlDatasetExportModal
        open={mlExportModalOpen}
        onClose={() => setMlExportModalOpen(false)}
        dataset={activeMlPayload.dataset}
        metadata={activeMlPayload.metadata}
      />
    </section>
  );
};
