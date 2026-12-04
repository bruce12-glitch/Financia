import React from 'react';
import { createPortal } from 'react-dom';
import type { V1PortfolioXrayResponse } from '../services/financiaApiClient';
import type { MonteCarloConfig, MonteCarloResult } from '../utils/monteCarloEngine';

export interface PortfolioAuditPrintViewProps {
  xrayResponse: V1PortfolioXrayResponse | null;
  monteCarloResult: MonteCarloResult | null;
  monteCarloConfig?: MonteCarloConfig | null;
  portfolioLabel?: string;
}

function formatInr(value: number): string {
  return `₹${Math.round(value).toLocaleString('en-IN')}`;
}

export const PortfolioAuditPrintView: React.FC<PortfolioAuditPrintViewProps> = ({
  xrayResponse,
  monteCarloResult,
  monteCarloConfig,
  portfolioLabel = 'Financia Institutional Portfolio Audit',
}) => {
  const generatedUtc = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  const xray = xrayResponse?.xray ?? null;
  const stressAlerts = xrayResponse?.stressAlerts ?? [];
  const sebiAudits = xrayResponse?.sebi2026Audits ?? [];

  const content = (
    <div
      data-testid="portfolio-audit-print-view"
      className="financia-print-only bg-white text-slate-900 font-sans text-xs leading-normal"
    >
      {/* Document Header */}
      <header className="border-b-2 border-slate-900 pb-3 mb-4 flex items-end justify-between">
        <div>
          <div className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-500">
            FINANCIA · INSTITUTIONAL RESEARCH AUDIT
          </div>
          <h1 className="text-xl font-bold tracking-tight text-slate-950 mt-0.5">
            {portfolioLabel}
          </h1>
          <div className="text-[11px] text-slate-600 mt-0.5">
            Quarterly Portfolio X-Ray, SEBI 2026 Compliance, Liquidity Stress &amp; Stochastic Outlook
          </div>
        </div>
        <div className="text-right text-[10px] text-slate-600 tabular-nums">
          <div>Generated: {generatedUtc}</div>
          <div>
            Oldest Scheme Disclosure: {xray?.oldestDataAsOf ?? 'Not Available'}
          </div>
          <div>Currency Basis: INR (₹) · Decimal ROUND_HALF_EVEN</div>
        </div>
      </header>

      {/* Section 1: Executive Portfolio Summary */}
      <section className="print-section mb-4">
        <h2 className="text-xs font-bold uppercase tracking-wider border-b border-slate-300 pb-1 mb-2">
          1. Executive Portfolio Metrics &amp; Cost Drag
        </h2>
        {xray ? (
          <div className="grid grid-cols-4 gap-3">
            <div className="border border-slate-300 rounded p-2.5">
              <div className="text-[10px] uppercase text-slate-500">Analyzed Portfolio Value</div>
              <div className="text-base font-bold tabular-nums mt-0.5">
                {formatInr(xray.totalValueInr)}
              </div>
              <div className="text-[10px] text-slate-500 tabular-nums">
                {xray.schemeCount} schemes · {xray.totalUniqueSecurities} ISINs
              </div>
            </div>
            <div className="border border-slate-300 rounded p-2.5">
              <div className="text-[10px] uppercase text-slate-500">Disclosure Coverage</div>
              <div className="text-base font-bold tabular-nums mt-0.5">
                {xray.disclosureCoveragePct.toFixed(1)}%
              </div>
              <div className="text-[10px] text-slate-500 tabular-nums">
                Other / Undisclosed: {xray.undisclosedPortfolioPct.toFixed(1)}%
              </div>
            </div>
            <div className="border border-slate-300 rounded p-2.5">
              <div className="text-[10px] uppercase text-slate-500">Concentration (HHI / N_eff)</div>
              <div className="text-base font-bold tabular-nums mt-0.5">
                {xray.effectiveHoldingsCount.toFixed(1)} eff. holdings
              </div>
              <div className="text-[10px] text-slate-500 tabular-nums">
                HHI: {xray.lookThroughHhi.toFixed(1)} · {xray.overlappingSecuritiesCount} overlaps
              </div>
            </div>
            <div className="border border-slate-300 rounded p-2.5">
              <div className="text-[10px] uppercase text-slate-500">Weighted TER &amp; 10Y Drag</div>
              <div className="text-base font-bold tabular-nums mt-0.5">
                {xray.weightedTerPct.toFixed(2)}% p.a.
              </div>
              <div className="text-[10px] text-slate-500 tabular-nums">
                1Y: {formatInr(xray.projected1YFeeDragInr)} · 10Y: {formatInr(xray.projected10YFeeDragInr)}
              </div>
            </div>
          </div>
        ) : (
          <p className="text-slate-600">
            Open the Portfolio X-Ray tab before exporting to populate full look-through metrics.
          </p>
        )}
      </section>

      {/* Section 2: True Asset Split & AMC Concentration */}
      {xray && (
        <section className="print-section mb-4 grid grid-cols-2 gap-4">
          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider border-b border-slate-300 pb-1 mb-2">
              2A. True Look-Through Asset Split (Unscaled)
            </h2>
            <table className="w-full text-left border-collapse text-[11px]">
              <thead>
                <tr className="border-b border-slate-300 text-slate-600">
                  <th className="py-1 font-semibold">Asset Bucket</th>
                  <th className="py-1 font-semibold text-right">Weight %</th>
                  <th className="py-1 font-semibold text-right">Value (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 tabular-nums">
                {xray.assetSplit.map((s) => (
                  <tr key={s.label}>
                    <td className="py-1">{s.label}</td>
                    <td className="py-1 text-right font-semibold">{s.weightPct.toFixed(2)}%</td>
                    <td className="py-1 text-right">{formatInr(s.valueInr)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider border-b border-slate-300 pb-1 mb-2">
              2B. AMC Concentration &amp; SEBI 2026 Checks
            </h2>
            <table className="w-full text-left border-collapse text-[11px]">
              <thead>
                <tr className="border-b border-slate-300 text-slate-600">
                  <th className="py-1 font-semibold">AMC</th>
                  <th className="py-1 font-semibold text-right">Schemes</th>
                  <th className="py-1 font-semibold text-right">Weight %</th>
                  <th className="py-1 font-semibold text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 tabular-nums">
                {xray.amcConcentration.map((a) => (
                  <tr key={a.amcKey}>
                    <td className="py-1">{a.amc}</td>
                    <td className="py-1 text-right">{a.schemesCount}</td>
                    <td className="py-1 text-right font-semibold">{a.weightPct.toFixed(1)}%</td>
                    <td className="py-1 text-right">
                      {a.exceeds35Pct ? 'ALERT (>35%)' : 'Within Cap'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Section 3: Top-15 Underlying Look-Through Holdings */}
      {xray && xray.topHoldings.length > 0 && (
        <section className="print-section mb-4">
          <h2 className="text-xs font-bold uppercase tracking-wider border-b border-slate-300 pb-1 mb-2">
            3. Top-15 Underlying ISIN Holdings (Look-Through Intersection)
          </h2>
          <table className="w-full text-left border-collapse text-[11px]">
            <thead>
              <tr className="border-b border-slate-300 text-slate-600">
                <th className="py-1 font-semibold">Security</th>
                <th className="py-1 font-semibold">ISIN</th>
                <th className="py-1 font-semibold">Normalized Sector</th>
                <th className="py-1 font-semibold text-right">Funds</th>
                <th className="py-1 font-semibold text-right">Eff. Weight</th>
                <th className="py-1 font-semibold text-right">Eff. Value (₹)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 tabular-nums">
              {xray.topHoldings.slice(0, 15).map((h) => (
                <tr key={h.key}>
                  <td className="py-1 font-medium">{h.securityName}</td>
                  <td className="py-1 font-mono text-[10px] text-slate-600">
                    {h.isin ?? 'Unfiled'}
                  </td>
                  <td className="py-1">{h.normalizedSector}</td>
                  <td className="py-1 text-right">{h.contributingSchemesCount}</td>
                  <td className="py-1 text-right font-semibold">
                    {h.effectiveWeightPct.toFixed(2)}%
                  </td>
                  <td className="py-1 text-right">{formatInr(h.effectiveValueInr)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {/* Section 4: SEBI 2026 Overlap, Taxonomy & Liquidity Stress Disclosures */}
      <section className="print-section mb-4">
        <h2 className="text-xs font-bold uppercase tracking-wider border-b border-slate-300 pb-1 mb-2">
          4. SEBI 2026 Taxonomy, Overlap Guardrails &amp; AMFI Liquidity Stress
        </h2>
        <div className="space-y-1.5 text-[11px]">
          {xray && xray.sameAmcOverlapWarnings.length > 0 ? (
            xray.sameAmcOverlapWarnings.map((w) => (
              <div key={`${w.schemeACode}-${w.schemeBCode}`} className="tabular-nums">
                • <strong>Same-AMC Overlap ({w.status}):</strong> {w.schemeACode} vs {w.schemeBCode}{' '}
                overlap is {w.overlapPct.toFixed(2)}% (SEBI 2026 ceiling: 50%).
              </div>
            ))
          ) : (
            <div>• Same-AMC Overlap Audit: No same-AMC scheme pairs exceed SEBI 2026 50% cap.</div>
          )}

          {stressAlerts.length > 0 ? (
            stressAlerts.map((s) => (
              <div key={s.schemeCode} className="tabular-nums">
                • <strong>{s.schemeName} ({s.assessment.tier}):</strong> 25% liquidation{' '}
                {s.assessment.daysToLiquidate25PctStressed.toFixed(1)}d stressed / 50% liquidation{' '}
                {s.assessment.daysToLiquidate50PctStressed.toFixed(1)}d stressed · Top-20 impact cost{' '}
                {s.assessment.top20ImpactCostBps.toFixed(1)} bps (Disclosure:{' '}
                {s.assessment.disclosureMonth}).
              </div>
            ))
          ) : (
            <div>• Liquidity Stress-Test: No elevated illiquidity filings across analyzed schemes.</div>
          )}

          {sebiAudits.length > 0 && (
            <div className="pt-1 text-[10px] text-slate-600">
              SEBI 2026 Categories:{' '}
              {sebiAudits
                .map((a) => `${a.schemeCode} (${a.taxonomy.primaryCategory} / ${a.taxonomy.subCategory})`)
                .join(' · ')}
            </div>
          )}
        </div>
      </section>

      {/* Section 5: Monte Carlo Stochastic Summary */}
      {monteCarloResult && (
        <section className="print-section mb-4">
          <h2 className="text-xs font-bold uppercase tracking-wider border-b border-slate-300 pb-1 mb-2">
            5. Monte Carlo Stochastic Projection ({monteCarloResult.pathsCount.toLocaleString('en-IN')} Paths ·{' '}
            {monteCarloResult.mode === 'swp' ? 'Retirement SWP' : 'Accumulation'})
          </h2>
          <div className="grid grid-cols-4 gap-3 text-[11px] tabular-nums">
            <div className="border border-slate-300 rounded p-2">
              <div className="text-[10px] text-slate-500">
                {monteCarloResult.mode === 'swp' ? 'Survival Probability' : 'Goal Success Prob.'}
              </div>
              <div className="font-bold text-sm mt-0.5">
                {(
                  monteCarloResult.mode === 'swp'
                    ? monteCarloResult.survivalProbabilityPct
                    : monteCarloResult.goalSuccessProbabilityPct
                )?.toFixed(1)}
                %
              </div>
            </div>
            <div className="border border-slate-300 rounded p-2">
              <div className="text-[10px] text-slate-500">Conservative (P10)</div>
              <div className="font-bold text-sm mt-0.5">
                {formatInr(monteCarloResult.terminal.p10)}
              </div>
            </div>
            <div className="border border-slate-300 rounded p-2">
              <div className="text-[10px] text-slate-500">Median (P50)</div>
              <div className="font-bold text-sm mt-0.5">
                {formatInr(monteCarloResult.terminal.p50)}
              </div>
            </div>
            <div className="border border-slate-300 rounded p-2">
              <div className="text-[10px] text-slate-500">
                {monteCarloResult.mode === 'swp' ? 'Safe SWP (90% Conf.)' : 'Upside (P90)'}
              </div>
              <div className="font-bold text-sm mt-0.5">
                {monteCarloResult.mode === 'swp' &&
                monteCarloResult.safeMonthlyWithdrawal90PctInr !== null
                  ? `${formatInr(monteCarloResult.safeMonthlyWithdrawal90PctInr)}/mo`
                  : formatInr(monteCarloResult.terminal.p90)}
              </div>
            </div>
          </div>
          {monteCarloConfig && (
            <div className="mt-1.5 text-[10px] text-slate-600 tabular-nums">
              Horizon: {monteCarloResult.horizonYears}Y · Inflation:{' '}
              {monteCarloConfig.inflationRatePct}% · Basis:{' '}
              {monteCarloResult.realTerms ? "Inflation-Adjusted Today's ₹" : 'Nominal ₹'} ·
              Crash Shock: {monteCarloResult.crashStressApplied ? 'Year-1 -25% Applied' : 'Off'}
            </div>
          )}
        </section>
      )}

      {/* Mandatory Regulatory Footer Disclaimer */}
      <footer className="border-t border-slate-400 pt-2.5 mt-4 text-[10px] text-slate-600 flex justify-between gap-4">
        <span>
          <strong>Regulatory Disclaimer:</strong> Generated by Financia Research Platform for informational and educational portfolio analytics only. This report does not constitute SEBI-registered investment advice, portfolio management, or a solicitation to buy or sell any mutual fund, ETF, or security. Mutual fund investments are subject to market risks.
        </span>
        <span className="shrink-0 tabular-nums">Ref: SEBI 2026 / AMFI 103</span>
      </footer>
    </div>
  );

  if (typeof document === 'undefined' || !document.body) {
    return content;
  }
  return createPortal(content, document.body);
};
