import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Layers,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import {
  apiFetch,
  fetchPortfolioXray,
  isJsonResponse,
  type V1PortfolioXrayPosition,
  type V1PortfolioXrayResponse,
} from '../services/financiaApiClient';
import { SCREENER_FUNDS } from '../utils/screenerEngine';
import { computePortfolioXray } from '../utils/portfolioXrayEngine';
import { classifySebi2026Scheme } from '../utils/sebiTaxonomyEngine';
import { getFundIntelligence } from '../utils/fundIntelligenceEngine';
import { loadStoredAuthSession } from '../utils/authEngine';
import { evaluatePortfolioLedger, type PortfolioTransaction } from '../utils/portfolioLedgerEngine';
import { AiResearchCopilotPanel } from './AiResearchCopilotPanel';

export interface PortfolioXrayPanelProps {
  onXrayUpdate?: (response: V1PortfolioXrayResponse | null) => void;
}

interface EditablePositionRow {
  schemeCode: string;
  schemeName: string;
  amc: string;
  category: string;
  expenseRatioPct: number;
  marketValueInr: number;
}

const DEFAULT_SAMPLE_BASKET: EditablePositionRow[] = [
  {
    schemeCode: 'PPFAS',
    schemeName: 'Parag Parikh Flexi Cap Fund Direct Growth',
    amc: 'PPFAS Mutual Fund',
    category: 'Flexi Cap',
    expenseRatioPct: 0.63,
    marketValueInr: 600_000,
  },
  {
    schemeCode: 'HDFCMID',
    schemeName: 'HDFC Mid-Cap Opportunities Fund Direct Growth',
    amc: 'HDFC Mutual Fund',
    category: 'Mid Cap',
    expenseRatioPct: 0.77,
    marketValueInr: 400_000,
  },
  {
    schemeCode: 'QUANTSC',
    schemeName: 'Quant Small Cap Fund Direct Growth',
    amc: 'Quant Mutual Fund',
    category: 'Small Cap',
    expenseRatioPct: 0.64,
    marketValueInr: 250_000,
  },
];

const ASSET_COLORS: Record<string, string> = {
  'Large Cap': '#2563eb',
  'Mid Cap': '#059669',
  'Small Cap': '#7c3aed',
  Debt: '#0891b2',
  'Gold / Commodities': '#d97706',
  'REITs / InvITs': '#0d9488',
  'Cash & Equivalents': '#64748b',
  'Other / Undisclosed': '#cbd5e1',
};

function formatInr(value: number): string {
  return `₹${Math.round(value).toLocaleString('en-IN')}`;
}

