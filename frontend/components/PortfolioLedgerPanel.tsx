import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRightLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Download,
  FileSpreadsheet,
  FileText,
  Layers,
  Lock,
  Plus,
  RefreshCw,
  Scissors,
  ShieldCheck,
  Trash2,
  TrendingDown,
  Upload,
  X,
} from 'lucide-react';
import { loadStoredAuthSession } from '../utils/authEngine.ts';
import { SCREENER_FUNDS } from '../utils/screenerEngine.ts';
import {
  evaluatePortfolioLedger,
  parsePortfolioCsv,
  type PortfolioAssetClass,
  type PortfolioTransaction,
  type PortfolioTxType,
} from '../utils/portfolioLedgerEngine.ts';
import {
  buildCashflowsFromTransactions,
  calculateXirr,
} from '../utils/xirrEngine.ts';
import {
  evaluatePortfolioTaxAndExitLoad,
  TAX_AND_EXIT_LOAD_DISCLAIMER,
} from '../utils/taxAndExitLoadEngine.ts';
import {
  buildScheduleCgHarvestCsv,
  evaluateTaxHarvestingAndSwitchPlan,
} from '../utils/taxHarvestingEngine.ts';
import { PortfolioBenchmarkCard } from './PortfolioBenchmarkCard.tsx';
import type { LedgerTransaction as CasLedgerTransaction } from '../features/portfolio/portfolioLedgerEngine.ts';
import { apiFetch, isJsonResponse } from '../services/financiaApiClient';

const CasPdfUploadCard = lazy(() =>
  import('../features/portfolio/CasPdfUploadCard.tsx').then((m) => ({
    default: m.CasPdfUploadCard,
  }))
);

