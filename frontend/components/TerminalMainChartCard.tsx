import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bell, GitCompare, Plus, X } from 'lucide-react';
import { StockQuote } from '../types/financia';
import { PriceAlert } from '../utils/alertEngine';
import {
  formatCurrency,
  synthesizeCustomTickerReport,
  validateTickerInput,
} from '../utils/stockEngine';
import { SCREENER_FUNDS } from '../utils/screenerEngine';
import { buildTerminalQuoteFromScreenerFund } from '../utils/fundIntelligenceEngine';
import {
  adaptKlinesPayload,
  adaptNavHistoryPayload,
  buildExtendedDailySeries,
  isNavOnlyInstrument,
  type NormalizedChartBar,
  type NormalizedChartDataset,
} from '../utils/chartDataAdapter.ts';
import {
  FinanciaProChart,
  type CompareChartSeriesInput,
} from './charts/FinanciaProChart.tsx';
import { apiFetch, isJsonResponse } from '../services/financiaApiClient';

interface TerminalMainChartCardProps {
  activeStock: StockQuote;
  stocks: StockQuote[];
  alerts: PriceAlert[];
  comparisonTickers?: string[];
  onComparisonTickersChange?: (nextTickers: string[]) => void;
  onOpenSetAlert?: (stock: StockQuote) => void;
  amfiSchemeCode?: string;
  analyticsNavHistory?: Array<{ date: string; nav: number }> | null;
  liveNavOverride?: {
    nav: number;
    changeAbs?: number | null;
    changePct?: number | null;
    navDate?: string | null;
  } | null;
  compactHeader?: boolean;
  averageCostLine?: {
    price: number;
    label?: string;
  } | null;
  transactionMarkers?: Array<{
    time: string;
    position: 'belowBar' | 'aboveBar';
    shape: 'arrowUp' | 'arrowDown' | 'circle';
    color: string;
    text?: string;
  }>;
}

const MAX_SECONDARY_TICKERS = 3;
const COMPARE_COLORS = ['#2563eb', '#059669', '#d97706', '#9333ea'];

function buildQuoteDataset(
  quote: StockQuote,
  forceNavOnly: boolean
): NormalizedChartDataset {
  const seedBars = (quote.report?.financial_charts?.stock_price_4m || []).map((pt) => ({
    time: pt.date,
    close: pt.price,
  }));
  const annualReturnPct = Number.isFinite(quote.changePercent)
    ? Math.max(-18, Math.min(34, 12.5 + quote.changePercent * 2.2))
    : 13.5;

  return buildExtendedDailySeries({
    symbol: quote.ticker,
    spotPrice: quote.price,
    annualReturnPct,
    volatilityPct: forceNavOnly ? 12.5 : 17.5,
    seedBars,
    navOnly: forceNavOnly,
    totalDays: 760,
  });
}

