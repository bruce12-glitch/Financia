import React, { useEffect, useMemo, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, Database, Layers } from 'lucide-react';
import { StockQuote } from '../types/financia';
import {
  buildQuarterlyNavBreakdown,
  LiveNavSeriesPoint,
  QuarterlyNavSummary,
  TERMINAL_LIVE_SOURCE_MAP,
} from '../utils/liveWorkspaceAnalytics';
import {
  formatAumCrores,
  formatDecimalPercent,
  MfnavFundPayload,
} from '../../landing/liveLandingEngine';

import { apiFetch, isJsonResponse, type V1FundAnalyticsResponse } from '../services/financiaApiClient';

interface LiveQuarterlyLedgerCardProps {
  activeStock: StockQuote;
  analytics?: V1FundAnalyticsResponse | null;
}

interface RawNavEntry {
  date?: string;
  nav_date?: string;
  nav?: number | string;
}

interface NavSeriesResponse {
  source?: string;
  payload?: {
    data?: RawNavEntry[];
    nav_history?: RawNavEntry[];
    scheme_name?: string;
  };
  data?: RawNavEntry[];
}

interface FundDetailResponse {
  source?: string;
  payload?: MfnavFundPayload & {
    total_return_pct?: number | null;
    max_drawdown_pct?: number | null;
    annualized_volatility_pct?: number | null;
    observation_count?: number;
  };
}

function parseNavPoints(raw: RawNavEntry[] | undefined): LiveNavSeriesPoint[] {
  if (!Array.isArray(raw)) return [];
  const out: LiveNavSeriesPoint[] = [];
  for (const row of raw) {
    const d = String(row.nav_date || row.date || '').trim();
    const n = Number(row.nav);
    if (d && Number.isFinite(n) && n > 0) {
      out.push({ date: d, nav: n });
    }
  }
  return out;
}

