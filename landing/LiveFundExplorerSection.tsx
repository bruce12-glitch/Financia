import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  Database,
  RefreshCw,
  Scale,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  fetchTerminalCatalogStats,
  fetchV1FundDossier,
  searchV1FundsPaginated,
  type TerminalDbStats,
  type V1SearchFundItem,
  type V1UniformFundDossier,
} from '../frontend/services/financiaApiClient';

interface LiveFundExplorerSectionProps {
  onOpenWorkspace: (sectionId: string) => void;
  onInspectSymbol?: (symbol: string) => void;
}

const NEUTRAL_SEBI_CATEGORIES: Array<{
  id: string;
  label: string;
  query: string;
  instrumentType?: string;
  description: string;
}> = [
  {
    id: 'Flexi Cap',
    label: 'Flexi Cap',
    query: 'Flexi Cap',
    description: 'Dynamic market-cap equity schemes (min 65% equity)',
  },
  {
    id: 'Large Cap',
    label: 'Large Cap',
    query: 'Large Cap',
    description: 'Top 100 companies by full market capitalisation (min 80%)',
  },
  {
    id: 'Mid Cap',
    label: 'Mid Cap',
    query: 'Mid Cap',
    description: '101st–250th ranked companies (min 65% + stress-test filed)',
  },
  {
    id: 'Small Cap',
    label: 'Small Cap',
    query: 'Small Cap',
    description: '251st rank onward (min 65% + SEBI liquidity stress-test)',
  },
  {
    id: 'Corporate Bond',
    label: 'Corporate Bond',
    query: 'Corporate Bond',
    description: 'AA+ and above rated corporate debt (min 80%)',
  },
  {
    id: 'Liquid',
    label: 'Liquid & Money Market',
    query: 'Liquid',
    description: 'Debt & money market securities up to 91-day maturity',
  },
  {
    id: 'Hybrid',
    label: 'Hybrid & Multi-Asset',
    query: 'Hybrid',
    description: 'Combined equity, fixed-income, and gold/silver mandates',
  },
  {
    id: 'ETF',
    label: 'ETFs & Index',
    query: '',
    instrumentType: 'ETF',
    description: 'Exchange-traded passive index & bullion trackers',
  },
];

/**
 * Strictly SEBI Non-Advisory, Zero-Showcase Search-First AMFI Explorer.
 * Never pre-selects, promotes, or showcases individual mutual fund schemes on load.
 * Users search across the full 11,500+ AMFI SQLite FTS5 catalog or browse neutral SEBI categories.
 */