export const TerminalMainChartCard: React.FC<TerminalMainChartCardProps> = ({
  activeStock,
  stocks,
  alerts,
  comparisonTickers,
  onComparisonTickersChange,
  onOpenSetAlert,
  amfiSchemeCode,
  analyticsNavHistory = null,
  liveNavOverride = null,
  compactHeader = false,
  averageCostLine,
  transactionMarkers,
}) => {
  const [customSecondaryQuotes, setCustomSecondaryQuotes] = useState<StockQuote[]>([]);
  const [peerBarsBySymbol, setPeerBarsBySymbol] = useState<Record<string, NormalizedChartBar[]>>({});
  const [overlayCompareActive, setOverlayCompareActive] = useState<boolean>(false);
  const [compareInput, setCompareInput] = useState<string>('');
  const [compareError, setCompareError] = useState<string | null>(null);
  const [fetchedLiveDataset, setFetchedLiveDataset] = useState<NormalizedChartDataset | null>(null);
  const stocksRef = useRef<StockQuote[]>(stocks);
  stocksRef.current = stocks;

  const screenerMatch = useMemo(() => {
    const up = activeStock.ticker.trim().toUpperCase();
    return SCREENER_FUNDS.find(
      (f) => f.symbol.toUpperCase() === up || f.id.toUpperCase() === up
    );
  }, [activeStock.ticker]);

  const resolvedAmfiCode = useMemo(() => {
    if (amfiSchemeCode && /^\d{5,7}$/.test(amfiSchemeCode.trim())) {
      return amfiSchemeCode.trim();
    }
    if (screenerMatch?.amfiCode && /^\d{5,7}$/.test(screenerMatch.amfiCode.trim())) {
      return screenerMatch.amfiCode.trim();
    }
    if (/^\d{5,7}$/.test(activeStock.ticker.trim())) {
      return activeStock.ticker.trim();
    }
    return undefined;
  }, [amfiSchemeCode, screenerMatch?.amfiCode, activeStock.ticker]);

  const isNavOnly = useMemo(
    () =>
      isNavOnlyInstrument({
        assetClass: activeStock.assetClass,
        sector: activeStock.sector,
        instrumentType: screenerMatch?.instrumentType,
        amfiSchemeCode: resolvedAmfiCode,
      }),
    [activeStock.assetClass, activeStock.sector, screenerMatch?.instrumentType, resolvedAmfiCode]
  );

  // Hydrate externally persisted comparison tickers without resetting on every 3.5s price tick
  useEffect(() => {
    if (!comparisonTickers) return;
    const desired = comparisonTickers.map((t) => t.toUpperCase()).slice(0, MAX_SECONDARY_TICKERS);
    setCustomSecondaryQuotes((prev) => {
      const map = new Map(prev.map((q) => [q.ticker.toUpperCase(), q]));
      return desired.map((sym) => {
        const existing = map.get(sym);
        if (existing) return existing;
        const screenerHit = SCREENER_FUNDS.find(
          (f) => f.symbol.toUpperCase() === sym || f.id.toUpperCase() === sym
        );
        if (screenerHit) return buildTerminalQuoteFromScreenerFund(screenerHit);
        return synthesizeCustomTickerReport(sym, stocksRef.current);
      });
    });
  }, [comparisonTickers]);

  // Direct live dataset from parent analytics payload when already fetched (zero extra round-trip)
  const analyticsDataset = useMemo<NormalizedChartDataset | null>(() => {
    if (!analyticsNavHistory || analyticsNavHistory.length < 10) return null;
    const adapted = adaptNavHistoryPayload({ history: analyticsNavHistory });
    return adapted.bars.length >= 10 ? adapted : null;
  }, [analyticsNavHistory]);

  // Attempt live NAV history (via /api/v1/funds/:code/analytics) or Gold klines when not supplied by parent
  useEffect(() => {
    let cancelled = false;
    setFetchedLiveDataset(null);

    if (analyticsDataset) {
      return () => {
        cancelled = true;
      };
    }

    const symUpper = activeStock.ticker.trim().toUpperCase();
    const isGoldAsset = symUpper === 'GOLDBEES' || symUpper === 'GLD' || symUpper === 'XAUUSD';

    if (resolvedAmfiCode) {
      apiFetch(`/api/v1/funds/${encodeURIComponent(resolvedAmfiCode)}/analytics`)
        .then((res) => (res.ok && isJsonResponse(res) ? res.json() : null))
        .then((payload) => {
          if (cancelled || !payload) return;
          const adapted = adaptNavHistoryPayload({ history: payload.navHistory });
          if (adapted.bars.length >= 10) {
            setFetchedLiveDataset(adapted);
          }
        })
        .catch(() => {
          // Keep deterministic baseline silently
        });
    } else if (isGoldAsset) {
      apiFetch('/api/gold/klines?interval=1d&limit=365')
        .then((res) => (res.ok && isJsonResponse(res) ? res.json() : null))
        .then((payload) => {
          if (cancelled || !payload) return;
          const adapted = adaptKlinesPayload(payload);
          if (adapted.bars.length >= 30) {
            setFetchedLiveDataset(adapted);
          }
        })
        .catch(() => {
          // Keep deterministic baseline silently
        });
    }

    return () => {
      cancelled = true;
    };
  }, [activeStock.ticker, resolvedAmfiCode, analyticsDataset]);

  const liveDataset = analyticsDataset ?? fetchedLiveDataset;

  const activeSecondaryStocks = useMemo(() => {
    const primaryUpper = activeStock.ticker.toUpperCase();
    return customSecondaryQuotes
      .filter((item) => item.ticker.toUpperCase() !== primaryUpper)
      .slice(0, MAX_SECONDARY_TICKERS)
      .map((item) => {
        const liveMatch = stocks.find(
          (s) => s.ticker.toUpperCase() === item.ticker.toUpperCase()
        );
        return liveMatch || item;
      });
  }, [customSecondaryQuotes, stocks, activeStock.ticker]);

  // Hydrate real AMFI NAV history for peer overlay series when comparing funds
  useEffect(() => {
    if (!overlayCompareActive || activeSecondaryStocks.length === 0) return;
    let cancelled = false;
    for (const peer of activeSecondaryStocks) {
      const symUpper = peer.ticker.trim().toUpperCase();
      if (peerBarsBySymbol[symUpper]) continue;
      const peerMatch = SCREENER_FUNDS.find(
        (f) => f.symbol.toUpperCase() === symUpper || f.id.toUpperCase() === symUpper
      );
      const amfiCode =
        peerMatch?.amfiCode || (/^\d{5,7}$/.test(symUpper) ? symUpper : undefined);
      if (!amfiCode) continue;

      apiFetch(`/api/v1/funds/${encodeURIComponent(amfiCode)}/analytics`)
        .then((res) => (res.ok && isJsonResponse(res) ? res.json() : null))
        .then((payload) => {
          if (cancelled || !payload) return;
          const adapted = adaptNavHistoryPayload({ history: payload.navHistory });
          if (adapted.bars.length >= 10) {
            setPeerBarsBySymbol((prev) => ({
              ...prev,
              [symUpper]: adapted.bars,
            }));
          }
        })
        .catch(() => {
          // Retain baseline curve silently
        });
    }
    return () => {
      cancelled = true;
    };
  }, [overlayCompareActive, activeSecondaryStocks, peerBarsBySymbol]);

  const isComparing = overlayCompareActive && activeSecondaryStocks.length > 0;

  const fallbackDataset = useMemo(
    () => buildQuoteDataset(activeStock, isNavOnly),
    // Intentionally anchor on symbol, seed history, and navOnly so live price ticks do not tear down drawings/zoom
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeStock.ticker, activeStock.report?.financial_charts?.stock_price_4m, isNavOnly]
  );

  const primaryDataset = liveDataset ?? fallbackDataset;

  const compareSeries = useMemo<CompareChartSeriesInput[] | undefined>(() => {
    if (!isComparing) return undefined;
    const primaryEntry: CompareChartSeriesInput = {
      symbol: activeStock.ticker,
      name: activeStock.name,
      color: COMPARE_COLORS[0],
      bars: primaryDataset.bars,
    };
    const peerEntries = activeSecondaryStocks.map((peer, idx) => {
      const peerSym = peer.ticker.toUpperCase();
      const hydratedPeerBars = peerBarsBySymbol[peerSym];
      const peerScreener = SCREENER_FUNDS.find(
        (f) => f.symbol.toUpperCase() === peerSym
      );
      const peerNavOnly = isNavOnlyInstrument({
        assetClass: peer.assetClass,
        sector: peer.sector,
        instrumentType: peerScreener?.instrumentType,
      });
      return {
        symbol: peer.ticker,
        name: peer.name,
        color: COMPARE_COLORS[(idx + 1) % COMPARE_COLORS.length],
        bars:
          hydratedPeerBars && hydratedPeerBars.length >= 10
            ? hydratedPeerBars
            : buildQuoteDataset(peer, peerNavOnly).bars,
      };
    });
    return [primaryEntry, ...peerEntries].slice(0, 4);
  }, [isComparing, activeStock.ticker, activeStock.name, primaryDataset.bars, activeSecondaryStocks, peerBarsBySymbol]);

  const quickCompareOptions = useMemo(() => {
    const taken = new Set<string>([
      activeStock.ticker.toUpperCase(),
      ...activeSecondaryStocks.map((s) => s.ticker.toUpperCase()),
    ]);
    return stocks.filter((s) => !taken.has(s.ticker.toUpperCase())).slice(0, 4);
  }, [stocks, activeStock.ticker, activeSecondaryStocks]);

  const addSecondaryTicker = (rawSymbol: string) => {
    setCompareError(null);
    const check = validateTickerInput(rawSymbol);
    if (!check.valid) {
      setCompareError(check.error || 'Enter a valid symbol.');
      return;
    }
    const sym = check.normalized;
    if (sym === activeStock.ticker.toUpperCase()) {
      setCompareError(`${sym} is already the primary chart symbol.`);
      return;
    }
    if (activeSecondaryStocks.some((s) => s.ticker.toUpperCase() === sym)) {
      setCompareError(`${sym} is already plotted.`);
      return;
    }
    if (activeSecondaryStocks.length >= MAX_SECONDARY_TICKERS) {
      setCompareError(`Maximum ${MAX_SECONDARY_TICKERS + 1} instruments can be compared at once.`);
      return;
    }

    const existing =
      stocks.find((s) => s.ticker.toUpperCase() === sym) ||
      (() => {
        const hit = SCREENER_FUNDS.find(
          (f) => f.symbol.toUpperCase() === sym || f.id.toUpperCase() === sym
        );
        return hit ? buildTerminalQuoteFromScreenerFund(hit) : synthesizeCustomTickerReport(sym, stocks);
      })();

    const nextQuotes = [...activeSecondaryStocks, existing];
    setCustomSecondaryQuotes(nextQuotes);
    setOverlayCompareActive(true);
    onComparisonTickersChange?.(nextQuotes.map((q) => q.ticker.toUpperCase()));
    setCompareInput('');
  };

  const removeSecondaryTicker = (sym: string) => {
    const up = sym.toUpperCase();
    const nextQuotes = activeSecondaryStocks.filter((q) => q.ticker.toUpperCase() !== up);
    setCustomSecondaryQuotes(nextQuotes);
    if (nextQuotes.length === 0) setOverlayCompareActive(false);
    onComparisonTickersChange?.(nextQuotes.map((q) => q.ticker.toUpperCase()));
  };

  const currency: 'USD' | 'INR' = activeStock.currencyUnit || 'INR';
  const currencySymbol = currency === 'INR' ? '₹' : '$';
  const latestLiveBar =
    liveDataset && liveDataset.bars.length > 0
      ? liveDataset.bars[liveDataset.bars.length - 1]
      : null;
  const prevLiveBar =
    liveDataset && liveDataset.bars.length > 1
      ? liveDataset.bars[liveDataset.bars.length - 2]
      : null;
  const displayPrice =
    liveNavOverride?.nav ??
    (latestLiveBar ? latestLiveBar.close : activeStock.price);
  const displayChange =
    liveNavOverride?.changeAbs ??
    (latestLiveBar && prevLiveBar
      ? Number((latestLiveBar.close - prevLiveBar.close).toFixed(4))
      : activeStock.change);
  const displayChangePct =
    liveNavOverride?.changePct ??
    (latestLiveBar && prevLiveBar && prevLiveBar.close > 0
      ? Number((((latestLiveBar.close - prevLiveBar.close) / prevLiveBar.close) * 100).toFixed(2))
      : activeStock.changePercent);
  const isPositive = displayChangePct >= 0;
  const symbolAlertCount = alerts.filter(
    (a) => a.ticker.toUpperCase() === activeStock.ticker.toUpperCase() && a.notificationsEnabled !== false
  ).length;

  return (
    <div
      data-testid="terminal-main-chart-card"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1220] p-4 sm:p-5 space-y-3.5"
    >
      {/* Institutional Instrument Header */}
      {compactHeader ? (
        <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-display font-semibold text-slate-900 dark:text-slate-100">
              Interactive {isNavOnly ? 'NAV' : 'Price'} History
            </span>
            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
              {isNavOnly ? 'Daily AMFI NAV' : `${screenerMatch?.exchange || activeStock.assetClass || 'NSE/US'} · OHLCV`}
            </span>
            {liveDataset && (
              <>
                <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                <span
                  data-testid="terminal-chart-live-sessions"
                  className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400 tabular-nums"
                >
                  Live History ({liveDataset.bars.length.toLocaleString('en-IN')} sessions
                  {liveDataset.endDate ? ` · through ${liveDataset.endDate}` : ''})
                </span>
              </>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span
              data-testid="terminal-chart-spot-price"
              className="text-xs font-mono font-semibold text-slate-700 dark:text-slate-200 tabular-nums"
            >
              {formatCurrency(displayPrice, 2, currency)}
            </span>
            {onOpenSetAlert && (
              <button
                type="button"
                data-testid="terminal-chart-alert-cta"
                onClick={() => onOpenSetAlert({ ...activeStock, price: displayPrice })}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:border-amber-500/50 text-[11px] font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Bell className="w-3.5 h-3.5 text-amber-500" />
                <span>Set Alert</span>
                {symbolAlertCount > 0 && (
                  <span className="tabular-nums font-mono text-[10.5px] text-amber-600 dark:text-amber-400">
                    ({symbolAlertCount})
                  </span>
                )}
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg sm:text-xl font-display font-bold text-slate-900 dark:text-slate-100 tracking-tight">
                {activeStock.ticker}
              </h2>
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400 truncate max-w-[320px]">
                {activeStock.name}
              </span>
              <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
                {isNavOnly ? 'Mutual Fund · Daily NAV' : `${screenerMatch?.exchange || activeStock.assetClass || 'NSE/US'} · OHLCV`}
              </span>
            </div>

            <div className="flex flex-wrap items-baseline gap-3 mt-1 tabular-nums">
              <span
                data-testid="terminal-chart-spot-price"
                className="text-2xl font-mono font-bold text-slate-900 dark:text-white"
              >
                {formatCurrency(displayPrice, 2, currency)}
              </span>
              <span
                className={`text-xs font-mono font-semibold ${
                  isPositive ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {isPositive ? '+' : ''}
                {displayChange.toFixed(2)} ({isPositive ? '+' : ''}
                {displayChangePct.toFixed(2)}%)
              </span>
              {liveDataset && (
                <span
                  data-testid="terminal-chart-live-sessions"
                  className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400"
                >
                  Live History ({liveDataset.bars.length.toLocaleString('en-IN')} sessions)
                </span>
              )}
            </div>
          </div>

          {/* Right Quick Action: Price/NAV Alert */}
          <div className="flex items-center gap-2 shrink-0">
            {onOpenSetAlert && (
              <button
                type="button"
                data-testid="terminal-chart-alert-cta"
                onClick={() => onOpenSetAlert({ ...activeStock, price: displayPrice })}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:border-amber-500/50 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Bell className="w-3.5 h-3.5 text-amber-500" />
                <span>Set Price Alert</span>
                {symbolAlertCount > 0 && (
                  <span className="tabular-nums font-mono text-[11px] text-amber-600 dark:text-amber-400">
                    ({symbolAlertCount})
                  </span>
                )}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Lightweight Charts v5 Canvas Workstation */}
      <FinanciaProChart
        mode={isComparing ? 'compare' : 'single'}
        symbol={activeStock.ticker}
        instrumentName={activeStock.name}
        currencySymbol={currencySymbol}
        dataset={primaryDataset}
        compareSeries={compareSeries}
        alerts={alerts}
        averageCostLine={!isComparing ? averageCostLine : null}
        transactionMarkers={!isComparing ? transactionMarkers : undefined}
        onRequestCreateAlert={
          onOpenSetAlert
            ? (suggestedPrice) => onOpenSetAlert({ ...activeStock, price: suggestedPrice })
            : undefined
        }
        enableLayoutPersistence={!isComparing}
        height={440}
      />

      {/* Side-by-Side Indexed Comparison Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800/80">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            <GitCompare className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            Compare (Indexed = 100):
          </span>

          {activeSecondaryStocks.length > 0 && (
            <button
              type="button"
              data-testid="terminal-chart-toggle-overlay"
              onClick={() => setOverlayCompareActive((prev) => !prev)}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold transition-colors cursor-pointer ${
                isComparing
                  ? 'border-blue-500/50 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-blue-500/40'
              }`}
            >
              {isComparing ? 'Exit Overlay (Single Chart)' : `Overlay ${activeSecondaryStocks.length} Peers`}
            </button>
          )}

          {activeSecondaryStocks.map((peer, idx) => (
            <span
              key={peer.ticker}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-200"
            >
              <span
                className="w-2 h-2 rounded-full"
                style={{ backgroundColor: COMPARE_COLORS[(idx + 1) % COMPARE_COLORS.length] }}
              />
              {peer.ticker}
              <button
                type="button"
                aria-label={`Remove ${peer.ticker} from comparison`}
                onClick={() => removeSecondaryTicker(peer.ticker)}
                className="text-slate-400 hover:text-rose-500 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}

          {quickCompareOptions.slice(0, 3).map((opt) => (
            <button
              key={opt.ticker}
              type="button"
              onClick={() => addSecondaryTicker(opt.ticker)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-dashed border-slate-300 dark:border-slate-700 text-[11px] font-mono text-slate-600 dark:text-slate-400 hover:border-blue-500 hover:text-blue-600 dark:hover:text-blue-400 transition-colors cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              {opt.ticker}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (compareInput.trim()) addSecondaryTicker(compareInput);
          }}
          className="flex items-center gap-1.5 shrink-0"
        >
          <input
            type="text"
            value={compareInput}
            onChange={(e) => {
              setCompareInput(e.target.value);
              if (compareError) setCompareError(null);
            }}
            placeholder="Overlay ticker…"
            aria-label="Add comparison ticker"
            className="w-32 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
          />
          <button
            type="submit"
            className="px-2.5 py-1 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 text-[11px] font-semibold hover:opacity-90 cursor-pointer whitespace-nowrap"
          >
            Compare
          </button>
        </form>
      </div>

      {compareError && (
        <div role="alert" className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
          {compareError}
        </div>
      )}
    </div>
  );
};