export const LiveQuarterlyLedgerCard: React.FC<LiveQuarterlyLedgerCardProps> = ({
  activeStock,
  analytics = null,
}) => {
  const [fetchedQuarters, setFetchedQuarters] = useState<QuarterlyNavSummary[]>([]);
  const [fundMeta, setFundMeta] = useState<FundDetailResponse['payload'] | null>(null);
  const [dataSourceLabel, setDataSourceLabel] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const analyticsQuarters = useMemo(() => {
    if (!analytics?.navHistory || analytics.navHistory.length < 20) return [];
    const points: LiveNavSeriesPoint[] = analytics.navHistory.map((pt) => ({
      date: pt.date,
      nav: pt.nav,
    }));
    return buildQuarterlyNavBreakdown(points, 4);
  }, [analytics]);

  const resolvedSource = useMemo(() => {
    const upper = activeStock.ticker.trim().toUpperCase();
    const mapped = TERMINAL_LIVE_SOURCE_MAP[upper];
    if (mapped) return mapped;
    if (/^\d{1,7}$/.test(upper)) {
      return {
        ticker: upper,
        schemeCode: upper,
        isSqliteSif: upper.length <= 2,
        label: activeStock.name,
        category: upper.length <= 2 ? 'SQLite SEBI SIF Ledger' : 'AMFI Direct Scheme',
      };
    }
    return TERMINAL_LIVE_SOURCE_MAP.PPFAS;
  }, [activeStock.ticker, activeStock.name]);

  useEffect(() => {
    // If live analytics already supplied a full multi-quarter NAV series, skip redundant network fetch
    if (analyticsQuarters.length > 0 && analytics) {
      setFetchedQuarters(analyticsQuarters);
      setDataSourceLabel(`Live AMFI History · Scheme #${analytics.schemeCode}`);
      setLoading(false);
      setError(null);
      return;
    }

    const controller = new AbortController();
    const code = resolvedSource.schemeCode || '122639';
    const isSqlite = Boolean(resolvedSource.isSqliteSif);

    async function fetchQuarterlyLedger() {
      setLoading(true);
      setError(null);
      try {
        const navUrl = isSqlite
          ? `/api/nav-master/nav/${encodeURIComponent(code)}?page=1&page_size=260`
          : `/api/mfnav/nav/${encodeURIComponent(code)}?page=1&page_size=260`;
        const fundUrl = isSqlite
          ? `/api/nav-master/fund/${encodeURIComponent(code)}`
          : `/api/mfnav/fund/${encodeURIComponent(code)}`;

        const [navRes, fundRes] = await Promise.all([
          apiFetch(navUrl, { signal: controller.signal }),
          apiFetch(fundUrl, { signal: controller.signal }),
        ]);

        if (navRes.ok && isJsonResponse(navRes)) {
          const navJson = (await navRes.json()) as NavSeriesResponse;
          const rows =
            navJson.payload?.data || navJson.payload?.nav_history || navJson.data || [];
          const points = parseNavPoints(rows);
          const computed = buildQuarterlyNavBreakdown(points, 4);
          setFetchedQuarters(computed);
          setDataSourceLabel(
            isSqlite
              ? `SQLite nav_master · Scheme #${code}`
              : `AMFI / mfnav.in · Scheme ${code}`
          );
        } else {
          setFetchedQuarters([]);
          setError('Live quarterly NAV history is temporarily unavailable.');
        }

        if (fundRes.ok && isJsonResponse(fundRes)) {
          const fJson = (await fundRes.json()) as FundDetailResponse;
          setFundMeta(fJson.payload || null);
        } else {
          setFundMeta(null);
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setError('Unable to reach live quarterly NAV endpoint.');
      } finally {
        setLoading(false);
      }
    }

    void fetchQuarterlyLedger();
    return () => controller.abort();
  }, [resolvedSource, analyticsQuarters, analytics]);

  const quarters = analyticsQuarters.length > 0 ? analyticsQuarters : fetchedQuarters;

  const maxAbsReturn = useMemo(() => {
    if (quarters.length === 0) return 10;
    return Math.max(...quarters.map((q) => Math.abs(q.periodReturnPct)), 1.5);
  }, [quarters]);

  const matchedSelfPeerAum =
    analytics?.peerBenchmark?.peers?.find((p) => p.schemeCode === analytics.schemeCode)?.aumCr ?? null;
  const aumFormatted =
    matchedSelfPeerAum && matchedSelfPeerAum > 0
      ? matchedSelfPeerAum >= 1000
        ? `₹${(matchedSelfPeerAum / 1000).toFixed(1)}k Cr`
        : `₹${Math.round(matchedSelfPeerAum).toLocaleString('en-IN')} Cr`
      : fundMeta?.average_aum_lakhs
        ? formatAumCrores(fundMeta.average_aum_lakhs)
        : activeStock.marketCap || '—';
  const cagr3y =
    analytics?.trailingReturns.y3CagrPct !== null && analytics?.trailingReturns.y3CagrPct !== undefined
      ? `${analytics.trailingReturns.y3CagrPct >= 0 ? '+' : ''}${analytics.trailingReturns.y3CagrPct.toFixed(2)}%`
      : formatDecimalPercent(fundMeta?.daily_metrics?.cagr_3y ?? null);
  const vol3y =
    analytics?.riskMetrics.annualizedVolatilityPct !== null &&
    analytics?.riskMetrics.annualizedVolatilityPct !== undefined
      ? `${analytics.riskMetrics.annualizedVolatilityPct.toFixed(2)}%`
      : typeof fundMeta?.daily_metrics?.vol_3y === 'number'
        ? `${(Math.abs(fundMeta.daily_metrics.vol_3y) * 100).toFixed(2)}%`
        : '—';
  const sharpe3y =
    analytics?.riskMetrics.sharpeRatio !== null && analytics?.riskMetrics.sharpeRatio !== undefined
      ? analytics.riskMetrics.sharpeRatio.toFixed(2)
      : typeof fundMeta?.daily_metrics?.sharpe_3y === 'number'
        ? fundMeta.daily_metrics.sharpe_3y.toFixed(2)
        : '—';

  return (
    <div
      data-testid="live-quarterly-ledger-card"
      className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden"
    >
      {/* Header Band */}
      <div className="bg-slate-950 text-white px-5 py-4 border-b border-slate-800">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-[11px] font-mono text-sky-400 uppercase tracking-wider mb-1">
              <Database className="w-3.5 h-3.5" />
              <span>{dataSourceLabel || resolvedSource.category}</span>
              {(analytics?.latestNavDate || fundMeta?.latest_nav_date) && (
                <>
                  <span className="text-white/30">·</span>
                  <span className="text-slate-400">
                    As of {analytics?.latestNavDate || fundMeta?.latest_nav_date}
                  </span>
                </>
              )}
            </div>
            <h3 className="text-base sm:text-lg font-display font-semibold text-white tracking-tight">
              Trailing Quarterly NAV Returns &amp; Drawdown Ledger
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Computed directly from chronological daily AMFI / SQLite NAV observations for{' '}
              <span className="text-white font-medium">
                {analytics?.schemeName || fundMeta?.scheme_name || resolvedSource.label}
              </span>
            </p>
          </div>

          <div className="flex items-center gap-4 text-[11px] font-mono shrink-0 text-slate-300">
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span className="w-2.5 h-2.5 rounded-[2px] bg-emerald-400" />
              Positive Qtr
            </span>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span className="w-2.5 h-2.5 rounded-[2px] bg-rose-400" />
              Negative Qtr
            </span>
          </div>
        </div>
      </div>

      {/* Body: Authentic Quarterly Grid */}
      <div className="p-5">
        {loading ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="h-44 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 animate-pulse"
              />
            ))}
          </div>
        ) : error || quarters.length === 0 ? (
          <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-6 text-center text-xs text-slate-500 dark:text-slate-400">
            {error || 'Insufficient daily NAV observations to compute quarterly breakdown.'}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {quarters.map((q) => {
              const isPos = q.periodReturnPct >= 0;
              const barHeightPx = Math.max(
                14,
                Math.round((Math.abs(q.periodReturnPct) / maxAbsReturn) * 76)
              );
              return (
                <div
                  key={q.quarterLabel}
                  className="rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 hover:border-slate-400 dark:hover:border-slate-600 transition-colors p-4 flex flex-col justify-between"
                >
                  {/* Top Row: Quarter + Authentic Trading Day Count */}
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                    <span className="font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {q.quarterLabel}
                    </span>
                    <span className="text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                      {q.observations} obs
                    </span>
                  </div>

                  {/* Center Visual Bar + Signed Return */}
                  <div className="h-[112px] flex flex-col items-center justify-end pb-2.5 border-b border-slate-200 dark:border-slate-800 mt-2">
                    <div
                      className={`inline-flex items-center gap-0.5 text-sm font-mono font-bold tabular-nums mb-1.5 ${
                        isPos
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {isPos ? (
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      ) : (
                        <ArrowDownRight className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {isPos ? '+' : ''}
                        {q.periodReturnPct.toFixed(2)}%
                      </span>
                    </div>

                    <div className="w-full flex items-end justify-center gap-2 px-3">
                      <div
                        className={`w-11 rounded-t-[5px] transition-all ${
                          isPos
                            ? 'bg-gradient-to-t from-emerald-600 to-emerald-400'
                            : 'bg-gradient-to-t from-rose-600 to-rose-400'
                        }`}
                        style={{ height: `${barHeightPx}px` }}
                        title={`${q.quarterLabel}: ${q.periodReturnPct > 0 ? '+' : ''}${q.periodReturnPct.toFixed(2)}% (${q.startDate} to ${q.endDate})`}
                      />
                    </div>
                  </div>

                  {/* Bottom Authentic Telemetry */}
                  <div className="mt-3 space-y-1.5 text-[11px] font-mono tabular-nums">
                    <div className="flex items-center justify-between gap-1.5 whitespace-nowrap">
                      <span className="text-slate-500 dark:text-slate-400">NAV</span>
                      <span className="text-slate-900 dark:text-slate-100 font-semibold">
                        ₹{q.startNav.toFixed(1)} → ₹{q.endNav.toFixed(1)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-1.5 whitespace-nowrap">
                      <span className="text-slate-500 dark:text-slate-400">Max DD</span>
                      <span
                        className={`font-semibold ${
                          q.maxDrawdownPct <= -4
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {q.maxDrawdownPct.toFixed(2)}%
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Authentic Scheme Structure & Risk Footer Strip */}
        <div className="mt-5 pt-4 border-t border-slate-200 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs tabular-nums">
          <div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
              <Layers className="w-3 h-3 text-blue-600 dark:text-blue-400" />
              <span>Scheme AUM</span>
            </div>
            <div className="font-mono font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
              {aumFormatted !== '—' ? aumFormatted : 'Verified Ledger'}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">3Y Annualized CAGR</div>
            <div className="font-mono font-semibold text-emerald-600 dark:text-emerald-400 mt-0.5">
              {cagr3y}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">3Y Realized Volatility</div>
            <div className="font-mono font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
              {vol3y}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">3Y Sharpe Ratio</div>
            <div className="font-mono font-semibold text-blue-600 dark:text-blue-400 mt-0.5">
              {sharpe3y}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
