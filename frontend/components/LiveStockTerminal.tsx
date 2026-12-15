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
  Building2,
  ChevronDown,
  Download,
  GitCompare,
  List,
  Scale,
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
import { formatCurrency, toSafeHttpUrl, validateTickerInput } from '../utils/stockEngine';
import { buildWatchlistCsv } from '../utils/sparkline24h';
import { TerminalMainChartCard } from './TerminalMainChartCard';
import { TerminalPriceTrendChart } from './TerminalPriceTrendChart';
import { LiveQuarterlyLedgerCard } from './LiveQuarterlyLedgerCard';
import { TerminalRiskStressPanel } from './TerminalRiskStressPanel';
import { TerminalPortfolioAllocator } from './TerminalPortfolioAllocator';
import { TerminalBulkDataPanel } from './TerminalBulkDataPanel';
import {
  TerminalIndividualAnalysisPanel,
  type IndividualSubTabId,
} from './TerminalIndividualAnalysisPanel';
import { TerminalCrossFundComparePanel } from './TerminalCrossFundComparePanel';
import { TerminalCorrelationMatrix90d } from './TerminalCorrelationMatrix90d';
import { TerminalPeerAndPerformancePanel } from './TerminalPeerAndPerformancePanel';
import { AiResearchCopilotPanel } from './AiResearchCopilotPanel';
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
  apiFetch,
  fetchTerminalCatalogStats,
  isJsonResponse,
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
  authToken?: string | null;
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
  authToken,
}) => {
  const [tickerInput, setTickerInput] = useState<string>('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [agentMode] = useState<'antigravity' | 'perseus'>('perseus');
  const [activeCaseTab, setActiveCaseTab] = useState<'all' | 'bull' | 'bear' | 'base'>('all');
  const [insightCategory, setInsightCategory] = useState<string>('All');
  const [analysisMode, setAnalysisMode] = useState<'single' | 'multi'>('multi');
  const [terminalTab, setTerminalTab] = useState<TerminalTabId>(initialTab);
  const [dossierSubTab, setDossierSubTab] = useState<IndividualSubTabId>('overview');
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
    apiFetch('/api/nav-master/schemes?limit=100')
      .then((res) => (res.ok && isJsonResponse(res) ? res.json() : null))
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
            ? 'Mutual Fund'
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
        apiFetch(`/api/nav-master/fund/${encodeURIComponent(sym)}`).then((r) =>
          r.ok && isJsonResponse(r) ? r.json() : null
        ),
        apiFetch(`/api/nav-master/nav/${encodeURIComponent(sym)}?page=1&page_size=60`).then((r) =>
          r.ok && isJsonResponse(r) ? r.json() : null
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
    if (initialTab === 'individual') {
      setDossierSubTab('overview');
    }
  }, [initialTab, tabRequestNonce]);

  // Sidebar watchlist asset class filter
  const [assetClassFilter, setAssetClassFilter] = useState<'all' | 'mf' | 'gold' | 'debt'>('all');

  // Data loading indicator state
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);

  const activeStock = useMemo(() => {
    return stocks.find((s) => s.ticker === selectedTicker) || stocks[0];
  }, [stocks, selectedTicker]);

  // Hydrate authenticated user's Portfolio Ledger once per session/token
  useEffect(() => {
    let cancelled = false;
    const activeToken = authToken ?? loadStoredAuthSession()?.token ?? null;
    if (!activeToken) {
      setPortfolioTxs([]);
      return;
    }
    apiFetch('/api/portfolio-ledger', {
      headers: { Authorization: `Bearer ${activeToken}` },
      credentials: 'include',
    })
      .then((res) => (res.ok && isJsonResponse(res) ? res.json() : null))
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
  }, [authToken]);

  // Separate static cost-line & markers from live ticking market price so canvas overlays never churn every 3.5s
  const activeHeldBase = useMemo(() => {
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

    const normalizedTxs = matchingTxs.map((tx) => ({
      ...tx,
      schemeCode: activeSym,
    }));
    const baseEval = evaluatePortfolioLedger(normalizedTxs);
    if (!baseEval.valid || baseEval.holdings.length === 0) return null;

    const baseHolding = baseEval.holdings[0];
    const markers = baseHolding.transactions.map((tx) => {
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
      activeSym,
      matchedFund,
      normalizedTxs,
      averageCostLine: {
        price: baseHolding.weightedAvgCostNav,
        label: `Avg Cost ₹${baseHolding.weightedAvgCostNav.toFixed(2)}`,
      },
      transactionMarkers: markers,
    };
  }, [portfolioTxs, activeStock.ticker, hydratedFundsBySymbol, hydratedDossiersBySymbol]);

  const activeHeldPosition = useMemo(() => {
    if (!activeHeldBase) return null;
    const evalRes = evaluatePortfolioLedger(activeHeldBase.normalizedTxs, {
      [activeHeldBase.activeSym]: activeStock.price,
    });
    if (!evalRes.valid || evalRes.holdings.length === 0) return null;

    const holding = evalRes.holdings[0];
    const todayIso = new Date().toISOString().slice(0, 10);
    const isEtf = activeHeldBase.matchedFund?.instrumentType === 'ETF';
    const tax = evaluateSchemeTaxAndExitLoad(holding, todayIso, {
      exitLoadDaysByScheme: isEtf ? { [activeHeldBase.activeSym]: 0 } : undefined,
    });

    return {
      holding,
      tax,
      averageCostLine: activeHeldBase.averageCostLine,
      transactionMarkers: activeHeldBase.transactionMarkers,
    };
  }, [activeHeldBase, activeStock.price]);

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
          apiFetch(`/api/nav-master/fund/${encodeURIComponent(sym)}`).then((r) =>
            r.ok && isJsonResponse(r) ? r.json() : null
          ),
          apiFetch(`/api/nav-master/nav/${encodeURIComponent(sym)}?page=1&page_size=60`).then((r) =>
            r.ok && isJsonResponse(r) ? r.json() : null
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
    return filtered.length > 0 ? [...filtered] : [...stocks];
  }, [stocks, assetClassFilter]);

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

  const sidebarResearchItems: Array<{
    id: IndividualSubTabId;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'overview', label: 'Overview & Chart', icon: PieChart },
    { id: 'peers', label: 'Peers & Costs', icon: Scale },
    { id: 'risk', label: 'Risk & SEBI 2026', icon: ShieldAlert },
    { id: 'factsheet', label: 'Factsheet & Filings', icon: Building2 },
  ];

  const sidebarWorkbenchItems: Array<{
    id: Exclude<TerminalTabId, 'individual'>;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'chart', label: 'Pro Technicals', icon: BarChart3 },
    { id: 'compare', label: 'Compare & Overlap', icon: GitCompare },
    { id: 'allocator', label: 'Portfolio Allocator', icon: Layers },
    { id: 'backtest', label: 'Backtest Lab', icon: Activity },
    { id: 'risk', label: 'Stress & Scenarios', icon: FileText },
    { id: 'bulk', label: 'AMFI Catalog', icon: Table2 },
  ];

  const handleSelectWorkbenchTab = (tabId: Exclude<TerminalTabId, 'individual'>) => {
    setTerminalTab(tabId);
    if (
      tabId === 'compare' &&
      analysisMode === 'multi' &&
      onComparisonTickersChange &&
      (!comparisonTickers || comparisonTickers.length === 0)
    ) {
      onComparisonTickersChange(
        selectPeerComparisonSymbols(activeStock.ticker, SCREENER_FUNDS, 2)
      );
    }
  };

  const quickPeers = (activeAnalytics?.peerBenchmark?.peers ?? []).slice(0, 5);

  return (
    <section
      id="live-terminal"
      aria-label="Financia Live Mutual Fund, Gold, Debt & ETF Terminal"
      className="relative w-full bg-[#f8fafc] dark:bg-[#0b1120] text-slate-900 dark:text-slate-100 border-b border-slate-200 dark:border-slate-800 transition-colors"
    >
      {/* ROW 0: SINGLE-ROW TOP COMMAND & SEARCH BAR */}
      <div className="sticky top-0 z-30 bg-white/95 dark:bg-slate-950/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-[1480px] mx-auto px-4 md:px-6 py-2.5 flex flex-wrap md:flex-nowrap items-center gap-3">
          {/* Left Identity */}
          <div className="flex items-center gap-2.5 shrink-0">
            {onBackToWorkspace && (
              <button
                type="button"
                data-testid="terminal-back-to-workspace"
                onClick={onBackToWorkspace}
                className="h-8 px-2.5 rounded-lg bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>Workspace</span>
              </button>
            )}
            <div className="flex items-baseline gap-2">
              <h1 className="text-sm sm:text-[15px] font-display font-semibold text-slate-900 dark:text-white tracking-tight whitespace-nowrap">
                Fund Terminal
              </h1>
              <span className="hidden xl:inline text-[11px] font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                {totalDbUniverseCount.toLocaleString('en-IN')} AMFI · Non-Advisory
              </span>
            </div>
          </div>

          {/* Center Unified FTS5 Search Input */}
          <form onSubmit={handleAnalyzeSubmit} noValidate className="flex-1 min-w-[240px] max-w-2xl">
            <div ref={searchBoxRef} className="relative">
              <div className="flex items-center gap-1.5 px-2.5 h-9 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 focus-within:bg-white dark:focus-within:bg-slate-900 focus-within:border-blue-600 dark:focus-within:border-blue-500 transition-colors">
                <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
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
                  placeholder={`Search ${totalDbUniverseCount.toLocaleString('en-IN')} AMFI schemes, ETFs, ISINs, or codes (e.g., 122639, Parag Parikh, GOLDBEES)...`}
                  className="w-full bg-transparent text-slate-900 dark:text-slate-100 font-sans text-xs sm:text-[13px] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
                />
                {tickerInput && (
                  <button
                    type="button"
                    aria-label="Clear search query"
                    onClick={() => setTickerInput('')}
                    className="p-0.5 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  data-testid="toggle-db-suggestions-btn"
                  onClick={() => setSuggestionsOpen((p) => !p)}
                  title="Browse scheme catalog"
                  className="h-6 px-2 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-blue-500 text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Database className="w-3 h-3 text-blue-600 dark:text-blue-400" />
                  <span className="hidden sm:inline">Catalog</span>
                </button>
                <button
                  type="submit"
                  disabled={isAnalyzing}
                  className="h-6 px-2.5 rounded bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold text-[11px] transition-colors whitespace-nowrap cursor-pointer shrink-0"
                >
                  {isAnalyzing ? '…' : 'Open'}
                </button>
              </div>

              {/* Live Database Autocomplete Suggestions Dropdown */}
              {suggestionsOpen && (
                <div
                  id="terminal-db-suggestions"
                  data-testid="terminal-db-suggestions"
                  role="listbox"
                  className="absolute left-0 right-0 top-full mt-1.5 z-50 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden"
                >
                  <div className="px-3.5 py-2 bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1">
                      {(
                        [
                          { id: 'ALL' as const, label: `All (${totalDbUniverseCount.toLocaleString('en-IN')})` },
                          { id: 'Mutual Fund' as const, label: 'Mutual Funds' },
                          { id: 'ETF' as const, label: 'ETFs' },
                          { id: 'SQLITE_DB' as const, label: 'AMFI SQLite' },
                        ] as const
                      ).map((pill) => (
                        <button
                          key={pill.id}
                          type="button"
                          data-testid={`suggestion-filter-${pill.id.toLowerCase().replace(/\s+/g, '-')}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => setSuggestionFilter(pill.id)}
                          className={`px-2 py-0.5 rounded text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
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
                        ? 'Searching FTS5…'
                        : `${searchSuggestions.length} matches · ↑↓ · Enter`}
                    </span>
                  </div>

                  {searchSuggestions.length === 0 ? (
                    <div className="p-5 text-center text-xs text-slate-500 dark:text-slate-400">
                      No exact match in local catalog for &ldquo;{tickerInput}&rdquo; — press{' '}
                      <strong className="text-slate-900 dark:text-slate-100">Open</strong> to query live AMFI feeds.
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
                            className={`px-3.5 py-2 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 transition-colors ${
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
                                <span className="font-mono font-bold text-[11px] text-slate-900 dark:text-slate-100 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                                  {item.source === 'sqlite-nav-db' || item.source === 'amfi-directory'
                                    ? `#${item.symbol}`
                                    : item.symbol}
                                </span>
                                <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate max-w-[360px]">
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
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-1.5 font-mono">
                                <span>{item.instrumentType}</span>
                                <span>· {item.category}</span>
                                {item.isin && <span>· {item.isin}</span>}
                              </div>
                            </button>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <div className="text-right font-mono tabular-nums mr-1">
                                <div className="text-xs font-bold text-slate-900 dark:text-slate-100">
                                  {prefix}
                                  {item.price.toFixed(2)}
                                </div>
                                {item.changePct !== null && (
                                  <div
                                    className={`text-[10px] font-semibold ${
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
                                className="h-6 px-2 rounded bg-slate-900 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                              >
                                Open
                              </button>
                              <button
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => handleSelectSuggestion(item, 'compare')}
                                className="h-6 px-2 rounded bg-white dark:bg-slate-800 hover:border-blue-500 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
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
                className="mt-1.5 px-3 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>{inputError}</span>
              </div>
            )}
          </form>

          {/* Right Global Utility Controls */}
          <div className="flex items-center gap-2 shrink-0 ml-auto">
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
      </div>

      {/* MAIN 2-COLUMN INSTITUTIONAL COCKPIT */}
      <div className="max-w-[1480px] mx-auto grid grid-cols-1 lg:grid-cols-[248px_minmax(0,1fr)] min-h-[calc(100vh-56px)]">
        {/* LEFT PERSISTENT SIDEBAR (Single-Level Navigation + Pinned + Peers + Watchlist) */}
        <aside
          aria-label="Terminal workspace navigation"
          data-testid="terminal-sidebar"
          className="hidden lg:flex lg:flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/80 lg:sticky lg:top-[57px] lg:h-[calc(100vh-57px)] lg:overflow-y-auto"
        >
          <div className="p-3 space-y-5 flex-1">
            {/* Group 1: Scheme Research */}
            <div>
              <div className="px-2.5 mb-1.5 text-[10.5px] font-mono font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                Scheme Research
              </div>
              <nav role="tablist" aria-label="Scheme research sections" className="space-y-0.5">
                {sidebarResearchItems.map((item) => {
                  const Icon = item.icon;
                  const active = terminalTab === 'individual' && dossierSubTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-testid={`sidebar-research-${item.id}`}
                      onClick={() => {
                        setTerminalTab('individual');
                        setDossierSubTab(item.id);
                      }}
                      className={`w-full h-8 px-2.5 rounded-lg text-xs font-medium flex items-center gap-2.5 transition-colors cursor-pointer text-left ${
                        active
                          ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 font-semibold'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-900 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <Icon
                        className={`w-3.5 h-3.5 shrink-0 ${
                          active ? 'text-blue-600 dark:text-blue-400' : 'text-slate-400 dark:text-slate-500'
                        }`}
                      />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>

            {/* Group 2: Quantitative Workbench */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80">
              <div className="px-2.5 mb-1.5 text-[10.5px] font-mono font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                Workbench
              </div>
              <nav aria-label="Quantitative workbench views" className="space-y-0.5">
                {sidebarWorkbenchItems.map((item) => {
                  const Icon = item.icon;
                  const active = terminalTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`terminal-tab-${item.id}`}
                      onClick={() => handleSelectWorkbenchTab(item.id)}
                      className={`w-full h-8 px-2.5 rounded-lg text-xs font-medium flex items-center gap-2.5 transition-colors cursor-pointer text-left ${
                        active
                          ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 font-semibold'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-900 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <Icon
                        className={`w-3.5 h-3.5 shrink-0 ${
                          active ? 'text-blue-600 dark:text-blue-400' : 'text-slate-400 dark:text-slate-500'
                        }`}
                      />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>

            {/* Group 3: Pinned Schemes */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80">
              <div className="px-2.5 mb-1.5 flex items-center justify-between gap-2">
                <span className="text-[10.5px] font-mono font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  Pinned ({pinnedSymbols.length})
                </span>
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
                    className="text-[10.5px] font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    Compare
                  </button>
                )}
              </div>
              <div className="space-y-0.5">
                {pinnedSymbols.map((sym) => {
                  const isActivePin = sym === activeStock.ticker.toUpperCase();
                  return (
                    <div
                      key={sym}
                      data-testid={`pinned-chip-${sym}`}
                      className={`group flex items-center justify-between rounded-lg transition-colors ${
                        isActivePin
                          ? 'bg-slate-900 dark:bg-slate-800 text-white'
                          : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-900'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          triggerAgentAnalysisRun(sym, agentMode);
                          setTerminalTab('individual');
                        }}
                        className="flex-1 min-w-0 px-2.5 py-1.5 text-left flex items-center gap-2 cursor-pointer"
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            isActivePin ? 'bg-blue-400' : 'bg-slate-300 dark:bg-slate-700'
                          }`}
                        />
                        <span className="font-mono text-xs font-semibold truncate">
                          {/^\d+$/.test(sym) ? `#${sym}` : sym}
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Unpin ${sym}`}
                        onClick={() => handleTogglePin(sym)}
                        className={`p-1.5 mr-0.5 rounded opacity-60 group-hover:opacity-100 cursor-pointer ${
                          isActivePin
                            ? 'text-slate-300 hover:text-white'
                            : 'text-slate-400 hover:text-rose-500'
                        }`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Group 4: Category Peers Quick-Jump */}
            {quickPeers.length > 0 && (
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80">
                <div className="px-2.5 mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-[10.5px] font-mono font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                    Category Peers
                  </span>
                  <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500">
                    3Y CAGR
                  </span>
                </div>
                <div className="space-y-0.5">
                  {quickPeers.map((peer) => {
                    const isCurrent = peer.schemeCode === activeAnalytics?.schemeCode;
                    return (
                      <button
                        key={peer.schemeCode}
                        type="button"
                        onClick={() => {
                          triggerAgentAnalysisRun(peer.schemeCode, agentMode);
                          setTerminalTab('individual');
                        }}
                        className={`w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                          isCurrent
                            ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                            : 'hover:bg-slate-100 dark:hover:bg-slate-900 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <span className="text-[11.5px] font-medium truncate flex-1">
                          {peer.schemeName.replace(/\s*-\s*Direct Plan.*$/i, '').replace(/\s*Direct\s*Growth.*$/i, '')}
                        </span>
                        <span
                          className={`font-mono text-[11px] font-semibold tabular-nums shrink-0 ${
                            peer.cagr3y !== null && peer.cagr3y >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-slate-400'
                          }`}
                        >
                          {peer.cagr3y !== null ? `${peer.cagr3y.toFixed(1)}%` : '—'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Group 5: Collapsible Sidebar Watchlist (Never pushes main chart down) */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80">
              <button
                type="button"
                data-testid="toggle-watchlist-drawer"
                onClick={() => setShowWatchlistDrawer((prev) => !prev)}
                className="w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between text-[10.5px] font-mono font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-900 cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <List className="w-3.5 h-3.5" />
                  <span>Watchlist ({stocks.length})</span>
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform ${showWatchlistDrawer ? 'rotate-180' : ''}`}
                />
              </button>

              {showWatchlistDrawer && (
                <div data-testid="terminal-watchlist-panel" className="mt-2 space-y-2">
                  <div className="flex items-center justify-between gap-1 px-1">
                    <div className="flex items-center gap-1">
                      {(
                        [
                          { id: 'all', label: 'All' },
                          { id: 'mf', label: 'MF' },
                          { id: 'gold', label: 'Gold' },
                          { id: 'debt', label: 'ETF' },
                        ] as const
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setAssetClassFilter(f.id)}
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold cursor-pointer ${
                            assetClassFilter === f.id
                              ? 'bg-slate-900 dark:bg-blue-600 text-white'
                              : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={handleExportWatchlistCsv}
                      data-testid="watchlist-export-csv"
                      title="Export Watchlist CSV"
                      className="text-[10px] font-mono text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      CSV
                    </button>
                  </div>

                  <div className="space-y-0.5 max-h-[260px] overflow-y-auto">
                    {displayedStocks.map((item) => {
                      const active = item.ticker === activeStock.ticker;
                      const pos = item.changePercent >= 0;
                      return (
                        <div
                          key={item.ticker}
                          data-testid={`watchlist-row-${item.ticker}`}
                          className={`flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-lg text-xs transition-colors ${
                            active
                              ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                              : 'hover:bg-slate-100 dark:hover:bg-slate-900'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => onSelectTicker(item.ticker)}
                            className="flex-1 min-w-0 text-left cursor-pointer"
                          >
                            <div className="font-mono font-semibold text-[11px] text-slate-900 dark:text-slate-100 truncate">
                              {item.ticker}
                            </div>
                            <div className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">
                              {item.name}
                            </div>
                          </button>
                          <div className="text-right font-mono tabular-nums shrink-0">
                            <div className="text-[11px] font-semibold text-slate-900 dark:text-slate-100">
                              {formatCurrency(item.price, 2, item.currencyUnit || 'INR')}
                            </div>
                            <div
                              className={`text-[10px] font-semibold ${
                                pos ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {pos ? '+' : ''}
                              {item.changePercent.toFixed(2)}%
                            </div>
                          </div>
                          {onComparisonTickersChange && !active && (
                            <button
                              type="button"
                              onClick={() => handleToggleCompare(item.ticker)}
                              title={`Compare ${item.ticker}`}
                              className="p-1 rounded text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer"
                            >
                              <GitCompare className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        </aside>

        {/* RIGHT MAIN RESEARCH VIEWPORT */}
        <div className="min-w-0 flex flex-col">
          {/* Mobile Flat View Switcher (visible below lg) */}
          <div className="lg:hidden flex items-center gap-1 overflow-x-auto px-4 py-2 bg-white dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
            {sidebarResearchItems.map((item) => {
              const active = terminalTab === 'individual' && dossierSubTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setTerminalTab('individual');
                    setDossierSubTab(item.id);
                  }}
                  className={`h-7 px-2.5 rounded-md text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-slate-900 dark:bg-blue-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
            {sidebarWorkbenchItems.map((item) => {
              const active = terminalTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectWorkbenchTab(item.id)}
                  className={`h-7 px-2.5 rounded-md text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-slate-900 dark:bg-blue-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          {/* FLAT HAIRLINE ACTIVE INSTRUMENT IDENTITY STRIP */}
          <div
            data-testid="terminal-instrument-header"
            className="bg-white dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800"
          >
            <div className="px-4 sm:px-6 py-3.5 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
              {/* Left: Quiet Unboxed Metadata + Scheme Title */}
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  <button
                    type="button"
                    onClick={() => handleCopyIdentifier('code', headerSchemeCode)}
                    title="Copy scheme code"
                    className="inline-flex items-center gap-1 font-bold text-slate-800 dark:text-slate-100 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer"
                  >
                    <span>{/^\d+$/.test(headerSchemeCode) ? `AMFI #${headerSchemeCode}` : headerSchemeCode}</span>
                    {copiedKey === 'code' ? (
                      <Check className="w-3 h-3 text-emerald-500" />
                    ) : (
                      <Copy className="w-2.5 h-2.5 text-slate-400" />
                    )}
                  </button>

                  {headerIsin && (
                    <>
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        onClick={() => handleCopyIdentifier('isin', headerIsin)}
                        title="Copy ISIN"
                        className="inline-flex items-center gap-1 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer"
                      >
                        <span>{headerIsin}</span>
                        {copiedKey === 'isin' ? (
                          <Check className="w-3 h-3 text-emerald-500" />
                        ) : (
                          <Copy className="w-2.5 h-2.5 text-slate-400" />
                        )}
                      </button>
                    </>
                  )}

                  <span aria-hidden="true">·</span>
                  <DataHealthBadge
                    compact
                    status={activeAnalytics?.hygiene.status ?? activeDossier?.hygiene_status ?? 'verified_live'}
                    reason={activeAnalytics?.hygiene.reason ?? activeDossier?.hygiene_reason}
                    latestNavDate={activeAnalytics?.latestNavDate ?? activeDossier?.nav_date}
                    businessDaysStale={activeAnalytics?.hygiene.businessDaysStale ?? activeDossier?.business_days_stale ?? 0}
                  />

                  <span aria-hidden="true">·</span>
                  <span>{headerSubCategory}</span>
                  {headerAmc && (
                    <>
                      <span aria-hidden="true" className="hidden sm:inline">·</span>
                      <span className="hidden sm:inline truncate max-w-[260px]">{headerAmc}</span>
                    </>
                  )}
                  {activeAnalytics?.planType && (
                    <>
                      <span aria-hidden="true" className="hidden md:inline">·</span>
                      <span className="hidden md:inline">
                        {activeAnalytics.planType} · {activeAnalytics.optionType}
                      </span>
                    </>
                  )}
                </div>

                <h2 className="text-lg sm:text-xl font-display font-bold text-slate-900 dark:text-white tracking-tight leading-snug truncate">
                  {headerDisplayName}
                </h2>
              </div>

              {/* Right: Live NAV Quote & Compact Action Buttons */}
              <div className="flex flex-wrap sm:flex-nowrap items-center justify-between xl:justify-end gap-4 shrink-0">
                <div className="xl:text-right">
                  <div className="flex xl:justify-end items-baseline gap-1.5">
                    <span
                      data-testid="terminal-active-nav"
                      className="text-xl sm:text-2xl font-display font-bold text-slate-900 dark:text-white tabular-nums"
                    >
                      {headerCurrencyPrefix}
                      {headerDisplayNav.toFixed(2)}
                    </span>
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      {headerCurrencyPrefix === '$' ? 'USD' : 'INR'}
                    </span>
                  </div>
                  <div className="flex xl:justify-end items-center gap-1.5 text-[11.5px] font-mono tabular-nums">
                    <span
                      className={`inline-flex items-center gap-0.5 font-semibold ${
                        headerDayChangePct >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {headerDayChangePct >= 0 ? (
                        <TrendingUp className="w-3 h-3" />
                      ) : (
                        <TrendingDown className="w-3 h-3" />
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

                <div className="flex items-center gap-1.5 sm:pl-4 sm:border-l border-slate-200 dark:border-slate-800">
                  <button
                    type="button"
                    data-testid="terminal-sync-nav-btn"
                    disabled={refreshingNav}
                    onClick={handleSyncLiveNav}
                    className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-emerald-500 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 ${refreshingNav ? 'animate-spin' : ''}`} />
                    <span>{liveNavNote ?? 'Sync NAV'}</span>
                  </button>

                  <button
                    type="button"
                    data-testid="terminal-pin-active-btn"
                    onClick={() => handleTogglePin(activeStock.ticker)}
                    className={`h-8 px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap ${
                      isPinnedActive
                        ? 'bg-blue-50 dark:bg-blue-950/50 border-blue-300 dark:border-blue-700 text-blue-700 dark:text-blue-300'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500'
                    }`}
                  >
                    {isPinnedActive ? (
                      <BookmarkCheck className="w-3.5 h-3.5" />
                    ) : (
                      <Bookmark className="w-3.5 h-3.5" />
                    )}
                    <span className="hidden sm:inline">{isPinnedActive ? 'Pinned' : 'Pin'}</span>
                  </button>

                  {onOpenSetAlert && (
                    <button
                      type="button"
                      data-testid="terminal-alert-active-btn"
                      onClick={() => onOpenSetAlert(activeStock)}
                      title="Set NAV alert"
                      className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-blue-500 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <Bell className="w-3.5 h-3.5 text-amber-500" />
                      <span className="hidden sm:inline">Alert</span>
                    </button>
                  )}

                  <button
                    type="button"
                    data-testid="terminal-compare-active-btn"
                    onClick={() => handleSelectWorkbenchTab('compare')}
                    className="h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <GitCompare className="w-3.5 h-3.5" />
                    <span>Compare</span>
                  </button>
                </div>
              </div>
            </div>

            {/* SLIM 5-COLUMN HAIRLINE KPI RIBBON */}
            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 border-t border-slate-200 dark:border-slate-800 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800 bg-slate-50/75 dark:bg-slate-900/50">
              <div className="px-4 py-2.5">
                <div className="text-[10px] font-mono uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  AUM / Cohort
                </div>
                <div className="mt-0.5 flex items-baseline gap-2">
                  <span className="text-sm font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                    {headerAumLabel}
                  </span>
                  <span className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">
                    {activeAnalytics?.peerBenchmark.cohortSize
                      ? `${activeAnalytics.peerBenchmark.cohortSize} peers`
                      : headerAssetClass}
                  </span>
                </div>
              </div>

              <div className="px-4 py-2.5">
                <div className="text-[10px] font-mono uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Expense Ratio (TER)
                </div>
                <div className="mt-0.5 flex items-baseline gap-2 tabular-nums">
                  <span className="text-sm font-mono font-bold text-slate-900 dark:text-white">
                    {headerTer !== null ? `${headerTer.toFixed(2)}%` : '—'}
                  </span>
                  <span className="text-[10.5px] text-slate-500 dark:text-slate-400">
                    {activeAnalytics?.peerBenchmark.medianTerPct !== null &&
                    activeAnalytics?.peerBenchmark.medianTerPct !== undefined
                      ? `Med ${activeAnalytics.peerBenchmark.medianTerPct.toFixed(2)}%`
                      : 'Net fee'}
                  </span>
                </div>
              </div>

              <div className="px-4 py-2.5">
                <div className="text-[10px] font-mono uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  3Y Trailing CAGR
                </div>
                <div className="mt-0.5 flex items-baseline gap-2 tabular-nums">
                  <span
                    className={`text-sm font-mono font-bold ${
                      header3yCagr === null
                        ? 'text-slate-400'
                        : header3yCagr >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {header3yCagr !== null ? `${header3yCagr >= 0 ? '+' : ''}${header3yCagr.toFixed(2)}%` : '—'}
                  </span>
                  <span className="text-[10.5px] text-slate-500 dark:text-slate-400">
                    {activeAnalytics?.peerBenchmark.median3yPct !== null &&
                    activeAnalytics?.peerBenchmark.median3yPct !== undefined
                      ? `Med ${activeAnalytics.peerBenchmark.median3yPct >= 0 ? '+' : ''}${activeAnalytics.peerBenchmark.median3yPct.toFixed(1)}%`
                      : 'Annualized'}
                  </span>
                </div>
              </div>

              <div className="px-4 py-2.5">
                <div className="text-[10px] font-mono uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Sharpe / Vol
                </div>
                <div className="mt-0.5 flex items-baseline gap-1.5 tabular-nums">
                  <span className="text-sm font-mono font-bold text-slate-900 dark:text-white">
                    {headerSharpe !== null ? headerSharpe.toFixed(2) : '—'}
                  </span>
                  {activeAnalytics?.riskMetrics.annualizedVolatilityPct !== null &&
                    activeAnalytics?.riskMetrics.annualizedVolatilityPct !== undefined && (
                      <span className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                        · σ {activeAnalytics.riskMetrics.annualizedVolatilityPct.toFixed(1)}%
                      </span>
                    )}
                </div>
              </div>

              <div className="px-4 py-2.5">
                <div className="text-[10px] font-mono uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Max DD / Risk
                </div>
                <div className="mt-0.5 flex items-baseline gap-2 tabular-nums">
                  <span className="text-sm font-mono font-bold text-rose-600 dark:text-rose-400">
                    {headerMaxDd !== null ? `${headerMaxDd.toFixed(2)}%` : '—'}
                  </span>
                  <span className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">
                    {activeDossier?.riskometer || 'SEBI Risk'}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* MAIN WORKSPACE CONTENT CANVAS (Chart & Analytics Immediately Above the Fold) */}
          <div className="p-4 sm:p-5 space-y-5 flex-1">
            {/* Wave 4: Compact Held Position Summary Pill (Only When Viewing a Held Scheme) */}
            {activeHeldPosition && (
              <div
                data-testid="held-position-summary-pill"
                className="rounded-lg border border-blue-200 dark:border-blue-800/70 bg-blue-50/70 dark:bg-blue-950/30 px-3.5 py-2 flex flex-wrap items-center justify-between gap-3 text-xs tabular-nums"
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
            <TerminalPriceTrendChart
              stock={activeStock}
              analyticsNavHistory={activeAnalytics?.navHistory ?? null}
            />

            {/* Trailing 4-Quarter Authentic NAV Returns & Drawdown Ledger (Live AMFI / SQLite) */}
            <LiveQuarterlyLedgerCard
              activeStock={activeStock}
              analytics={activeAnalytics}
            />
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

            <AiResearchCopilotPanel
              variant="ticker"
              authToken={authToken}
              ticker={activeStock.ticker}
              instrumentName={activeStock.name}
            />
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
            controlledSubTab={dossierSubTab}
            hideInternalSubTabBar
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
            extraFunds={Object.values(hydratedFundsBySymbol)}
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
            extraFunds={Object.values(hydratedFundsBySymbol)}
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
              extraFunds={Object.values(hydratedFundsBySymbol)}
              analysisMode={analysisMode}
              onSelectInstrument={(sym) => onAnalyzeCustomTicker(sym, agentMode)}
            />

            {/* Upside, Downside & Base Scenarios */}
            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 shadow-xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 mb-6 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="text-lg font-display font-semibold text-slate-900 dark:text-white">
                    Upside, Downside &amp; Base Scenarios — {activeStock.ticker}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Structured Bull, Bear, and Base outlooks benchmarked against AMFI &amp; custodial disclosures
                  </p>
                </div>
                <div
                  role="group"
                  aria-label="Filter scenario cases"
                  className="inline-flex items-center p-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
                >
                  {(['all', 'bull', 'bear', 'base'] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setActiveCaseTab(tab)}
                      className={`px-3 py-1 rounded-md text-xs font-medium capitalize transition-colors cursor-pointer ${
                        activeCaseTab === tab
                          ? 'bg-slate-900 dark:bg-blue-600 text-white font-semibold'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {tab === 'all' ? 'All Scenarios' : `${tab} Case`}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                {(activeCaseTab === 'all' || activeCaseTab === 'bull') && (
                  <div className="rounded-xl bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200/80 dark:border-emerald-900/50 p-5">
                    <div className="flex items-center gap-2 text-xs font-mono font-semibold text-emerald-700 dark:text-emerald-400 mb-4">
                      <TrendingUp className="w-4 h-4" />
                      <span>UPSIDE BULL CASE</span>
                    </div>
                    <div className="space-y-4">
                      {report.bull_case.map((c, idx) => (
                        <div key={idx}>
                          <div className="text-sm font-semibold text-slate-900 dark:text-white mb-1">
                            {c.point}
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                            {c.evidence}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {(activeCaseTab === 'all' || activeCaseTab === 'bear') && (
                  <div className="rounded-xl bg-rose-50/50 dark:bg-rose-950/20 border border-rose-200/80 dark:border-rose-900/50 p-5">
                    <div className="flex items-center gap-2 text-xs font-mono font-semibold text-rose-700 dark:text-rose-400 mb-4">
                      <TrendingDown className="w-4 h-4" />
                      <span>DOWNSIDE BEAR RISKS</span>
                    </div>
                    <div className="space-y-4">
                      {report.bear_case.map((c, idx) => (
                        <div key={idx}>
                          <div className="text-sm font-semibold text-slate-900 dark:text-white mb-1">
                            {c.point}
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                            {c.evidence}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {(activeCaseTab === 'all' || activeCaseTab === 'base') && (
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-5">
                    <div className="flex items-center gap-2 text-xs font-mono font-semibold text-slate-700 dark:text-slate-300 mb-4">
                      <Clock className="w-4 h-4" />
                      <span>BASE CASE OUTLOOK</span>
                    </div>
                    <div className="space-y-4">
                      {report.base_case.map((c, idx) => (
                        <div key={idx}>
                          <div className="text-sm font-semibold text-slate-900 dark:text-white mb-1">
                            {c.point}
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                            {c.evidence}
                          </p>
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
                <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 shadow-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-4 mb-4 border-b border-slate-200 dark:border-slate-800">
                    <div>
                      <h3 className="text-lg font-display font-semibold text-slate-900 dark:text-white">
                        Portfolio Holdings &amp; Mandate Concentration — {matchedFund.symbol}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {matchedFund.name} · Lead Manager: {intel.manager.leadManager} ({intel.manager.tenureYears.toFixed(1)}Y tenure) · {matchedFund.keyStats.totalHoldings} Total Holdings
                      </p>
                    </div>
                    <span className="text-xs font-mono font-semibold text-blue-600 dark:text-blue-400 tabular-nums">
                      TER {matchedFund.about.expenseRatioPct.toFixed(2)}% · AUM {matchedFund.keyStats.aumLabel}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {intel.topHoldings.slice(0, 6).map((h) => (
                      <div
                        key={h.ticker}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {h.name}
                          </span>
                          <span className="font-mono font-bold text-blue-600 dark:text-blue-400 tabular-nums shrink-0">
                            {h.weightPct.toFixed(1)}%
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                          {h.ticker} · {h.sector}
                        </div>
                        <div className="mt-2 h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-blue-600 dark:bg-blue-500"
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
              <div className="lg:col-span-7 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-4 mb-5 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="text-lg font-display font-semibold text-slate-900 dark:text-white">
                    Key Research Notes
                  </h3>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {['All', 'Fund Flow', 'Yield & Duration', 'Factsheet & AMFI', 'Technical', 'Macro'].map(
                      (cat) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setInsightCategory(cat)}
                          className={`px-2.5 py-1 rounded-md text-xs transition-colors cursor-pointer ${
                            insightCategory === cat
                              ? 'bg-slate-900 dark:bg-blue-600 text-white font-semibold'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {cat}
                        </button>
                      )
                    )}
                  </div>
                </div>

                {filteredInsights.length === 0 ? (
                  <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-950/60 rounded-xl border border-slate-200 dark:border-slate-800">
                    No notes in the &ldquo;{insightCategory}&rdquo; category for {activeStock.ticker}.{' '}
                    <button
                      type="button"
                      onClick={() => setInsightCategory('All')}
                      className="text-blue-600 dark:text-blue-400 underline ml-1 cursor-pointer"
                    >
                      Show all categories
                    </button>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {filteredInsights.map((ins, i) => (
                      <div
                        key={i}
                        className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                      >
                        <div>
                          <div className="text-xs font-mono font-medium text-blue-600 dark:text-blue-400 mb-1">
                            {ins.category} · Impact Score {ins.impact_score}/10
                          </div>
                          <h4 className="text-sm font-semibold text-slate-900 dark:text-white mb-1">
                            {ins.title}
                          </h4>
                          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                            {ins.description}
                          </p>
                        </div>
                        <div className="shrink-0 text-right font-mono">
                          <span className="text-lg font-bold text-slate-900 dark:text-white tabular-nums">
                            {ins.impact_score}
                          </span>
                          <span className="text-xs text-slate-400">/10</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Scheme Disclosures & Filings */}
              <div className="lg:col-span-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 shadow-xs">
                <div className="flex items-center justify-between pb-4 mb-5 border-b border-slate-200 dark:border-slate-800">
                  <div>
                    <h3 className="text-lg font-display font-semibold text-slate-900 dark:text-white">
                      Scheme Disclosures &amp; Filings
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Direct extracts from AMFI mfapi.in, SIDs, and bullion audits
                    </p>
                  </div>
                  <FileText className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                </div>

                <div className="space-y-4">
                  {report.findings.map((finding, idx) => (
                    <div
                      key={idx}
                      className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800"
                    >
                      <div className="flex items-start justify-between gap-2 mb-3">
                        <div>
                          <div className="text-sm font-semibold text-slate-900 dark:text-white">
                            {finding.documentType}
                          </div>
                          <div className="text-xs font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                            Updated: {finding.date}
                          </div>
                        </div>
                        {toSafeHttpUrl(finding.sourceUrl) && (
                          <a
                            href={toSafeHttpUrl(finding.sourceUrl) || undefined}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs font-mono text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1 shrink-0"
                          >
                            <span>SOURCE</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                      <ul className="space-y-2">
                        {finding.keyInsights.map((ki, kIdx) => (
                          <li
                            key={kIdx}
                            className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed"
                          >
                            <ChevronRight className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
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
        </div>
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
