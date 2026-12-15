import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Loader2,
  Scale,
  Search,
  Sunrise,
  Terminal,
  Users,
  X,
} from 'lucide-react';
import { toSafeHttpUrl } from '../utils/stockEngine';
import {
  computeRangeMarkerPct,
  filterAndSortScreenerFunds,
  mergeLiveAmfiIntoScreenerFund,
  SCREENER_FUNDS,
  ScreenerFundRecord,
  ScreenerInstrumentType,
} from '../utils/screenerEngine';
import { evaluateRiskAdjustedRatios } from '../utils/fundIntelligenceEngine';
import {
  computeInstrumentRiskProfile,
  InstrumentRiskProfile,
} from '../utils/riskAnalyticsEngine';
import {
  ExposureDonutChart,
  OptionsExpirationBarChart,
  SeasonalsOverlayChart,
  TechnicalsGauge,
} from './FundDossierCharts';
import { FundDeepAnalyticsPanels } from './FundDeepAnalyticsPanels';
import { FundComparisonMatrix } from './FundComparisonMatrix';
import { CompareFundsModal } from './CompareFundsModal';
import { ScreenerInteractiveTerminal } from './ScreenerInteractiveTerminal';
import { TerminalTabId } from './LiveStockTerminal';
import { ScreenerRuleBuilder } from './ScreenerRuleBuilder';
import { FullUniverseScreenerTable } from './FullUniverseScreenerTable';
import { DataHealthBadge } from './DataHealthBadge';
import {
  apiFetch,
  fetchV1FundDossier,
  isJsonResponse,
  searchV1Funds,
  type CatalogHygieneStatus,
  type ScreenerAstQueryResponse,
  type V1SearchFundItem,
} from '../services/financiaApiClient';
import { buildScreenerFundFromV1Dossier } from '../utils/terminalSearchEngine';

interface MutualFundEtfScreenerSectionProps {
  externalSelectedSymbol?: string;
  onJumpToAnalysis?: (
    ticker: string,
    peers?: string[],
    initialTab?: TerminalTabId
  ) => void;
  onJumpToCommunity?: () => void;
}

type SearchDropdownOption =
  | {
      kind: 'local';
      key: string;
      code: string;
      name: string;
      instrumentType: 'Mutual Fund' | 'ETF';
      meta: string;
      navText: string;
      changePct: number | null;
      fund: ScreenerFundRecord;
    }
  | {
      kind: 'remote';
      key: string;
      code: string;
      name: string;
      instrumentType: 'Mutual Fund' | 'ETF';
      meta: string;
      navText: string;
      changePct: null;
      row: V1SearchFundItem;
    };