export const LiveFundExplorerSection: React.FC<LiveFundExplorerSectionProps> = ({
  onOpenWorkspace,
  onInspectSymbol,
}) => {
  const [stats, setStats] = useState<TerminalDbStats | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activeCategoryId, setActiveCategoryId] = useState<string | null>(null);
  const [planFilter, setPlanFilter] = useState<'ALL' | 'Direct' | 'Regular'>('Direct');
  const [results, setResults] = useState<V1SearchFundItem[]>([]);
  const [totalMatches, setTotalMatches] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(false);
  const [hasQueried, setHasQueried] = useState<boolean>(false);

  // User-selected factual dossier (null until user explicitly clicks a scheme)
  const [selectedDossier, setSelectedDossier] = useState<V1UniformFundDossier | null>(null);
  const [loadingDossier, setLoadingDossier] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    fetchTerminalCatalogStats().then((s) => {
      if (active && s) setStats(s);
    });
    return () => {
      active = false;
    };
  }, []);

  const executeLookup = useCallback(
    async (opts: { q: string; instrumentType?: string; plan: 'ALL' | 'Direct' | 'Regular' }) => {
      setLoading(true);
      setHasQueried(true);
      try {
        const res = await searchV1FundsPaginated({
          q: opts.q,
          instrumentType: opts.instrumentType ?? 'ALL',
          planType: opts.plan,
          limit: 12,
          offset: 0,
        });
        setResults(res.items);
        setTotalMatches(res.total);
      } finally {
        setLoading(false);
      }
    },
    []
  );

  // Debounced live FTS5 search only when user types >= 2 characters
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed.length < 2) {
      if (!activeCategoryId) {
        setResults([]);
        setTotalMatches(0);
        setHasQueried(false);
      }
      return;
    }
    setActiveCategoryId(null);
    const timer = window.setTimeout(() => {
      void executeLookup({ q: trimmed, plan: planFilter });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchQuery, planFilter, activeCategoryId, executeLookup]);

  const handleCategoryBrowse = (cat: (typeof NEUTRAL_SEBI_CATEGORIES)[number]) => {
    setSearchQuery('');
    setActiveCategoryId(cat.id);
    setSelectedDossier(null);
    void executeLookup({
      q: cat.query,
      instrumentType: cat.instrumentType,
      plan: planFilter,
    });
  };

  const handleInspectScheme = async (schemeCode: string) => {
    setLoadingDossier(true);
    try {
      const dossier = await fetchV1FundDossier(schemeCode);
      setSelectedDossier(dossier);
    } finally {
      setLoadingDossier(false);
    }
  };

  const handleResetExplorer = () => {
    setSearchQuery('');
    setActiveCategoryId(null);
    setResults([]);
    setTotalMatches(0);
    setHasQueried(false);
    setSelectedDossier(null);
  };

  return (
    <section
      id="live-explorer"
      data-testid="live-fund-explorer-section"
      aria-label="Search-first AMFI Mutual Fund and ETF catalog explorer"
      className="relative bg-[#f8fafc] text-[#090e1a] border-t border-[#e2e8f0] py-20 px-4 sm:px-6 lg:px-8"
    >
      <div className="max-w-[1280px] mx-auto space-y-8">
        {/* Header & Coverage Telemetry */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
          <div className="max-w-2xl">
            <div className="flex items-center gap-2 text-[12px] font-mono font-semibold uppercase tracking-[0.12em] text-[#2563eb] mb-2">
              <Database className="w-3.5 h-3.5" />
              <span>Full AMFI Registry · Search-First · Zero Recommendations</span>
            </div>
            <h2 className="font-display text-[32px] sm:text-[38px] font-bold tracking-[-0.03em] leading-[1.1] text-[#090e1a]">
              Search every registered Indian scheme — never curated picks.
            </h2>
            <p className="mt-3 text-[15px] text-[#475569] leading-[1.6]">
              Query the complete SQLite FTS5 registry by scheme name, AMC, ISIN, or 6-digit AMFI code,
              or browse neutral SEBI category classifications. No funds are promoted, ranked for purchase,
              or pre-showcased.
            </p>
          </div>

          {/* Factual Database Counts (Zero Pills — Clean 1px Grid) */}
          <div className="grid grid-cols-3 border border-[#e2e8f0] bg-white rounded-[10px] divide-x divide-[#e2e8f0] shrink-0">
            <div className="px-4 py-3">
              <div className="text-[11px] font-mono uppercase tracking-wider text-[#64748b]">
                AMFI Schemes
              </div>
              <div
                data-testid="explorer-total-schemes"
                className="font-mono text-[20px] font-semibold text-[#090e1a] tabular-nums mt-0.5"
              >
                {stats ? stats.totalSchemes.toLocaleString('en-IN') : '11,501'}
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[11px] font-mono uppercase tracking-wider text-[#64748b]">
                AMCs
              </div>
              <div className="font-mono text-[20px] font-semibold text-[#090e1a] tabular-nums mt-0.5">
                {stats ? stats.amcCount : '93'}
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[11px] font-mono uppercase tracking-wider text-[#64748b]">
                ETFs
              </div>
              <div className="font-mono text-[20px] font-semibold text-[#090e1a] tabular-nums mt-0.5">
                {stats ? stats.etfCount.toLocaleString('en-IN') : '639'}
              </div>
            </div>
          </div>
        </div>

        {/* Search Input + Plan Filter Bar */}
        <div className="rounded-[12px] bg-white border border-[#cbd5e1] p-4 sm:p-5 space-y-4 shadow-xs">
          <div className="flex flex-col md:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#64748b] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search 11,500+ AMFI schemes by name, AMC, ISIN, or scheme code (e.g. 122639, Nifty 50, Gilt, Liquid)..."
                aria-label="Search AMFI Mutual Funds and ETFs"
                data-testid="landing-scheme-search-input"
                className="w-full pl-10 pr-10 py-2.5 rounded-[8px] border border-[#cbd5e1] bg-[#f8fafc] focus:bg-white focus:border-[#2563eb] focus:outline-none text-[14px] text-[#090e1a] placeholder:text-[#64748b]"
              />
              {(searchQuery || hasQueried) && (
                <button
                  type="button"
                  onClick={handleResetExplorer}
                  aria-label="Clear search"
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#64748b] hover:text-[#090e1a] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="inline-flex rounded-[8px] border border-[#e2e8f0] bg-[#f8fafc] p-1 shrink-0 self-start md:self-auto">
              {(['Direct', 'Regular', 'ALL'] as const).map((plan) => (
                <button
                  key={plan}
                  type="button"
                  onClick={() => {
                    setPlanFilter(plan);
                    if (activeCategoryId) {
                      const cat = NEUTRAL_SEBI_CATEGORIES.find((c) => c.id === activeCategoryId);
                      if (cat) {
                        void executeLookup({
                          q: cat.query,
                          instrumentType: cat.instrumentType,
                          plan,
                        });
                      }
                    } else if (searchQuery.trim().length >= 2) {
                      void executeLookup({ q: searchQuery.trim(), plan });
                    }
                  }}
                  className={`px-3 py-1.5 rounded-[6px] text-[12.5px] font-medium transition-colors cursor-pointer ${
                    planFilter === plan
                      ? 'bg-[#090e1a] text-white'
                      : 'text-[#475569] hover:text-[#090e1a]'
                  }`}
                >
                  {plan === 'ALL' ? 'All Plans' : `${plan} Plan`}
                </button>
              ))}
            </div>
          </div>

          {/* Neutral SEBI Category Directory Grid (Zero Pre-Showcased Funds) */}
          <div>
            <div className="text-[11px] font-mono uppercase tracking-wider text-[#64748b] mb-2">
              Browse Neutral SEBI Categories
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {NEUTRAL_SEBI_CATEGORIES.map((cat) => {
                const active = activeCategoryId === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    data-testid={`landing-cat-${cat.id.toLowerCase().replace(/\s+/g, '-')}`}
                    onClick={() => handleCategoryBrowse(cat)}
                    className={`text-left p-3 rounded-[8px] border transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#090e1a] text-white border-[#090e1a]'
                        : 'bg-[#f8fafc] text-[#090e1a] border-[#e2e8f0] hover:border-[#94a3b8] hover:bg-white'
                    }`}
                  >
                    <div className="text-[13px] font-semibold tracking-tight">{cat.label}</div>
                    <div
                      className={`text-[11px] mt-0.5 line-clamp-2 ${
                        active ? 'text-[#cbd5e1]' : 'text-[#64748b]'
                      }`}
                    >
                      {cat.description}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* User-Initiated Search Results Table (Only Rendered After User Search/Category Action) */}
        {hasQueried && (
          <div className="rounded-[12px] bg-white border border-[#e2e8f0] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#e2e8f0] bg-[#f8fafc] flex flex-wrap items-center justify-between gap-2">
              <div className="text-[13px] font-semibold text-[#090e1a]">
                {loading
                  ? 'Querying AMFI SQLite FTS5 index...'
                  : `${totalMatches.toLocaleString('en-IN')} matching schemes${
                      activeCategoryId ? ` in ${activeCategoryId}` : ''
                    }${searchQuery.trim() ? ` for “${searchQuery.trim()}”` : ''}`}
              </div>
              <button
                type="button"
                onClick={() => onOpenWorkspace('screener')}
                className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[#2563eb] hover:text-[#1d4ed8] cursor-pointer"
              >
                <span>Open full {stats ? stats.totalSchemes.toLocaleString('en-IN') : '11,500+'}-scheme Screener</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {loading ? (
              <div className="p-8 flex items-center justify-center gap-2 text-[13px] text-[#64748b]">
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span>Searching AMFI registry...</span>
              </div>
            ) : results.length === 0 ? (
              <div className="p-8 text-center text-[13.5px] text-[#64748b]">
                No matching AMFI schemes found. Try another AMC name, SEBI category, ISIN, or 6-digit scheme code.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-[13px]">
                  <thead>
                    <tr className="border-b border-[#e2e8f0] text-[11px] font-mono uppercase tracking-wider text-[#64748b] bg-[#f8fafc]/70">
                      <th className="py-2.5 px-4 font-semibold">Scheme & AMC</th>
                      <th className="py-2.5 px-3 font-semibold">Category</th>
                      <th className="py-2.5 px-3 font-semibold">Plan</th>
                      <th className="py-2.5 px-3 font-semibold text-right">NAV (₹)</th>
                      <th className="py-2.5 px-3 font-semibold text-right">AUM (₹ Cr)</th>
                      <th className="py-2.5 px-4 font-semibold text-right">Inspect</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#e2e8f0]">
                    {results.map((item) => (
                      <tr
                        key={item.scheme_code}
                        className="hover:bg-[#f8fafc] transition-colors"
                      >
                        <td className="py-2.5 px-4">
                          <div className="font-semibold text-[#090e1a]">{item.scheme_name}</div>
                          <div className="text-[11.5px] font-mono text-[#64748b] mt-0.5 tabular-nums">
                            {item.amc} · Code {item.scheme_code}
                            {item.isin ? ` · ${item.isin}` : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-[#334155] whitespace-nowrap">
                          {item.sub_category || item.asset_class}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[12px] text-[#475569] whitespace-nowrap">
                          {item.plan_type}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#090e1a] whitespace-nowrap">
                          {item.nav > 0 ? `₹${item.nav.toFixed(4)}` : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#475569] whitespace-nowrap">
                          {typeof item.fund_aum_cr === 'number' && item.fund_aum_cr > 0
                            ? `₹${Math.round(item.fund_aum_cr).toLocaleString('en-IN')}`
                            : '—'}
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleInspectScheme(item.scheme_code)}
                              className="px-2.5 py-1 rounded-[6px] border border-[#cbd5e1] text-[12px] font-medium text-[#090e1a] hover:bg-[#f1f5f9] cursor-pointer"
                            >
                              Factsheet
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                onInspectSymbol?.(item.scheme_code);
                                onOpenWorkspace('live-terminal');
                              }}
                              className="px-2.5 py-1 rounded-[6px] bg-[#090e1a] text-white text-[12px] font-medium hover:bg-[#1e293b] cursor-pointer"
                            >
                              Terminal
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* On-Demand Factual Dossier Card (Shown ONLY When User Clicks Factsheet) */}
        {(loadingDossier || selectedDossier) && (
          <div className="rounded-[12px] bg-white border border-[#cbd5e1] p-5 space-y-4">
            {loadingDossier ? (
              <div className="flex items-center gap-2 text-[13px] text-[#64748b]">
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span>Loading factual AMFI scheme dossier...</span>
              </div>
            ) : (
              selectedDossier && (
                <>
                  <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#e2e8f0] pb-4">
                    <div>
                      <div className="text-[11px] font-mono uppercase tracking-wider text-[#64748b]">
                        {selectedDossier.amc} · AMFI {selectedDossier.scheme_code}
                        {selectedDossier.isin ? ` · ISIN ${selectedDossier.isin}` : ''}
                      </div>
                      <h3 className="text-[18px] font-display font-bold text-[#090e1a] mt-1">
                        {selectedDossier.scheme_name}
                      </h3>
                      <div className="text-[12.5px] text-[#475569] mt-1">
                        {selectedDossier.sub_category} · {selectedDossier.plan_type} · {selectedDossier.option_type}
                        {selectedDossier.benchmark ? ` · Benchmark: ${selectedDossier.benchmark}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onInspectSymbol?.(selectedDossier.scheme_code);
                        onOpenWorkspace('live-terminal');
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-[8px] bg-[#2563eb] text-white text-[13px] font-semibold hover:bg-[#1d4ed8] cursor-pointer"
                    >
                      <span>Open Full Quantitative Terminal</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-[13px]">
                    <div>
                      <div className="text-[11px] font-mono uppercase text-[#64748b]">Latest NAV</div>
                      <div className="font-mono font-semibold text-[16px] text-[#090e1a] tabular-nums mt-0.5">
                        {selectedDossier.nav > 0 ? `₹${selectedDossier.nav.toFixed(4)}` : '—'}
                      </div>
                      <div className="text-[11px] text-[#64748b] font-mono">
                        {selectedDossier.nav_date || 'Pending AMFI sync'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] font-mono uppercase text-[#64748b]">Direct / Regular TER</div>
                      <div className="font-mono font-semibold text-[16px] text-[#090e1a] tabular-nums mt-0.5">
                        {selectedDossier.ter_direct != null ? `${selectedDossier.ter_direct.toFixed(2)}%` : '—'}
                        {' / '}
                        {selectedDossier.ter_regular != null ? `${selectedDossier.ter_regular.toFixed(2)}%` : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] font-mono uppercase text-[#64748b]">AUM</div>
                      <div className="font-mono font-semibold text-[16px] text-[#090e1a] tabular-nums mt-0.5">
                        {selectedDossier.aum_cr != null
                          ? `₹${Math.round(selectedDossier.aum_cr).toLocaleString('en-IN')} Cr`
                          : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] font-mono uppercase text-[#64748b]">SEBI Riskometer</div>
                      <div className="font-semibold text-[15px] text-[#090e1a] mt-0.5">
                        {selectedDossier.riskometer || 'Disclosed in SID'}
                      </div>
                    </div>
                  </div>
                </>
              )
            )}
          </div>
        )}

        {/* Strict SEBI Non-Advisory Compliance Footer */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-[10px] border border-[#e2e8f0] bg-white px-5 py-4">
          <div className="flex items-start gap-3 text-[12.5px] text-[#475569]">
            <ShieldCheck className="w-4 h-4 text-[#059669] shrink-0 mt-0.5" />
            <span>
              <strong className="text-[#090e1a]">SEBI Non-Advisory Research Platform:</strong> Financia
              is not a SEBI-registered investment adviser or research analyst. All data, rolling returns,
              X-Ray look-through exposures, and stress-test disclosures are strictly factual analytical
              tools — never buy, sell, or hold recommendations.
            </span>
          </div>
          <button
            type="button"
            onClick={() => onOpenWorkspace('screener')}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-[8px] border border-[#cbd5e1] bg-[#f8fafc] hover:bg-[#f1f5f9] text-[13px] font-semibold text-[#090e1a] shrink-0 cursor-pointer"
          >
            <Scale className="w-4 h-4 text-[#2563eb]" />
            <span>Launch Screener</span>
          </button>
        </div>
      </div>
    </section>
  );
};
