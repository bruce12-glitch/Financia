import React, { useEffect, useMemo, useState } from 'react';
import { ChevronRight, Sparkles } from 'lucide-react';
import { GOLD_BULLION_ASSETS } from '../data/tradingViewData';
import { MarketSymbolRow } from '../types/markets';
import { buildSvgAreaPath, buildSvgPolylinePath, formatSignedPercent } from '../utils/marketCalculations';
import {
  fetchGoldSpotKlines,
  fetchTerminalCatalogStats,
  type TerminalDbStats,
} from '../services/financiaApiClient';

interface LiveGoldAllocationCardProps {
  onSelectSymbol: (row: MarketSymbolRow) => void;
}

export const LiveGoldAllocationCard: React.FC<LiveGoldAllocationCardProps> = ({
  onSelectSymbol,
}) => {
  const [spotPrice, setSpotPrice] = useState<number | null>(null);
  const [spotChangePct, setSpotChangePct] = useState<number | null>(null);
  const [sparkline, setSparkline] = useState<number[]>(() => [...GOLD_BULLION_ASSETS[0].sparkline]);
  const [goldSource, setGoldSource] = useState<string>('baseline');
  const [catalogStats, setCatalogStats] = useState<TerminalDbStats | null>(null);

  useEffect(() => {
    let cancelled = false;

    const hydrate = async () => {
      const [klineData, statsData] = await Promise.all([
        fetchGoldSpotKlines('PAXGUSDT', '1d', 30),
        fetchTerminalCatalogStats(),
      ]);

      if (cancelled) return;

      if (klineData && Array.isArray(klineData.candles) && klineData.candles.length >= 2) {
        const closes = klineData.candles
          .map((c) => Number(c.close))
          .filter((v) => Number.isFinite(v) && v > 0);

        if (closes.length >= 2) {
          const latest = closes[closes.length - 1];
          const prev = closes[closes.length - 2];
          const pct = prev > 0 ? ((latest - prev) / prev) * 100 : 0;
          setSpotPrice(latest);
          setSpotChangePct(Number(pct.toFixed(2)));
          setSparkline(closes);
          setGoldSource(klineData.source || 'live');
        }
      }

      if (statsData && statsData.totalSchemes > 0) {
        setCatalogStats(statsData);
      }
    };

    void hydrate();
    return () => {
      cancelled = true;
    };
  }, []);

  const displayGoldPrice =
    spotPrice !== null
      ? `$${spotPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : GOLD_BULLION_ASSETS[0].price;

  const displayGoldDelta =
    spotChangePct !== null ? spotChangePct : GOLD_BULLION_ASSETS[0].changePercent;

  const allocationShares = useMemo(() => {
    if (!catalogStats || catalogStats.totalSchemes <= 0) {
      return {
        isLive: false,
        subtitle: 'Institutional Pillar Share (Baseline)',
        left: { label: 'Gold & Bullion', pct: 42.0, countLabel: 'Core Hedge' },
        mid: { label: 'Mutual Funds', pct: 35.5, countLabel: 'Active Direct' },
        right: { label: 'Debt & Gilts', pct: 22.5, countLabel: 'Sovereign' },
      };
    }

    const total = Math.max(1, catalogStats.totalSchemes);
    const mfCount = Math.max(0, catalogStats.mutualFundCount);
    const etfCount = Math.max(0, catalogStats.etfCount);
    const indexFofCount = Math.max(0, catalogStats.indexFundCount + catalogStats.fofCount);
    const coveredTotal = Math.max(1, mfCount + etfCount + indexFofCount || total);

    const mfPct = Number(((mfCount / coveredTotal) * 100).toFixed(1));
    const etfPct = Number(((etfCount / coveredTotal) * 100).toFixed(1));
    const indexPct = Number(Math.max(0, 100 - mfPct - etfPct).toFixed(1));

    return {
      isLive: true,
      subtitle: `Live AMFI Registry Mix · ${catalogStats.totalSchemes.toLocaleString('en-IN')} Schemes${
        catalogStats.latestNavDate ? ` (${catalogStats.latestNavDate})` : ''
      }`,
      left: {
        label: 'ETFs & Gold',
        pct: etfPct,
        countLabel: `${etfCount.toLocaleString('en-IN')} ETFs`,
      },
      mid: {
        label: 'Mutual Funds',
        pct: mfPct,
        countLabel: `${mfCount.toLocaleString('en-IN')} MFs`,
      },
      right: {
        label: 'Index & FoF',
        pct: indexPct,
        countLabel: `${indexFofCount.toLocaleString('en-IN')} Funds`,
      },
    };
  }, [catalogStats]);

  const goldSourceLabel =
    goldSource === 'binance-spot-gold-rest'
      ? 'LIVE SPOT'
      : goldSource === 'financia-fallback'
        ? 'CACHED SPOT'
        : 'BULLION & ETF';

  return (
    <div
      data-testid="live-gold-allocation-card"
      className="glass-card-light dark:bg-[#0b1220] rounded-[14px] border border-[#e3e8ee] dark:border-slate-800 p-5 flex flex-col justify-between"
    >
      <div>
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-7 h-7 rounded-full bg-[#D97706] text-white text-xs font-bold flex items-center justify-center shrink-0">
              Au
            </span>
            <span className="text-sm font-bold text-[#131722] dark:text-slate-100 truncate">
              Global Gold &amp; Allocation Flows
            </span>
          </div>
          <span className="text-[10.5px] font-mono bg-[#F0F3FA] dark:bg-slate-800 text-[#787B86] dark:text-slate-300 px-1.5 py-0.5 rounded inline-flex items-center gap-1 shrink-0">
            <Sparkles className="w-2.5 h-2.5 text-[#D97706]" />
            {goldSourceLabel}
          </span>
        </div>

        <div className="flex items-baseline gap-2 tabular-nums">
          <span className="text-xl font-bold text-[#131722] dark:text-white">{displayGoldPrice}</span>
          <span className="text-[11px] text-[#787B86] dark:text-slate-400">
            PAXG / LBMA Spot Gold (oz)
          </span>
          <span
            className={`text-xs font-semibold ${
              displayGoldDelta >= 0
                ? 'text-[#089981] dark:text-emerald-400'
                : 'text-[#F23645] dark:text-rose-400'
            }`}
          >
            {formatSignedPercent(displayGoldDelta)}
          </span>
        </div>

        <svg viewBox="0 0 480 86" className="w-full h-20 mt-2">
          <defs>
            <linearGradient id="goldMiniGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#D97706" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#D97706" stopOpacity="0.01" />
            </linearGradient>
          </defs>
          <path d={buildSvgAreaPath(sparkline, 480, 76, 8)} fill="url(#goldMiniGrad)" />
          <path
            d={buildSvgPolylinePath(sparkline, 480, 76, 8)}
            fill="none"
            stroke="#D97706"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>

        {/* Live Catalog / Institutional Share Bar */}
        <div className="mt-3 pt-3 border-t border-[#E0E3EB] dark:border-slate-800">
          <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[#131722] dark:text-slate-100 mb-2">
            <span className="truncate">{allocationShares.subtitle}</span>
          </div>
          <div className="grid grid-cols-3 text-xs mb-1.5 tabular-nums">
            <div>
              <span className="text-[#D97706]">●</span>{' '}
              <span className="text-[#131722] dark:text-slate-200">{allocationShares.left.label}</span>
              <div className="font-semibold text-[#131722] dark:text-white">
                {allocationShares.left.pct}%{' '}
                <span className="text-[10px] font-normal text-[#787B86] dark:text-slate-400">
                  ({allocationShares.left.countLabel})
                </span>
              </div>
            </div>
            <div>
              <span className="text-[#2962FF]">●</span>{' '}
              <span className="text-[#131722] dark:text-slate-200">{allocationShares.mid.label}</span>
              <div className="font-semibold text-[#131722] dark:text-white">
                {allocationShares.mid.pct}%{' '}
                <span className="text-[10px] font-normal text-[#787B86] dark:text-slate-400">
                  ({allocationShares.mid.countLabel})
                </span>
              </div>
            </div>
            <div className="text-right">
              <span className="text-[#089981]">●</span>{' '}
              <span className="text-[#131722] dark:text-slate-200">{allocationShares.right.label}</span>
              <div className="font-semibold text-[#131722] dark:text-white">
                {allocationShares.right.pct}%{' '}
                <span className="text-[10px] font-normal text-[#787B86] dark:text-slate-400">
                  ({allocationShares.right.countLabel})
                </span>
              </div>
            </div>
          </div>
          <div className="w-full h-2 rounded-full overflow-hidden flex bg-[#F0F3FA] dark:bg-slate-800">
            <div className="bg-[#D97706] h-full" style={{ width: `${allocationShares.left.pct}%` }} />
            <div className="bg-[#2962FF] h-full" style={{ width: `${allocationShares.mid.pct}%` }} />
            <div className="bg-[#089981] h-full" style={{ width: `${allocationShares.right.pct}%` }} />
          </div>
        </div>

        <div className="mt-5 space-y-2.5">
          {GOLD_BULLION_ASSETS.slice(1, 3).map((asset) => (
            <button
              key={asset.symbol}
              type="button"
              onClick={() => onSelectSymbol(asset)}
              className="w-full flex items-center justify-between py-1 px-2 -mx-2 rounded-lg hover:bg-[#F8F9FD] dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2.5">
                <span
                  className="w-8 h-8 rounded-full flex items-center justify-center text-white text-xs font-bold"
                  style={{ backgroundColor: asset.badgeColor }}
                >
                  {asset.badgeText}
                </span>
                <div className="text-left">
                  <div className="text-sm font-semibold text-[#131722] dark:text-slate-100">
                    {asset.name}
                  </div>
                  <span className="text-[11px] font-mono bg-[#F0F3FA] dark:bg-slate-800 text-[#787B86] dark:text-slate-300 px-1.5 py-0.5 rounded">
                    {asset.symbol}
                  </span>
                </div>
              </div>
              <div className="text-right tabular-nums">
                <div className="text-sm font-semibold text-[#131722] dark:text-slate-100">
                  {asset.price}{' '}
                  <span className="text-[10px] text-[#787B86] dark:text-slate-400">{asset.unit}</span>
                </div>
                <div
                  className={`text-xs font-medium ${
                    asset.changePercent >= 0
                      ? 'text-[#089981] dark:text-emerald-400'
                      : 'text-[#F23645] dark:text-rose-400'
                  }`}
                >
                  {formatSignedPercent(asset.changePercent)}
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>

      <button
        type="button"
        onClick={() => onSelectSymbol(GOLD_BULLION_ASSETS[1])}
        className="mt-4 text-xs font-semibold text-[#2962FF] dark:text-blue-400 hover:underline inline-flex items-center gap-0.5 cursor-pointer self-start"
      >
        <span>Inspect Gold Bullion</span>
        <ChevronRight className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