export const MutualFundEtfScreenerSection: React.FC<MutualFundEtfScreenerSectionProps> = ({
  externalSelectedSymbol,
  onJumpToAnalysis,
  onJumpToCommunity,
}) => {
  const [funds, setFunds] = useState<ScreenerFundRecord[]>(SCREENER_FUNDS);
  const [selectedId, setSelectedId] = useState<string>('HDFCMID');

  // Search-bar selection state (dropdown only opens when user interacts with search bar)
  const [query, setQuery] = useState<string>('');
  const [instrumentType, setInstrumentType] = useState<'ALL' | ScreenerInstrumentType>('ALL');
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [highlightedIdx, setHighlightedIdx] = useState<number>(0);
  const [remoteMatches, setRemoteMatches] = useState<V1SearchFundItem[]>([]);
  const [remoteLoading, setRemoteLoading] = useState<boolean>(false);
  const searchContainerRef = useRef<HTMLDivElement | null>(null);

  // Workspace view mode: default 'dossier' shows ONLY Search Bar + Full-Width Analysed Data
  const [viewMode, setViewMode] = useState<'dossier' | 'catalog' | 'compare' | 'terminal'>('dossier');
  const [compareIds, setCompareIds] = useState<string[]>(['HDFCMID', 'PPFAS', 'NIFTYBEES']);
  const [compareModalOpen, setCompareModalOpen] = useState<boolean>(false);
  const [returnsMode, setReturnsMode] = useState<'price' | 'total'>('total');
  const [showMoreStats, setShowMoreStats] = useState<boolean>(true);
  const [showMoreEvents, setShowMoreEvents] = useState<boolean>(false);
  const [showFullDescription, setShowFullDescription] = useState<boolean>(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [sqlQueryResult, setSqlQueryResult] = useState<ScreenerAstQueryResponse | null>(null);
  const [sqlHydratingCode, setSqlHydratingCode] = useState<string | null>(null);
  const [hygieneByKey, setHygieneByKey] = useState<
    Record<
      string,
      {
        status: CatalogHygieneStatus;
        reason?: string | null;
        latestNavDate?: string | null;
        businessDaysStale?: number | null;
      }
    >
  >({});

  // Close search dropdown on outside click
  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(e.target as Node)
      ) {
        setSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, []);

  // Debounced live 11,500+ AMFI SQLite FTS5 search whenever the search bar is open
  useEffect(() => {
    if (!searchOpen) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setRemoteMatches([]);
      setRemoteLoading(false);
      return;
    }

    let cancelled = false;
    setRemoteLoading(true);
    const timer = window.setTimeout(() => {
      searchV1Funds({
        q: trimmed,
        instrumentType: instrumentType === 'ALL' ? undefined : instrumentType,
        limit: 16,
      })
        .then((items) => {
          if (!cancelled) setRemoteMatches(items);
        })
        .catch(() => {
          if (!cancelled) setRemoteMatches([]);
        })
        .finally(() => {
          if (!cancelled) setRemoteLoading(false);
        });
    }, 150);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, instrumentType, searchOpen]);

  const handleInspectSqlRow = async (row: V1SearchFundItem) => {
    const code = String(row.scheme_code).trim().toUpperCase();
    const hygieneMeta = {
      status: (row.hygiene_status ?? 'verified_live') as CatalogHygieneStatus,
      reason: row.hygiene_reason ?? null,
      latestNavDate: row.latest_nav_date ?? row.nav_date ?? null,
      businessDaysStale: row.business_days_stale ?? null,
    };
    setHygieneByKey((prev) => ({ ...prev, [code]: hygieneMeta }));

    const existing = funds.find(
      (f) =>
        f.symbol.toUpperCase() === code ||
        f.id.toUpperCase() === code ||
        (f.amfiCode && f.amfiCode.toUpperCase() === code)
    );
    if (existing) {
      setHygieneByKey((prev) => ({
        ...prev,
        [existing.id.toUpperCase()]: hygieneMeta,
        [existing.symbol.toUpperCase()]: hygieneMeta,
      }));
      setSelectedId(existing.id);
      setViewMode('dossier');
      setSearchOpen(false);
      setQuery('');
      setShowMoreEvents(false);
      setShowFullDescription(false);
      return;
    }

    setSqlHydratingCode(code);
    try {
      const dossier = await fetchV1FundDossier(code);
      if (dossier) {
        const record = buildScreenerFundFromV1Dossier(dossier);
        const dossierHygiene = {
          status: (dossier.hygiene_status ?? row.hygiene_status ?? 'verified_live') as CatalogHygieneStatus,
          reason: dossier.hygiene_reason ?? row.hygiene_reason ?? null,
          latestNavDate: dossier.latest_nav_date ?? dossier.nav_date ?? row.nav_date ?? null,
          businessDaysStale: dossier.business_days_stale ?? row.business_days_stale ?? null,
        };
        setHygieneByKey((prev) => ({
          ...prev,
          [record.id.toUpperCase()]: dossierHygiene,
          [record.symbol.toUpperCase()]: dossierHygiene,
          [code]: dossierHygiene,
        }));
        setFunds((prev) => (prev.some((f) => f.id === record.id) ? prev : [record, ...prev]));
        setSelectedId(record.id);
        setViewMode('dossier');
        setSearchOpen(false);
        setQuery('');
        setShowMoreEvents(false);
        setShowFullDescription(false);
      }
    } finally {
      setSqlHydratingCode(null);
    }
  };

  const lastAppliedExternalSymbolRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!externalSelectedSymbol) return;
    const up = externalSelectedSymbol.trim().toUpperCase();
    if (lastAppliedExternalSymbolRef.current === up) return;
    const match = funds.find((f) => f.symbol.toUpperCase() === up || f.id.toUpperCase() === up);
    if (match) {
      lastAppliedExternalSymbolRef.current = up;
      setSelectedId(match.id);
    }
  }, [externalSelectedSymbol, funds]);

  const handleToggleCompare = (symbol: string) => {
    setCompareIds((prev) => {
      if (prev.includes(symbol)) {
        return prev.length > 2 ? prev.filter((id) => id !== symbol) : prev;
      }
      if (prev.length >= 4) {
        return [...prev.slice(1), symbol];
      }
      return [...prev, symbol];
    });
  };

  const riskBySymbol = useMemo(() => {
    const map: Record<string, InstrumentRiskProfile> = {};
    for (const f of funds) {
      map[f.symbol] = computeInstrumentRiskProfile(f);
    }
    return map;
  }, [funds]);

  const dropdownOptions = useMemo<SearchDropdownOption[]>(() => {
    const localFiltered = filterAndSortScreenerFunds(funds, {
      query,
      instrumentType,
      category: 'All',
      sortBy: 'aum',
    }).slice(0, query.trim() ? 8 : 10);

    const seenCodes = new Set<string>();
    const merged: SearchDropdownOption[] = [];

    for (const item of localFiltered) {
      const key = item.symbol.toUpperCase();
      seenCodes.add(key);
      if (item.amfiCode) seenCodes.add(item.amfiCode.toUpperCase());
      merged.push({
        kind: 'local',
        key: `local-${item.id}`,
        code: item.amfiCode || item.symbol,
        name: item.name,
        instrumentType: item.instrumentType,
        meta: `${item.category} · ${item.about.issuer} · TER ${item.about.expenseRatioPct.toFixed(2)}%`,
        navText: `${item.currency === 'INR' ? '₹' : '$'}${item.price.toFixed(2)}`,
        changePct: item.changePct,
        fund: item,
      });
    }

    for (const row of remoteMatches) {
      const code = String(row.scheme_code).trim().toUpperCase();
      if (seenCodes.has(code)) continue;
      seenCodes.add(code);
      const isUsd =
        /NYSE|NASDAQ|US ETF|SPDR|Invesco|Vanguard|iShares/i.test(
          `${row.amc} ${row.scheme_name}`
        ) || row.isin?.startsWith('US');
      merged.push({
        kind: 'remote',
        key: `remote-${code}`,
        code,
        name: row.scheme_name,
        instrumentType: row.instrument_type === 'ETF' ? 'ETF' : 'Mutual Fund',
        meta: `${row.sub_category || row.asset_class || 'Mutual Fund'} · ${row.amc || 'AMFI'}`,
        navText:
          typeof row.nav === 'number' && Number.isFinite(row.nav)
            ? `${isUsd ? '$' : '₹'}${row.nav.toFixed(2)}`
            : '—',
        changePct: null,
        row,
      });
    }

    return merged;
  }, [funds, query, instrumentType, remoteMatches]);

  useEffect(() => {
    setHighlightedIdx(0);
  }, [query, instrumentType, searchOpen]);

  const handleSelectDropdownOption = (option: SearchDropdownOption) => {
    if (option.kind === 'local') {
      setSelectedId(option.fund.id);
      setViewMode('dossier');
      setSearchOpen(false);
      setQuery('');
      setShowMoreEvents(false);
      setShowFullDescription(false);
      return;
    }
    void handleInspectSqlRow(option.row);
  };

  const activeFund = useMemo(() => {
    return funds.find((f) => f.id === selectedId) || funds[0];
  }, [funds, selectedId]);

  const activeFundRisk = useMemo(
    () => riskBySymbol[activeFund.symbol] || computeInstrumentRiskProfile(activeFund),
    [riskBySymbol, activeFund]
  );

  // Hydrate live AMFI NAV & returns whenever an Indian Mutual Fund with amfiCode is selected
  useEffect(() => {
    if (!activeFund.amfiCode) return;
    let cancelled = false;
    apiFetch(`/api/mfnav/fund/${encodeURIComponent(activeFund.amfiCode)}`)
      .then((res) => (res.ok && isJsonResponse(res) ? res.json() : null))
      .then((payload) => {
        if (cancelled || !payload) return;
        const rawFund =
          payload && typeof payload === 'object' && 'payload' in payload && payload.payload
            ? payload.payload
            : payload;
        setFunds((prev) =>
          prev.map((item) =>
            item.id === activeFund.id ? mergeLiveAmfiIntoScreenerFund(item, rawFund) : item
          )
        );
      })
      .catch(() => {
        // Keep seeded data cleanly
      });
    return () => {
      cancelled = true;
    };
  }, [activeFund.id, activeFund.amfiCode]);

  const handleCopyIdentifier = (label: string, value: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(value).catch(() => {});
    }
    setCopiedKey(label);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === label ? null : prev));
    }, 1500);
  };

  const currencyPrefix = activeFund.currency === 'INR' ? '₹' : '$';
  const currencyCode = activeFund.currency;
  const volRatioPct = Math.min(
    100,
    Math.max(
      14,
      Math.round(
        (activeFund.volumeNumeric /
          Math.max(1, activeFund.volumeNumeric + activeFund.avgVolume30dNumeric)) *
          100
      )
    )
  );
  const dayMarkerPct = computeRangeMarkerPct(activeFund.price, activeFund.dayLow, activeFund.dayHigh);
  const week52MarkerPct = computeRangeMarkerPct(
    activeFund.price,
    activeFund.week52Low,
    activeFund.week52High
  );

  const activeReturns = returnsMode === 'price' ? activeFund.returnsPrice : activeFund.returnsTotal;
  const returnPeriods: Array<'1M' | '3M' | 'YTD' | '1Y' | '3Y' | '5Y'> = [
    '1M',
    '3M',
    'YTD',
    '1Y',
    '3Y',
    '5Y',
  ];

  const isInCompare = compareIds.includes(activeFund.symbol);
  const activeHealth =
    hygieneByKey[activeFund.id.toUpperCase()] ??
    hygieneByKey[activeFund.symbol.toUpperCase()] ??
    (activeFund.amfiCode ? hygieneByKey[activeFund.amfiCode.toUpperCase()] : undefined);

  return (
    <section
      id="mf-etf-screener"
      data-testid="mf-etf-screener-section"
      aria-label="Mutual Fund and ETF Analysis"
      className="w-full bg-[#f8fafc] dark:bg-[#050914] text-[#0f172a] dark:text-slate-100 py-12 border-b border-[#e2e8f0] dark:border-slate-800 scroll-mt-20"
    >
      <div className="max-w-[1320px] mx-auto px-4 md:px-6">
        {/* Clean Institutional Section Header */}
        <div className="flex flex-col gap-5 pb-6 mb-6 border-b border-[#e2e8f0] dark:border-slate-800">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="max-w-2xl">
              <div className="text-xs font-mono tracking-[0.06em] text-[#2563eb] dark:text-[#60a5fa] font-semibold mb-1.5">
                Fund Research &amp; Dossier
              </div>
              <h2
                className="font-display font-semibold text-[#0f172a] dark:text-white tracking-tight [text-wrap:balance]"
                style={{ fontSize: 'clamp(1.5rem, 2.3vw, 2rem)' }}
              >
                Mutual Fund &amp; ETF Analysis
              </h2>
              <p className="text-sm text-[#475569] dark:text-slate-400 mt-1">
                Search any Indian Mutual Fund, ETF, or Commodity from the 11,500+ AMFI registry to inspect full-width risk metrics, returns, exposure, and holdings.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <button
                type="button"
                data-testid="open-compare-funds-modal"
                onClick={() => setCompareModalOpen(true)}
                className="h-[38px] px-3.5 rounded-[9px] bg-[#0f172a] dark:bg-white hover:bg-[#1e293b] dark:hover:bg-slate-200 text-white dark:text-[#0f172a] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Scale className="w-3.5 h-3.5 text-[#38bdf8] dark:text-[#2563eb]" />
                <span>Compare Funds ({Math.min(3, compareIds.length)}/3)</span>
              </button>

              <div
                role="tablist"
                aria-label="Research view mode"
                className="inline-flex items-center p-1 rounded-[9px] bg-white dark:bg-slate-900 border border-[#cbd5e1] dark:border-slate-700 overflow-x-auto"
              >
                {(
                  [
                    { id: 'dossier', label: 'Fund Analysis' },
                    { id: 'catalog', label: 'Catalog Screener' },
                    { id: 'compare', label: `Overlap Matrix (${compareIds.length})` },
                    { id: 'terminal', label: 'Terminal Mode' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={viewMode === tab.id}
                    data-testid={`screener-mode-${tab.id}`}
                    onClick={() => setViewMode(tab.id)}
                    className={`px-3 py-1.5 rounded-[7px] text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      viewMode === tab.id
                        ? 'bg-[#0f172a] dark:bg-[#2563eb] text-white'
                        : 'text-[#475569] dark:text-slate-300 hover:text-[#0f172a] dark:hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* SECTION 1 (SEPARATE): DEDICATED SEARCH-BAR INSTRUMENT SELECTOR */}
          {viewMode === 'dossier' && (
            <div
              ref={searchContainerRef}
              data-testid="screener-search-bar"
              className="relative w-full"
            >
              <div className="flex flex-col md:flex-row items-stretch md:items-center gap-2.5">
                {/* Main Search Input */}
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-[#64748b] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <label htmlFor="screener-search-input" className="sr-only">
                    Search mutual funds and ETFs by symbol, scheme name, ISIN, or AMFI code
                  </label>
                  <input
                    id="screener-search-input"
                    data-testid="screener-search-input"
                    type="text"
                    value={query}
                    onFocus={() => setSearchOpen(true)}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setSearchOpen(true);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setSearchOpen(false);
                        return;
                      }
                      if (!searchOpen) return;
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setHighlightedIdx((prev) =>
                          dropdownOptions.length > 0 ? (prev + 1) % dropdownOptions.length : 0
                        );
                      } else if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setHighlightedIdx((prev) =>
                          dropdownOptions.length > 0
                            ? (prev - 1 + dropdownOptions.length) % dropdownOptions.length
                            : 0
                        );
                      } else if (e.key === 'Enter' && dropdownOptions[highlightedIdx]) {
                        e.preventDefault();
                        handleSelectDropdownOption(dropdownOptions[highlightedIdx]);
                      }
                    }}
                    placeholder={`Search 11,500+ AMFI mutual funds, ETFs, ISIN or scheme code (Active: ${activeFund.name})...`}
                    className="w-full h-11 pl-10 pr-24 rounded-[10px] bg-white dark:bg-[#0b1220] border border-[#cbd5e1] dark:border-slate-700 text-sm text-[#0f172a] dark:text-slate-100 placeholder:text-[#64748b] dark:placeholder:text-slate-400 focus:outline-none focus:border-[#2563eb] focus:ring-2 focus:ring-[#2563eb]/15 transition-all"
                  />
                  <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
                    {(remoteLoading || sqlHydratingCode) && (
                      <Loader2 className="w-4 h-4 animate-spin text-[#2563eb]" />
                    )}
                    {query && (
                      <button
                        type="button"
                        onClick={() => {
                          setQuery('');
                          setSearchOpen(true);
                        }}
                        aria-label="Clear search query"
                        className="p-1 rounded text-[#64748b] hover:text-[#0f172a] dark:hover:text-white cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <span className="hidden sm:inline font-mono text-[11px] text-[#64748b] dark:text-slate-400 pl-1.5 border-l border-[#e2e8f0] dark:border-slate-700">
                      {activeFund.amfiCode || activeFund.symbol}
                    </span>
                  </div>
                </div>

                {/* Instrument Type Filter inside Search Bar Row */}
                <div
                  role="tablist"
                  aria-label="Filter search results by instrument type"
                  className="inline-flex items-center p-1 rounded-[10px] bg-white dark:bg-[#0b1220] border border-[#cbd5e1] dark:border-slate-700 shrink-0 self-start md:self-auto"
                >
                  {(
                    [
                      { id: 'ALL', label: 'All' },
                      { id: 'Mutual Fund', label: 'Mutual Funds' },
                      { id: 'ETF', label: 'ETFs' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={instrumentType === tab.id}
                      data-testid={`screener-type-${tab.id.toLowerCase().replace(/\s+/g, '-')}`}
                      onClick={() => {
                        setInstrumentType(tab.id);
                        setSearchOpen(true);
                      }}
                      className={`px-3 py-1.5 rounded-[7px] text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        instrumentType === tab.id
                          ? 'bg-[#0f172a] dark:bg-[#2563eb] text-white'
                          : 'text-[#475569] dark:text-slate-300 hover:text-[#0f172a] dark:hover:text-white'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* On-Demand Search Dropdown Popover (Only Visible When Searching/Focused) */}
              {searchOpen && (
                <div
                  data-testid="screener-search-dropdown"
                  role="listbox"
                  aria-label="Matching funds and ETFs"
                  className="absolute left-0 right-0 top-[calc(100%+6px)] z-30 rounded-[12px] bg-white dark:bg-[#0b1220] border border-[#cbd5e1] dark:border-slate-700 shadow-xl overflow-hidden"
                >
                  <div className="px-4 py-2 bg-[#f8fafc] dark:bg-slate-900/90 border-b border-[#e2e8f0] dark:border-slate-800 flex items-center justify-between text-[11px] font-mono text-[#64748b] dark:text-slate-400">
                    <span>
                      {query.trim().length >= 2
                        ? `Live search results for "${query.trim()}"`
                        : 'Type any fund name, AMC, ISIN, or AMFI code — or pick an instrument below'}
                    </span>
                    <span>↑↓ navigate · Enter to analyze · Esc to close</span>
                  </div>

                  {dropdownOptions.length === 0 ? (
                    <div className="px-4 py-8 text-center text-xs text-[#64748b] dark:text-slate-400">
                      {remoteLoading
                        ? 'Searching 11,500+ AMFI schemes...'
                        : `No funds or ETFs matched "${query}". Try searching by AMC name (HDFC, Parag Parikh, SBI, Nifty) or 6-digit AMFI code.`}
                    </div>
                  ) : (
                    <div className="max-h-[360px] overflow-y-auto divide-y divide-[#f1f5f9] dark:divide-slate-800/80">
                      {dropdownOptions.map((option, idx) => {
                        const activeHighlight = idx === highlightedIdx;
                        const isCurrentlyAnalyzed =
                          option.kind === 'local'
                            ? option.fund.id === activeFund.id
                            : activeFund.amfiCode?.toUpperCase() === option.code ||
                              activeFund.symbol.toUpperCase() === option.code;
                        return (
                          <div
                            key={option.key}
                            role="option"
                            aria-selected={isCurrentlyAnalyzed}
                            onMouseEnter={() => setHighlightedIdx(idx)}
                            onClick={() => handleSelectDropdownOption(option)}
                            className={`px-4 py-2.5 flex items-center justify-between gap-4 cursor-pointer transition-colors ${
                              activeHighlight
                                ? 'bg-[#eff6ff] dark:bg-slate-800/90'
                                : 'hover:bg-[#f8fafc] dark:hover:bg-slate-900/60'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-semibold text-[#0f172a] dark:text-white truncate">
                                  {option.name}
                                </span>
                                {isCurrentlyAnalyzed && (
                                  <span className="text-[11px] font-mono font-semibold text-[#2563eb] dark:text-[#60a5fa] shrink-0">
                                    Active
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-[#64748b] dark:text-slate-400 font-mono truncate mt-0.5">
                                {option.code} · {option.instrumentType} · {option.meta}
                              </div>
                            </div>

                            <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums">
                              <div className="text-right">
                                <div className="text-xs font-semibold text-[#0f172a] dark:text-white">
                                  {option.navText}
                                </div>
                                {option.changePct !== null && (
                                  <div
                                    className={`text-[11px] ${
                                      option.changePct >= 0
                                        ? 'text-[#059669]'
                                        : 'text-[#dc2626]'
                                    }`}
                                  >
                                    {option.changePct >= 0 ? '+' : ''}
                                    {option.changePct.toFixed(2)}%
                                  </div>
                                )}
                              </div>
                              {option.kind === 'local' && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleToggleCompare(option.fund.symbol);
                                  }}
                                  className={`px-2 py-1 rounded-[6px] text-[11px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                                    compareIds.includes(option.fund.symbol)
                                      ? 'bg-[#2563eb] text-white border-[#2563eb]'
                                      : 'bg-white dark:bg-slate-900 text-[#475569] dark:text-slate-300 border-[#cbd5e1] dark:border-slate-700 hover:border-[#2563eb]'
                                  }`}
                                >
                                  {compareIds.includes(option.fund.symbol)
                                    ? 'Compared'
                                    : '+ Compare'}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* CONTENT AREA BY VIEW MODE */}
        {viewMode === 'compare' ? (
          <FundComparisonMatrix
            allFunds={funds}
            compareIds={compareIds}
            onSetCompareIds={setCompareIds}
            onInspectFund={(sym) => {
              setSelectedId(sym);
              setViewMode('dossier');
            }}
          />
        ) : viewMode === 'terminal' ? (
          <ScreenerInteractiveTerminal
            allFunds={funds}
            selectedSymbols={compareIds}
            primarySymbol={activeFund.symbol}
            onChangeSelectedSymbols={setCompareIds}
            onSelectPrimarySymbol={(sym) => {
              const found = funds.find((f) => f.symbol === sym);
              if (found) setSelectedId(found.id);
            }}
            onInspectDossier={(sym) => {
              const found = funds.find((f) => f.symbol === sym);
              if (found) setSelectedId(found.id);
              setViewMode('dossier');
            }}
            onSyncToFullTerminal={
              onJumpToAnalysis
                ? (primary, peers) => onJumpToAnalysis(primary, peers, 'compare')
                : undefined
            }
          />
        ) : viewMode === 'catalog' ? (
          <div className="space-y-6">
            <ScreenerRuleBuilder
              activeSqlResult={sqlQueryResult}
              searchText={query}
              onQueryResult={(result) => setSqlQueryResult(result)}
              onResetSqlMode={() => setSqlQueryResult(null)}
            />

            {sqlQueryResult && (
              <div className="rounded-[12px] bg-white dark:bg-[#0b1220] border border-[#e2e8f0] dark:border-slate-800 overflow-hidden">
                <div className="px-4 py-3 border-b border-[#e2e8f0] dark:border-slate-800 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#0f172a] dark:text-white tabular-nums">
                    SQLite Rule Matches ({sqlQueryResult.totalCount.toLocaleString('en-IN')})
                  </span>
                  <button
                    type="button"
                    data-testid="screener-exit-sql-results-btn"
                    onClick={() => setSqlQueryResult(null)}
                    className="text-xs font-semibold text-[#2563eb] hover:underline cursor-pointer"
                  >
                    Clear Rule Filter
                  </button>
                </div>
                <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
                  <table
                    data-testid="screener-sql-results-table"
                    className="w-full text-left border-collapse"
                  >
                    <thead>
                      <tr className="border-b border-[#e2e8f0] dark:border-slate-800 text-[11px] font-mono uppercase tracking-wider text-[#64748b] bg-[#f8fafc] dark:bg-slate-900 sticky top-0">
                        <th className="py-2.5 pl-4 pr-2 font-semibold">Scheme</th>
                        <th className="py-2.5 px-3 font-semibold text-right">NAV</th>
                        <th className="py-2.5 px-3 font-semibold text-right">3Y CAGR</th>
                        <th className="py-2.5 px-3 font-semibold text-right">TER</th>
                        <th className="py-2.5 px-3 font-semibold text-right">Sharpe</th>
                        <th className="py-2.5 pl-3 pr-4 font-semibold text-right">Max DD</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#f1f5f9] dark:divide-slate-800">
                      {sqlQueryResult.items.map((row) => (
                        <tr
                          key={row.scheme_code}
                          data-testid={`screener-sql-row-${row.scheme_code}`}
                          onClick={() => void handleInspectSqlRow(row)}
                          className="cursor-pointer hover:bg-[#f8fafc] dark:hover:bg-slate-900/60 transition-colors"
                        >
                          <td className="py-2.5 pl-4 pr-2">
                            <div className="text-xs font-semibold text-[#0f172a] dark:text-white">
                              {row.scheme_name}
                            </div>
                            <div className="text-[11px] font-mono text-[#64748b]">
                              #{row.scheme_code} · {row.sub_category || row.asset_class} · {row.amc}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-xs tabular-nums">
                            ₹{Number(row.nav || 0).toFixed(2)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-xs font-semibold tabular-nums">
                            {typeof row.cagr_3y === 'number' ? `${row.cagr_3y.toFixed(1)}%` : '—'}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-xs tabular-nums">
                            {typeof row.ter_direct === 'number' ? `${row.ter_direct.toFixed(2)}%` : '—'}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-xs tabular-nums">
                            {typeof row.sharpe === 'number' ? row.sharpe.toFixed(2) : '—'}
                          </td>
                          <td className="py-2.5 pl-3 pr-4 text-right font-mono text-xs tabular-nums text-[#dc2626]">
                            {typeof row.max_drawdown === 'number'
                              ? `${row.max_drawdown.toFixed(1)}%`
                              : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <FullUniverseScreenerTable
              onInspectDossier={(row) => void handleInspectSqlRow(row)}
              onOpenTerminal={
                onJumpToAnalysis
                  ? (schemeCode) => onJumpToAnalysis(schemeCode, undefined, 'individual')
                  : undefined
              }
            />
          </div>
        ) : (
          /* SECTION 2 (SEPARATE, FULL-WIDTH): DEDICATED ANALYSED DATA DOSSIER */
          <div
            data-testid="screener-fund-dossier"
            className="w-full rounded-[12px] bg-white dark:bg-[#0b1220] border border-[#e2e8f0] dark:border-slate-800 divide-y divide-[#e2e8f0] dark:divide-slate-800"
          >
            {/* BAND 1: IDENTITY HEADER + FULL-WIDTH 4-COLUMN VALUATION & RANGE STRIP */}
            <div className="p-6 md:p-7">
              <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 pb-6 border-b border-[#f1f5f9] dark:border-slate-800">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h3
                      data-testid="dossier-fund-title"
                      className="text-xl md:text-2xl font-display font-semibold text-[#0f172a] dark:text-white tracking-tight inline-flex items-center gap-2"
                    >
                      <span>{activeFund.name}</span>
                      {toSafeHttpUrl(activeFund.about.homePageUrl) && (
                        <a
                          href={toSafeHttpUrl(activeFund.about.homePageUrl) || undefined}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Open ${activeFund.name} issuer page`}
                          className="text-[#64748b] hover:text-[#2563eb] transition-colors"
                        >
                          <ExternalLink className="w-4 h-4" />
                        </a>
                      )}
                    </h3>
                    <DataHealthBadge
                      status={activeHealth?.status ?? 'verified_live'}
                      reason={activeHealth?.reason}
                      latestNavDate={activeHealth?.latestNavDate ?? activeFund.lastUpdateLabel}
                      businessDaysStale={activeHealth?.businessDaysStale ?? 0}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#64748b] dark:text-slate-400 mt-1.5 font-mono">
                    <span>{activeFund.amfiCode || activeFund.symbol}</span>
                    <span aria-hidden="true">·</span>
                    <span>{activeFund.exchange}</span>
                    <span aria-hidden="true">·</span>
                    <span>{activeFund.category}</span>
                    <span aria-hidden="true">·</span>
                    <span>{activeFund.subCategory}</span>
                    <span aria-hidden="true">·</span>
                    <span>{activeFund.about.issuer}</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleToggleCompare(activeFund.symbol)}
                    className={`h-9 px-3.5 rounded-[8px] border text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      isInCompare
                        ? 'bg-[#eff6ff] dark:bg-blue-950/50 border-[#2563eb] text-[#1d4ed8] dark:text-blue-300'
                        : 'bg-white dark:bg-slate-900 border-[#cbd5e1] dark:border-slate-700 text-[#334155] dark:text-slate-200 hover:border-[#2563eb]'
                    }`}
                  >
                    {isInCompare ? 'In Compare Basket ✓' : '+ Add to Compare'}
                  </button>
                  <button
                    type="button"
                    data-testid="dossier-analyze-terminal-btn"
                    onClick={() => {
                      if (!compareIds.includes(activeFund.symbol)) {
                        setCompareIds((prev) => [activeFund.symbol, ...prev.slice(0, 3)]);
                      }
                      setViewMode('terminal');
                    }}
                    className="h-9 px-3.5 rounded-[8px] bg-[#0f172a] dark:bg-[#2563eb] hover:bg-[#1e293b] dark:hover:bg-[#1d4ed8] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Terminal className="w-3.5 h-3.5 text-[#38bdf8] dark:text-white" />
                    <span>Analyze with Terminal</span>
                  </button>
                  {onJumpToAnalysis && (
                    <button
                      type="button"
                      data-testid="dossier-open-dedicated-terminal"
                      onClick={() =>
                        onJumpToAnalysis(
                          activeFund.symbol,
                          compareIds.filter((s) => s !== activeFund.symbol).slice(0, 3),
                          'compare'
                        )
                      }
                      className="h-9 px-3 rounded-[8px] border border-[#cbd5e1] dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-[#2563eb] hover:text-[#2563eb] text-[#334155] dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <span>Full Terminal</span>
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* 4-Column Horizontal Valuation, Cost & Range Strip */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 pt-6">
                {/* Col 1: Spot / AMFI NAV */}
                <div className="lg:pr-6 lg:border-r lg:border-[#f1f5f9] dark:lg:border-slate-800">
                  <div className="text-[11px] font-mono text-[#64748b] dark:text-slate-400">
                    {activeFund.instrumentType === 'Mutual Fund' ? 'AMFI Daily NAV' : 'Spot Price'}
                  </div>
                  <div className="flex flex-wrap items-baseline gap-2 mt-1.5 font-mono tabular-nums">
                    <span className="font-display font-bold text-3xl text-[#0f172a] dark:text-white tracking-tight">
                      {currencyPrefix}
                      {activeFund.price.toFixed(2)}
                    </span>
                    <span className="text-xs font-semibold text-[#64748b]">{currencyCode}</span>
                  </div>
                  <div
                    className={`text-xs font-mono font-semibold tabular-nums mt-1 ${
                      activeFund.changePct >= 0 ? 'text-[#059669]' : 'text-[#dc2626]'
                    }`}
                  >
                    {activeFund.change >= 0 ? '+' : ''}
                    {activeFund.change.toFixed(2)} ({activeFund.changePct >= 0 ? '+' : ''}
                    {activeFund.changePct.toFixed(2)}%)
                  </div>
                  <div className="text-[11px] text-[#64748b] dark:text-slate-400 mt-1">
                    {activeFund.lastUpdateLabel}
                  </div>
                </div>

                {/* Col 2: Indicative iNAV / Extended */}
                <div className="lg:pr-6 lg:border-r lg:border-[#f1f5f9] dark:lg:border-slate-800">
                  <div className="text-[11px] font-mono text-[#d97706] inline-flex items-center gap-1">
                    <Sunrise className="w-3.5 h-3.5" />
                    <span>{activeFund.extendedLabel}</span>
                  </div>
                  <div className="flex flex-wrap items-baseline gap-2 mt-1.5 font-mono tabular-nums">
                    <span className="font-display font-bold text-2xl text-[#0f172a] dark:text-white">
                      {currencyPrefix}
                      {activeFund.extendedPrice.toFixed(2)}
                    </span>
                    <span className="text-xs font-semibold text-[#64748b]">{currencyCode}</span>
                  </div>
                  <div
                    className={`text-xs font-mono font-semibold tabular-nums mt-1 ${
                      activeFund.extendedChangePct >= 0 ? 'text-[#059669]' : 'text-[#dc2626]'
                    }`}
                  >
                    {activeFund.extendedChange >= 0 ? '+' : ''}
                    {activeFund.extendedChange.toFixed(2)} (
                    {activeFund.extendedChangePct >= 0 ? '+' : ''}
                    {activeFund.extendedChangePct.toFixed(2)}%)
                  </div>
                  <div className="text-[11px] text-[#64748b] dark:text-slate-400 mt-1">
                    {activeFund.extendedUpdateLabel}
                  </div>
                </div>

                {/* Col 3: Clean Unboxed Fund Costs & 30D Flow */}
                <div className="lg:pr-6 lg:border-r lg:border-[#f1f5f9] dark:lg:border-slate-800 flex flex-col justify-between gap-3">
                  <div className="space-y-1.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-[#64748b] dark:text-slate-400">Expense / Quote</span>
                      <span className="font-mono font-semibold text-[#0f172a] dark:text-white tabular-nums">
                        {activeFund.bidLabel}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[#64748b] dark:text-slate-400">Entry / Depth</span>
                      <span className="font-mono font-semibold text-[#0f172a] dark:text-white tabular-nums">
                        {activeFund.askLabel}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[#64748b] dark:text-slate-400">AUM</span>
                      <span className="font-mono font-semibold text-[#0f172a] dark:text-white tabular-nums">
                        {activeFund.keyStats.aumLabel}
                      </span>
                    </div>
                  </div>
                  <div>
                    <div className="flex items-center justify-between text-[11px] font-mono tabular-nums mb-1">
                      <span className="text-[#64748b] dark:text-slate-400">
                        {activeFund.instrumentType === 'Mutual Fund' ? '30D Flow' : 'Volume'}:{' '}
                        <strong className="text-[#0f172a] dark:text-white">{activeFund.volumeLabel}</strong>
                      </span>
                      <span className="text-[#64748b] dark:text-slate-400">
                        Avg {activeFund.avgVolume30dLabel}
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full overflow-hidden flex gap-0.5 bg-[#e2e8f0] dark:bg-slate-800">
                      <div
                        className="h-full bg-[#2563eb] rounded-l-full"
                        style={{ width: `${volRatioPct}%` }}
                      />
                      <div
                        className="h-full bg-[#06b6d4] rounded-r-full"
                        style={{ width: `${100 - volRatioPct}%` }}
                      />
                    </div>
                  </div>
                </div>

                {/* Col 4: Day's Range & 52-Week Range */}
                <div className="flex flex-col justify-between gap-4">
                  <div>
                    <div className="flex items-center justify-between text-xs mb-1.5 font-mono tabular-nums">
                      <span className="font-medium text-[#0f172a] dark:text-slate-200">
                        {activeFund.dayLow.toFixed(2)}
                      </span>
                      <span className="font-sans text-[11px] text-[#64748b] dark:text-slate-400">
                        Day&apos;s range
                      </span>
                      <span className="font-medium text-[#0f172a] dark:text-slate-200">
                        {activeFund.dayHigh.toFixed(2)}
                      </span>
                    </div>
                    <div className="relative pt-0.5 pb-2">
                      <div className="h-1.5 w-full rounded-full bg-[#e2e8f0] dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${Math.max(6, dayMarkerPct)}%`,
                            backgroundColor: activeFund.changePct >= 0 ? '#059669' : '#f43f5e',
                          }}
                        />
                      </div>
                      <div
                        className="absolute top-2.5 -translate-x-1/2 text-[9px] text-[#0f172a] dark:text-slate-200 leading-none"
                        style={{ left: `${dayMarkerPct}%` }}
                        aria-hidden="true"
                      >
                        ▲
                      </div>
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-xs mb-1.5 font-mono tabular-nums">
                      <span className="font-medium text-[#0f172a] dark:text-slate-200">
                        {activeFund.week52Low.toFixed(2)}
                      </span>
                      <span className="font-sans text-[11px] text-[#64748b] dark:text-slate-400">
                        52-week range
                      </span>
                      <span className="font-medium text-[#0f172a] dark:text-slate-200">
                        {activeFund.week52High.toFixed(2)}
                      </span>
                    </div>
                    <div className="relative pt-0.5 pb-2">
                      <div className="h-1.5 w-full rounded-full bg-[#e2e8f0] dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${Math.max(6, week52MarkerPct)}%`,
                            backgroundColor: activeFund.changePct >= 0 ? '#059669' : '#f43f5e',
                          }}
                        />
                      </div>
                      <div
                        className="absolute top-2.5 -translate-x-1/2 text-[9px] text-[#0f172a] dark:text-slate-200 leading-none"
                        style={{ left: `${week52MarkerPct}%` }}
                        aria-hidden="true"
                      >
                        ▲
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* BAND 2: KEY STATS + RISK-ADJUSTED RATIOS & TAIL RISK (FULL-WIDTH 2-COLUMN) */}
            <div className="p-6 md:p-7 grid grid-cols-1 lg:grid-cols-12 gap-8">
              {/* Left 5 Cols: Key Stats + Latest Filing/News Update */}
              <div className="lg:col-span-5 space-y-5">
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="text-[15px] font-display font-semibold text-[#0f172a] dark:text-white">
                      Key Statistics
                    </h4>
                    <button
                      type="button"
                      onClick={() => setShowMoreStats((prev) => !prev)}
                      className="text-xs font-medium text-[#2563eb] hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <span>{showMoreStats ? 'Compact' : 'Show all'}</span>
                      <ChevronDown
                        className={`w-3.5 h-3.5 transition-transform ${showMoreStats ? 'rotate-180' : ''}`}
                      />
                    </button>
                  </div>
                  <div className="divide-y divide-[#f1f5f9] dark:divide-slate-800 text-sm">
                    <div className="py-2 flex items-center justify-between">
                      <span className="text-[#475569] dark:text-slate-400">AUM</span>
                      <span className="font-mono font-semibold text-[#0f172a] dark:text-white tabular-nums">
                        {activeFund.keyStats.aumLabel}
                      </span>
                    </div>
                    <div className="py-2 flex items-center justify-between">
                      <span className="text-[#475569] dark:text-slate-400">
                        {activeFund.instrumentType === 'Mutual Fund' &&
                        activeFund.category === 'Debt & Gilt'
                          ? 'Portfolio YTM / Yield'
                          : 'Dividend yield (indicated)'}
                      </span>
                      <span className="font-mono font-semibold text-[#0f172a] dark:text-white tabular-nums">
                        {activeFund.keyStats.dividendYieldPct.toFixed(2)}%
                      </span>
                    </div>
                    <div className="py-2 flex items-center justify-between">
                      <span className="text-[#475569] dark:text-slate-400">Discount / Premium to NAV</span>
                      <span className="font-mono font-semibold text-[#0f172a] dark:text-white tabular-nums">
                        {activeFund.keyStats.discountPremiumPct > 0 ? '+' : ''}
                        {activeFund.keyStats.discountPremiumPct.toFixed(2)}%
                      </span>
                    </div>
                    <div className="py-2 flex items-center justify-between">
                      <span className="text-[#475569] dark:text-slate-400">Total holdings</span>
                      <span className="font-mono font-semibold text-[#0f172a] dark:text-white tabular-nums">
                        {activeFund.keyStats.totalHoldings}
                      </span>
                    </div>
                    {showMoreStats && (
                      <>
                        <div className="py-2 flex items-center justify-between">
                          <span className="text-[#475569] dark:text-slate-400">3Y Sharpe ratio</span>
                          <span className="font-mono font-semibold text-[#0f172a] dark:text-white tabular-nums">
                            {activeFund.keyStats.sharpe3Y.toFixed(2)}
                          </span>
                        </div>
                        <div className="py-2 flex items-center justify-between">
                          <span className="text-[#475569] dark:text-slate-400">3Y Beta vs Benchmark</span>
                          <span className="font-mono font-semibold text-[#0f172a] dark:text-white tabular-nums">
                            {activeFund.keyStats.beta3Y.toFixed(2)}
                          </span>
                        </div>
                        <div className="py-2 flex items-center justify-between">
                          <span className="text-[#475569] dark:text-slate-400">Tracking error</span>
                          <span className="font-mono font-semibold text-[#0f172a] dark:text-white tabular-nums">
                            {activeFund.keyStats.trackingErrorPct.toFixed(2)}%
                          </span>
                        </div>
                        <div className="py-2 flex items-center justify-between">
                          <span className="text-[#475569] dark:text-slate-400">3Y Max drawdown</span>
                          <span className="font-mono font-semibold text-[#dc2626] tabular-nums">
                            {activeFund.keyStats.maxDrawdown3YPct.toFixed(1)}%
                          </span>
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {/* Clean Neutral News / Disclosure Box */}
                <div className="rounded-[10px] bg-[#f8fafc] dark:bg-slate-900/70 border border-[#e2e8f0] dark:border-slate-800 p-4">
                  <div className="text-xs font-mono text-[#64748b] dark:text-slate-400">
                    Scheme Update · {activeFund.news.age}
                  </div>
                  <p className="text-sm font-medium text-[#0f172a] dark:text-slate-100 mt-1 leading-snug">
                    {activeFund.news.headline}
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowMoreEvents((prev) => !prev)}
                    className="mt-2 inline-flex items-center gap-0.5 text-xs font-medium text-[#2563eb] hover:underline cursor-pointer"
                  >
                    <span>{showMoreEvents ? 'Hide events' : 'More events'}</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>

                  {showMoreEvents && (
                    <div className="mt-3 pt-3 border-t border-[#e2e8f0] dark:border-slate-800 space-y-2.5">
                      {activeFund.news.moreEvents.map((ev, idx) => (
                        <div key={idx} className="text-xs">
                          <div className="text-[#0f172a] dark:text-slate-100 font-medium">
                            {ev.headline}
                          </div>
                          <div className="text-[11px] text-[#64748b] dark:text-slate-400 mt-0.5">
                            {ev.source} · {ev.age}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Right 7 Cols: Risk-Adjusted Ratios & Tail Risk Profile */}
              <div className="lg:col-span-7 space-y-6">
                {(() => {
                  const riskSummary = evaluateRiskAdjustedRatios(activeFund);
                  const gradeTextCls = (grade: string) => {
                    if (grade === 'Institutional') return 'text-[#047857] dark:text-emerald-400';
                    if (grade === 'Strong') return 'text-[#1d4ed8] dark:text-blue-400';
                    if (grade === 'Moderate') return 'text-[#b45309] dark:text-amber-400';
                    return 'text-[#b91c1c] dark:text-red-400';
                  };
                  return (
                    <div data-testid="dossier-risk-ratios" className="space-y-6">
                      <div>
                        <div className="flex items-center justify-between mb-3">
                          <h4 className="text-[15px] font-display font-semibold text-[#0f172a] dark:text-white">
                            Risk-Adjusted Validation Ratios (3Y)
                          </h4>
                          <span className="text-[11px] font-mono text-[#64748b] dark:text-slate-400">
                            Sharpe · Sortino · Treynor
                          </span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                          {(
                            [
                              { key: 'sharpe', label: 'Sharpe Ratio', item: riskSummary.sharpe },
                              { key: 'sortino', label: 'Sortino Ratio', item: riskSummary.sortino },
                              { key: 'treynor', label: 'Treynor Ratio', item: riskSummary.treynor },
                            ] as const
                          ).map((entry) => (
                            <div
                              key={entry.key}
                              data-testid={`dossier-ratio-${entry.key}`}
                              className="rounded-[10px] border border-[#e2e8f0] dark:border-slate-800 bg-[#f8fafc] dark:bg-slate-900/60 p-4"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-semibold text-[#334155] dark:text-slate-300">
                                  {entry.label}
                                </span>
                                <span
                                  className={`text-[11px] font-mono font-semibold ${gradeTextCls(
                                    entry.item.grade
                                  )}`}
                                >
                                  {entry.item.grade}
                                </span>
                              </div>
                              <div className="text-2xl font-mono font-bold text-[#0f172a] dark:text-white tabular-nums mt-2">
                                {entry.item.value.toFixed(2)}
                              </div>
                              <div className="text-[11.5px] text-[#64748b] dark:text-slate-400 mt-1.5 leading-snug">
                                {entry.item.note}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div data-testid="dossier-tail-risk">
                        <div className="flex items-center justify-between mb-3">
                          <h4 className="text-[15px] font-display font-semibold text-[#0f172a] dark:text-white">
                            Value-at-Risk (VaR) &amp; Drawdown Profile
                          </h4>
                          <span className="text-[11px] font-mono text-[#64748b] dark:text-slate-400">
                            {activeFundRisk.riskTier}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
                          <div className="rounded-[10px] border border-[#e2e8f0] dark:border-slate-800 bg-[#f8fafc] dark:bg-slate-900/60 p-3.5">
                            <div className="text-[11px] font-mono text-[#64748b] dark:text-slate-400">
                              1M VaR (95%)
                            </div>
                            <div className="text-lg font-mono font-bold text-[#dc2626] tabular-nums mt-1">
                              {activeFundRisk.var95MonthlyPct.toFixed(2)}%
                            </div>
                            <div className="text-[11px] font-mono text-[#64748b] dark:text-slate-400 mt-1">
                              -{currencyPrefix}
                              {activeFundRisk.worstMonthLossOn100k.toLocaleString('en-IN')} / 100k
                            </div>
                          </div>

                          <div className="rounded-[10px] border border-[#e2e8f0] dark:border-slate-800 bg-[#f8fafc] dark:bg-slate-900/60 p-3.5">
                            <div className="text-[11px] font-mono text-[#64748b] dark:text-slate-400">
                              1M CVaR / 99% VaR
                            </div>
                            <div className="text-lg font-mono font-bold text-[#b91c1c] tabular-nums mt-1">
                              {activeFundRisk.cvar95MonthlyPct.toFixed(2)}%
                            </div>
                            <div className="text-[11px] font-mono text-[#64748b] dark:text-slate-400 mt-1">
                              99% VaR {activeFundRisk.var99MonthlyPct.toFixed(2)}%
                            </div>
                          </div>

                          <div className="rounded-[10px] border border-[#e2e8f0] dark:border-slate-800 bg-[#f8fafc] dark:bg-slate-900/60 p-3.5">
                            <div className="text-[11px] font-mono text-[#64748b] dark:text-slate-400">
                              3Y Max Drawdown
                            </div>
                            <div className="text-lg font-mono font-bold text-[#dc2626] tabular-nums mt-1">
                              {activeFundRisk.maxDrawdown3YPct.toFixed(1)}%
                            </div>
                            <div className="text-[11px] font-mono text-[#64748b] dark:text-slate-400 mt-1">
                              Worst mo {activeFundRisk.worstObservedMonthPct.toFixed(1)}%
                            </div>
                          </div>

                          <div className="rounded-[10px] border border-[#e2e8f0] dark:border-slate-800 bg-[#f8fafc] dark:bg-slate-900/60 p-3.5">
                            <div className="text-[11px] font-mono text-[#64748b] dark:text-slate-400">
                              Calmar Ratio
                            </div>
                            <div className="text-lg font-mono font-bold text-[#1d4ed8] dark:text-blue-400 tabular-nums mt-1">
                              {activeFundRisk.calmarRatio.toFixed(2)}
                            </div>
                            <div className="text-[11px] font-mono text-[#64748b] dark:text-slate-400 mt-1">
                              Ann. VaR {activeFundRisk.var95AnnualPct.toFixed(1)}%
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>

            {/* BAND 3: RETURNS MATRIX + SEASONALS OVERLAY (FULL-WIDTH 2-COLUMN) */}
            <div className="p-6 md:p-7 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              <div className="lg:col-span-5">
                <div className="flex items-center justify-between mb-3.5">
                  <h4 className="text-[15px] font-display font-semibold text-[#0f172a] dark:text-white">
                    Trailing Returns
                  </h4>
                  <div
                    role="tablist"
                    aria-label="Returns basis"
                    className="inline-flex items-center gap-4 text-xs font-medium"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={returnsMode === 'price'}
                      data-testid="dossier-returns-price"
                      onClick={() => setReturnsMode('price')}
                      className={`pb-1 border-b-2 transition-colors cursor-pointer ${
                        returnsMode === 'price'
                          ? 'border-[#2563eb] text-[#2563eb] font-semibold'
                          : 'border-transparent text-[#64748b] hover:text-[#0f172a] dark:hover:text-white'
                      }`}
                    >
                      Price
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={returnsMode === 'total'}
                      data-testid="dossier-returns-total"
                      onClick={() => setReturnsMode('total')}
                      className={`pb-1 border-b-2 transition-colors cursor-pointer ${
                        returnsMode === 'total'
                          ? 'border-[#2563eb] text-[#2563eb] font-semibold'
                          : 'border-transparent text-[#64748b] hover:text-[#0f172a] dark:hover:text-white'
                      }`}
                    >
                      Total
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  {returnPeriods.map((period) => {
                    const val = activeReturns[period];
                    const bgClass =
                      val === null
                        ? 'bg-[#f1f5f9] dark:bg-slate-900 text-[#475569] dark:text-slate-400'
                        : val >= 0
                          ? 'bg-[#ecfdf5] dark:bg-emerald-950/40 text-[#059669] dark:text-emerald-400'
                          : 'bg-[#fef2f2] dark:bg-red-950/40 text-[#dc2626] dark:text-red-400';
                    return (
                      <div
                        key={period}
                        className={`rounded-[9px] py-4 px-2.5 text-center border border-[#e2e8f0]/60 dark:border-slate-800 ${bgClass}`}
                      >
                        <div className="font-mono font-bold text-base tabular-nums">
                          {val === null ? '—' : `${val >= 0 ? '+' : ''}${val.toFixed(2)}%`}
                        </div>
                        <div className="text-[11px] font-medium text-[#475569] dark:text-slate-400 mt-1">
                          {period}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="lg:col-span-7">
                <SeasonalsOverlayChart seasonals={activeFund.seasonals} />
              </div>
            </div>

            {/* BAND 4: EXPOSURE DONUT + REGIONAL BREAKDOWN + TECHNICAL MOMENTUM (3-COLUMN) */}
            <div className="p-6 md:p-7 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              <div className="lg:col-span-4">
                <ExposureDonutChart slices={activeFund.exposure} />
              </div>

              <div className="lg:col-span-4">
                <h4 className="text-[15px] font-display font-semibold text-[#0f172a] dark:text-white mb-3.5">
                  Breakdown by Region
                </h4>
                <div className="space-y-2.5 text-xs">
                  {activeFund.regions.map((row) => (
                    <div key={row.region} className="space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-[#1e293b] dark:text-slate-300">{row.region}</span>
                        <span className="font-mono font-semibold text-[#0f172a] dark:text-white tabular-nums">
                          {row.pct.toFixed(2)}%
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-[#f1f5f9] dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#2563eb]"
                          style={{ width: `${Math.min(100, row.pct)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="lg:col-span-4">
                <TechnicalsGauge technicals={activeFund.technicals} />
              </div>
            </div>

            {/* BAND 5: OPTIONS VOLUME & OPEN INTEREST */}
            <div className="p-6 md:p-7 grid grid-cols-1 md:grid-cols-2 gap-8">
              <OptionsExpirationBarChart
                title="Options volume by expiration"
                data={activeFund.optionsVolume}
                note={activeFund.optionsNote}
                testId="dossier-options-volume-chart"
              />
              <OptionsExpirationBarChart
                title="Options open interest by expiration"
                data={activeFund.optionsOpenInterest}
                note={activeFund.optionsNote}
                testId="dossier-options-oi-chart"
              />
            </div>

            {/* BAND 6: INSTITUTIONAL METADATA, MANDATE & DEEP ANALYTICS */}
            <div id="dossier-about-block" className="p-6 md:p-7 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h4 className="text-[15px] font-display font-semibold text-[#0f172a] dark:text-white">
                  Scheme Identifiers &amp; Mandate
                </h4>
                <button
                  type="button"
                  onClick={() => {
                    if (onJumpToCommunity) {
                      onJumpToCommunity();
                    } else {
                      const el = document.getElementById('market-summary');
                      el?.scrollIntoView({ behavior: 'smooth' });
                    }
                  }}
                  className="px-3.5 py-2 rounded-[8px] bg-[#f8fafc] dark:bg-slate-900 border border-[#e2e8f0] dark:border-slate-700 hover:border-[#2563eb] text-xs font-semibold text-[#0f172a] dark:text-slate-100 inline-flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Users className="w-3.5 h-3.5 text-[#475569] dark:text-slate-400" />
                  <span>Browse community posts</span>
                  <ChevronRight className="w-3.5 h-3.5 text-[#64748b]" />
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-x-5 gap-y-4 text-xs">
                <div>
                  <div className="font-semibold text-[#0f172a] dark:text-slate-200">Asset Class</div>
                  <div className="text-[#475569] dark:text-slate-400 mt-0.5">{activeFund.about.assetClass}</div>
                </div>
                <div>
                  <div className="font-semibold text-[#0f172a] dark:text-slate-200">Focus</div>
                  <div className="text-[#475569] dark:text-slate-400 mt-0.5">{activeFund.about.focus}</div>
                </div>
                <div>
                  <div className="font-semibold text-[#0f172a] dark:text-slate-200">Expense ratio</div>
                  <div className="font-mono text-[#475569] dark:text-slate-400 mt-0.5 tabular-nums">
                    {activeFund.about.expenseRatioPct.toFixed(2)}%
                  </div>
                </div>
                <div>
                  <div className="font-semibold text-[#0f172a] dark:text-slate-200">Inception date</div>
                  <div className="text-[#475569] dark:text-slate-400 mt-0.5">{activeFund.about.inceptionDate}</div>
                </div>
                <div>
                  <div className="font-semibold text-[#0f172a] dark:text-slate-200">Issuer / AMC</div>
                  <div className="text-[#475569] dark:text-slate-400 mt-0.5">{activeFund.about.issuer}</div>
                </div>
                <div>
                  <div className="font-semibold text-[#0f172a] dark:text-slate-200">Home page</div>
                  {toSafeHttpUrl(activeFund.about.homePageUrl) ? (
                    <a
                      href={toSafeHttpUrl(activeFund.about.homePageUrl) || undefined}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[#2563eb] hover:underline inline-flex items-center gap-1 mt-0.5"
                    >
                      <span className="truncate">{activeFund.about.homePage}</span>
                      <ExternalLink className="w-3 h-3 shrink-0" />
                    </a>
                  ) : (
                    <div className="text-[#475569] dark:text-slate-400 mt-0.5 truncate">
                      {activeFund.about.homePage}
                    </div>
                  )}
                </div>
                <div className="col-span-2">
                  <div className="font-semibold text-[#0f172a] dark:text-slate-200">Index tracked</div>
                  <div className="text-[#475569] dark:text-slate-400 mt-0.5">{activeFund.about.indexTracked}</div>
                </div>
                <div>
                  <div className="font-semibold text-[#0f172a] dark:text-slate-200">ISIN</div>
                  <div className="flex items-center gap-1.5 mt-0.5 font-mono text-[#475569] dark:text-slate-400">
                    <span className="truncate">{activeFund.about.isin}</span>
                    <button
                      type="button"
                      onClick={() => handleCopyIdentifier('ISIN', activeFund.about.isin)}
                      aria-label={`Copy ISIN ${activeFund.about.isin}`}
                      className="text-[#64748b] hover:text-[#0f172a] dark:hover:text-white cursor-pointer shrink-0"
                    >
                      {copiedKey === 'ISIN' ? (
                        <Check className="w-3.5 h-3.5 text-[#059669]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
                <div>
                  <div className="font-semibold text-[#0f172a] dark:text-slate-200">
                    {activeFund.about.cusipLabel}
                  </div>
                  <div className="flex items-center gap-1.5 mt-0.5 font-mono text-[#475569] dark:text-slate-400">
                    <span>{activeFund.about.cusipOrAmfi}</span>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopyIdentifier('CUSIP', activeFund.about.cusipOrAmfi)
                      }
                      aria-label={`Copy ${activeFund.about.cusipLabel} ${activeFund.about.cusipOrAmfi}`}
                      className="text-[#64748b] hover:text-[#0f172a] dark:hover:text-white cursor-pointer shrink-0"
                    >
                      {copiedKey === 'CUSIP' ? (
                        <Check className="w-3.5 h-3.5 text-[#059669]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
                <div>
                  <div className="font-semibold text-[#0f172a] dark:text-slate-200">FIGI</div>
                  <div className="flex items-center gap-1.5 mt-0.5 font-mono text-[#475569] dark:text-slate-400">
                    <span className="truncate">{activeFund.about.figi}</span>
                    <button
                      type="button"
                      onClick={() => handleCopyIdentifier('FIGI', activeFund.about.figi)}
                      aria-label={`Copy FIGI ${activeFund.about.figi}`}
                      className="text-[#64748b] hover:text-[#0f172a] dark:hover:text-white cursor-pointer shrink-0"
                    >
                      {copiedKey === 'FIGI' ? (
                        <Check className="w-3.5 h-3.5 text-[#059669]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
                <div>
                  <div className="font-semibold text-[#0f172a] dark:text-slate-200">CFI code</div>
                  <div className="flex items-center gap-1.5 mt-0.5 font-mono text-[#475569] dark:text-slate-400">
                    <span className="border-b border-dotted border-[#94a3b8]">
                      {activeFund.about.cfiCode}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyIdentifier('CFI', activeFund.about.cfiCode)}
                      aria-label={`Copy CFI code ${activeFund.about.cfiCode}`}
                      className="text-[#64748b] hover:text-[#0f172a] dark:hover:text-white cursor-pointer shrink-0"
                    >
                      {copiedKey === 'CFI' ? (
                        <Check className="w-3.5 h-3.5 text-[#059669]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </div>

              <p className="text-xs sm:text-[13px] text-[#334155] dark:text-slate-300 leading-relaxed max-w-5xl">
                {showFullDescription || activeFund.about.description.length <= 320
                  ? activeFund.about.description
                  : `${activeFund.about.description.slice(0, 320)}...`}
                {activeFund.about.description.length > 320 && (
                  <button
                    type="button"
                    onClick={() => setShowFullDescription((prev) => !prev)}
                    className="ml-1.5 text-[#2563eb] font-medium hover:underline cursor-pointer"
                  >
                    {showFullDescription ? 'Show less' : 'Read more'}
                  </button>
                )}
              </p>

              <FundDeepAnalyticsPanels
                fund={activeFund}
                onAddToCompare={handleToggleCompare}
                isInCompare={isInCompare}
              />
            </div>
          </div>
        )}
      </div>

      <CompareFundsModal
        open={compareModalOpen}
        allFunds={funds}
        selectedSymbols={compareIds}
        onChangeSymbols={(next) => setCompareIds(next)}
        onClose={() => setCompareModalOpen(false)}
        onInspectFund={(sym) => {
          setSelectedId(sym);
          setViewMode('dossier');
        }}
        onOpenFullMatrix={() => setViewMode('compare')}
      />
    </section>
  );
};
