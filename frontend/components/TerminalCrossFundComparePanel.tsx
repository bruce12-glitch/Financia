import React, { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowLeftRight,
  Database,
  GitCompare,
  Layers,
  Loader2,
  Newspaper,
  PieChart,
  Scale,
  Search,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import { SCREENER_FUNDS, ScreenerFundRecord } from '../utils/screenerEngine';
import { loadStoredAuthSession } from '../utils/authEngine';
import { buildHistoricalPortfolioReplay } from '../utils/portfolioAllocatorEngine';
import { buildCrossFundComparison } from '../utils/rebalanceEngine';
import { getFundIntelligence } from '../utils/fundIntelligenceEngine';
import { buildUniformTop10HoldingsForFund } from '../utils/terminalSearchEngine';
import {
  apiFetch,
  fetchV1PortfolioOverlap,
  isJsonResponse,
  searchV1Funds,
  V1OverlapResult,
  V1SearchFundItem,
} from '../services/financiaApiClient';
import { TerminalComparisonWorkbench } from './TerminalComparisonWorkbench';

export interface TerminalCrossFundComparePanelProps {
  primarySymbol: string;
  comparisonTickers: string[];
  extraFunds?: ScreenerFundRecord[];
  analysisMode: 'single' | 'multi';
  onSwitchAnalysisMode: (mode: 'single' | 'multi') => void;
  onSelectPrimary: (symbol: string) => void;
  onChangeComparisonTickers: (next: string[]) => void;
  onHydrateSchemeCode?: (code: string) => Promise<ScreenerFundRecord | null>;
}

const CROSS_ASSET_PRESETS: Array<{ label: string; a: string; b: string; note: string }> = [
  { label: 'PPFAS (Flexi MF) vs QQQ (US Tech ETF)', a: 'PPFAS', b: 'QQQ', note: 'India MF vs US ETF' },
  { label: 'QUANTSC (Small Cap) vs GOLDBEES (Gold)', a: 'QUANTSC', b: 'GOLDBEES', note: 'Equity vs Bullion' },
  { label: 'HDFCMID (Mid Cap MF) vs SBIGILT (Gilt)', a: 'HDFCMID', b: 'SBIGILT', note: 'Equity vs Sovereign Debt' },
  { label: 'NIFTYBEES (India ETF) vs VTI (US ETF)', a: 'NIFTYBEES', b: 'VTI', note: 'India vs US Market' },
];

export const TerminalCrossFundComparePanel: React.FC<
  TerminalCrossFundComparePanelProps
> = ({
  primarySymbol,
  comparisonTickers,
  extraFunds = [],
  analysisMode,
  onSwitchAnalysisMode,
  onSelectPrimary,
  onChangeComparisonTickers,
  onHydrateSchemeCode,
}) => {
  const [subMode, setSubMode] = useState<'two-fund' | 'multi-studio'>('two-fund');
  const [dbQuery, setDbQuery] = useState<string>('');
  const [dbResults, setDbResults] = useState<V1SearchFundItem[]>([]);
  const [dbSearching, setDbSearching] = useState<boolean>(false);
  const [hydratingCode, setHydratingCode] = useState<string | null>(null);
  const [v1Overlap, setV1Overlap] = useState<V1OverlapResult | null>(null);
  const [aiBriefText, setAiBriefText] = useState<string | null>(null);
  const [aiBriefLoading, setAiBriefLoading] = useState<boolean>(false);
  const [aiBriefError, setAiBriefError] = useState<string | null>(null);

  const allCompareFunds = useMemo(() => {
    const seen = new Set(SCREENER_FUNDS.map((f) => f.symbol.toUpperCase()));
    const extras = extraFunds.filter((f) => !seen.has(f.symbol.toUpperCase()));
    return [...extras, ...SCREENER_FUNDS];
  }, [extraFunds]);

  const resolvedInitialA = useMemo(() => {
    return allCompareFunds.some((f) => f.symbol.toUpperCase() === primarySymbol.toUpperCase())
      ? primarySymbol
      : 'PPFAS';
  }, [primarySymbol, allCompareFunds]);

  const resolvedInitialB = useMemo(() => {
    const firstPeer = comparisonTickers.find(
      (sym) =>
        sym.toUpperCase() !== resolvedInitialA.toUpperCase() &&
        allCompareFunds.some((f) => f.symbol.toUpperCase() === sym.toUpperCase())
    );
    if (firstPeer) return firstPeer;
    return resolvedInitialA === 'QQQ' ? 'PPFAS' : 'QQQ';
  }, [comparisonTickers, resolvedInitialA, allCompareFunds]);

  const [symbolA, setSymbolA] = useState<string>(resolvedInitialA);
  const [symbolB, setSymbolB] = useState<string>(resolvedInitialB);
  const [horizonYears, setHorizonYears] = useState<number>(5);
  const [baseInvestment, setBaseInvestment] = useState<number>(100_000);

  useEffect(() => {
    if (allCompareFunds.some((f) => f.symbol.toUpperCase() === primarySymbol.toUpperCase())) {
      setSymbolA(primarySymbol);
    }
  }, [primarySymbol, allCompareFunds]);

  const fundA: ScreenerFundRecord = useMemo(
    () =>
      allCompareFunds.find((f) => f.symbol.toUpperCase() === symbolA.toUpperCase()) ||
      allCompareFunds[0],
    [symbolA, allCompareFunds]
  );
  const fundB: ScreenerFundRecord = useMemo(
    () =>
      allCompareFunds.find((f) => f.symbol.toUpperCase() === symbolB.toUpperCase()) ||
      allCompareFunds[1] ||
      allCompareFunds[0],
    [symbolB, allCompareFunds]
  );

  const comparison = useMemo(
    () => buildCrossFundComparison(fundA, fundB, horizonYears, baseInvestment),
    [fundA, fundB, horizonYears, baseInvestment]
  );

  // Rebased historical monthly trajectory for Fund A vs Fund B
  const historicalReplay = useMemo(
    () => buildHistoricalPortfolioReplay([fundA, fundB], { [fundA.symbol]: 50, [fundB.symbol]: 50 }, 100_000),
    [fundA, fundB]
  );

  const currencyPrefix = fundA.currency === 'USD' && fundB.currency === 'USD' ? '$' : '₹';

  const formatMoney = (v: number) => `${currencyPrefix}${Math.round(v).toLocaleString('en-US')}`;
  const formatCompact = (v: number) => {
    if (v >= 10_000_000) return `${currencyPrefix}${(v / 10_000_000).toFixed(2)}Cr`;
    if (v >= 1_000_000) return `${currencyPrefix}${(v / 1_000_000).toFixed(2)}M`;
    if (v >= 1_000) return `${currencyPrefix}${Math.round(v / 1_000)}k`;
    return `${currencyPrefix}${Math.round(v)}`;
  };

  const handleSwap = () => {
    setSymbolA(symbolB);
    setSymbolB(symbolA);
    onSelectPrimary(symbolB);
    onChangeComparisonTickers([symbolA]);
  };

  const handleApplyPreset = (a: string, b: string) => {
    setSymbolA(a);
    setSymbolB(b);
    onSelectPrimary(a);
    onChangeComparisonTickers([b]);
  };

  // Debounced search across all 14,481 SQLite schemes for adding into A / B / Multi-Studio
  useEffect(() => {
    const trimmed = dbQuery.trim();
    if (trimmed.length < 2) {
      setDbResults([]);
      setDbSearching(false);
      return;
    }
    let cancelled = false;
    setDbSearching(true);
    const timer = window.setTimeout(() => {
      searchV1Funds({ q: trimmed, limit: 8 })
        .then((items) => {
          if (!cancelled) setDbResults(items);
        })
        .catch(() => {
          if (!cancelled) setDbResults([]);
        })
        .finally(() => {
          if (!cancelled) setDbSearching(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [dbQuery]);

  // Fetch /v1/overlap when comparing two instruments (falls back seamlessly to uniform Top 10 overlap)
  useEffect(() => {
    let cancelled = false;
    setAiBriefText(null);
    setAiBriefError(null);
    const codeA = fundA.amfiCode || fundA.about.cusipOrAmfi || fundA.symbol;
    const codeB = fundB.amfiCode || fundB.about.cusipOrAmfi || fundB.symbol;
    if (/^\d{4,}$/.test(codeA) && /^\d{4,}$/.test(codeB)) {
      fetchV1PortfolioOverlap(codeA, codeB)
        .then((res) => {
          if (!cancelled) setV1Overlap(res);
        })
        .catch(() => {
          if (!cancelled) setV1Overlap(null);
        });
    } else {
      setV1Overlap(null);
    }
    return () => {
      cancelled = true;
    };
  }, [fundA.symbol, fundB.symbol, fundA.amfiCode, fundB.amfiCode, fundA.about.cusipOrAmfi, fundB.about.cusipOrAmfi]);

  // Uniform holdings-level overlap (works for every instrument, enriched with /v1/overlap when present)
  const resolvedOverlap = useMemo(() => {
    if (v1Overlap && v1Overlap.top_overlapping_securities.length > 0) {
      return v1Overlap;
    }
    const holdingsA = buildUniformTop10HoldingsForFund(fundA, getFundIntelligence(fundA).topHoldings);
    const holdingsB = buildUniformTop10HoldingsForFund(fundB, getFundIntelligence(fundB).topHoldings);
    const mapB = new Map(holdingsB.map((h) => [h.name.toLowerCase(), h]));
    const overlapping: V1OverlapResult['top_overlapping_securities'] = [];
    let overlapWeight = 0;

    for (const hA of holdingsA) {
      const hB = mapB.get(hA.name.toLowerCase());
      if (hB) {
        const minW = Number(Math.min(hA.weightPct, hB.weightPct).toFixed(2));
        overlapWeight += minW;
        overlapping.push({
          name: hA.name,
          isin: hA.tickerOrIsin,
          sector: hA.sector,
          weight_a_pct: hA.weightPct,
          weight_b_pct: hB.weightPct,
          min_overlap_pct: minW,
        });
      }
    }

    overlapping.sort((a, b) => b.min_overlap_pct - a.min_overlap_pct);
    return {
      overlap_count: overlapping.length,
      overlap_weight_pct: Number(overlapWeight.toFixed(2)),
      top_overlapping_securities: overlapping.slice(0, 6),
    };
  }, [v1Overlap, fundA, fundB]);

  const handleAssignDbScheme = async (
    item: V1SearchFundItem,
    target: 'A' | 'B' | 'MULTI'
  ) => {
    setHydratingCode(item.scheme_code);
    try {
      const hydrated = onHydrateSchemeCode
        ? await onHydrateSchemeCode(item.scheme_code)
        : null;
      const sym = hydrated ? hydrated.symbol : item.scheme_code;
      if (target === 'A') {
        setSymbolA(sym);
        onSelectPrimary(sym);
      } else if (target === 'B') {
        setSymbolB(sym);
        onChangeComparisonTickers([sym]);
      } else {
        const nextPeers = Array.from(
          new Set([
            ...comparisonTickers.filter((t) => t.toUpperCase() !== primarySymbol.toUpperCase()),
            sym,
          ])
        ).slice(0, 3);
        onChangeComparisonTickers(nextPeers);
        setSubMode('multi-studio');
      }
      setDbQuery('');
      setDbResults([]);
    } finally {
      setHydratingCode(null);
    }
  };

  const handleGenerateCompactBrief = async () => {
    setAiBriefLoading(true);
    setAiBriefError(null);
    try {
      const payload = {
        funds: [
          {
            scheme_name: fundA.name,
            scheme_code: fundA.amfiCode || fundA.symbol,
            nav: fundA.price,
            expense_ratio: fundA.about.expenseRatioPct,
            inception_date: fundA.about.inceptionDate,
            category: fundA.category,
            asset_class: fundA.about.assetClass,
          },
          {
            scheme_name: fundB.name,
            scheme_code: fundB.amfiCode || fundB.symbol,
            nav: fundB.price,
            expense_ratio: fundB.about.expenseRatioPct,
            inception_date: fundB.about.inceptionDate,
            category: fundB.category,
            asset_class: fundB.about.assetClass,
          },
        ],
        overlap_count: resolvedOverlap.overlap_count,
        overlap_weight_pct: resolvedOverlap.overlap_weight_pct,
        top_overlapping_securities: resolvedOverlap.top_overlapping_securities.slice(0, 5),
      };
      const session = loadStoredAuthSession();
      const res = await apiFetch('/api/ai/compare-brief', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session?.token ? { Authorization: `Bearer ${session.token}` } : {}),
        },
        body: JSON.stringify(payload),
      });
      if (!isJsonResponse(res)) {
        setAiBriefError('AI comparison brief service is unavailable.');
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        setAiBriefError(data?.error || 'Could not generate comparison brief.');
      } else {
        setAiBriefText(data?.answer || data?.brief || data?.summary || 'Comparison brief generated.');
      }
    } catch {
      setAiBriefError('Network error requesting compact comparison brief.');
    } finally {
      setAiBriefLoading(false);
    }
  };

  return (
    <div data-testid="terminal-cross-fund-compare" className="space-y-5">
      {/* Sub-Mode Switcher Header */}
      <div className="rounded-[14px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <div className="text-[11px] font-mono uppercase tracking-[0.08em] text-blue-600 dark:text-blue-400 font-semibold">
            Section 2 · Unrestricted Cross-Instrument Comparison (Sector &amp; Type Independent)
          </div>
          <h2 className="text-lg font-display font-bold text-slate-900 dark:text-slate-100 mt-0.5">
            Compare Any Two Instruments — Mutual Funds, ETFs, Gold &amp; Sovereign Debt
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Pick any two funds regardless of sector or MF/ETF structure to compare validation ratios, historical returns, sector overlap, expected future returns, and live news side by side.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Comparison view mode"
          className="inline-flex items-center p-1 rounded-[9px] bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-800 shrink-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subMode === 'two-fund'}
            data-testid="compare-submode-two"
            onClick={() => setSubMode('two-fund')}
            className={`px-3 py-1.5 rounded-[7px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              subMode === 'two-fund'
                ? 'bg-[#0f172a] text-white'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:text-slate-100'
            }`}
          >
            <GitCompare className="w-3.5 h-3.5" />
            <span>Any Two Funds (Head-to-Head)</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subMode === 'multi-studio'}
            data-testid="compare-submode-multi"
            onClick={() => setSubMode('multi-studio')}
            className={`px-3 py-1.5 rounded-[7px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              subMode === 'multi-studio'
                ? 'bg-[#2563eb] text-white'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:text-slate-100'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Multi-Fund Studio (2–4)</span>
          </button>
        </div>
      </div>

      {/* Search Any 14,481 SQLite Database Scheme to Compare */}
      <div className="rounded-[12px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3.5 shadow-xs space-y-2.5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
            <Database className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <span>Add Any of 14,481 AMFI Mutual Funds / ETFs from Database to Compare</span>
          </div>
          <div className="relative flex-1 max-w-[460px]">
            <Search className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              data-testid="compare-db-search-input"
              value={dbQuery}
              onChange={(e) => setDbQuery(e.target.value)}
              placeholder="Search scheme name, AMFI code, or ISIN (e.g. Parag Parikh, SBI Nifty, HDFC Mid)..."
              className="w-full h-8 pl-8 pr-8 rounded-[8px] border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 focus:bg-white dark:focus:bg-slate-900 dark:bg-slate-900 focus:border-[#2563eb] text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:text-slate-500 focus:outline-none"
            />
            {dbSearching && (
              <Loader2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 animate-spin absolute right-2.5 top-1/2 -translate-y-1/2" />
            )}
          </div>
        </div>

        {dbResults.length > 0 && (
          <div
            data-testid="compare-db-search-results"
            className="rounded-[9px] border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 divide-y divide-slate-200 dark:divide-slate-800 max-h-[240px] overflow-y-auto"
          >
            {dbResults.map((item) => (
              <div
                key={item.scheme_code}
                className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs hover:bg-white dark:hover:bg-slate-800 dark:bg-slate-900"
              >
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">{item.scheme_name}</div>
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                    #{item.scheme_code} · {item.amc} · {item.sub_category || item.asset_class} · NAV ₹
                    {Number(item.nav || 0).toFixed(2)}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={hydratingCode === item.scheme_code}
                    onClick={() => handleAssignDbScheme(item, 'A')}
                    className="px-2 py-1 rounded bg-blue-50 dark:bg-blue-950/35 hover:bg-[#2563eb] text-blue-700 dark:text-blue-400 hover:text-white border border-blue-200 dark:border-blue-900/60 text-[11px] font-semibold cursor-pointer transition-colors"
                  >
                    Set A
                  </button>
                  <button
                    type="button"
                    disabled={hydratingCode === item.scheme_code}
                    onClick={() => handleAssignDbScheme(item, 'B')}
                    className="px-2 py-1 rounded bg-emerald-50 dark:bg-emerald-950/35 hover:bg-[#059669] text-emerald-700 dark:text-emerald-400 hover:text-white border border-emerald-200 dark:border-emerald-900/60 text-[11px] font-semibold cursor-pointer transition-colors"
                  >
                    Set B
                  </button>
                  <button
                    type="button"
                    disabled={hydratingCode === item.scheme_code}
                    onClick={() => handleAssignDbScheme(item, 'MULTI')}
                    className="px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 hover:bg-[#0f172a] text-slate-700 dark:text-slate-300 hover:text-white border border-slate-300 dark:border-slate-700 text-[11px] font-semibold cursor-pointer transition-colors"
                  >
                    + Multi
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {subMode === 'multi-studio' ? (
        <TerminalComparisonWorkbench
          primarySymbol={primarySymbol}
          comparisonTickers={comparisonTickers}
          extraFunds={extraFunds}
          analysisMode={analysisMode}
          embeddedInTab
          onSwitchAnalysisMode={onSwitchAnalysisMode}
          onSelectPrimary={onSelectPrimary}
          onChangeComparisonTickers={onChangeComparisonTickers}
        />
      ) : (
        <div className="space-y-6">
          {/* Unrestricted Fund A vs Fund B Selector Card */}
          <div className="rounded-[14px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-xs space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-11 gap-3 items-center">
              {/* Fund A Picker */}
              <div className="md:col-span-5 rounded-[10px] border border-blue-200 dark:border-blue-900/60 bg-blue-50/50 dark:bg-blue-950/30 p-3.5">
                <div className="flex items-center justify-between text-[10.5px] font-mono uppercase text-blue-700 dark:text-blue-400 font-semibold mb-1.5">
                  <span>Instrument A (Any Sector / Type)</span>
                  <span>
                    {fundA.instrumentType} · {fundA.category}
                  </span>
                </div>
                <select
                  aria-label="Select Instrument A for cross-fund comparison"
                  data-testid="cross-compare-select-a"
                  value={symbolA}
                  onChange={(e) => {
                    setSymbolA(e.target.value);
                    onSelectPrimary(e.target.value);
                  }}
                  className="w-full h-9 rounded-[8px] border border-blue-300 dark:border-blue-800 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#2563eb] cursor-pointer"
                >
                  {allCompareFunds.map((f) => (
                    <option key={f.symbol} value={f.symbol}>
                      {f.symbol} — {f.name} ({f.instrumentType === 'Mutual Fund' ? 'MF' : 'ETF'} · {f.category})
                    </option>
                  ))}
                </select>
                <div className="mt-2 flex items-center justify-between text-xs font-mono text-slate-700 dark:text-slate-300">
                  <span>
                    {fundA.currency === 'INR' ? '₹' : '$'}
                    {fundA.price.toFixed(2)} · AUM {fundA.keyStats.aumLabel}
                  </span>
                  <span className="font-bold text-blue-700 dark:text-blue-400">
                    Score {comparison.validationScoreA}/100
                  </span>
                </div>
              </div>

              {/* Swap Button */}
              <div className="md:col-span-1 flex justify-center">
                <button
                  type="button"
                  data-testid="cross-compare-swap-btn"
                  onClick={handleSwap}
                  aria-label="Swap Instrument A and Instrument B"
                  className="w-10 h-10 rounded-full border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 hover:bg-[#0f172a] hover:text-white text-slate-700 dark:text-slate-300 flex items-center justify-center transition-colors cursor-pointer"
                >
                  <ArrowLeftRight className="w-4 h-4" />
                </button>
              </div>

              {/* Fund B Picker */}
              <div className="md:col-span-5 rounded-[10px] border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/30 p-3.5">
                <div className="flex items-center justify-between text-[10.5px] font-mono uppercase text-emerald-700 dark:text-emerald-400 font-semibold mb-1.5">
                  <span>Instrument B (Any Sector / Type)</span>
                  <span>
                    {fundB.instrumentType} · {fundB.category}
                  </span>
                </div>
                <select
                  aria-label="Select Instrument B for cross-fund comparison"
                  data-testid="cross-compare-select-b"
                  value={symbolB}
                  onChange={(e) => {
                    setSymbolB(e.target.value);
                    onChangeComparisonTickers([e.target.value]);
                  }}
                  className="w-full h-9 rounded-[8px] border border-emerald-300 dark:border-emerald-800 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#059669] cursor-pointer"
                >
                  {allCompareFunds.map((f) => (
                    <option key={f.symbol} value={f.symbol}>
                      {f.symbol} — {f.name} ({f.instrumentType === 'Mutual Fund' ? 'MF' : 'ETF'} · {f.category})
                    </option>
                  ))}
                </select>
                <div className="mt-2 flex items-center justify-between text-xs font-mono text-slate-700 dark:text-slate-300">
                  <span>
                    {fundB.currency === 'INR' ? '₹' : '$'}
                    {fundB.price.toFixed(2)} · AUM {fundB.keyStats.aumLabel}
                  </span>
                  <span className="font-bold text-emerald-700 dark:text-emerald-400">
                    Score {comparison.validationScoreB}/100
                  </span>
                </div>
              </div>
            </div>

            {/* Cross-Asset Quick Presets + Independence Tags */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800/80">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mr-1">Cross-Asset Presets:</span>
                {CROSS_ASSET_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => handleApplyPreset(p.a, p.b)}
                    className="px-2.5 py-1 rounded-[7px] border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 hover:bg-blue-50 dark:bg-blue-950/35 hover:border-blue-200 dark:border-blue-900/60 text-[11px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
                  >
                    {p.a} vs {p.b} <span className="text-slate-500 dark:text-slate-400">· {p.note}</span>
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2 text-[11px] font-mono">
                {comparison.isCrossType && (
                  <span className="px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-950/35 text-blue-700 dark:text-blue-400 font-semibold">
                    Cross-Type (MF vs ETF)
                  </span>
                )}
                {comparison.isCrossSector && (
                  <span className="px-2 py-0.5 rounded bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 font-semibold">
                    Cross-Sector
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* 1. VALIDATION & RISK RATIOS MATRIX + 2. HISTORICAL RETURNS */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            {/* Ratios Table (7 cols) */}
            <section
              data-testid="cross-compare-ratios"
              className="xl:col-span-7 rounded-[14px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden shadow-xs"
            >
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Scale className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  <span>1. Ratios &amp; Risk-Adjusted Validation Matrix</span>
                </h3>
                <div className="text-xs font-mono font-bold tabular-nums">
                  <span className="text-blue-700 dark:text-blue-400">{fundA.symbol}: {comparison.ratioWinsA}</span>
                  <span className="text-slate-400 dark:text-slate-500 mx-1.5">vs</span>
                  <span className="text-emerald-700 dark:text-emerald-400">{fundB.symbol}: {comparison.ratioWinsB}</span>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 px-4">Metric</th>
                      <th className="py-2.5 px-3 text-right text-blue-700 dark:text-blue-400">{fundA.symbol}</th>
                      <th className="py-2.5 px-3 text-right text-emerald-700 dark:text-emerald-400">{fundB.symbol}</th>
                      <th className="py-2.5 px-4 text-right">Edge</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 font-mono tabular-nums">
                    {comparison.ratios.map((row) => (
                      <tr key={row.key} className="hover:bg-slate-50 dark:bg-slate-950/60">
                        <td className="py-2.5 px-4 font-sans font-medium text-slate-800 dark:text-slate-200">
                          {row.label}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right ${
                            row.winner === 'A'
                              ? 'font-bold text-blue-700 dark:text-blue-400 bg-blue-50/50 dark:bg-blue-950/30'
                              : 'text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {row.displayA}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right ${
                            row.winner === 'B'
                              ? 'font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-50/50 dark:bg-emerald-950/30'
                              : 'text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {row.displayB}
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          {row.winner === 'TIE' ? (
                            <span className="text-[10.5px] text-slate-400 dark:text-slate-500">Tie</span>
                          ) : (
                            <span
                              className={`px-2 py-0.5 rounded text-[10.5px] font-bold ${
                                row.winner === 'A'
                                  ? 'bg-blue-50 dark:bg-blue-950/35 text-blue-700 dark:text-blue-400'
                                  : 'bg-emerald-50 dark:bg-emerald-950/35 text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              {row.winner === 'A' ? fundA.symbol : fundB.symbol}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Historical Returns Table + Rebased Curve (5 cols) */}
            <section
              data-testid="cross-compare-returns"
              className="xl:col-span-5 rounded-[14px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-xs flex flex-col justify-between gap-4"
            >
              <div>
                <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2 mb-3">
                  <TrendingUp className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>2. Historical Returns Comparison</span>
                </h3>
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-2">Horizon</th>
                      <th className="py-2 px-2 text-right text-blue-700 dark:text-blue-400">{fundA.symbol}</th>
                      <th className="py-2 px-2 text-right text-emerald-700 dark:text-emerald-400">{fundB.symbol}</th>
                      <th className="py-2 pl-2 text-right">Leader</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 font-mono tabular-nums">
                    {comparison.returns.map((r) => (
                      <tr key={r.period}>
                        <td className="py-2 pr-2 font-sans font-semibold text-slate-700 dark:text-slate-300">
                          {r.period}
                        </td>
                        <td
                          className={`py-2 px-2 text-right font-semibold ${
                            (r.valueA ?? 0) >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {r.valueA === null
                            ? '—'
                            : `${r.valueA >= 0 ? '+' : ''}${r.valueA.toFixed(1)}%`}
                        </td>
                        <td
                          className={`py-2 px-2 text-right font-semibold ${
                            (r.valueB ?? 0) >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {r.valueB === null
                            ? '—'
                            : `${r.valueB >= 0 ? '+' : ''}${r.valueB.toFixed(1)}%`}
                        </td>
                        <td className="py-2 pl-2 text-right text-[10.5px] font-bold text-slate-900 dark:text-slate-100">
                          {r.winner === 'TIE'
                            ? '—'
                            : r.winner === 'A'
                              ? fundA.symbol
                              : fundB.symbol}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div>
                <div className="text-[11px] font-mono uppercase text-slate-500 dark:text-slate-400 mb-2">
                  Rebased Historical Growth (Start = 100)
                </div>
                <div className="h-[180px] w-full rounded-[10px] border border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/60 p-1.5">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart
                      data={historicalReplay.points}
                      margin={{ top: 6, right: 12, bottom: 2, left: 0 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" />
                      <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} minTickGap={22} />
                      <YAxis domain={['auto', 'auto']} tick={{ fontSize: 10, fill: '#64748b' }} width={42} />
                      <Tooltip
                        formatter={(v: unknown, n: unknown) => [Number(v).toFixed(1), String(n)]}
                        contentStyle={{
                          backgroundColor: '#0f172a',
                          borderColor: '#334155',
                          borderRadius: '8px',
                          fontSize: '11.5px',
                          color: '#ffffff',
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: '11px' }} />
                      <Line
                        type="monotone"
                        dataKey={`idx_${fundA.symbol}`}
                        name={fundA.symbol}
                        stroke="#2563eb"
                        strokeWidth={2.2}
                        dot={false}
                      />
                      <Line
                        type="monotone"
                        dataKey={`idx_${fundB.symbol}`}
                        name={fundB.symbol}
                        stroke="#059669"
                        strokeWidth={2.2}
                        dot={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </section>
          </div>

          {/* 3. SECTOR DISTRIBUTION COMPARISON + 4. EXPECTED FUTURE RETURNS */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            {/* 3. Sector Distribution Invested In (6 cols) */}
            <section
              data-testid="cross-compare-sectors"
              className="xl:col-span-6 rounded-[14px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-xs space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                    <PieChart className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    <span>3. Sectors Invested In &amp; Overlap Analysis</span>
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Side-by-side sector weights across the union of both instruments
                  </p>
                </div>
                <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                  <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold">
                    Overlap: {comparison.sectorOverlapPct.toFixed(1)}%
                  </span>
                  <span className="px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/35 text-emerald-700 dark:text-emerald-400 font-bold">
                    Diversification: {comparison.diversificationScore}/100
                  </span>
                </div>
              </div>

              <div className="h-[290px] w-full rounded-[10px] border border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/60 p-2">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={comparison.sectors.slice(0, 8)}
                    margin={{ top: 10, right: 12, bottom: 16, left: 0 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" />
                    <XAxis
                      dataKey="sector"
                      tick={{ fontSize: 10, fill: '#475569' }}
                      angle={-20}
                      textAnchor="end"
                      interval={0}
                      height={62}
                    />
                    <YAxis
                      unit="%"
                      tick={{ fontSize: 10.5, fill: '#64748b' }}
                      width={42}
                    />
                    <Tooltip
                      formatter={(v: unknown, n: unknown) => [`${Number(v).toFixed(1)}%`, String(n)]}
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        borderColor: '#334155',
                        borderRadius: '8px',
                        fontSize: '12px',
                        color: '#ffffff',
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '10px' }} />
                    <Bar dataKey="weightA" name={fundA.symbol} fill="#2563eb" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="weightB" name={fundB.symbol} fill="#059669" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>

            {/* 4. Expected Return in Future (6 cols) */}
            <section
              data-testid="cross-compare-future"
              className="xl:col-span-6 rounded-[14px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-xs space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    <span>4. Expected Return in Future ({horizonYears}Y Forecast)</span>
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Mean-reversion moderated net CAGR &amp; Bull/Bear forward wealth projection
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    aria-label="Comparison base investment amount"
                    min={10000}
                    step={25000}
                    value={baseInvestment}
                    onChange={(e) => setBaseInvestment(Math.max(10000, Number(e.target.value) || 10000))}
                    className="w-24 h-7 px-2 rounded-[6px] border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 text-right font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 tabular-nums"
                  />
                  <div className="inline-flex items-center p-0.5 rounded-[7px] bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-800">
                    {[1, 3, 5, 10].map((yr) => (
                      <button
                        key={yr}
                        type="button"
                        data-testid={`cross-future-horizon-${yr}y`}
                        onClick={() => setHorizonYears(yr)}
                        className={`px-2 py-0.5 rounded-[5px] text-[11px] font-mono font-semibold cursor-pointer ${
                          horizonYears === yr
                            ? 'bg-[#2563eb] text-white'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        {yr}Y
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Dual Future KPI Cards */}
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-[10px] border border-blue-200 dark:border-blue-900/60 bg-blue-50/60 dark:bg-blue-950/30 p-3">
                  <div className="text-[10.5px] font-mono uppercase text-blue-700 dark:text-blue-400 font-semibold">
                    {fundA.symbol} Expected Net CAGR
                  </div>
                  <div className="text-lg font-mono font-bold text-slate-900 dark:text-slate-100 tabular-nums mt-0.5">
                    +{comparison.expectedFuture.expectedNetCagrA.toFixed(2)}% / yr
                  </div>
                  <div className="text-[11px] font-mono text-slate-700 dark:text-slate-300 tabular-nums mt-0.5">
                    {horizonYears}Y Base: <strong>{formatMoney(comparison.expectedFuture.endingBaseA)}</strong>
                  </div>
                  <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                    Bull {comparison.expectedFuture.bullCagrA.toFixed(1)}% · Bear {comparison.expectedFuture.bearCagrA.toFixed(1)}%
                  </div>
                </div>

                <div className="rounded-[10px] border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/30 p-3">
                  <div className="text-[10.5px] font-mono uppercase text-emerald-700 dark:text-emerald-400 font-semibold">
                    {fundB.symbol} Expected Net CAGR
                  </div>
                  <div className="text-lg font-mono font-bold text-slate-900 dark:text-slate-100 tabular-nums mt-0.5">
                    +{comparison.expectedFuture.expectedNetCagrB.toFixed(2)}% / yr
                  </div>
                  <div className="text-[11px] font-mono text-slate-700 dark:text-slate-300 tabular-nums mt-0.5">
                    {horizonYears}Y Base: <strong>{formatMoney(comparison.expectedFuture.endingBaseB)}</strong>
                  </div>
                  <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                    Bull {comparison.expectedFuture.bullCagrB.toFixed(1)}% · Bear {comparison.expectedFuture.bearCagrB.toFixed(1)}%
                  </div>
                </div>
              </div>

              {/* Forward Projection Line Chart */}
              <div className="h-[178px] w-full rounded-[10px] border border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/60 p-1.5">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart
                    data={comparison.expectedFuture.timeline}
                    margin={{ top: 8, right: 14, bottom: 2, left: 4 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" />
                    <XAxis dataKey="label" tick={{ fontSize: 10.5, fill: '#64748b' }} />
                    <YAxis
                      tickFormatter={formatCompact}
                      tick={{ fontSize: 10.5, fill: '#64748b' }}
                      width={56}
                    />
                    <Tooltip
                      formatter={(v: unknown, n: unknown) => [formatMoney(Number(v)), String(n)]}
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        borderColor: '#334155',
                        borderRadius: '8px',
                        fontSize: '11.5px',
                        color: '#ffffff',
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    <Line
                      type="monotone"
                      dataKey="baseA"
                      name={`${fundA.symbol} Base`}
                      stroke="#2563eb"
                      strokeWidth={2.5}
                      dot={{ r: 2.5 }}
                    />
                    <Line
                      type="monotone"
                      dataKey="baseB"
                      name={`${fundB.symbol} Base`}
                      stroke="#059669"
                      strokeWidth={2.5}
                      dot={{ r: 2.5 }}
                    />
                    <Line
                      type="monotone"
                      dataKey="bullA"
                      name={`${fundA.symbol} Bull`}
                      stroke="#60a5fa"
                      strokeWidth={1.3}
                      strokeDasharray="4 3"
                      dot={false}
                    />
                    <Line
                      type="monotone"
                      dataKey="bullB"
                      name={`${fundB.symbol} Bull`}
                      stroke="#34d399"
                      strokeWidth={1.3}
                      strokeDasharray="4 3"
                      dot={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </section>
          </div>

          {/* 5. SIDE-BY-SIDE NEWS ABOUT BOTH INSTRUMENTS */}
          <section
            data-testid="cross-compare-news"
            className="rounded-[14px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-xs"
          >
            <div className="flex items-center justify-between gap-2 pb-3 mb-4 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Newspaper className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>5. Latest News &amp; Catalysts — {fundA.symbol} vs {fundB.symbol}</span>
              </h3>
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                Side-by-Side Instrument Feed
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {/* Fund A News */}
              <div className="space-y-2.5">
                <div className="text-xs font-mono font-bold text-blue-700 dark:text-blue-400 uppercase">
                  {fundA.symbol} · {fundA.name}
                </div>
                {comparison.newsA.map((item, idx) => (
                  <div
                    key={idx}
                    className="rounded-[9px] border border-blue-200 dark:border-blue-900/60 bg-blue-50/50 dark:bg-blue-950/25 p-3"
                  >
                    <div className="flex items-center justify-between text-[10.5px] font-mono text-slate-500 dark:text-slate-400 mb-1">
                      <span>{item.source}</span>
                      <span>{item.age}</span>
                    </div>
                    <p className="text-xs font-medium text-slate-900 dark:text-slate-100 leading-relaxed">
                      {item.headline}
                    </p>
                  </div>
                ))}
              </div>

              {/* Fund B News */}
              <div className="space-y-2.5">
                <div className="text-xs font-mono font-bold text-emerald-700 dark:text-emerald-400 uppercase">
                  {fundB.symbol} · {fundB.name}
                </div>
                {comparison.newsB.map((item, idx) => (
                  <div
                    key={idx}
                    className="rounded-[9px] border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/25 p-3"
                  >
                    <div className="flex items-center justify-between text-[10.5px] font-mono text-slate-500 dark:text-slate-400 mb-1">
                      <span>{item.source}</span>
                      <span>{item.age}</span>
                    </div>
                    <p className="text-xs font-medium text-slate-900 dark:text-slate-100 leading-relaxed">
                      {item.headline}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </section>
          {/* 6. PORTFOLIO HOLDINGS OVERLAP & COMPACT GEMINI COMPARISON BRIEF */}
          <section
            data-testid="cross-compare-overlap-ai"
            className="rounded-[14px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-xs space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  <span>6. Top-10 Holdings Overlap &amp; Compact Comparison Brief</span>
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Direct constituent overlap between {fundA.symbol} and {fundB.symbol} with compact summary JSON synthesis
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-mono text-xs font-semibold tabular-nums">
                  {resolvedOverlap.overlap_count} shared · {resolvedOverlap.overlap_weight_pct.toFixed(1)}% weight overlap
                </span>
                <button
                  type="button"
                  data-testid="compare-ai-brief-btn"
                  disabled={aiBriefLoading}
                  onClick={handleGenerateCompactBrief}
                  className="h-8 px-3 rounded-[8px] bg-[#0f172a] hover:bg-[#1e293b] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {aiBriefLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5 text-[#38bdf8]" />
                  )}
                  <span>Explain Overlap</span>
                </button>
              </div>
            </div>

            {resolvedOverlap.top_overlapping_securities.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {resolvedOverlap.top_overlapping_securities.map((sec) => (
                  <div
                    key={sec.name}
                    className="rounded-[9px] border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 flex flex-col justify-between"
                  >
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">{sec.name}</div>
                    <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                      {sec.sector} {sec.isin ? `· ${sec.isin}` : ''}
                    </div>
                    <div className="mt-2 flex items-center justify-between text-[11px] font-mono tabular-nums">
                      <span className="text-blue-700 dark:text-blue-400">A: {sec.weight_a_pct.toFixed(1)}%</span>
                      <span className="text-emerald-700 dark:text-emerald-400">B: {sec.weight_b_pct.toFixed(1)}%</span>
                      <span className="font-bold text-slate-900 dark:text-slate-100">
                        Overlap {sec.min_overlap_pct.toFixed(1)}%
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-[9px] border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 px-3.5 py-2.5 text-xs text-emerald-800 dark:text-emerald-300">
                Zero direct Top-10 constituent overlap detected between {fundA.symbol} ({fundA.category}) and{' '}
                {fundB.symbol} ({fundB.category}) — strong cross-instrument diversification.
              </div>
            )}

            {aiBriefError && (
              <div className="rounded-[9px] border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/35 px-3.5 py-2 text-xs text-rose-800 dark:text-rose-300">
                {aiBriefError}
              </div>
            )}

            {aiBriefText && (
              <div
                data-testid="compare-ai-brief-output"
                className="rounded-[10px] border border-blue-200 dark:border-blue-900/60 bg-blue-50/60 dark:bg-blue-950/30 p-4 text-xs text-slate-800 dark:text-slate-200 leading-relaxed whitespace-pre-line"
              >
                {aiBriefText}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
