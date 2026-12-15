import React, { useEffect, useState } from 'react';
import { BullionCandle, TreasuryTenorPoint } from './liveLandingEngine';
import { apiFetch, isJsonResponse } from '../frontend/services/financiaApiClient';

interface HeroTickerMarqueeProps {
  onSelectTicker?: (lookupSymbol: string) => void;
  liveFeedActive?: boolean;
}

interface LiveTickerItem {
  id: string;
  label: string;
  formattedValue: string;
  changePct: number | null;
  lookupSymbol: string;
}

/**
 * Neutral Macro, Benchmark & Catalog Coverage Ticker Tape.
 * Strictly SEBI non-advisory: displays ONLY neutral market benchmarks, macro yields,
 * commodity spot references, and AMFI database coverage counts — zero individual
 * mutual fund schemes are showcased or promoted.
 */
export const HeroTickerMarquee: React.FC<HeroTickerMarqueeProps> = ({
  onSelectTicker,
  liveFeedActive = true,
}) => {
  const [items, setItems] = useState<LiveTickerItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    const controller = new AbortController();

    async function fetchNeutralMacroTape() {
      try {
        const statsFetch = (async (): Promise<LiveTickerItem[]> => {
          const res = await apiFetch('/api/db/terminal/stats', { signal: controller.signal });
          if (!res.ok || !isJsonResponse(res)) return [];
          const stats = (await res.json()) as {
            totalSchemes?: number;
            activeSchemes?: number;
            etfCount?: number;
            amcCount?: number;
            latestNavDate?: string | null;
          };
          const out: LiveTickerItem[] = [];
          if (typeof stats.totalSchemes === 'number' && stats.totalSchemes > 0) {
            out.push({
              id: 'catalog-total',
              label: 'AMFI Schemes Indexed',
              formattedValue: stats.totalSchemes.toLocaleString('en-IN'),
              changePct: null,
              lookupSymbol: 'SCREENER',
            });
          }
          if (typeof stats.amcCount === 'number' && stats.amcCount > 0) {
            out.push({
              id: 'catalog-amcs',
              label: 'SEBI Registered AMCs',
              formattedValue: `${stats.amcCount}`,
              changePct: null,
              lookupSymbol: 'SCREENER',
            });
          }
          if (typeof stats.etfCount === 'number' && stats.etfCount > 0) {
            out.push({
              id: 'catalog-etfs',
              label: 'ETFs & Exchange Traded',
              formattedValue: stats.etfCount.toLocaleString('en-IN'),
              changePct: null,
              lookupSymbol: 'SCREENER',
            });
          }
          if (stats.latestNavDate) {
            out.push({
              id: 'catalog-nav-date',
              label: 'AMFI NAV Ledger Date',
              formattedValue: stats.latestNavDate,
              changePct: null,
              lookupSymbol: 'SCREENER',
            });
          }
          return out;
        })();

        const goldFetch = (async (): Promise<LiveTickerItem | null> => {
          const res = await apiFetch('/api/gold/klines?symbol=PAXGUSDT&interval=1d&limit=2', {
            signal: controller.signal,
          });
          if (!res.ok || !isJsonResponse(res)) return null;
          const data = (await res.json()) as { candles?: BullionCandle[] };
          const candles = Array.isArray(data.candles) ? data.candles : [];
          if (candles.length === 0) return null;
          const latest = candles[candles.length - 1];
          const prev = candles.length > 1 ? candles[candles.length - 2] : null;
          const pct =
            prev && prev.close > 0
              ? Number((((latest.close - prev.close) / prev.close) * 100).toFixed(2))
              : null;
          return {
            id: 'spot-gold-paxg',
            label: 'PAXG Spot Gold',
            formattedValue: `$${latest.close.toLocaleString('en-US', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}`,
            changePct: pct,
            lookupSymbol: 'SCREENER',
          };
        })();

        const treasuryFetch = (async (): Promise<LiveTickerItem[]> => {
          const res = await apiFetch('/api/macro/treasury-rates', {
            signal: controller.signal,
          });
          if (!res.ok || !isJsonResponse(res)) return [];
          const data = (await res.json()) as {
            usTreasury?: { tenors?: TreasuryTenorPoint[] };
          };
          const tenors = Array.isArray(data.usTreasury?.tenors) ? data.usTreasury.tenors : [];
          const wanted = ['2Y', '10Y', '30Y'];
          const results: LiveTickerItem[] = [];
          for (const w of wanted) {
            const found = tenors.find((t) => t.label.toUpperCase() === w);
            if (found && Number.isFinite(found.yieldPct)) {
              results.push({
                id: `ust-${w}`,
                label: `US ${w} Treasury`,
                formattedValue: `${found.yieldPct.toFixed(2)}%`,
                changePct: null,
                lookupSymbol: 'SCREENER',
              });
            }
          }
          return results;
        })();

        const [settledStats, settledGold, settledTreasury] = await Promise.allSettled([
          statsFetch,
          goldFetch,
          treasuryFetch,
        ]);

        const nextItems: LiveTickerItem[] = [];
        if (settledStats.status === 'fulfilled' && settledStats.value.length > 0) {
          nextItems.push(...settledStats.value);
        }
        if (settledGold.status === 'fulfilled' && settledGold.value) {
          nextItems.push(settledGold.value);
        }
        if (settledTreasury.status === 'fulfilled' && settledTreasury.value.length > 0) {
          nextItems.push(...settledTreasury.value);
        }

        // Neutral statutory & benchmark reference items ensure tape never renders empty offline
        if (nextItems.length < 4) {
          nextItems.push(
            {
              id: 'ref-sebi-non-advisory',
              label: 'Research Mode',
              formattedValue: 'Non-Advisory · Zero Recommendations',
              changePct: null,
              lookupSymbol: 'SCREENER',
            },
            {
              id: 'ref-fifo-tax',
              label: 'Indian Tax Engine',
              formattedValue: 'FIFO · STCG/LTCG · XIRR',
              changePct: null,
              lookupSymbol: 'SCREENER',
            }
          );
        }

        setItems(nextItems);
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
      } finally {
        setLoading(false);
      }
    }

    void fetchNeutralMacroTape();
    return () => controller.abort();
  }, []);

  const renderTrack = (copyKey: 'primary' | 'clone') => (
    <div
      className="flex items-center shrink-0 divide-x divide-white/[0.07]"
      aria-hidden={copyKey === 'clone' ? true : undefined}
    >
      {items.map((item) => {
        const hasDelta = typeof item.changePct === 'number';
        const isPositive = (item.changePct ?? 0) >= 0;
        const deltaLabel = hasDelta
          ? `${isPositive ? '+' : ''}${item.changePct!.toFixed(2)}%`
          : null;

        return (
          <button
            key={`${copyKey}-${item.id}`}
            type="button"
            tabIndex={copyKey === 'clone' ? -1 : 0}
            onClick={() => onSelectTicker?.(item.lookupSymbol)}
            aria-label={
              copyKey === 'primary'
                ? `${item.label} ${item.formattedValue}${deltaLabel ? ` ${deltaLabel}` : ''}`
                : undefined
            }
            className="inline-flex items-center gap-2.5 px-5 py-2 text-[12.5px] leading-none hover:bg-white/[0.06] transition-colors cursor-pointer shrink-0 whitespace-nowrap"
          >
            <span className="font-medium text-[#94a3b8] tracking-[-0.005em]">
              {item.label}
            </span>
            <span className="font-mono tabular-nums font-medium text-white">
              {item.formattedValue}
            </span>
            {deltaLabel && (
              <span
                className={`inline-flex items-center gap-0.5 font-mono tabular-nums text-[11.5px] font-medium ${
                  isPositive ? 'text-[#34d399]' : 'text-[#fb7185]'
                }`}
              >
                <span aria-hidden="true" className="text-[8px] leading-none">
                  {isPositive ? '▲' : '▼'}
                </span>
                <span>{deltaLabel}</span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );

  return (
    <div
      data-testid="hero-ticker-marquee"
      aria-label="Neutral AMFI catalog coverage, Spot Gold and Treasury yield tape"
      className="relative z-20 w-full h-11 bg-[#050914]/92 backdrop-blur-xl border-t border-white/[0.1] overflow-hidden flex items-center shrink-0"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 w-16 z-10 bg-gradient-to-r from-[#050914] to-transparent"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 right-0 w-16 z-10 bg-gradient-to-l from-[#050914] to-transparent"
      />

      {loading || items.length === 0 ? (
        <div className="w-full text-center text-[12px] text-[#94a3b8] font-mono px-4 truncate">
          {loading
            ? 'Loading AMFI catalog coverage, bullion benchmarks & sovereign yield curves...'
            : 'Neutral AMFI research database ready below.'}
        </div>
      ) : (
        <div
          className={`flex w-max items-center ${
            liveFeedActive
              ? 'animate-financia-marquee hover:[animation-play-state:paused]'
              : ''
          }`}
        >
          {renderTrack('primary')}
          {renderTrack('clone')}
        </div>
      )}
    </div>
  );
};
