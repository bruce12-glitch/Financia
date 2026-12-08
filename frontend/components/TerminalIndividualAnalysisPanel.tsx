import React, { useMemo, useState } from 'react';
import {
  Activity,
  Building2,
  Calculator,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Globe2,
  Newspaper,
  PieChart,
  Scale,
  ShieldAlert,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { StockQuote } from '../types/financia';
import { toSafeHttpUrl } from '../utils/stockEngine';
import {
  computeRangeMarkerPct,
  SCREENER_FUNDS,
  ScreenerFundRecord,
} from '../utils/screenerEngine';
import {
  evaluateRiskAdjustedRatios,
  getFundIntelligence,
} from '../utils/fundIntelligenceEngine';
import { computeInstrumentRiskProfile } from '../utils/riskAnalyticsEngine';
import { synthesizeScreenerFundFromQuote } from '../utils/rebalanceEngine';
import {
  buildUniformTop10HoldingsForFund,
  computeInstrumentWealthSimulation,
  NavDbSchemeSummary,
} from '../utils/terminalSearchEngine';
import type {
  V1FundAnalyticsResponse,
  V1UniformFundDossier,
} from '../services/financiaApiClient';
import {
  ExposureDonutChart,
  SeasonalsOverlayChart,
  TechnicalsGauge,
} from './FundDossierCharts';
import { FundDeepAnalyticsPanels } from './FundDeepAnalyticsPanels';
import { buildExtendedDailySeries, isNavOnlyInstrument } from '../utils/chartDataAdapter';
import { TechnicalSummaryGauge } from './TechnicalSummaryGauge';
import { RollingReturnsPanel } from './RollingReturnsPanel';
import { SebiStressTestCard } from './SebiStressTestCard';
import { TerminalPeerAndPerformancePanel } from './TerminalPeerAndPerformancePanel';

export type IndividualSubTabId = 'overview' | 'peers' | 'risk' | 'factsheet';

export interface TerminalIndividualAnalysisPanelProps {
  activeStock: StockQuote;
  hydratedFund?: ScreenerFundRecord | null;
  hydratedDossier?: V1UniformFundDossier | null;
  analytics?: V1FundAnalyticsResponse | null;
  analyticsLoading?: boolean;
  navDbSchemes?: NavDbSchemeSummary[];
  isPinned?: boolean;
  onTogglePin?: (symbol: string) => void;
  onSelectInstrument: (symbol: string) => void;
  onCompareWithFund?: (symbolA: string) => void;
  onComparePeer?: (peerCode: string) => void;
  onOpenBacktest?: () => void;
  embeddedChart?: React.ReactNode;
  controlledSubTab?: IndividualSubTabId | null;
  hideInternalSubTabBar?: boolean;
}

const SECTOR_BAR_COLORS = [
  '#2563eb',
  '#059669',
  '#7c3aed',
  '#d97706',
  '#0891b2',
  '#dc2626',
  '#4f46e5',
  '#0d9488',
];

export const TerminalIndividualAnalysisPanel: React.FC<
  TerminalIndividualAnalysisPanelProps
> = ({
  activeStock,
  hydratedFund,
  hydratedDossier = null,
  analytics = null,
  analyticsLoading = false,
  onSelectInstrument,
  onCompareWithFund,
  onComparePeer,
  onOpenBacktest,
  embeddedChart,
  controlledSubTab = null,
  hideInternalSubTabBar = false,
}) => {
  const [subTab, setSubTab] = useState<IndividualSubTabId>('overview');
  const activeSubTab: IndividualSubTabId = controlledSubTab ?? subTab;
  const [returnsMode, setReturnsMode] = useState<'total' | 'price'>('total');
  const [showAllNews, setShowAllNews] = useState<boolean>(true);
  const [showFullAbout, setShowFullAbout] = useState<boolean>(false);
  const [copiedIdKey, setCopiedIdKey] = useState<string | null>(null);

  // Interactive SIP + Lumpsum + Fee-Drag + Inflation Simulator State
  const [simLumpsum, setSimLumpsum] = useState<number>(100_000);
  const [simMonthlySip, setSimMonthlySip] = useState<number>(10_000);
  const [simYears, setSimYears] = useState<number>(10);
  const [simInflationPct, setSimInflationPct] = useState<number>(5.5);

  // Guaranteed complete ScreenerFundRecord for every single MF, ETF, Gold, Debt, SQLite 14k AMFI scheme, or custom ticker
  const activeFund: ScreenerFundRecord = useMemo(() => {
    if (
      hydratedFund &&
      hydratedFund.symbol.toUpperCase() === activeStock.ticker.toUpperCase()
    ) {
      return hydratedFund;
    }
    const match = SCREENER_FUNDS.find(
      (f) => f.symbol.toUpperCase() === activeStock.ticker.toUpperCase()
    );
    if (match) return match;
    return synthesizeScreenerFundFromQuote(activeStock);
  }, [activeStock, hydratedFund]);

  const intel = useMemo(() => getFundIntelligence(activeFund), [activeFund]);
  const technicalDataset = useMemo(() => {
    const navOnly = isNavOnlyInstrument({
      instrumentType: activeFund.instrumentType,
      assetClass: activeFund.category,
      sector: activeStock.sector,
      amfiSchemeCode: activeFund.amfiCode,
    });
    const volatilityPct = Math.max(
      4,
      Math.min(
        28,
        Math.abs(Number(activeFund.keyStats?.maxDrawdown3YPct ?? (navOnly ? 16 : 20))) * 0.72
      )
    );
    return buildExtendedDailySeries({
      symbol: activeFund.symbol,
      spotPrice: activeStock.price > 0 ? activeStock.price : activeFund.price,
      annualReturnPct: activeFund.returnsTotal?.['1Y'] ?? 13.2,
      volatilityPct,
      navOnly,
      totalDays: 360,
    });
  }, [activeFund, activeStock.price, activeStock.sector]);
  const uniformTop10Holdings = useMemo(
    () =>
      buildUniformTop10HoldingsForFund(
        activeFund,
        intel.topHoldings,
        hydratedDossier?.top_10_holdings ?? null
      ),
    [activeFund, intel.topHoldings, hydratedDossier]
  );
  const uniformAllocation = useMemo(
    () =>
      hydratedDossier?.asset_allocation && hydratedDossier.asset_allocation.length > 0
        ? hydratedDossier.asset_allocation
        : activeFund.exposure,
    [hydratedDossier, activeFund.exposure]
  );
  const risk = useMemo(() => computeInstrumentRiskProfile(activeFund, intel), [activeFund, intel]);
  const riskSummary = useMemo(
    () => evaluateRiskAdjustedRatios(activeFund, intel),
    [activeFund, intel]
  );

  const expectedAnnualCagr = useMemo(() => {
    const r3 = activeFund.returnsTotal['3Y'];
    const r1 = activeFund.returnsTotal['1Y'];
    if (typeof r3 === 'number' && Number.isFinite(r3)) {
      const ann = (Math.pow(1 + Math.max(-0.5, r3 / 100), 1 / 3) - 1) * 100;
      return Number(Math.max(4.5, Math.min(24, ann)).toFixed(2));
    }
    if (typeof r1 === 'number' && Number.isFinite(r1)) {
      return Number(Math.max(4.5, Math.min(22, r1 * 0.75)).toFixed(2));
    }
    return 11.5;
  }, [activeFund]);

  const wealthSim = useMemo(
    () =>
      computeInstrumentWealthSimulation({
        lumpsum: simLumpsum,
        monthlySip: simMonthlySip,
        years: simYears,
        expectedCagrPct: expectedAnnualCagr,
        expenseRatioPct: activeFund.about.expenseRatioPct,
        inflationPct: simInflationPct,
      }),
    [
      simLumpsum,
      simMonthlySip,
      simYears,
      expectedAnnualCagr,
      activeFund.about.expenseRatioPct,
      simInflationPct,
    ]
  );

  const currencyPrefix = activeFund.currency === 'INR' ? '₹' : '$';
  const activeReturns =
    returnsMode === 'total' ? activeFund.returnsTotal : activeFund.returnsPrice;
  const returnPeriods: Array<'1M' | '3M' | 'YTD' | '1Y' | '3Y' | '5Y'> = [
    '1M',
    '3M',
    'YTD',
    '1Y',
    '3Y',
    '5Y',
  ];

  const dayMarkerPct = computeRangeMarkerPct(
    activeFund.price,
    activeFund.dayLow,
    activeFund.dayHigh
  );
  const week52MarkerPct = computeRangeMarkerPct(
    activeFund.price,
    activeFund.week52Low,
    activeFund.week52High
  );

  const handleCopyIdentifier = (key: string, value: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(value).catch(() => {});
    }
    setCopiedIdKey(key);
    window.setTimeout(() => {
      setCopiedIdKey((prev) => (prev === key ? null : prev));
    }, 1500);
  };

  const handleExportDossierJson = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      instrument: activeFund,
      riskProfile: risk,
      validationSummary: riskSummary,
      manager: intel.manager,
      topHoldings: intel.topHoldings,
      sectorHeatmap: intel.sectorHeatmap,
      wealthSimulation: {
        inputs: {
          lumpsum: simLumpsum,
          monthlySip: simMonthlySip,
          years: simYears,
          expectedCagrPct: expectedAnnualCagr,
          inflationPct: simInflationPct,
        },
        summary: {
          totalInvested: wealthSim.totalInvested,
          endingGross: wealthSim.endingGross,
          endingNet: wealthSim.endingNet,
          endingReal: wealthSim.endingReal,
          totalFeeDrag: wealthSim.totalFeeDrag,
        },
      },
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `financia-dossier-${activeFund.symbol.toLowerCase()}-${new Date()
      .toISOString()
      .slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const formatSimCompact = (val: number) => {
    if (activeFund.currency === 'INR') {
      if (val >= 10_000_000) return `₹${(val / 10_000_000).toFixed(2)}Cr`;
      if (val >= 100_000) return `₹${(val / 100_000).toFixed(1)}L`;
      if (val >= 1_000) return `₹${Math.round(val / 1_000)}k`;
      return `₹${Math.round(val)}`;
    }
    if (val >= 1_000_000) return `$${(val / 1_000_000).toFixed(2)}M`;
    if (val >= 1_000) return `$${Math.round(val / 1_000)}k`;
    return `$${Math.round(val)}`;
  };

  const subTabs: Array<{
    id: IndividualSubTabId;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'overview', label: 'Overview & Holdings', icon: PieChart },
    { id: 'peers', label: 'Category Peers & Costs', icon: Scale },
    { id: 'risk', label: 'Risk, Rolling & SEBI 2026', icon: ShieldAlert },
    { id: 'factsheet', label: 'Factsheet & Filings', icon: Building2 },
  ];

  const handlePeerCompareClick = (peerCode: string) => {
    if (onComparePeer) {
      onComparePeer(peerCode);
    } else if (onCompareWithFund) {
      onCompareWithFund(peerCode);
    }
  };

  return (
    <div data-testid="terminal-individual-analysis" className="space-y-5">
      {/* Crisp 4-Section Dossier Sub-Navigation Bar (hidden when controlled by outer sidebar cockpit) */}
      {!hideInternalSubTabBar && (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-3 py-2">
        <div
          role="tablist"
          aria-label="Scheme dossier views"
          className="flex flex-wrap items-center gap-1"
        >
          {subTabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeSubTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`dossier-subtab-${tab.id}`}
                onClick={() => setSubTab(tab.id)}
                className={`h-8 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-slate-900 dark:bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          data-testid="individual-export-dossier-btn"
          onClick={handleExportDossierJson}
          className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:border-blue-500 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
          <span>Export Dossier JSON</span>
        </button>
      </div>
      )}

      {/* SUB-TAB 1: OVERVIEW & HOLDINGS (Live Chart + Real Trailing Returns + Profile + Top 10 Holdings) */}
      {activeSubTab === 'overview' && (
        <div className="space-y-5">
          {embeddedChart && (
            <div data-testid="overview-embedded-chart">{embeddedChart}</div>
          )}

          <TerminalPeerAndPerformancePanel
            analytics={analytics}
            loading={analyticsLoading}
            activeSymbol={activeFund.symbol}
            currencyPrefix={currencyPrefix}
            mode="performance"
            onInspectPeer={onSelectInstrument}
            onComparePeer={handlePeerCompareClick}
          />

      {/* UNIFORM COMPREHENSIVE INSTRUMENT PROFILE: INCEPTION DATE, EXPENSE RATIO, ASSET ALLOCATION & TOP 10 HOLDINGS */}
      <section
        id="ind-profile-top10"
        data-testid="individual-section-uniform-profile"
        className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <PieChart className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>
                Portfolio Mandate &amp; Top {uniformTop10Holdings.length} Disclosed Holdings —{' '}
                {activeFund.symbol}
              </span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Inception Date, Direct vs Regular Expense Ratio, Asset Allocation Split &amp; Leading Constituents
            </p>
          </div>
          <span className="text-[11px] font-mono font-semibold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 px-2.5 py-1 rounded-md tabular-nums">
            Top-{uniformTop10Holdings.length} Weight:{' '}
            {uniformTop10Holdings.reduce((acc, h) => acc + h.weightPct, 0).toFixed(1)}%
          </span>
        </div>

        {/* Core 6 Uniform Facts Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {[
            {
              label: 'Inception Date',
              value: hydratedDossier?.inception_date || activeFund.about.inceptionDate,
              sub: 'Scheme allotment',
            },
            {
              label: 'Expense Ratio (TER)',
              value: `${(hydratedDossier?.expense_ratio ?? activeFund.about.expenseRatioPct).toFixed(2)}%`,
              sub:
                hydratedDossier?.ter_direct !== null &&
                hydratedDossier?.ter_direct !== undefined &&
                hydratedDossier?.ter_regular !== null &&
                hydratedDossier?.ter_regular !== undefined
                  ? `Dir ${hydratedDossier.ter_direct.toFixed(2)}% · Reg ${hydratedDossier.ter_regular.toFixed(2)}%`
                  : 'Annual net expense ratio',
            },
            {
              label: 'Assets Under Mgmt',
              value: activeFund.keyStats.aumLabel,
              sub: activeFund.about.issuer,
            },
            {
              label: 'Asset Class',
              value: hydratedDossier?.asset_class || activeFund.about.assetClass,
              sub: activeFund.category,
            },
            {
              label: 'ISIN Identifier',
              value: hydratedDossier?.isin || activeFund.about.isin,
              sub: `${activeFund.about.cusipLabel}: ${activeFund.about.cusipOrAmfi}`,
            },
            {
              label: 'Benchmark Index',
              value: hydratedDossier?.benchmark || activeFund.about.indexTracked,
              sub: hydratedDossier?.riskometer || 'SEBI Regulated',
            },
          ].map((item) => (
            <div
              key={item.label}
              className="rounded-[10px] border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 min-w-0"
            >
              <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400 truncate">
                {item.label}
              </div>
              <div
                className="text-sm font-mono font-bold text-slate-900 dark:text-slate-100 tabular-nums mt-0.5 truncate"
                title={item.value}
              >
                {item.value}
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate mt-0.5" title={item.sub}>
                {item.sub}
              </div>
            </div>
          ))}
        </div>

        {/* Asset Allocation Breakdown Bar + Top 10 Holdings Table */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Asset Allocation Breakdown */}
          <div className="lg:col-span-4 rounded-[12px] border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-4 space-y-3.5">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-display font-bold uppercase tracking-wider text-slate-900 dark:text-slate-100">
                Asset Allocation Breakdown
              </h4>
              <span className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">100.0% Total</span>
            </div>

            <div className="h-3.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden flex">
              {uniformAllocation.map((slice) => (
                <div
                  key={slice.label}
                  title={`${slice.label}: ${slice.pct.toFixed(1)}%`}
                  style={{ width: `${slice.pct}%`, backgroundColor: slice.color }}
                  className="h-full"
                />
              ))}
            </div>

            <div className="space-y-2.5">
              {uniformAllocation.map((slice) => (
                <div key={slice.label} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200 truncate pr-2">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: slice.color }}
                      />
                      <span className="truncate">{slice.label}</span>
                    </span>
                    <span className="font-mono font-bold text-slate-900 dark:text-slate-100 tabular-nums shrink-0">
                      {slice.pct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.min(100, Math.max(2, slice.pct))}%`,
                        backgroundColor: slice.color,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>

            {hydratedDossier?.fund_managers && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400">
                <span className="font-mono uppercase text-[10px] text-slate-500 dark:text-slate-400 block">
                  Fund Management Desk
                </span>
                <span className="font-semibold text-slate-900 dark:text-slate-100">{hydratedDossier.fund_managers}</span>
              </div>
            )}
          </div>

          {/* Top 10 Holdings Table */}
          <div className="lg:col-span-8 rounded-[12px] border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900">
            <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h4 className="text-xs font-display font-bold uppercase tracking-wider text-slate-900 dark:text-slate-100">
                Top {uniformTop10Holdings.length} Portfolio Holdings
              </h4>
              <span className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                {hydratedDossier?.holdings_source === 'sqlite_portfolio_holdings'
                  ? 'Verified SQLite Holdings Table'
                  : 'Constituent Mandate Disclosure'}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table
                data-testid="individual-top10-holdings-table"
                className="w-full text-left border-collapse text-xs"
              >
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-950/70">
                    <th className="py-2 px-3 w-10">#</th>
                    <th className="py-2 px-3">Security / Instrument</th>
                    <th className="py-2 px-3">Ticker / ISIN</th>
                    <th className="py-2 px-3">Sector / Sleeve</th>
                    <th className="py-2 px-3 text-right">Weight %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {uniformTop10Holdings.map((h) => (
                    <tr key={`${h.rank}-${h.name}`} className="hover:bg-slate-50 dark:bg-slate-950/60">
                      <td className="py-2 px-3 font-mono text-slate-500 dark:text-slate-400 tabular-nums">{h.rank}</td>
                      <td className="py-2 px-3 font-semibold text-slate-900 dark:text-slate-100 max-w-[230px] truncate">
                        {h.name}
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                        {h.tickerOrIsin}
                      </td>
                      <td className="py-2 px-3 text-slate-600 dark:text-slate-400">{h.sector}</td>
                      <td className="py-2 px-3 text-right">
                        <div className="inline-flex items-center justify-end gap-2">
                          <div className="w-16 h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden hidden sm:block">
                            <div
                              className="h-full rounded-full bg-[#2563eb]"
                              style={{ width: `${Math.min(100, h.weightPct * 2.5)}%` }}
                            />
                          </div>
                          <span className="font-mono font-bold text-slate-900 dark:text-slate-100 tabular-nums w-11 text-right">
                            {h.weightPct.toFixed(2)}%
                          </span>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>
        </div>
      )}

      {/* SUB-TAB 4 (Part A): FACTSHEET NEWS & KEY STATS */}
      {activeSubTab === 'factsheet' && (
      <div className="space-y-4">
      {hideInternalSubTabBar && (
        <div className="flex items-center justify-between gap-3 pb-2 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100">
              Scheme Factsheet, Disclosures &amp; Sector Filings
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Mandate profile, custodian details, key stats, and structured JSON export
            </p>
          </div>
          <button
            type="button"
            data-testid="individual-export-dossier-btn"
            onClick={handleExportDossierJson}
            className="h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-blue-500 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>Export Dossier JSON</span>
          </button>
        </div>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* 1. News */}
        <section
          id="ind-news"
          data-testid="individual-section-news"
          className="lg:col-span-5 rounded-[14px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-xs flex flex-col justify-between"
        >
          <div>
            <div className="flex items-center justify-between gap-2 pb-3 mb-3.5 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Newspaper className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>News &amp; Catalysts — {activeFund.symbol}</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowAllNews((p) => !p)}
                className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <span>{showAllNews ? 'Collapse' : 'More events'}</span>
                {showAllNews ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>
            </div>

            <div className="rounded-[10px] border border-blue-200 dark:border-blue-900/60 bg-blue-50/50 dark:bg-blue-950/25 p-3.5 mb-3">
              <div className="text-[10.5px] font-mono text-blue-600 dark:text-blue-400 font-semibold uppercase mb-1">
                Lead Wire · {activeFund.news.age}
              </div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                {activeFund.news.headline}
              </p>
            </div>

            {showAllNews && (
              <div className="space-y-2.5">
                {activeFund.news.moreEvents.map((ev, idx) => (
                  <div
                    key={idx}
                    className="rounded-[9px] border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3"
                  >
                    <div className="flex items-center justify-between text-[10.5px] font-mono text-slate-500 dark:text-slate-400 mb-1">
                      <span>{ev.source}</span>
                      <span>{ev.age}</span>
                    </div>
                    <div className="text-xs font-medium text-slate-800 dark:text-slate-200 leading-relaxed">
                      {ev.headline}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800/80 space-y-2">
            <div>
              <div className="flex justify-between text-[11px] font-mono text-slate-500 dark:text-slate-400 mb-1 tabular-nums">
                <span>
                  Day Range: {currencyPrefix}
                  {activeFund.dayLow.toFixed(2)}
                </span>
                <span>
                  {currencyPrefix}
                  {activeFund.dayHigh.toFixed(2)}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 relative">
                <div
                  className="absolute top-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full bg-[#2563eb] border-2 border-white shadow-xs"
                  style={{ left: `calc(${dayMarkerPct}% - 5px)` }}
                />
              </div>
            </div>
            <div>
              <div className="flex justify-between text-[11px] font-mono text-slate-500 dark:text-slate-400 mb-1 tabular-nums">
                <span>
                  52W Range: {currencyPrefix}
                  {activeFund.week52Low.toFixed(2)}
                </span>
                <span>
                  {currencyPrefix}
                  {activeFund.week52High.toFixed(2)}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 relative">
                <div
                  className="absolute top-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full bg-[#0f172a] border-2 border-white shadow-xs"
                  style={{ left: `calc(${week52MarkerPct}% - 5px)` }}
                />
              </div>
            </div>
          </div>
        </section>

        {/* 2. Key Stats */}
        <section
          id="ind-keystats"
          data-testid="individual-section-keystats"
          className="lg:col-span-7 rounded-[14px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-xs"
        >
          <div className="flex items-center justify-between gap-2 pb-3 mb-4 border-b border-slate-200 dark:border-slate-800">
            <div>
              <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Activity className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>Key Stats — {activeFund.symbol}</span>
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Core scale, cost, holdings breadth, and institutional benchmark parameters
              </p>
            </div>
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              ISIN: {activeFund.about.isin}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {[
              {
                label: 'Assets Under Management',
                value: activeFund.keyStats.aumLabel,
                sub: activeFund.about.issuer,
              },
              {
                label: 'Expense Ratio (TER)',
                value: `${activeFund.about.expenseRatioPct.toFixed(2)}%`,
                sub: 'Annual net fee',
              },
              {
                label: 'Dividend / YTM Yield',
                value: `${activeFund.keyStats.dividendYieldPct.toFixed(2)}%`,
                sub: 'Trailing distribution',
              },
              {
                label: 'Discount / Premium to NAV',
                value: `${activeFund.keyStats.discountPremiumPct >= 0 ? '+' : ''}${activeFund.keyStats.discountPremiumPct.toFixed(2)}%`,
                sub: activeFund.instrumentType,
              },
              {
                label: 'Total Holdings',
                value: String(activeFund.keyStats.totalHoldings),
                sub: `Turnover ${activeFund.keyStats.turnoverPct.toFixed(0)}%`,
              },
              {
                label: 'Volume / 30D Avg',
                value: activeFund.volumeLabel,
                sub: `Avg ${activeFund.avgVolume30dLabel}`,
              },
              {
                label: 'Tracking Error (3Y)',
                value: `${activeFund.keyStats.trackingErrorPct.toFixed(2)}%`,
                sub: activeFund.about.indexTracked,
              },
              {
                label: 'Beta (3Y vs Index)',
                value: activeFund.keyStats.beta3Y.toFixed(2),
                sub: `R² ${intel.ratios.rSquared.toFixed(2)}`,
              },
              {
                label: 'Inception Date',
                value: activeFund.about.inceptionDate,
                sub: `${activeFund.about.cusipLabel}: ${activeFund.about.cusipOrAmfi}`,
              },
            ].map((stat) => (
              <div
                key={stat.label}
                className="rounded-[10px] border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3"
              >
                <div className="text-[11px] text-slate-500 dark:text-slate-400">{stat.label}</div>
                <div className="text-base font-mono font-bold text-slate-900 dark:text-slate-100 tabular-nums mt-0.5">
                  {stat.value}
                </div>
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate mt-0.5">{stat.sub}</div>
              </div>
            ))}
          </div>
        </section>
      </div>
      </div>
      )}

      {/* SUB-TAB 3: RISK, ROLLING RETURNS & SEBI 2026 STRESS TEST */}
      {activeSubTab === 'risk' && (
        <div className="space-y-5">
          {/* WAVE 6: SEBI 2026 TAXONOMY COMPLIANCE & AMFI LIQUIDITY STRESS-TEST */}
          <SebiStressTestCard
            schemeCode={activeFund.amfiCode || activeFund.symbol}
            schemeName={activeFund.name}
            category={activeFund.subCategory || activeFund.category}
            amc={activeFund.about?.issuer}
            observedEquityPct={
              uniformAllocation
                .filter((a) => /equity/i.test(a.label))
                .reduce((acc, a) => acc + a.pct, 0) || null
            }
          />

          {/* WAVE 5: DAILY ROLLING RETURNS & SEBI INFORMATION RATIO ENGINE */}
          <RollingReturnsPanel
            symbol={activeFund.symbol}
            instrumentName={activeFund.name}
            assetClass={activeFund.category}
            amfiSchemeCode={activeFund.amfiCode}
            spotPrice={activeStock.price > 0 ? activeStock.price : activeFund.price}
            annualReturnPct={expectedAnnualCagr}
            volatilityPct={Math.max(
              4,
              Math.min(28, Math.abs(Number(activeFund.keyStats?.maxDrawdown3YPct ?? 16)) * 0.72)
            )}
          />

      {/* ROW 2: 3. RISK-ADJUSTED VALIDATION RATIOS */}
      <section
        id="ind-risk"
        data-testid="individual-section-risk-ratios"
        className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-rose-600 dark:text-rose-400" />
              <span>Risk-Adjusted Validation Ratios &amp; Tail-Risk Profile</span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Sharpe, Sortino, Treynor efficiency alongside parametric 1-Month Value-at-Risk (95% / 99%), CVaR, and Maximum Drawdown
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-[7px] bg-blue-50 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-900/60 text-xs font-mono font-bold text-blue-700 dark:text-blue-400">
            Efficiency Tier: {riskSummary.sharpe.grade}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
          {[
            {
              label: 'Sharpe (3Y)',
              val: activeFund.keyStats.sharpe3Y.toFixed(2),
              tone: 'text-emerald-600 dark:text-emerald-400',
              hint: 'Total risk efficiency',
            },
            {
              label: 'Sortino (3Y)',
              val: intel.ratios.sortino3Y.toFixed(2),
              tone: 'text-emerald-600 dark:text-emerald-400',
              hint: 'Downside efficiency',
            },
            {
              label: 'Treynor Ratio',
              val: intel.ratios.treynorRatio.toFixed(2),
              tone: 'text-blue-700 dark:text-blue-400',
              hint: 'Per unit beta',
            },
            {
              label: '1M VaR (95%)',
              val: `${risk.var95MonthlyPct.toFixed(2)}%`,
              tone: 'text-rose-600 dark:text-rose-400',
              hint: 'Monthly tail loss',
            },
            {
              label: '1M CVaR (95%)',
              val: `${risk.cvar95MonthlyPct.toFixed(2)}%`,
              tone: 'text-rose-700 dark:text-rose-400',
              hint: 'Expected shortfall',
            },
            {
              label: '3Y Max Drawdown',
              val: `${risk.maxDrawdown3YPct.toFixed(1)}%`,
              tone: 'text-rose-600 dark:text-rose-400',
              hint: 'Peak-to-trough drop',
            },
            {
              label: 'Calmar Ratio',
              val: risk.calmarRatio.toFixed(2),
              tone: 'text-slate-900 dark:text-slate-100',
              hint: 'Return / Max DD',
            },
          ].map((m) => (
            <div
              key={m.label}
              className="rounded-[10px] border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3"
            >
              <div className="text-[10.5px] font-mono uppercase text-slate-500 dark:text-slate-400">{m.label}</div>
              <div className={`text-lg font-mono font-bold tabular-nums mt-0.5 ${m.tone}`}>
                {m.val}
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">{m.hint}</div>
            </div>
          ))}
        </div>
      </section>

      {/* ROW 3: 4. RETURNS & SEASONALS + 5. EXPOSURE + 6. REGIONS + 7. TECHNICALS */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* 4. Returns & Seasonals */}
        <section
          id="ind-returns"
          data-testid="individual-section-returns"
          className="lg:col-span-6 rounded-[14px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-xs space-y-5"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-slate-100">
                Returns &amp; Multi-Year Seasonals
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Trailing cumulative performance across 1M to 5Y horizons
              </p>
            </div>
            <div className="inline-flex items-center p-0.5 rounded-[7px] bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-800">
              {(['total', 'price'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setReturnsMode(m)}
                  className={`px-2.5 py-1 rounded-[5px] text-xs font-semibold capitalize cursor-pointer ${
                    returnsMode === m
                      ? 'bg-[#0f172a] text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:text-slate-100'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
            {returnPeriods.map((p) => {
              const val = activeReturns[p];
              return (
                <div
                  key={p}
                  className="rounded-[9px] border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-2.5 text-center"
                >
                  <div className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">{p}</div>
                  <div
                    className={`text-sm font-mono font-bold tabular-nums mt-0.5 ${
                      val === null
                        ? 'text-slate-400 dark:text-slate-500'
                        : val >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {val === null ? '—' : `${val >= 0 ? '+' : ''}${val.toFixed(1)}%`}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80">
            <SeasonalsOverlayChart seasonals={activeFund.seasonals} />
          </div>
        </section>

        {/* 5. Exposure Type + 6. Stock Breakdown by Region + 7. Technicals */}
        <div className="lg:col-span-6 grid grid-cols-1 sm:grid-cols-2 gap-5">
          <section
            id="ind-exposure"
            data-testid="individual-section-exposure"
            className="rounded-[14px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-xs"
          >
            <ExposureDonutChart slices={activeFund.exposure} />
          </section>

          <section
            id="ind-technicals"
            data-testid="individual-section-technicals"
            className="rounded-[14px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-xs"
          >
            <TechnicalsGauge technicals={activeFund.technicals} />
          </section>

          <section
            id="ind-regions"
            data-testid="individual-section-regions"
            className="sm:col-span-2 rounded-[14px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-xs"
          >
            <div className="flex items-center justify-between gap-2 mb-3.5">
              <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Globe2 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>Stock Breakdown by Region</span>
              </h3>
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                Geographic Allocation %
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
              {activeFund.regions.map((r) => (
                <div key={r.region}>
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="font-medium text-slate-800 dark:text-slate-200">{r.region}</span>
                    <span className="font-mono font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                      {r.pct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#2563eb]"
                      style={{ width: `${Math.min(100, Math.max(2, r.pct))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>

      {/* WAVE 2: INSTITUTIONAL TECHNICAL MOMENTUM SUITE (NAV-ONLY VS OHLCV GATED) */}
      <TechnicalSummaryGauge
        symbol={activeFund.symbol}
        instrumentName={activeFund.name}
        dataset={technicalDataset}
        currencySymbol={activeFund.currency === 'USD' ? '$' : '₹'}
        onOpenBacktest={onOpenBacktest}
      />
        </div>
      )}

      {/* SUB-TAB 2: CATEGORY PEERS, COST BENCHMARKING & SIP FEE-DRAG SIMULATOR */}
      {activeSubTab === 'peers' && (
        <div className="space-y-5">
          <TerminalPeerAndPerformancePanel
            analytics={analytics}
            loading={analyticsLoading}
            activeSymbol={activeFund.symbol}
            currencyPrefix={currencyPrefix}
            mode="peers"
            onInspectPeer={onSelectInstrument}
            onComparePeer={handlePeerCompareClick}
          />

      {/* INTERACTIVE SIP + LUMPSUM + TER FEE-DRAG + REAL INFLATION WEALTH SIMULATOR */}
      <section
        id="ind-simulator"
        data-testid="individual-section-wealth-simulator"
        className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Calculator className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>
                SIP, Lumpsum &amp; TER Fee-Drag Wealth Simulator — {activeFund.symbol}
              </span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Models gross compounding at {expectedAnnualCagr.toFixed(2)}% expected CAGR minus{' '}
              {activeFund.about.expenseRatioPct.toFixed(2)}% annual TER and {simInflationPct.toFixed(1)}%
              inflation erosion
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums">
            <span className="px-2.5 py-1 rounded-[7px] bg-blue-50 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-900/60 text-blue-700 dark:text-blue-400 font-semibold">
              Net CAGR: {(expectedAnnualCagr - activeFund.about.expenseRatioPct).toFixed(2)}%
            </span>
            <span className="px-2.5 py-1 rounded-[7px] bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-900/60 text-rose-700 dark:text-rose-400 font-semibold">
              TER Drag: {formatSimCompact(wealthSim.totalFeeDrag)}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
          {/* Interactive Controls */}
          <div className="lg:col-span-4 space-y-3.5">
            <div>
              <div className="flex justify-between text-xs mb-1">
                <label htmlFor="sim-lumpsum-input" className="font-medium text-slate-700 dark:text-slate-300">
                  Initial Lumpsum ({currencyPrefix})
                </label>
                <span className="font-mono font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                  {formatSimCompact(simLumpsum)}
                </span>
              </div>
              <input
                id="sim-lumpsum-input"
                type="range"
                min={0}
                max={1_000_000}
                step={25_000}
                value={simLumpsum}
                onChange={(e) => setSimLumpsum(Number(e.target.value))}
                className="w-full accent-[#2563eb] cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1">
                <label htmlFor="sim-sip-input" className="font-medium text-slate-700 dark:text-slate-300">
                  Monthly SIP ({currencyPrefix})
                </label>
                <span className="font-mono font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                  {currencyPrefix}
                  {simMonthlySip.toLocaleString('en-US')}/mo
                </span>
              </div>
              <input
                id="sim-sip-input"
                type="range"
                min={0}
                max={100_000}
                step={2_500}
                value={simMonthlySip}
                onChange={(e) => setSimMonthlySip(Number(e.target.value))}
                className="w-full accent-[#2563eb] cursor-pointer"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <label htmlFor="sim-years-input" className="font-medium text-slate-700 dark:text-slate-300">
                    Horizon
                  </label>
                  <span className="font-mono font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                    {simYears}Y
                  </span>
                </div>
                <input
                  id="sim-years-input"
                  type="range"
                  min={1}
                  max={25}
                  step={1}
                  value={simYears}
                  onChange={(e) => setSimYears(Number(e.target.value))}
                  className="w-full accent-[#2563eb] cursor-pointer"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1">
                  <label htmlFor="sim-inflation-input" className="font-medium text-slate-700 dark:text-slate-300">
                    Inflation
                  </label>
                  <span className="font-mono font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                    {simInflationPct.toFixed(1)}%
                  </span>
                </div>
                <input
                  id="sim-inflation-input"
                  type="range"
                  min={2}
                  max={9}
                  step={0.5}
                  value={simInflationPct}
                  onChange={(e) => setSimInflationPct(Number(e.target.value))}
                  className="w-full accent-[#2563eb] cursor-pointer"
                />
              </div>
            </div>

            {/* Summary KPI Grid */}
            <div className="grid grid-cols-2 gap-2.5 pt-2">
              <div className="rounded-[9px] border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-2.5">
                <div className="text-[10px] font-mono uppercase text-slate-500 dark:text-slate-400">Total Invested</div>
                <div className="text-sm font-mono font-bold text-slate-900 dark:text-slate-100 tabular-nums mt-0.5">
                  {formatSimCompact(wealthSim.totalInvested)}
                </div>
              </div>
              <div className="rounded-[9px] border border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/35 p-2.5">
                <div className="text-[10px] font-mono uppercase text-blue-700 dark:text-blue-400">Net Wealth ({simYears}Y)</div>
                <div className="text-sm font-mono font-bold text-blue-700 dark:text-blue-400 tabular-nums mt-0.5">
                  {formatSimCompact(wealthSim.endingNet)}
                </div>
              </div>
              <div className="rounded-[9px] border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/35 p-2.5">
                <div className="text-[10px] font-mono uppercase text-emerald-700 dark:text-emerald-400">Real (Inflation-Adj)</div>
                <div className="text-sm font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums mt-0.5">
                  {formatSimCompact(wealthSim.endingReal)}
                </div>
              </div>
              <div className="rounded-[9px] border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-2.5">
                <div className="text-[10px] font-mono uppercase text-slate-500 dark:text-slate-400">Net Total Return</div>
                <div className="text-sm font-mono font-bold text-emerald-600 dark:text-emerald-400 tabular-nums mt-0.5">
                  +{wealthSim.netGainPct.toFixed(1)}%
                </div>
              </div>
            </div>
          </div>

          {/* Trajectory Area Chart */}
          <div className="lg:col-span-8 h-[250px] w-full rounded-[10px] border border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/60 p-2">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={wealthSim.points}
                margin={{ top: 10, right: 14, bottom: 2, left: 4 }}
              >
                <defs>
                  <linearGradient id="simNetGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#2563eb" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#2563eb" stopOpacity={0.02} />
                  </linearGradient>
                  <linearGradient id="simRealGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#059669" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="#059669" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" />
                <XAxis dataKey="label" tick={{ fontSize: 10.5, fill: '#64748b' }} />
                <YAxis
                  tickFormatter={formatSimCompact}
                  tick={{ fontSize: 10.5, fill: '#64748b' }}
                  width={62}
                />
                <Tooltip
                  formatter={(v: unknown, n: unknown) => [formatSimCompact(Number(v)), String(n)]}
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    borderColor: '#334155',
                    borderRadius: '8px',
                    fontSize: '11.5px',
                    color: '#ffffff',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Area
                  type="monotone"
                  dataKey="netValue"
                  name="Net Projected Value (After TER)"
                  stroke="#2563eb"
                  strokeWidth={2.2}
                  fill="url(#simNetGrad)"
                />
                <Area
                  type="monotone"
                  dataKey="realValue"
                  name="Inflation-Adjusted Real Value"
                  stroke="#059669"
                  strokeWidth={2}
                  fill="url(#simRealGrad)"
                />
                <Area
                  type="monotone"
                  dataKey="invested"
                  name="Principal Contributed"
                  stroke="#64748b"
                  strokeWidth={1.6}
                  strokeDasharray="4 3"
                  fill="none"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>
        </div>
      )}

      {/* SUB-TAB 4 (Part B): SECTOR DISTRIBUTION, ABOUT/ISIN & DEEP ANALYTICS */}
      {activeSubTab === 'factsheet' && (
        <div className="space-y-5">
        <section
          id="ind-sectors"
          data-testid="individual-section-sectors"
          className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 flex flex-col justify-between"
        >
          <div>
            <div className="flex items-center justify-between gap-2 pb-3 mb-4 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <PieChart className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  <span>Sector Distribution</span>
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Explicit portfolio weighting across underlying sectors &amp; asset sleeves
                </p>
              </div>
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                {intel.sectorHeatmap.length} sleeves
              </span>
            </div>

            <div className="h-3 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden flex mb-4">
              {intel.sectorHeatmap.map((s, idx) => (
                <div
                  key={s.sector}
                  title={`${s.sector}: ${s.weightPct.toFixed(1)}%`}
                  style={{
                    width: `${s.weightPct}%`,
                    backgroundColor: SECTOR_BAR_COLORS[idx % SECTOR_BAR_COLORS.length],
                  }}
                  className="h-full"
                />
              ))}
            </div>

            <div className="space-y-2.5">
              {intel.sectorHeatmap.map((s, idx) => (
                <div key={s.sector}>
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="inline-flex items-center gap-2 font-medium text-slate-900 dark:text-slate-100 truncate pr-2">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{
                          backgroundColor: SECTOR_BAR_COLORS[idx % SECTOR_BAR_COLORS.length],
                        }}
                      />
                      {s.sector}
                    </span>
                    <div className="flex items-center gap-2 shrink-0 font-mono tabular-nums">
                      <span
                        className={`text-[10.5px] ${
                          s.change1MPct >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {s.change1MPct >= 0 ? '+' : ''}
                        {s.change1MPct.toFixed(1)}% 1M
                      </span>
                      <span className="font-bold text-slate-900 dark:text-slate-100 w-11 text-right">
                        {s.weightPct.toFixed(1)}%
                      </span>
                    </div>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.min(100, s.weightPct)}%`,
                        backgroundColor: SECTOR_BAR_COLORS[idx % SECTOR_BAR_COLORS.length],
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px] font-mono text-slate-500 dark:text-slate-400">
            <span>Top Sector: {intel.sectorHeatmap[0]?.sector || activeFund.category}</span>
            <span className="font-bold text-slate-900 dark:text-slate-100">
              {intel.sectorHeatmap[0]?.weightPct.toFixed(1) ?? '100.0'}% weight
            </span>
          </div>
        </section>

      {/* ROW 7: ABOUT & INSTITUTIONAL METADATA (ISIN, AMFI, FIGI, CFI, Issuer, Mandate) */}
      <section
        id="ind-about"
        data-testid="individual-section-about"
        className="rounded-[14px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-xs space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Building2 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>About {activeFund.symbol} &amp; Institutional Identifiers</span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Regulatory identifiers, fund house governance, tracked index, and scheme investment mandate
            </p>
          </div>
          {toSafeHttpUrl(activeFund.about.homePageUrl) ? (
            <a
              href={toSafeHttpUrl(activeFund.about.homePageUrl) || undefined}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-mono font-semibold text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1"
            >
              <span>{activeFund.about.homePage}</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          ) : (
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
              {activeFund.about.homePage}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          {[
            { label: 'Asset Class', value: activeFund.about.assetClass },
            { label: 'Focus', value: activeFund.about.focus },
            { label: 'Expense Ratio', value: `${activeFund.about.expenseRatioPct.toFixed(2)}%` },
            { label: 'Inception Date', value: activeFund.about.inceptionDate },
            { label: 'Issuer / Brand', value: activeFund.about.issuer },
            { label: 'Index Tracked', value: activeFund.about.indexTracked },
            { label: 'Exchange / Venue', value: activeFund.exchange },
            { label: 'Structure', value: activeFund.instrumentType },
          ].map((row) => (
            <div
              key={row.label}
              className="rounded-[9px] border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-3 py-2.5"
            >
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400">{row.label}</div>
              <div className="font-semibold text-slate-900 dark:text-slate-100 mt-0.5 truncate" title={row.value}>
                {row.value}
              </div>
            </div>
          ))}
        </div>

        {/* Copyable Regulatory Identifiers */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            { key: 'isin', label: 'ISIN', value: activeFund.about.isin },
            {
              key: 'cusip',
              label: activeFund.about.cusipLabel,
              value: activeFund.about.cusipOrAmfi,
            },
            { key: 'figi', label: 'FIGI', value: activeFund.about.figi },
            { key: 'cfi', label: 'CFI Code', value: activeFund.about.cfiCode },
          ].map((idItem) => {
            const copied = copiedIdKey === idItem.key;
            return (
              <div
                key={idItem.key}
                className="rounded-[9px] border border-blue-200 dark:border-blue-900/60 bg-blue-50/50 dark:bg-blue-950/25 px-3 py-2 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="text-[10px] font-mono uppercase text-slate-500 dark:text-slate-400">
                    {idItem.label}
                  </div>
                  <div className="text-xs font-mono font-bold text-slate-900 dark:text-slate-100 truncate">
                    {idItem.value}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopyIdentifier(idItem.key, idItem.value)}
                  aria-label={`Copy ${idItem.label} ${idItem.value}`}
                  className="p-1.5 rounded-[6px] bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:border-[#2563eb] text-slate-600 dark:text-slate-400 hover:text-blue-600 dark:text-blue-400 cursor-pointer shrink-0"
                >
                  {copied ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            );
          })}
        </div>

        {/* Mandate Description */}
        <div className="rounded-[10px] border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5">
          <p
            className={`text-xs text-slate-700 dark:text-slate-300 leading-relaxed ${
              showFullAbout ? '' : 'line-clamp-3'
            }`}
          >
            {activeFund.about.description}
          </p>
          <button
            type="button"
            onClick={() => setShowFullAbout((p) => !p)}
            className="mt-2 text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
          >
            {showFullAbout ? 'Show less mandate detail' : 'Read full mandate description'}
          </button>
        </div>
      </section>

      {/* ROW 8: FUND MANAGER + VALIDATION RATIOS & HEAT MAP */}
      <div
        id="ind-deep"
        data-testid="individual-section-deep-analytics"
        className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5"
      >
        <FundDeepAnalyticsPanels fund={activeFund} />
      </div>
        </div>
      )}
    </div>
  );
};