function makeLedgerIdempotencyKey(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${random}`;
}

function mapCasTxTypeToLedgerType(txType: CasLedgerTransaction['txType']): PortfolioTxType {
  switch (txType) {
    case 'SIP':
      return 'sip';
    case 'BUY':
    case 'SWITCH_IN':
    case 'DIVIDEND':
      return 'lump_sum';
    case 'SELL':
    case 'SWITCH_OUT':
      return 'redemption';
    default:
      return 'lump_sum';
  }
}

function mapCasAssetClassToLedgerAssetClass(
  assetClass: CasLedgerTransaction['assetClass']
): PortfolioAssetClass {
  if (assetClass === 'Global ETF') return 'International';
  return assetClass;
}

interface PortfolioLedgerPanelProps {
  onJumpToAnalysis?: (ticker: string) => void;
  onOpenHoldingsVisualizer?: () => void;
}

const SAMPLE_CSV_TEMPLATE = [
  'date,scheme_code,scheme_name,asset_class,type,units,nav,amount,notes',
  '2024-01-10,PPFAS,Parag Parikh Flexi Cap Direct Growth,Equity,sip,,65.50,15000,Monthly SIP',
  '2024-05-10,PPFAS,Parag Parikh Flexi Cap Direct Growth,Equity,sip,,72.10,15000,Monthly SIP',
  '2024-09-10,GOLDBEES,Nippon India ETF Gold BeES,Gold,lump_sum,200,61.25,,Gold hedge',
].join('\n');

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function formatInr(value: number, decimals = 2): string {
  const abs = Math.abs(value);
  const formatted = abs.toLocaleString('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return `${value < 0 ? '-' : ''}₹${formatted}`;
}

function inferAssetClassFromCategory(category: string, name: string): PortfolioAssetClass {
  const combined = `${category} ${name}`.toLowerCase();
  if (combined.includes('gold') || combined.includes('silver') || combined.includes('bullion')) {
    return 'Gold';
  }
  if (combined.includes('commod')) return 'Commodity';
  if (combined.includes('debt') || combined.includes('gilt') || combined.includes('liquid') || combined.includes('bond')) {
    return 'Debt';
  }
  if (combined.includes('hybrid') || combined.includes('balanced') || combined.includes('sif')) {
    return 'Hybrid';
  }
  if (combined.includes('us ') || combined.includes('nasdaq') || combined.includes('s&p') || combined.includes('global')) {
    return 'International';
  }
  return 'Equity';
}

export const PortfolioLedgerPanel: React.FC<PortfolioLedgerPanelProps> = ({
  onJumpToAnalysis,
  onOpenHoldingsVisualizer,
}) => {
  const [authToken, setAuthToken] = useState<string | null>(() => loadStoredAuthSession()?.token ?? null);
  const [transactions, setTransactions] = useState<PortfolioTransaction[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  // Active drawer: null | 'buy' | 'redemption' | 'csv' | 'cas_pdf'
  const [activeDrawer, setActiveDrawer] = useState<'buy' | 'redemption' | 'csv' | 'cas_pdf' | null>(null);
  const [expandedScheme, setExpandedScheme] = useState<string | null>(null);

  // Single Transaction Form State
  const [txType, setTxType] = useState<PortfolioTxType>('sip');
  const [schemeCode, setSchemeCode] = useState<string>('PPFAS');
  const [schemeName, setSchemeName] = useState<string>('Parag Parikh Flexi Cap Direct Growth');
  const [assetClass, setAssetClass] = useState<PortfolioAssetClass>('Equity');
  const [txDate, setTxDate] = useState<string>(getTodayIso());
  const [txNav, setTxNav] = useState<string>('84.20');
  const [txAmountInr, setTxAmountInr] = useState<string>('10000');
  const [txUnits, setTxUnits] = useState<string>('');
  const [txNotes, setTxNotes] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);

  // CSV Import Drawer State
  const [csvText, setCsvText] = useState<string>('');
  const [importingCsv, setImportingCsv] = useState<boolean>(false);

  const valuationDateIso = useMemo(() => getTodayIso(), []);

  // Live AMFI SQLite batch mark-to-market NAV cache for all 11,500+ Indian schemes
  const [liveAmfiNavs, setLiveAmfiNavs] = useState<Record<string, { nav: number; navDate: string | null }>>({});
  const [amfiSyncMeta, setAmfiSyncMeta] = useState<{ resolved: number; total: number } | null>(null);

  const uniqueSchemesPayload = useMemo(() => {
    const codeSet = new Set<string>();
    const isins: Record<string, string> = {};
    for (const t of transactions) {
      const code = t.schemeCode.trim().toUpperCase();
      if (!code) continue;
      codeSet.add(code);
      if (!isins[code] && t.notes) {
        const match = t.notes.toUpperCase().match(/\b(IN[A-Z0-9]{10})\b/);
        if (match) isins[code] = match[1];
      }
    }
    const codes = Array.from(codeSet).sort();
    return { key: `${codes.join(',')}|${Object.values(isins).sort().join(',')}`, codes, isins };
  }, [transactions]);

  useEffect(() => {
    if (uniqueSchemesPayload.codes.length === 0) {
      setLiveAmfiNavs({});
      setAmfiSyncMeta(null);
      return;
    }
    const controller = new AbortController();
    apiFetch('/api/funds/batch-nav', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        codes: uniqueSchemesPayload.codes,
        isins: uniqueSchemesPayload.isins,
      }),
      signal: controller.signal,
    })
      .then((res) => (res.ok && isJsonResponse(res) ? res.json() : null))
      .then(
        (
          data: {
            navs?: Record<string, { nav: number; navDate: string | null }>;
            resolvedCount?: number;
            requestedCount?: number;
          } | null
        ) => {
          if (!data || !data.navs) return;
          setLiveAmfiNavs(data.navs);
          setAmfiSyncMeta({
            resolved: data.resolvedCount ?? Object.keys(data.navs).length,
            total: data.requestedCount ?? uniqueSchemesPayload.codes.length,
          });
        }
      )
      .catch(() => {
        // Fallback silently to SCREENER_FUNDS catalog NAVs if batch lookup fails or is aborted
      });
    return () => controller.abort();
  }, [uniqueSchemesPayload]);

  // Build Latest NAV lookup merging verified 11,500+ SQLite AMFI NAVs over core SCREENER_FUNDS catalog
  // with an institutional 0.2x–5.0x MTM sanity guard to prevent unadjusted split/seed anomalies
  const { latestNavByScheme, verifiedAmfiMtmCount } = useMemo(() => {
    const lastTxNavByScheme: Record<string, number> = {};
    for (const tx of transactions) {
      const code = tx.schemeCode.trim().toUpperCase();
      if (code && Number.isFinite(tx.nav) && tx.nav > 0) {
        lastTxNavByScheme[code] = tx.nav;
      }
    }

    const map: Record<string, number> = {};
    for (const f of SCREENER_FUNDS) {
      map[f.symbol.toUpperCase()] = f.price;
      if (f.amfiCode) map[f.amfiCode.toUpperCase()] = f.price;
    }

    let verifiedCount = 0;
    for (const [code, entry] of Object.entries(liveAmfiNavs)) {
      const upper = code.toUpperCase();
      if (!Number.isFinite(entry.nav) || entry.nav <= 0) continue;
      const refNav = lastTxNavByScheme[upper];
      if (refNav && (entry.nav < refNav * 0.2 || entry.nav > refNav * 5.0)) {
        // Quarantine anomalous NAV deviation (e.g. unadjusted face-value split or seed mismatch)
        continue;
      }
      map[upper] = entry.nav;
      verifiedCount++;
    }
    return { latestNavByScheme: map, verifiedAmfiMtmCount: verifiedCount };
  }, [liveAmfiNavs, transactions]);

  const fetchLedger = useCallback(async () => {
    const session = loadStoredAuthSession();
    const token = session?.token ?? null;
    setAuthToken(token);
    if (!token) {
      setTransactions([]);
      return;
    }
    setLoading(true);
    setServerError(null);
    try {
      const res = await apiFetch('/api/portfolio-ledger', {
        headers: { Authorization: `Bearer ${token}` },
        credentials: 'include',
      });
      if (res.status === 401) {
        setAuthToken(null);
        setTransactions([]);
        return;
      }
      if (!res.ok || !isJsonResponse(res)) {
        const err = (isJsonResponse(res) ? await res.json().catch(() => ({})) : {}) as { error?: string };
        throw new Error(err.error || 'Failed to load portfolio ledger.');
      }
      const data = (await res.json()) as { transactions?: PortfolioTransaction[] };
      setTransactions(Array.isArray(data.transactions) ? data.transactions : []);
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Unable to reach portfolio ledger service.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchLedger();
  }, [fetchLedger]);

  // Evaluate FIFO holdings, Portfolio XIRR, Scheme XIRRs, and Indian Tax/Exit-Load status
  const evaluation = useMemo(
    () => evaluatePortfolioLedger(transactions, latestNavByScheme),
    [transactions, latestNavByScheme]
  );

  const portfolioXirr = useMemo(() => {
    if (transactions.length === 0) return null;
    const cfs = buildCashflowsFromTransactions(
      transactions,
      evaluation.totals.totalCurrentValueInr,
      valuationDateIso
    );
    return calculateXirr(cfs);
  }, [transactions, evaluation.totals.totalCurrentValueInr, valuationDateIso]);

  const schemeXirrMap = useMemo(() => {
    const out: Record<string, ReturnType<typeof calculateXirr>> = {};
    for (const h of evaluation.holdings) {
      const cfs = buildCashflowsFromTransactions(
        h.transactions,
        h.currentValueInr,
        valuationDateIso
      );
      out[h.schemeCode] = calculateXirr(cfs);
    }
    return out;
  }, [evaluation.holdings, valuationDateIso]);

  const taxSummary = useMemo(() => {
    const exitLoadOverrides: Record<string, number> = {};
    for (const f of SCREENER_FUNDS) {
      if (f.instrumentType === 'ETF' || f.category.toLowerCase().includes('liquid')) {
        exitLoadOverrides[f.symbol.toUpperCase()] = 0;
      }
    }
    return evaluatePortfolioTaxAndExitLoad(evaluation.holdings, valuationDateIso, {
      exitLoadDaysByScheme: exitLoadOverrides,
    });
  }, [evaluation.holdings, valuationDateIso]);

  const taxHarvestReport = useMemo(
    () => evaluateTaxHarvestingAndSwitchPlan(evaluation.holdings, taxSummary),
    [evaluation.holdings, taxSummary]
  );

  const handleDownloadScheduleCgCsv = useCallback(() => {
    const csv = buildScheduleCgHarvestCsv(taxHarvestReport);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `financia-schedule-cg-harvest-${valuationDateIso}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
    setStatusBanner(`Exported Schedule CG & Tax-Harvesting CSV (${valuationDateIso}).`);
  }, [taxHarvestReport, valuationDateIso]);

  const csvPreview = useMemo(() => {
    if (!csvText.trim()) return null;
    return parsePortfolioCsv(csvText);
  }, [csvText]);

  const openTransactionDrawer = (mode: 'buy' | 'redemption') => {
    setServerError(null);
    setStatusBanner(null);
    setActiveDrawer(mode);
    if (mode === 'redemption') {
      setTxType('redemption');
      const firstHolding = evaluation.holdings[0];
      if (firstHolding) {
        setSchemeCode(firstHolding.schemeCode);
        setSchemeName(firstHolding.schemeName);
        setAssetClass(firstHolding.assetClass);
        setTxNav(String(firstHolding.latestNav));
        setTxUnits(String(Number((firstHolding.unitsHeld / 2).toFixed(4))));
        setTxAmountInr('');
      }
    } else {
      setTxType('sip');
      const defaultFund = SCREENER_FUNDS.find((f) => f.symbol === 'PPFAS') ?? SCREENER_FUNDS[0];
      setSchemeCode(defaultFund.symbol);
      setSchemeName(defaultFund.name);
      setAssetClass(inferAssetClassFromCategory(defaultFund.category, defaultFund.name));
      setTxNav(String(defaultFund.price));
      setTxAmountInr('10000');
      setTxUnits('');
    }
    setTxNotes('');
  };

  const handleSelectCatalogScheme = (symbol: string) => {
    setSchemeCode(symbol);
    const match = SCREENER_FUNDS.find((f) => f.symbol.toUpperCase() === symbol.toUpperCase());
    if (match) {
      setSchemeName(match.name);
      setAssetClass(inferAssetClassFromCategory(match.category, match.name));
      setTxNav(String(match.price));
    } else {
      const held = evaluation.holdings.find((h) => h.schemeCode.toUpperCase() === symbol.toUpperCase());
      if (held) {
        setSchemeName(held.schemeName);
        setAssetClass(held.assetClass);
        setTxNav(String(held.latestNav));
      }
    }
  };

  const handleSubmitTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    const session = loadStoredAuthSession();
    if (!session?.token) {
      setServerError('Please sign in to save portfolio transactions.');
      return;
    }

    setSubmitting(true);
    setServerError(null);
    setStatusBanner(null);

    try {
      const payload: Record<string, unknown> = {
        schemeCode: schemeCode.trim().toUpperCase(),
        schemeName: schemeName.trim(),
        assetClass,
        type: txType,
        date: txDate.trim(),
        nav: Number(txNav),
        notes: txNotes.trim() || undefined,
      };
      if (txUnits.trim()) payload.units = Number(txUnits);
      if (txAmountInr.trim()) payload.amountInr = Number(txAmountInr);

      const res = await apiFetch('/api/portfolio-ledger', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.token}`,
          'Idempotency-Key': makeLedgerIdempotencyKey('ptx'),
        },
        credentials: 'include',
        body: JSON.stringify(payload),
      });

      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        transactions?: PortfolioTransaction[];
      };

      if (!res.ok) {
        throw new Error(body.error || 'Failed to record transaction.');
      }

      if (Array.isArray(body.transactions)) {
        setTransactions(body.transactions);
      } else {
        await fetchLedger();
      }
      setStatusBanner(
        `Logged ${txType.replace('_', ' ').toUpperCase()} for ${schemeCode.trim().toUpperCase()} (${txDate}).`
      );
      setActiveDrawer(null);
      setExpandedScheme(schemeCode.trim().toUpperCase());
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Unable to save transaction.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleImportCsv = async () => {
    const session = loadStoredAuthSession();
    if (!session?.token) {
      setServerError('Please sign in to import CSV transactions.');
      return;
    }
    if (!csvText.trim()) return;

    setImportingCsv(true);
    setServerError(null);
    setStatusBanner(null);

    try {
      const res = await apiFetch('/api/portfolio-ledger/import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.token}`,
          'Idempotency-Key': makeLedgerIdempotencyKey('csv'),
        },
        credentials: 'include',
        body: JSON.stringify({ csv: csvText }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        importedCount?: number;
        skippedDuplicates?: number;
        transactions?: PortfolioTransaction[];
      };

      if (!res.ok) {
        throw new Error(body.error || 'CSV import failed.');
      }

      if (Array.isArray(body.transactions)) {
        setTransactions(body.transactions);
      } else {
        await fetchLedger();
      }
      setStatusBanner(
        `Imported ${body.importedCount ?? 0} transactions (${body.skippedDuplicates ?? 0} duplicates skipped).`
      );
      setCsvText('');
      setActiveDrawer(null);
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Unable to import CSV.');
    } finally {
      setImportingCsv(false);
    }
  };

  const casExistingKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const tx of transactions) {
      keys.add(`${tx.schemeCode.toUpperCase()}|${tx.date}|${Number(tx.units).toFixed(4)}|${Number(tx.nav).toFixed(4)}`);
    }
    return keys;
  }, [transactions]);

  const handleCommitCasTransactions = useCallback(
    async (casTransactions: CasLedgerTransaction[]): Promise<{ added: number; duplicates: number }> => {
      const session = loadStoredAuthSession();
      if (!session?.token) {
        setServerError('Please sign in to commit CAS PDF transactions to your portfolio ledger.');
        throw new Error('Authentication required.');
      }
      setServerError(null);
      setStatusBanner(null);

      const mapped = casTransactions.map((tx) => ({
        schemeCode: tx.symbol.trim().toUpperCase(),
        schemeName: tx.schemeName.trim(),
        assetClass: mapCasAssetClassToLedgerAssetClass(tx.assetClass),
        type: mapCasTxTypeToLedgerType(tx.txType),
        date: tx.tradeDate,
        nav: Number(tx.price),
        units: Number(tx.units),
        amountInr: Number(tx.amount),
        notes: tx.isin ? `CAS PDF (${tx.isin})` : 'Imported from CAS PDF',
      }));

      const res = await apiFetch('/api/portfolio-ledger/import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.token}`,
          'Idempotency-Key': makeLedgerIdempotencyKey('cas'),
        },
        credentials: 'include',
        body: JSON.stringify({ transactions: mapped }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        importedCount?: number;
        skippedDuplicates?: number;
        transactions?: PortfolioTransaction[];
      };

      if (!res.ok) {
        const msg = body.error || 'CAS PDF import failed.';
        setServerError(msg);
        throw new Error(msg);
      }

      if (Array.isArray(body.transactions)) {
        setTransactions(body.transactions);
      } else {
        await fetchLedger();
      }
      const added = body.importedCount ?? 0;
      const duplicates = body.skippedDuplicates ?? 0;
      setStatusBanner(
        `Committed ${added} CAS PDF transaction${added === 1 ? '' : 's'} (${duplicates} duplicate${duplicates === 1 ? '' : 's'} skipped).`
      );
      return { added, duplicates };
    },
    [fetchLedger]
  );

  const handleDeleteTransaction = async (txId: string) => {
    const session = loadStoredAuthSession();
    if (!session?.token) return;
    setServerError(null);
    setStatusBanner(null);

    try {
      const res = await apiFetch(`/api/portfolio-ledger/${encodeURIComponent(txId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${session.token}` },
        credentials: 'include',
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        transactions?: PortfolioTransaction[];
      };
      if (!res.ok) {
        throw new Error(body.error || 'Failed to delete transaction.');
      }
      if (Array.isArray(body.transactions)) {
        setTransactions(body.transactions);
      } else {
        await fetchLedger();
      }
      setStatusBanner('Transaction removed and FIFO lots recalculated.');
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Unable to delete transaction.');
    }
  };

  const handleCsvFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCsvText(reader.result);
      }
    };
    reader.readAsText(file);
  };

  return (
    <div data-testid="portfolio-ledger-panel" className="space-y-5">
      {/* Auth Gate Notice */}
      {!authToken && (
        <div
          data-testid="portfolio-ledger-auth-notice"
          className="rounded-[12px] border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 p-4 flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-3 text-xs text-slate-700 dark:text-slate-300">
            <Lock className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <span>
              <strong className="font-semibold text-slate-900 dark:text-white">
                Private User-Scoped Ledger:
              </strong>{' '}
              Sign in to log Indian MF/ETF SIPs, import CAS CSV statements, and persist FIFO tax lots privately to your account.
            </span>
          </div>
          <button
            type="button"
            onClick={() => void fetchLedger()}
            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:border-blue-500 cursor-pointer whitespace-nowrap"
          >
            Refresh Session
          </button>
        </div>
      )}

      {/* Top KPI Ribbon */}
      <div
        data-testid="portfolio-kpi-ribbon"
        className="grid grid-cols-2 lg:grid-cols-5 gap-3 tabular-nums"
      >
        <div className="rounded-[10px] border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-3.5">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Current Value
          </div>
          <div
            data-testid="kpi-current-value"
            className="text-lg sm:text-xl font-mono font-bold text-slate-900 dark:text-white mt-1"
          >
            {formatInr(evaluation.totals.totalCurrentValueInr, 2)}
          </div>
          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
            {evaluation.totals.activeSchemeCount} active scheme{evaluation.totals.activeSchemeCount === 1 ? '' : 's'}
          </div>
        </div>

        <div className="rounded-[10px] border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-3.5">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Invested Cost Basis (FIFO)
          </div>
          <div
            data-testid="kpi-invested-value"
            className="text-lg sm:text-xl font-mono font-bold text-slate-900 dark:text-white mt-1"
          >
            {formatInr(evaluation.totals.totalInvestedInr, 2)}
          </div>
          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
            {evaluation.totals.transactionCount} ledger entries
          </div>
        </div>

        <div className="rounded-[10px] border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-3.5">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Unrealized P&amp;L
          </div>
          <div
            data-testid="kpi-unrealized-pnl"
            className={`text-lg sm:text-xl font-mono font-bold mt-1 ${
              evaluation.totals.totalUnrealizedPnlInr >= 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {evaluation.totals.totalUnrealizedPnlInr >= 0 ? '+' : ''}
            {formatInr(evaluation.totals.totalUnrealizedPnlInr, 2)}
          </div>
          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
            {evaluation.totals.totalUnrealizedPnlPct >= 0 ? '+' : ''}
            {evaluation.totals.totalUnrealizedPnlPct.toFixed(2)}% · Realized{' '}
            {formatInr(evaluation.totals.totalRealizedPnlInr, 0)}
          </div>
        </div>

        <div className="rounded-[10px] border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-3.5">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Portfolio XIRR
          </div>
          <div
            data-testid="kpi-portfolio-xirr"
            className={`text-lg sm:text-xl font-mono font-bold mt-1 ${
              !portfolioXirr
                ? 'text-slate-400 dark:text-slate-500'
                : (portfolioXirr.xirrPct ?? portfolioXirr.absoluteReturnPct) >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {!portfolioXirr
              ? '—'
              : portfolioXirr.xirrPct !== null
                ? `${portfolioXirr.xirrPct >= 0 ? '+' : ''}${portfolioXirr.xirrPct.toFixed(2)}%`
                : `${portfolioXirr.absoluteReturnPct >= 0 ? '+' : ''}${portfolioXirr.absoluteReturnPct.toFixed(2)}%`}
          </div>
          <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5 truncate">
            {!portfolioXirr
              ? 'Log transactions'
              : portfolioXirr.xirrPct !== null
                ? `Annualized (${portfolioXirr.holdingDays}d)`
                : portfolioXirr.note ?? 'Short horizon'}
          </div>
        </div>

        <div className="rounded-[10px] border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-3.5 col-span-2 lg:col-span-1">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Exit-Load Free
          </div>
          <div
            data-testid="kpi-exit-load-free"
            className="text-lg sm:text-xl font-mono font-bold text-slate-900 dark:text-white mt-1"
          >
            {taxSummary.totals.exitLoadFreePctOfPortfolio.toFixed(1)}%
          </div>
          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
            {formatInr(taxSummary.totals.exitLoadFreeValueInr, 0)} unlocked
          </div>
        </div>
      </div>

      {/* Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="btn-log-purchase"
            disabled={!authToken}
            onClick={() => openTransactionDrawer('buy')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-blue-600 text-white text-xs font-semibold hover:opacity-90 disabled:opacity-40 cursor-pointer transition-opacity"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Log SIP / Purchase</span>
          </button>

          <button
            type="button"
            data-testid="btn-log-redemption"
            disabled={!authToken || evaluation.holdings.length === 0}
            onClick={() => openTransactionDrawer('redemption')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs font-semibold hover:border-amber-500/60 disabled:opacity-40 cursor-pointer transition-colors"
          >
            <TrendingDown className="w-3.5 h-3.5 text-amber-500" />
            <span>Log Redemption</span>
          </button>

          <button
            type="button"
            data-testid="btn-open-csv-import"
            disabled={!authToken}
            onClick={() => {
              setServerError(null);
              setStatusBanner(null);
              setActiveDrawer(activeDrawer === 'csv' ? null : 'csv');
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs font-semibold hover:border-blue-500/60 disabled:opacity-40 cursor-pointer transition-colors"
          >
            <Upload className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>Import CSV</span>
          </button>

          <button
            type="button"
            data-testid="btn-open-cas-pdf-import"
            disabled={!authToken}
            onClick={() => {
              setServerError(null);
              setStatusBanner(null);
              setActiveDrawer(activeDrawer === 'cas_pdf' ? null : 'cas_pdf');
            }}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-semibold disabled:opacity-40 cursor-pointer transition-colors ${
              activeDrawer === 'cas_pdf'
                ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 hover:border-blue-500/60'
            }`}
          >
            <FileText className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>Import CAS PDF</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          {onOpenHoldingsVisualizer && (
            <button
              type="button"
              onClick={onOpenHoldingsVisualizer}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-blue-500/50 cursor-pointer"
            >
              <Layers className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span>Holdings Treemap</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void fetchLedger()}
            disabled={loading}
            aria-label="Sync portfolio ledger"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Sync</span>
          </button>
        </div>
      </div>

      {/* Feedback / Error Banners */}
      {serverError && (
        <div
          role="alert"
          data-testid="portfolio-ledger-error"
          className="rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2"
        >
          <span className="inline-flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {serverError}
          </span>
          <button type="button" onClick={() => setServerError(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {statusBanner && (
        <div
          data-testid="portfolio-ledger-status"
          className="rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/35 px-3.5 py-2.5 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2"
        >
          <span className="inline-flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            {statusBanner}
          </span>
          <button type="button" onClick={() => setStatusBanner(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Drawer 1: Log SIP / Lump-Sum / Redemption */}
      {(activeDrawer === 'buy' || activeDrawer === 'redemption') && (
        <form
          data-testid="portfolio-tx-form"
          onSubmit={handleSubmitTransaction}
          className="rounded-[12px] border border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-900/90 p-4 sm:p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-display font-semibold text-slate-900 dark:text-white">
                {activeDrawer === 'redemption'
                  ? 'Log Partial / Full Redemption (FIFO)'
                  : 'Log SIP or Lump-Sum Purchase'}
              </h4>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Indian MF 4-decimal unit precision (Decimal.js Banker&apos;s Rounding). Record-keeping only — no broker orders placed.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveDrawer(null)}
              aria-label="Close transaction drawer"
              className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* Transaction Type */}
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Transaction Type
              </label>
              <select
                data-testid="tx-input-type"
                value={txType}
                onChange={(e) => setTxType(e.target.value as PortfolioTxType)}
                className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-slate-100"
              >
                {activeDrawer === 'redemption' ? (
                  <option value="redemption">Redemption (FIFO Sell)</option>
                ) : (
                  <>
                    <option value="sip">SIP Installment</option>
                    <option value="lump_sum">Lump-Sum Purchase</option>
                  </>
                )}
              </select>
            </div>

            {/* Scheme Picker */}
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Scheme / Ticker
              </label>
              <select
                data-testid="tx-input-scheme-select"
                value={
                  SCREENER_FUNDS.some((f) => f.symbol === schemeCode)
                    ? schemeCode
                    : '__custom__'
                }
                onChange={(e) => {
                  if (e.target.value !== '__custom__') {
                    handleSelectCatalogScheme(e.target.value);
                  }
                }}
                className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-slate-100"
              >
                {SCREENER_FUNDS.map((f) => (
                  <option key={f.symbol} value={f.symbol}>
                    {f.symbol} — {f.name.slice(0, 34)}
                  </option>
                ))}
                <option value="__custom__">Custom AMFI / Ticker Code…</option>
              </select>
            </div>

            {/* Scheme Code + Asset Class */}
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Scheme Code (AMFI / Symbol)
              </label>
              <input
                type="text"
                data-testid="tx-input-scheme-code"
                required
                value={schemeCode}
                onChange={(e) => setSchemeCode(e.target.value.toUpperCase())}
                placeholder="e.g. PPFAS or 122639"
                className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Asset Class
              </label>
              <select
                data-testid="tx-input-asset-class"
                value={assetClass}
                onChange={(e) => setAssetClass(e.target.value as PortfolioAssetClass)}
                className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-slate-100"
              >
                <option value="Equity">Equity</option>
                <option value="Gold">Gold</option>
                <option value="Debt">Debt</option>
                <option value="Hybrid">Hybrid</option>
                <option value="Commodity">Commodity</option>
                <option value="International">International</option>
              </select>
            </div>

            {/* Date */}
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Transaction Date
              </label>
              <input
                type="date"
                data-testid="tx-input-date"
                required
                value={txDate}
                onChange={(e) => setTxDate(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono text-slate-900 dark:text-slate-100"
              />
            </div>

            {/* NAV */}
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Execution NAV / Price (₹)
              </label>
              <input
                type="number"
                step="0.0001"
                min="0.0001"
                data-testid="tx-input-nav"
                required
                value={txNav}
                onChange={(e) => setTxNav(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100"
              />
            </div>

            {/* Units */}
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Units (4 dp — optional if ₹ set)
              </label>
              <input
                type="number"
                step="0.0001"
                min="0"
                data-testid="tx-input-units"
                value={txUnits}
                onChange={(e) => {
                  setTxUnits(e.target.value);
                  if (e.target.value.trim()) setTxAmountInr('');
                }}
                placeholder="Auto-computed from ₹ / NAV"
                className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100"
              />
            </div>

            {/* Amount INR */}
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Amount ₹ (optional if Units set)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                data-testid="tx-input-amount"
                value={txAmountInr}
                onChange={(e) => {
                  setTxAmountInr(e.target.value);
                  if (e.target.value.trim()) setTxUnits('');
                }}
                placeholder="Auto-computed from Units × NAV"
                className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
            <div className="sm:col-span-5">
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Scheme Display Name
              </label>
              <input
                type="text"
                data-testid="tx-input-scheme-name"
                value={schemeName}
                onChange={(e) => setSchemeName(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="sm:col-span-4">
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Notes (optional)
              </label>
              <input
                type="text"
                data-testid="tx-input-notes"
                value={txNotes}
                onChange={(e) => setTxNotes(e.target.value)}
                placeholder="e.g. Monthly SIP / Goal Rebalance"
                className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="sm:col-span-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setActiveDrawer(null)}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                data-testid="tx-submit-btn"
                disabled={submitting}
                className="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {submitting ? 'Saving…' : 'Record Entry'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Drawer 2: CSV Bulk Import with Row-Level Validation Preview */}
      {activeDrawer === 'csv' && (
        <div
          data-testid="portfolio-csv-drawer"
          className="rounded-[12px] border border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-900/90 p-4 sm:p-5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-display font-semibold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                <FileSpreadsheet className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>Import CAS / Transactions CSV (Max 500 rows/batch)</span>
              </h4>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Required columns: <code className="font-mono">date, scheme_code, type, nav</code> plus{' '}
                <code className="font-mono">units</code> or <code className="font-mono">amount</code>. Duplicate rows are automatically skipped and spreadsheet formulas are neutralized.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="btn-load-sample-csv"
                onClick={() => setCsvText(SAMPLE_CSV_TEMPLATE)}
                className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:border-blue-500 cursor-pointer"
              >
                Load Sample CSV
              </button>
              <label className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:border-blue-500 cursor-pointer">
                Choose .csv File
                <input type="file" accept=".csv,text/csv" onChange={handleCsvFileUpload} className="sr-only" />
              </label>
              <button
                type="button"
                onClick={() => setActiveDrawer(null)}
                aria-label="Close CSV drawer"
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <textarea
            data-testid="csv-import-textarea"
            rows={5}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            placeholder="date,scheme_code,scheme_name,asset_class,type,units,nav,amount,notes"
            className="w-full p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-500"
          />

          {csvPreview && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-3 font-mono">
                <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                  {csvPreview.validRows.length} valid rows ready
                </span>
                {csvPreview.errors.length > 0 && (
                  <span className="text-rose-600 dark:text-rose-400 font-semibold">
                    {csvPreview.errors.length} row errors
                  </span>
                )}
              </div>
              <button
                type="button"
                data-testid="btn-confirm-csv-import"
                disabled={importingCsv || csvPreview.validRows.length === 0}
                onClick={() => void handleImportCsv()}
                className="px-4 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                {importingCsv ? 'Importing…' : `Import ${csvPreview.validRows.length} Transactions`}
              </button>
            </div>
          )}

          {csvPreview && csvPreview.errors.length > 0 && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/30 p-2.5 text-[11px] font-mono text-rose-700 dark:text-rose-300 space-y-1 max-h-28 overflow-y-auto">
              {csvPreview.errors.slice(0, 6).map((err) => (
                <div key={`${err.rowNumber}-${err.error}`}>
                  Row {err.rowNumber}: {err.error}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Drawer 3: Encrypted NSDL / CDSL / CAMS CAS PDF Parser & Reconciliation */}
      {activeDrawer === 'cas_pdf' && (
        <div
          data-testid="portfolio-cas-pdf-drawer"
          className="rounded-[12px] border border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-900/90 p-4 sm:p-5 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-display font-semibold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
              <FileText className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <span>Import NSDL / CDSL / CAMS CAS PDF (In-Memory Decryption)</span>
            </h4>
            <button
              type="button"
              onClick={() => setActiveDrawer(null)}
              aria-label="Close CAS PDF drawer"
              className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <Suspense
            fallback={
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-4 text-xs font-mono text-slate-500">
                Loading CAS PDF Parser module…
              </div>
            }
          >
            <CasPdfUploadCard
              existingKeys={casExistingKeys}
              syncingCloud={loading}
              isCloudSignedIn={Boolean(authToken)}
              onCommitTransactions={handleCommitCasTransactions}
            />
          </Suspense>
        </div>
      )}

      {/* Holdings Table (Indian FIFO Accounting + Exit-Load & LTCG/STCG Badges) */}
      <div className="rounded-[12px] border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-white">
              Held Schemes &amp; Indian FIFO Tax-Lot Summary
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Click any row to inspect individual FIFO purchase lots, exit-load unlock dates, realized disposals, and ledger entries.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
            {amfiSyncMeta && amfiSyncMeta.total > 0 && (
              <span
                data-testid="amfi-mtm-badge"
                className="px-2 py-0.5 rounded border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 font-semibold"
              >
                AMFI MTM · {verifiedAmfiMtmCount}/{amfiSyncMeta.total}
              </span>
            )}
            <span>
              LTCG Eligible: <strong className="text-slate-800 dark:text-slate-200">{formatInr(taxSummary.totals.ltcgEligibleValueInr, 0)}</strong>
            </span>
            <span>
              STCG: <strong className="text-slate-800 dark:text-slate-200">{formatInr(taxSummary.totals.stcgValueInr, 0)}</strong>
            </span>
          </div>
        </div>

        {evaluation.holdings.length === 0 ? (
          <div className="p-8 text-center space-y-2">
            <div className="text-sm font-semibold text-slate-700 dark:text-slate-200">
              No active holdings in your ledger yet
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Log your first SIP or Lump-Sum purchase (or paste a CSV statement) to track FIFO Average Cost NAV, cashflow-weighted XIRR, Exit-Load Free units, and Shadow Benchmark Alpha.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table
              data-testid="portfolio-holdings-table"
              className="w-full text-left border-collapse text-xs tabular-nums"
            >
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-slate-800 text-[10px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-3">Scheme</th>
                  <th className="py-2.5 px-2.5 text-right">Units (4 dp)</th>
                  <th className="py-2.5 px-2.5 text-right">Avg Cost NAV</th>
                  <th className="py-2.5 px-2.5 text-right">Latest NAV</th>
                  <th className="py-2.5 px-2.5 text-right">Current Value</th>
                  <th className="py-2.5 px-2.5 text-right">Unrealized P&amp;L</th>
                  <th className="py-2.5 px-2.5 text-right">XIRR</th>
                  <th className="py-2.5 px-2.5">Exit-Load / Tax</th>
                  <th className="py-2.5 px-3 text-right">Terminal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {evaluation.holdings.map((h) => {
                  const isExpanded = expandedScheme === h.schemeCode;
                  const tax = taxSummary.byScheme[h.schemeCode];
                  const xirr = schemeXirrMap[h.schemeCode];
                  const pnlPos = h.unrealizedPnlInr >= 0;

                  return (
                    <React.Fragment key={h.schemeCode}>
                      <tr
                        data-testid={`holding-row-${h.schemeCode}`}
                        onClick={() => setExpandedScheme(isExpanded ? null : h.schemeCode)}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-900/50 cursor-pointer transition-colors"
                      >
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-2">
                            {isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            )}
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                                <span className="font-mono">{h.schemeCode}</span>
                                <span className="px-1.5 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono text-slate-600 dark:text-slate-400">
                                  {h.assetClass}
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[230px]">
                                {h.schemeName}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-2.5 text-right font-mono font-semibold text-slate-800 dark:text-slate-200">
                          {h.unitsHeld.toFixed(4)}
                        </td>
                        <td className="py-3 px-2.5 text-right font-mono text-slate-700 dark:text-slate-300">
                          ₹{h.weightedAvgCostNav.toFixed(4)}
                        </td>
                        <td className="py-3 px-2.5 text-right font-mono text-slate-700 dark:text-slate-300">
                          ₹{h.latestNav.toFixed(4)}
                        </td>
                        <td className="py-3 px-2.5 text-right font-mono font-semibold text-slate-900 dark:text-white">
                          {formatInr(h.currentValueInr, 2)}
                        </td>
                        <td className="py-3 px-2.5 text-right font-mono">
                          <div
                            className={`font-semibold ${
                              pnlPos
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {pnlPos ? '+' : ''}
                            {formatInr(h.unrealizedPnlInr, 2)}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">
                            {pnlPos ? '+' : ''}
                            {h.unrealizedPnlPct.toFixed(2)}%
                          </div>
                        </td>
                        <td className="py-3 px-2.5 text-right font-mono">
                          {xirr && xirr.xirrPct !== null ? (
                            <span
                              className={`font-semibold ${
                                xirr.xirrPct >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {xirr.xirrPct >= 0 ? '+' : ''}
                              {xirr.xirrPct.toFixed(2)}%
                            </span>
                          ) : (
                            <span
                              title={xirr?.note ?? 'Annualized XIRR requires >= 30d'}
                              className="text-[10px] text-slate-500 dark:text-slate-400"
                            >
                              {xirr ? `${xirr.absoluteReturnPct.toFixed(1)}% (<30d)` : '—'}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-2.5">
                          {tax && (
                            <div className="flex flex-col gap-1">
                              <span
                                data-testid={`exit-load-badge-${h.schemeCode}`}
                                className={`inline-flex items-center w-fit px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                                  tax.exitLoadFreePct >= 99.9
                                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                                    : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400'
                                }`}
                              >
                                {tax.exitLoadFreeUnits.toFixed(2)}u Free ({tax.exitLoadFreePct.toFixed(0)}%)
                              </span>
                              <span
                                data-testid={`tax-badge-${h.schemeCode}`}
                                className="text-[10px] font-mono text-slate-500 dark:text-slate-400"
                              >
                                {tax.ltcgDaysThreshold === null
                                  ? `Slab-Taxed (${tax.slabTaxedUnits.toFixed(2)}u)`
                                  : `LTCG ${tax.ltcgEligibleUnits.toFixed(2)}u · STCG ${tax.stcgUnits.toFixed(2)}u`}
                              </span>
                            </div>
                          )}
                        </td>
                        <td
                          className="py-3 px-3 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {onJumpToAnalysis && (
                            <button
                              type="button"
                              data-testid={`open-terminal-${h.schemeCode}`}
                              onClick={() => onJumpToAnalysis(h.schemeCode)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:border-blue-500 cursor-pointer"
                            >
                              <span>Chart</span>
                              <ArrowUpRight className="w-3 h-3" />
                            </button>
                          )}
                        </td>
                      </tr>

                      {/* Expanded FIFO Lot Inspector & Raw Transactions */}
                      {isExpanded && (
                        <tr className="bg-slate-50/70 dark:bg-slate-900/50">
                          <td colSpan={9} className="p-4 space-y-4">
                            {/* Open FIFO Lots */}
                            <div>
                              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                                <span className="text-[11px] font-mono uppercase tracking-wider font-semibold text-slate-700 dark:text-slate-300">
                                  Open FIFO Lots ({h.openLots.length}) · Realized P&amp;L:{' '}
                                  <span
                                    className={
                                      h.realizedPnlInr >= 0
                                        ? 'text-emerald-600 dark:text-emerald-400'
                                        : 'text-rose-600 dark:text-rose-400'
                                    }
                                  >
                                    {formatInr(h.realizedPnlInr, 2)}
                                  </span>
                                </span>
                                {tax?.nextExitLoadUnlockDate && (
                                  <span className="text-[11px] font-mono text-amber-700 dark:text-amber-400">
                                    Next Exit-Load Unlock: {tax.nextExitLoadUnlockDate}
                                  </span>
                                )}
                              </div>
                              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220]">
                                <table className="w-full text-left border-collapse text-[11px] font-mono tabular-nums">
                                  <thead>
                                    <tr className="border-b border-slate-200 dark:border-slate-800 text-[10px] text-slate-500 dark:text-slate-400">
                                      <th className="py-1.5 px-2.5">Lot ID</th>
                                      <th className="py-1.5 px-2">Buy Date</th>
                                      <th className="py-1.5 px-2 text-right">Age (d)</th>
                                      <th className="py-1.5 px-2 text-right">Rem. Units</th>
                                      <th className="py-1.5 px-2 text-right">Buy NAV</th>
                                      <th className="py-1.5 px-2 text-right">Unrealized Gain</th>
                                      <th className="py-1.5 px-2">Exit-Load</th>
                                      <th className="py-1.5 px-2.5">Tax Bucket</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                                    {tax?.lots.map((lot) => (
                                      <tr key={lot.lotId}>
                                        <td className="py-1.5 px-2.5 text-slate-700 dark:text-slate-300">
                                          {lot.lotId}
                                        </td>
                                        <td className="py-1.5 px-2 text-slate-600 dark:text-slate-400">
                                          {lot.buyDate}
                                        </td>
                                        <td className="py-1.5 px-2 text-right text-slate-600 dark:text-slate-400">
                                          {lot.holdingDays}
                                        </td>
                                        <td className="py-1.5 px-2 text-right font-semibold text-slate-900 dark:text-white">
                                          {lot.unitsRemaining.toFixed(4)}
                                        </td>
                                        <td className="py-1.5 px-2 text-right text-slate-700 dark:text-slate-300">
                                          ₹{lot.buyNav.toFixed(4)}
                                        </td>
                                        <td
                                          className={`py-1.5 px-2 text-right font-semibold ${
                                            lot.unrealizedGainInr >= 0
                                              ? 'text-emerald-600 dark:text-emerald-400'
                                              : 'text-rose-600 dark:text-rose-400'
                                          }`}
                                        >
                                          {lot.unrealizedGainInr >= 0 ? '+' : ''}
                                          {formatInr(lot.unrealizedGainInr, 2)}
                                        </td>
                                        <td className="py-1.5 px-2">
                                          {lot.exitLoadFree ? (
                                            <span className="text-emerald-600 dark:text-emerald-400">
                                              Free
                                            </span>
                                          ) : (
                                            <span className="text-amber-600 dark:text-amber-400">
                                              Locked ({lot.daysUntilExitLoadFree}d)
                                            </span>
                                          )}
                                        </td>
                                        <td className="py-1.5 px-2.5 font-semibold text-slate-700 dark:text-slate-200">
                                          {lot.taxClassification === 'SLAB_TAXED'
                                            ? 'Slab Rate'
                                            : lot.taxClassification}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>

                            {/* Transaction History for this scheme */}
                            <div>
                              <div className="text-[11px] font-mono uppercase tracking-wider font-semibold text-slate-700 dark:text-slate-300 mb-2">
                                Ledger Transactions ({h.transactions.length})
                              </div>
                              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220]">
                                <table className="w-full text-left border-collapse text-[11px] font-mono tabular-nums">
                                  <thead>
                                    <tr className="border-b border-slate-200 dark:border-slate-800 text-[10px] text-slate-500 dark:text-slate-400">
                                      <th className="py-1.5 px-2.5">Date</th>
                                      <th className="py-1.5 px-2">Type</th>
                                      <th className="py-1.5 px-2 text-right">Units</th>
                                      <th className="py-1.5 px-2 text-right">NAV</th>
                                      <th className="py-1.5 px-2 text-right">Amount ₹</th>
                                      <th className="py-1.5 px-2">Notes</th>
                                      <th className="py-1.5 px-2.5 text-right">Remove</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                                    {h.transactions.map((tx) => (
                                      <tr key={tx.id}>
                                        <td className="py-1.5 px-2.5 text-slate-600 dark:text-slate-400">
                                          {tx.date}
                                        </td>
                                        <td className="py-1.5 px-2 uppercase">
                                          <span
                                            className={
                                              tx.type === 'redemption'
                                                ? 'text-amber-600 dark:text-amber-400 font-semibold'
                                                : 'text-emerald-600 dark:text-emerald-400 font-semibold'
                                            }
                                          >
                                            {tx.type.replace('_', ' ')}
                                          </span>
                                        </td>
                                        <td className="py-1.5 px-2 text-right text-slate-800 dark:text-slate-200">
                                          {tx.units.toFixed(4)}
                                        </td>
                                        <td className="py-1.5 px-2 text-right text-slate-700 dark:text-slate-300">
                                          ₹{tx.nav.toFixed(4)}
                                        </td>
                                        <td className="py-1.5 px-2 text-right font-semibold text-slate-900 dark:text-white">
                                          {formatInr(tx.amountInr, 2)}
                                        </td>
                                        <td className="py-1.5 px-2 font-sans text-slate-500 dark:text-slate-400 max-w-[180px] truncate">
                                          {tx.notes || '—'}
                                        </td>
                                        <td className="py-1.5 px-2.5 text-right">
                                          <button
                                            type="button"
                                            data-testid={`delete-tx-${tx.id}`}
                                            onClick={() => void handleDeleteTransaction(tx.id)}
                                            aria-label={`Delete transaction ${tx.id}`}
                                            className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                                          >
                                            <Trash2 className="w-3.5 h-3.5" />
                                          </button>
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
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
        )}
      </div>

      {/* Indian Tax-Harvesting (Sec 112A ₹1.25L) & Regular-to-Direct Switch Intelligence */}
      {evaluation.holdings.length > 0 && (
        <div
          data-testid="tax-harvesting-panel"
          className="rounded-[12px] border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] overflow-hidden"
        >
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <Scissors className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>Tax-Harvesting &amp; Direct Switch Intelligence</span>
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Sec 112A ₹1,25,000 annual Equity LTCG exemption tracker, exit-load-free lot splitting, and Regular-plan TER drag detector.
              </p>
            </div>
            <button
              type="button"
              data-testid="btn-export-schedule-cg"
              onClick={handleDownloadScheduleCgCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-blue-500/60 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span>Export Schedule CG CSV</span>
            </button>
          </div>

          <div className="p-4 space-y-4">
            {/* 3 Institutional Summary Metrics */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 tabular-nums">
              {/* 1. Sec 112A ₹1.25L Exemption Utilization */}
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3.5">
                <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="font-medium">Sec 112A LTCG Headroom</span>
                  <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                    {taxHarvestReport.exemptionUtilizationPct.toFixed(1)}% usable
                  </span>
                </div>
                <div className="text-lg font-mono font-bold text-slate-900 dark:text-white mt-1">
                  {formatInr(taxHarvestReport.harvestableTaxFreeGainInr, 0)}{' '}
                  <span className="text-xs font-normal text-slate-500 dark:text-slate-400">
                    / {formatInr(taxHarvestReport.annualLtcgExemptionLimitInr, 0)}
                  </span>
                </div>
                <div className="mt-2 h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 rounded-full transition-all"
                    style={{ width: `${Math.min(100, Math.max(0, taxHarvestReport.exemptionUtilizationPct))}%` }}
                  />
                </div>
                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-1.5">
                  {formatInr(taxHarvestReport.remainingExemptionHeadroomInr, 0)} unused exemption ·{' '}
                  {formatInr(taxHarvestReport.totalEquityLtcgUnrealizedGainInr, 0)} total Equity LTCG
                </div>
              </div>

              {/* 2. Estimated 12.5% LTCG Tax Savings */}
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3.5">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Est. Tax Saved via Harvest (12.5%)
                </div>
                <div
                  data-testid="tax-harvest-savings-value"
                  className="text-lg font-mono font-bold text-emerald-600 dark:text-emerald-400 mt-1"
                >
                  {formatInr(taxHarvestReport.estimatedLtcgTaxSavedInr, 2)}
                </div>
                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-1.5">
                  {taxHarvestReport.taxFreeHarvestCandidates.length} exit-load-free lot
                  {taxHarvestReport.taxFreeHarvestCandidates.length === 1 ? '' : 's'} · Redeem{' '}
                  {formatInr(taxHarvestReport.harvestableTaxFreeRedemptionValueInr, 0)}
                </div>
              </div>

              {/* 3. Loss Harvesting & Regular Plan Commission Drag */}
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3.5">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center justify-between">
                  <span>Direct vs Regular &amp; Loss Offset</span>
                  {taxHarvestReport.regularPlanAlerts.length > 0 && (
                    <ArrowRightLeft className="w-3.5 h-3.5 text-amber-500" />
                  )}
                </div>
                {taxHarvestReport.regularPlanAlerts.length > 0 ? (
                  <>
                    <div className="text-lg font-mono font-bold text-amber-600 dark:text-amber-400 mt-1">
                      -{formatInr(taxHarvestReport.totalAnnualCommissionDragInr, 0)}/yr
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-1.5">
                      {taxHarvestReport.regularPlanAlerts.length} Regular scheme
                      {taxHarvestReport.regularPlanAlerts.length === 1 ? '' : 's'} · Est. 5Y drag{' '}
                      {formatInr(taxHarvestReport.totalFiveYearCommissionDragInr, 0)}
                    </div>
                  </>
                ) : taxHarvestReport.totalHarvestableLossInr > 0 ? (
                  <>
                    <div className="text-lg font-mono font-bold text-blue-600 dark:text-blue-400 mt-1">
                      {formatInr(taxHarvestReport.totalHarvestableLossInr, 0)} Loss Offset
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-1.5">
                      {taxHarvestReport.lossHarvestCandidates.length} underwater exit-load-free lot
                      {taxHarvestReport.lossHarvestCandidates.length === 1 ? '' : 's'} · 0 Regular plans
                    </div>
                  </>
                ) : (
                  <>
                    <div className="text-lg font-mono font-bold text-slate-900 dark:text-white mt-1">
                      100% Direct / ETF
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-1.5">
                      ₹0 Regular commission drag · ₹0 harvestable losses
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* Actionable Harvestable Lots Table */}
            {(taxHarvestReport.taxFreeHarvestCandidates.length > 0 ||
              taxHarvestReport.lossHarvestCandidates.length > 0) && (
              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left border-collapse text-[11px] font-mono tabular-nums">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-slate-800 text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      <th className="py-2 px-3">Action</th>
                      <th className="py-2 px-2.5">Scheme &amp; Buy Date</th>
                      <th className="py-2 px-2.5 text-right">Redeem Units</th>
                      <th className="py-2 px-2.5 text-right">Redemption Value</th>
                      <th className="py-2 px-2.5 text-right">Gain / Loss</th>
                      <th className="py-2 px-3 text-right">Est. Tax Benefit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {[
                      ...taxHarvestReport.taxFreeHarvestCandidates,
                      ...taxHarvestReport.lossHarvestCandidates,
                    ]
                      .slice(0, 6)
                      .map((item) => (
                        <tr key={`${item.actionType}-${item.lotId}`}>
                          <td className="py-2 px-3">
                            <span
                              className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                                item.actionType === 'LTCG_TAX_FREE_HARVEST'
                                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                                  : 'border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-400'
                              }`}
                            >
                              {item.actionType === 'LTCG_TAX_FREE_HARVEST'
                                ? 'LTCG Harvest'
                                : 'Loss Offset'}
                            </span>
                          </td>
                          <td className="py-2 px-2.5">
                            <div className="font-semibold text-slate-900 dark:text-white">
                              {item.schemeCode}
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">
                              {item.buyDate} ({item.holdingDays}d)
                              {item.isPartialLotSplit ? ' · Pro-rata split' : ''}
                            </div>
                          </td>
                          <td className="py-2 px-2.5 text-right font-semibold text-slate-800 dark:text-slate-200">
                            {item.unitsToRedeem.toFixed(4)}
                          </td>
                          <td className="py-2 px-2.5 text-right text-slate-700 dark:text-slate-300">
                            {formatInr(item.redemptionValueInr, 2)}
                          </td>
                          <td
                            className={`py-2 px-2.5 text-right font-semibold ${
                              item.harvestableGainInr >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {item.harvestableGainInr >= 0 ? '+' : ''}
                            {formatInr(item.harvestableGainInr, 2)}
                          </td>
                          <td className="py-2 px-3 text-right font-semibold text-emerald-600 dark:text-emerald-400">
                            +{formatInr(item.estimatedTaxSavedInr, 2)}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Regular-to-Direct Switch Alerts (shown when Regular plans detected) */}
            {taxHarvestReport.regularPlanAlerts.length > 0 && (
              <div className="rounded-lg border border-amber-300/60 dark:border-amber-800/60 bg-amber-50/60 dark:bg-amber-950/25 p-3 space-y-2">
                <div className="text-[11px] font-semibold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                  <ArrowRightLeft className="w-3.5 h-3.5" />
                  <span>Regular Plan Switch Opportunities Detected</span>
                </div>
                <div className="space-y-1.5">
                  {taxHarvestReport.regularPlanAlerts.map((alert) => (
                    <div
                      key={alert.schemeCode}
                      className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-700 dark:text-slate-300"
                    >
                      <span className="truncate max-w-[340px]">
                        <strong className="text-slate-900 dark:text-white">{alert.schemeCode}</strong> — {alert.schemeName}
                      </span>
                      <span>
                        Free to switch: <strong>{formatInr(alert.exitLoadFreeValueInr, 0)}</strong> · Est.{' '}
                        <strong className="text-amber-700 dark:text-amber-400">
                          {formatInr(alert.estimatedAnnualDragInr, 0)}/yr
                        </strong>{' '}
                        TER drag ({alert.estimatedTerDeltaPct}%)
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Shadow Benchmark & Allocation Drift Card */}
      <PortfolioBenchmarkCard
        transactions={transactions}
        evaluation={evaluation}
        valuationDateIso={valuationDateIso}
      />

      {/* Regulatory & Informational Tax Disclaimer */}
      <div
        data-testid="tax-exit-load-disclaimer"
        className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 px-3.5 py-2.5 text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-2"
      >
        <ShieldCheck className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        <span>{TAX_AND_EXIT_LOAD_DISCLAIMER}</span>
      </div>
    </div>
  );
};
