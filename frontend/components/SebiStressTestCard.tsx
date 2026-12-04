import React, { useEffect, useMemo, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, Info, ShieldCheck } from 'lucide-react';
import {
  fetchFundStressTest,
  type V1FundStressTestResponse,
} from '../services/financiaApiClient';
import {
  classifySebi2026Scheme,
  SEBI_2026_CIRCULAR_REF,
  SEBI_STRESS_TEST_CIRCULAR_REF,
} from '../utils/sebiTaxonomyEngine';

export interface SebiStressTestCardProps {
  schemeCode: string;
  schemeName: string;
  category: string;
  amc?: string;
  observedEquityPct?: number | null;
}

export const SebiStressTestCard: React.FC<SebiStressTestCardProps> = ({
  schemeCode,
  schemeName,
  category,
  amc,
  observedEquityPct = null,
}) => {
  const [data, setData] = useState<V1FundStressTestResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);

  const localTaxonomy = useMemo(
    () =>
      classifySebi2026Scheme({
        schemeName,
        category,
        amc: amc ?? null,
        observedEquityPct,
      }),
    [schemeName, category, amc, observedEquityPct]
  );

  useEffect(() => {
    let active = true;
    if (!schemeCode.trim()) return;
    setLoading(true);
    fetchFundStressTest(schemeCode)
      .then((res) => {
        if (active) setData(res);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [schemeCode]);

  const taxonomy = data?.sebi2026 ?? localTaxonomy;
  const assessment = data?.assessment ?? null;

  const maxBarDays = useMemo(() => {
    if (!assessment) return 30;
    return Math.max(
      10,
      assessment.daysToLiquidate50PctStressed,
      assessment.daysToLiquidate50PctNormal,
      assessment.daysToLiquidate25PctStressed
    );
  }, [assessment]);

  const tierTone =
    assessment?.tier === 'High Liquidity'
      ? 'text-emerald-700 dark:text-emerald-400'
      : assessment?.tier === 'Moderate Liquidity'
        ? 'text-amber-700 dark:text-amber-400'
        : 'text-rose-700 dark:text-rose-400';

  const floorStatusText =
    taxonomy.equityFloorAudit.status === 'COMPLIANT'
      ? 'Compliant (>=80% Equity)'
      : taxonomy.equityFloorAudit.status === 'BELOW_80_FLOOR'
        ? `Below 80% Floor (-${taxonomy.equityFloorAudit.shortfallPct?.toFixed(2)}%)`
        : taxonomy.equityFloorAudit.status === 'UNVERIFIED'
          ? 'Unverified (Awaiting Asset Mix)'
          : 'Standard Mandate';

  const floorStatusTone =
    taxonomy.equityFloorAudit.status === 'COMPLIANT'
      ? 'text-emerald-700 dark:text-emerald-400'
      : taxonomy.equityFloorAudit.status === 'BELOW_80_FLOOR'
        ? 'text-rose-700 dark:text-rose-400'
        : 'text-slate-600 dark:text-slate-400';

  return (
    <section
      data-testid="sebi-stress-test-card"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            <ShieldCheck className="w-4 h-4 text-slate-700 dark:text-slate-300" />
            <span>SEBI 2026 Compliance &amp; Liquidity Stress-Test</span>
          </div>
          <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              {taxonomy.primaryCategory}
            </span>
            <span className="mx-2 text-slate-400">·</span>
            <span>{taxonomy.subCategory}</span>
            {taxonomy.requires80PctEquityFloor && (
              <>
                <span className="mx-2 text-slate-400">·</span>
                <span className={`font-medium ${floorStatusTone}`}>{floorStatusText}</span>
              </>
            )}
          </p>
        </div>

        <div className="text-right text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          {assessment ? (
            <>
              <div className={`font-semibold ${tierTone}`}>{assessment.tier}</div>
              <div>Disclosure: {assessment.disclosureMonth}</div>
            </>
          ) : (
            <div className="font-medium text-slate-500 dark:text-slate-400">
              {loading ? 'Loading AMFI disclosure...' : 'Stress Disclosure: N/A'}
            </div>
          )}
        </div>
      </div>

      {/* Legacy Solution-Oriented or Sectoral Debt Notice */}
      {taxonomy.legacyOrSectoralDebtNotice && (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
          <span>{taxonomy.legacyOrSectoralDebtNotice}</span>
        </div>
      )}

      {/* Life Cycle Glide-Path Metadata (if applicable) */}
      {taxonomy.lifeCycle.isLifeCycleFund && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 text-xs">
          <div>
            <div className="text-slate-500 dark:text-slate-400">Life Cycle Stage</div>
            <div className="mt-0.5 font-semibold text-slate-900 dark:text-slate-100">
              {taxonomy.lifeCycle.glidePathStage}
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">Target Maturity</div>
            <div className="mt-0.5 font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
              {taxonomy.lifeCycle.targetMaturityYear ?? 'Open'} (
              {taxonomy.lifeCycle.yearsToMaturity ?? '—'} yrs remaining)
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">Indicative Glide Band</div>
            <div className="mt-0.5 font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
              Equity {taxonomy.lifeCycle.indicativeEquityBandPct?.[0]}–
              {taxonomy.lifeCycle.indicativeEquityBandPct?.[1]}% · Debt{' '}
              {taxonomy.lifeCycle.indicativeDebtBandPct?.[0]}–
              {taxonomy.lifeCycle.indicativeDebtBandPct?.[1]}%
            </div>
          </div>
        </div>
      )}

      {/* 80% Equity Floor Detail (when triggered) */}
      {taxonomy.requires80PctEquityFloor && (
        <div className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-400">
          {taxonomy.equityFloorAudit.status === 'COMPLIANT' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400 mt-0.5" />
          ) : (
            <Info className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
          )}
          <span>{taxonomy.equityFloorAudit.rationale}</span>
        </div>
      )}

      {/* Liquidity Stress-Test Horizontal Bars & Risk Ratios */}
      {assessment ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* 25% Portfolio Liquidation */}
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  Days to Liquidate 25% Portfolio
                </span>
                <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                  Normal vs. Stressed
                </span>
              </div>
              <div className="space-y-2">
                <div>
                  <div className="flex justify-between text-xs mb-1 tabular-nums">
                    <span className="text-slate-500 dark:text-slate-400">Normal Volume</span>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {assessment.daysToLiquidate25PctNormal.toFixed(1)} days
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-slate-500 dark:bg-slate-400"
                      style={{
                        width: `${Math.min(100, Math.max(4, (assessment.daysToLiquidate25PctNormal / maxBarDays) * 100))}%`,
                      }}
                    />
                  </div>
                </div>
                <div>
                  <div className="flex justify-between text-xs mb-1 tabular-nums">
                    <span className="text-slate-500 dark:text-slate-400">Stressed Volume</span>
                    <span className="font-semibold text-amber-700 dark:text-amber-400">
                      {assessment.daysToLiquidate25PctStressed.toFixed(1)} days
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-amber-500"
                      style={{
                        width: `${Math.min(100, Math.max(4, (assessment.daysToLiquidate25PctStressed / maxBarDays) * 100))}%`,
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* 50% Portfolio Liquidation */}
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  Days to Liquidate 50% Portfolio
                </span>
                <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                  {assessment.stressMultiplier50Pct.toFixed(2)}× stress factor
                </span>
              </div>
              <div className="space-y-2">
                <div>
                  <div className="flex justify-between text-xs mb-1 tabular-nums">
                    <span className="text-slate-500 dark:text-slate-400">Normal Volume</span>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {assessment.daysToLiquidate50PctNormal.toFixed(1)} days
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-blue-600 dark:bg-blue-400"
                      style={{
                        width: `${Math.min(100, Math.max(4, (assessment.daysToLiquidate50PctNormal / maxBarDays) * 100))}%`,
                      }}
                    />
                  </div>
                </div>
                <div>
                  <div className="flex justify-between text-xs mb-1 tabular-nums">
                    <span className="text-slate-500 dark:text-slate-400">Stressed Volume</span>
                    <span className={`font-semibold ${tierTone}`}>
                      {assessment.daysToLiquidate50PctStressed.toFixed(1)} days
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        assessment.tier === 'High Liquidity'
                          ? 'bg-emerald-500'
                          : assessment.tier === 'Moderate Liquidity'
                            ? 'bg-amber-500'
                            : 'bg-rose-500'
                      }`}
                      style={{
                        width: `${Math.min(100, Math.max(4, (assessment.daysToLiquidate50PctStressed / maxBarDays) * 100))}%`,
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* 3-Metric Institutional Readout Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 px-3.5 py-2.5">
              <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Top-20 Impact Cost
              </div>
              <div className="mt-1 text-base font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                {assessment.top20ImpactCostBps.toFixed(1)} bps
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Estimated execution friction
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 px-3.5 py-2.5">
              <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Top-10 Investor Share
              </div>
              <div
                className={`mt-1 text-base font-semibold tabular-nums ${
                  assessment.investorConcentrationElevated
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-slate-900 dark:text-slate-100'
                }`}
              >
                {assessment.top10InvestorSharePct.toFixed(2)}%
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {assessment.investorConcentrationElevated
                  ? 'Elevated investor concentration (>25%)'
                  : 'Diversified unit-holder base'}
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 px-3.5 py-2.5">
              <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Portfolio vs. Benchmark P/E
              </div>
              <div className="mt-1 text-base font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                {assessment.portfolioPe !== null && assessment.benchmarkPe !== null
                  ? `${assessment.portfolioPe.toFixed(1)}× vs ${assessment.benchmarkPe.toFixed(1)}×`
                  : 'Fixed Income / N/A'}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {assessment.peSpreadPct !== null
                  ? `${assessment.peSpreadPct >= 0 ? '+' : ''}${assessment.peSpreadPct.toFixed(1)}% vs benchmark`
                  : 'Yield-to-maturity mandate'}
              </div>
            </div>
          </div>

          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
            {assessment.informationalSummary}
          </p>
        </div>
      ) : (
        <div className="flex items-start gap-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 px-3.5 py-3 text-xs text-slate-600 dark:text-slate-400">
          <Activity className="w-4 h-4 shrink-0 mt-0.5 text-slate-500" />
          <span>
            {data?.reason ??
              'SEBI / AMFI monthly liquidity stress-test disclosure applies primarily to Small Cap, Mid Cap, and eligible Debt funds; no active filing applies to this scheme.'}
          </span>
        </div>
      )}

      {/* Mandatory Regulatory Footnote */}
      <div className="border-t border-slate-100 dark:border-slate-800 pt-2.5 text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap justify-between gap-2">
        <span>
          Framework: {SEBI_2026_CIRCULAR_REF} · {SEBI_STRESS_TEST_CIRCULAR_REF}
        </span>
        <span>Informational research disclosure only — not investment advice.</span>
      </div>
    </section>
  );
};