export const PortfolioXrayPanel: React.FC<PortfolioXrayPanelProps> = ({
  onXrayUpdate,
}) => {
  const [positions, setPositions] = useState<EditablePositionRow[]>(DEFAULT_SAMPLE_BASKET);
  const [selectedAddSymbol, setSelectedAddSymbol] = useState<string>('NIPSMALL');
  const [passiveBenchmarkTer, setPassiveBenchmarkTer] = useState<number>(0.15);
  const [loading, setLoading] = useState<boolean>(false);
  const [serverResponse, setServerResponse] = useState<V1PortfolioXrayResponse | null>(null);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [dataSourceLabel, setDataSourceLabel] = useState<string>('Sample Indian MF Basket');

  // Hydrate from signed-in Portfolio Ledger via accurate FIFO holding valuation
  const syncFromPortfolioLedger = useCallback(
    async (isCancelled?: () => boolean) => {
      const session = loadStoredAuthSession();
      if (!session?.token) return;
      try {
        const res = await apiFetch('/api/portfolio-ledger', {
          headers: { Authorization: `Bearer ${session.token}` },
        });
        if (!res.ok || !isJsonResponse(res) || isCancelled?.()) return;
        const payload = (await res.json()) as { transactions?: PortfolioTransaction[] } | null;
        if (!payload?.transactions || payload.transactions.length === 0 || isCancelled?.()) return;

        const evalRes = evaluatePortfolioLedger(payload.transactions);
        if (!evalRes.valid || evalRes.holdings.length === 0) return;

        const liveRows: EditablePositionRow[] = evalRes.holdings
          .filter((h) => h.unitsHeld > 0 && h.currentValueInr > 0)
          .map((h) => {
            const code = h.schemeCode.trim().toUpperCase();
            const match = SCREENER_FUNDS.find(
              (f) => f.symbol.toUpperCase() === code || (f.amfiCode && f.amfiCode.toUpperCase() === code)
            );
            return {
              schemeCode: code,
              schemeName: h.schemeName || match?.name || code,
              amc: match?.about?.issuer || 'AMFI Registered AMC',
              category: match?.subCategory || h.assetClass || match?.category || 'Equity',
              expenseRatioPct: match?.about?.expenseRatioPct ?? 0.65,
              marketValueInr: Math.round(h.currentValueInr),
            };
          });

        if (liveRows.length > 0 && !isCancelled?.()) {
          setPositions(liveRows);
          setDataSourceLabel('Synced from Portfolio Ledger (FIFO)');
        }
      } catch {
        // Keep sample basket silently when ledger is unavailable
      }
    },
    []
  );

  useEffect(() => {
    let active = true;
    void syncFromPortfolioLedger(() => !active);
    return () => {
      active = false;
    };
  }, [syncFromPortfolioLedger]);

  // Local instant fallback calculation while backend batch API responds
  const localFallbackResponse = useMemo<V1PortfolioXrayResponse>(() => {
    const schemeInputs = positions
      .filter((p) => p.marketValueInr > 0)
      .map((p) => {
        const match = SCREENER_FUNDS.find(
          (f) => f.symbol.toUpperCase() === p.schemeCode.toUpperCase()
        );
        const intel = match ? getFundIntelligence(match) : null;
        return {
          schemeCode: p.schemeCode,
          schemeName: p.schemeName,
          amc: p.amc,
          category: p.category,
          marketValueInr: p.marketValueInr,
          expenseRatioPct: p.expenseRatioPct,
          monthEnd: '2026-03-31',
          holdings: (intel?.topHoldings ?? []).map((h) => ({
            isin: null,
            securityName: h.name,
            sector: h.sector,
            assetClass: p.category,
            weightPct: h.weightPct,
          })),
        };
      });

    const xray = computePortfolioXray({
      schemes: schemeInputs,
      passiveBenchmarkTerPct: passiveBenchmarkTer,
    });

    return {
      xray,
      stressAlerts: [],
      sebi2026Audits: schemeInputs.map((s) => ({
        schemeCode: s.schemeCode,
        schemeName: s.schemeName,
        taxonomy: classifySebi2026Scheme({
          schemeName: s.schemeName,
          category: s.category,
          amc: s.amc,
        }),
      })),
      missingSchemeCodes: [],
      generatedAtUtc: new Date().toISOString(),
    };
  }, [positions, passiveBenchmarkTer]);

  const runBatchXray = useCallback(async () => {
    const valid: V1PortfolioXrayPosition[] = positions
      .filter((p) => p.marketValueInr > 0 && p.schemeCode.trim())
      .map((p) => ({
        schemeCode: p.schemeCode,
        marketValueInr: p.marketValueInr,
        schemeName: p.schemeName,
        amc: p.amc,
        category: p.category,
        expenseRatioPct: p.expenseRatioPct,
      }));
    if (valid.length === 0) {
      setServerResponse(null);
      return;
    }
    setLoading(true);
    try {
      const res = await fetchPortfolioXray({
        positions: valid,
        passiveBenchmarkTerPct: passiveBenchmarkTer,
      });
      if (res) {
        setServerResponse(res);
      }
    } finally {
      setLoading(false);
    }
  }, [positions, passiveBenchmarkTer]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void runBatchXray();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [runBatchXray]);

  const activeResponse = serverResponse ?? localFallbackResponse;
  const { xray, stressAlerts } = activeResponse;

  useEffect(() => {
    onXrayUpdate?.(activeResponse);
  }, [activeResponse, onXrayUpdate]);

  const availableAddFunds = useMemo(() => {
    const taken = new Set(positions.map((p) => p.schemeCode.toUpperCase()));
    return SCREENER_FUNDS.filter((f) => !taken.has(f.symbol.toUpperCase()));
  }, [positions]);

  const handleAddScheme = () => {
    const fund = SCREENER_FUNDS.find(
      (f) => f.symbol.toUpperCase() === selectedAddSymbol.toUpperCase()
    );
    if (!fund) return;
    if (positions.some((p) => p.schemeCode.toUpperCase() === fund.symbol.toUpperCase())) return;
    setPositions((prev) => [
      ...prev,
      {
        schemeCode: fund.symbol.toUpperCase(),
        schemeName: fund.name,
        amc: fund.about?.issuer || 'AMFI Registered AMC',
        category: fund.subCategory || fund.category,
        expenseRatioPct: fund.about?.expenseRatioPct ?? 0.65,
        marketValueInr: 200_000,
      },
    ]);
    setDataSourceLabel('Custom Research Basket');
  };

  const handleUpdateValue = (code: string, nextVal: number) => {
    setPositions((prev) =>
      prev.map((p) =>
        p.schemeCode === code ? { ...p, marketValueInr: Math.max(0, nextVal) } : p
      )
    );
  };

  const handleRemoveScheme = (code: string) => {
    setPositions((prev) => prev.filter((p) => p.schemeCode !== code));
  };

  const elevatedStressCount = stressAlerts.filter(
    (s) => s.assessment.tier === 'Elevated Illiquidity'
  ).length;

  const aiPortfolioSummary = useMemo(() => {
    const schemePart = positions
      .slice(0, 6)
      .map((p) => `${p.schemeName} (${p.schemeCode}: ₹${Math.round(p.marketValueInr).toLocaleString('en-IN')}, TER ${p.expenseRatioPct.toFixed(2)}%)`)
      .join('; ');
    const amcPart = xray.amcConcentration
      .slice(0, 4)
      .map((a) => `${a.amc}: ${a.weightPct.toFixed(1)}%`)
      .join(', ');
    return `Weighted TER: ${xray.weightedTerPct.toFixed(2)}% | Eff. Holdings: ${xray.effectiveHoldingsCount.toFixed(1)} | AMC Mix: ${amcPart} | Positions: ${schemePart}`;
  }, [positions, xray]);

  return (
    <div data-testid="portfolio-xray-panel" className="space-y-6">
      {/* Header & Basket Editor */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <Layers className="w-4 h-4 text-slate-700 dark:text-slate-300" />
              <span>Institutional Portfolio X-Ray &amp; Look-Through Engine</span>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {dataSourceLabel}
              <span className="mx-2">·</span>
              ISIN-level cross-fund deduplication without scaling partial disclosures
              {xray.oldestDataAsOf && (
                <>
                  <span className="mx-2">·</span>
                  <span className="tabular-nums">Oldest disclosure: {xray.oldestDataAsOf}</span>
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Select fund to add to X-Ray basket"
              value={selectedAddSymbol}
              onChange={(e) => setSelectedAddSymbol(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-800 dark:text-slate-200"
            >
              {availableAddFunds.slice(0, 40).map((f) => (
                <option key={f.symbol} value={f.symbol}>
                  {f.symbol} — {f.name.slice(0, 38)}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleAddScheme}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-900 dark:border-slate-100 bg-slate-900 dark:bg-slate-100 px-3 py-1.5 text-xs font-semibold text-white dark:text-slate-900 hover:opacity-90 transition-opacity"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Scheme
            </button>
            <button
              type="button"
              onClick={() => {
                void syncFromPortfolioLedger();
                void runBatchXray();
              }}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {/* Editable Scheme Holdings Row Strip */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {positions.map((pos) => (
            <div
              key={pos.schemeCode}
              className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 px-3 py-2.5"
            >
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {pos.schemeCode}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {pos.schemeName}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-xs text-slate-400">₹</span>
                <input
                  type="number"
                  min={0}
                  step={25000}
                  aria-label={`${pos.schemeCode} market value INR`}
                  value={pos.marketValueInr}
                  onChange={(e) => handleUpdateValue(pos.schemeCode, Number(e.target.value || 0))}
                  className="w-24 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-right text-xs font-medium tabular-nums text-slate-900 dark:text-slate-100"
                />
                {positions.length > 1 && (
                  <button
                    type="button"
                    aria-label={`Remove ${pos.schemeCode}`}
                    onClick={() => handleRemoveScheme(pos.schemeCode)}
                    className="p-1 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 4-Metric Institutional KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Total Analyzed Value
          </div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">
            {formatInr(xray.totalValueInr)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {xray.schemeCount} schemes · {xray.overlappingSecuritiesCount} overlapping ISINs
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Look-Through Coverage
          </div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">
            {xray.disclosureCoveragePct.toFixed(1)}%
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {xray.undisclosedPortfolioPct.toFixed(1)}% explicitly held in Other / Undisclosed
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Effective Holdings (N_eff)
          </div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">
            {xray.effectiveHoldingsCount.toFixed(1)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            Look-through HHI: {xray.lookThroughHhi.toFixed(1)} ({xray.totalUniqueSecurities} unique)
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Weighted TER &amp; 10Y Drag
            </span>
            <label className="text-[11px] text-slate-400 flex items-center gap-1">
              <span>vs</span>
              <input
                type="number"
                step={0.05}
                min={0}
                max={2}
                value={passiveBenchmarkTer}
                onChange={(e) => setPassiveBenchmarkTer(Number(e.target.value || 0.15))}
                className="w-12 rounded border border-slate-200 dark:border-slate-700 bg-transparent px-1 text-right tabular-nums text-slate-700 dark:text-slate-300"
              />
              <span>%</span>
            </label>
          </div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">
            {xray.weightedTerPct.toFixed(2)}%
          </div>
          <div className="mt-1 text-xs text-amber-700 dark:text-amber-400 tabular-nums">
            1Y: {formatInr(xray.projected1YFeeDragInr)} · 10Y: {formatInr(xray.projected10YFeeDragInr)}
          </div>
        </div>
      </div>

      {/* Regulatory & Concentration Warnings */}
      {(xray.amcConcentrationAlertCount > 0 ||
        xray.sameAmcOverlapWarnings.length > 0 ||
        elevatedStressCount > 0) && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/25 p-4 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">
            <ShieldAlert className="w-4 h-4" />
            <span>Concentration &amp; SEBI 2026 Risk Disclosures</span>
          </div>
          <ul className="space-y-1 text-xs text-amber-900 dark:text-amber-200">
            {xray.amcConcentration
              .filter((a) => a.exceeds35Pct)
              .map((a) => (
                <li key={a.amcKey} className="tabular-nums">
                  • AMC Concentration Alert: <strong>{a.amc}</strong> accounts for{' '}
                  <strong>{a.weightPct.toFixed(1)}%</strong> ({formatInr(a.valueInr)}) — exceeds the
                  35% single-AMC concentration threshold.
                </li>
              ))}
            {xray.sameAmcOverlapWarnings.map((w) => (
              <li key={`${w.schemeACode}-${w.schemeBCode}`} className="tabular-nums">
                • SEBI 2026 Overlap Guardrail: <strong>{w.schemeACode}</strong> vs{' '}
                <strong>{w.schemeBCode}</strong> share <strong>{w.overlapPct.toFixed(1)}%</strong>{' '}
                overlap within {w.amcA} (50% cap).
              </li>
            ))}
            {stressAlerts
              .filter((s) => s.assessment.tier === 'Elevated Illiquidity')
              .map((s) => (
                <li key={s.schemeCode} className="tabular-nums">
                  • Liquidity Stress Disclosure: <strong>{s.schemeName}</strong> requires{' '}
                  <strong>{s.assessment.daysToLiquidate50PctStressed.toFixed(1)} days</strong> to
                  liquidate 50% under stressed volumes ({s.assessment.top20ImpactCostBps.toFixed(1)}{' '}
                  bps impact cost).
                </li>
              ))}
          </ul>
        </div>
      )}

      {/* True Asset Split Horizontal Bar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            True Look-Through Asset Split
          </h3>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Partial scheme disclosures are never rescaled to 100%
          </span>
        </div>

        <div className="h-3.5 w-full rounded-full overflow-hidden flex bg-slate-100 dark:bg-slate-800">
          {xray.assetSplit.map((slice) => (
            <div
              key={slice.label}
              title={`${slice.label}: ${slice.weightPct.toFixed(2)}% (${formatInr(slice.valueInr)})`}
              style={{
                width: `${Math.max(0.5, slice.weightPct)}%`,
                backgroundColor: ASSET_COLORS[slice.label] ?? '#94a3b8',
              }}
            />
          ))}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
          {xray.assetSplit.map((slice) => (
            <div key={slice.label} className="flex items-start gap-2 text-xs">
              <span
                className="mt-1 h-2.5 w-2.5 rounded-sm shrink-0"
                style={{ backgroundColor: ASSET_COLORS[slice.label] ?? '#94a3b8' }}
              />
              <div className="min-w-0">
                <div className="font-medium text-slate-800 dark:text-slate-200 truncate">
                  {slice.label}
                </div>
                <div className="text-slate-500 dark:text-slate-400 tabular-nums">
                  {slice.weightPct.toFixed(2)}% · {formatInr(slice.valueInr)}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Main Analytical Grid: Top-25 ISIN Table + Sector & AMC Exposure */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Top-25 Underlying Look-Through Holdings */}
        <div className="lg:col-span-8 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-100 dark:border-slate-800">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Top-25 Underlying Holdings (ISIN Look-Through)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Click any security row to inspect contributing mutual fund schemes
              </p>
            </div>
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 tabular-nums">
              Showing {xray.topHoldings.length} of {xray.totalUniqueSecurities}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="px-4 py-2.5 font-semibold">Security / ISIN</th>
                  <th className="px-3 py-2.5 font-semibold">Normalized Sector</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Funds</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Eff. Weight</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Eff. Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {xray.topHoldings.map((h) => {
                  const isOpen = expandedKey === h.key;
                  return (
                    <React.Fragment key={h.key}>
                      <tr
                        onClick={() => setExpandedKey(isOpen ? null : h.key)}
                        className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                      >
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-2">
                            {isOpen ? (
                              <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            )}
                            <div>
                              <div className="font-medium text-slate-900 dark:text-slate-100">
                                {h.securityName}
                              </div>
                              <div className="text-[11px] font-mono text-slate-400">
                                {h.isin ?? 'Unfiled ISIN'}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300">
                          {h.normalizedSector}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          <span
                            className={
                              h.contributingSchemesCount >= 2
                                ? 'font-semibold text-blue-700 dark:text-blue-400'
                                : 'text-slate-500 dark:text-slate-400'
                            }
                          >
                            {h.contributingSchemesCount}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                          {h.effectiveWeightPct.toFixed(2)}%
                        </td>
                        <td className="px-4 py-2.5 text-right font-medium text-slate-700 dark:text-slate-300 tabular-nums">
                          {formatInr(h.effectiveValueInr)}
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="bg-slate-50/80 dark:bg-slate-950/50">
                          <td colSpan={5} className="px-9 py-2.5">
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                              Contributing Schemes Breakdown
                            </div>
                            <div className="space-y-1">
                              {h.contributors.map((c) => (
                                <div
                                  key={c.schemeCode}
                                  className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums"
                                >
                                  <span className="text-slate-700 dark:text-slate-300">
                                    <strong>{c.schemeCode}</strong> · {c.schemeName}
                                  </span>
                                  <span className="text-slate-500 dark:text-slate-400">
                                    {c.weightInSchemePct.toFixed(2)}% in fund →{' '}
                                    <strong className="text-slate-900 dark:text-slate-100">
                                      {c.effectiveWeightPct.toFixed(2)}%
                                    </strong>{' '}
                                    ({formatInr(c.effectiveValueInr)})
                                  </span>
                                </div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Right Column: Normalized Sector Breakdown & AMC Concentration */}
        <div className="lg:col-span-4 space-y-5">
          {/* Normalized Sector Breakdown */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Normalized Sector Exposure
            </h3>
            <div className="space-y-2.5">
              {xray.sectorBreakdown.slice(0, 9).map((sec) => (
                <div key={sec.label} className="space-y-1">
                  <div className="flex justify-between text-xs tabular-nums">
                    <span className="text-slate-700 dark:text-slate-300 truncate pr-2">
                      {sec.label}
                    </span>
                    <span className="font-semibold text-slate-900 dark:text-slate-100 shrink-0">
                      {sec.weightPct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        sec.label === 'Other / Undisclosed'
                          ? 'bg-slate-400 dark:bg-slate-600'
                          : 'bg-blue-600 dark:bg-blue-500'
                      }`}
                      style={{ width: `${Math.min(100, Math.max(2, sec.weightPct))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* AMC Concentration */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                AMC Concentration
              </h3>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Alert &gt; 35%
              </span>
            </div>
            <div className="space-y-2.5">
              {xray.amcConcentration.map((amc) => (
                <div
                  key={amc.amcKey}
                  className="flex items-center justify-between gap-2 text-xs tabular-nums"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-slate-800 dark:text-slate-200 truncate">
                      {amc.amc}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {amc.schemesCount} {amc.schemesCount === 1 ? 'scheme' : 'schemes'} ·{' '}
                      {formatInr(amc.valueInr)}
                    </div>
                  </div>
                  <div
                    className={`font-semibold shrink-0 flex items-center gap-1 ${
                      amc.exceeds35Pct
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    {amc.exceeds35Pct && <AlertTriangle className="w-3.5 h-3.5" />}
                    <span>{amc.weightPct.toFixed(1)}%</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* AI Portfolio X-Ray Copilot */}
      <AiResearchCopilotPanel
        variant="portfolio"
        portfolioName={`X-Ray Portfolio (${positions.length} schemes)`}
        totalNetWorth={xray.totalValueInr}
        holdingsSummary={aiPortfolioSummary}
      />

      {/* Compliance Footer */}
      <p className="text-[11px] text-slate-500 dark:text-slate-400">
        Portfolio X-Ray aggregates disclosed scheme holdings strictly by ISIN (normalized name fallback when unfiled) without rescaling partial disclosures to 100%. For informational research only — not SEBI-registered investment advice.
      </p>
    </div>
  );
};
