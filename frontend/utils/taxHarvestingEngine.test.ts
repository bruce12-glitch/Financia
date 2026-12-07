import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePortfolioLedger, type PortfolioTransaction } from './portfolioLedgerEngine.ts';
import { evaluatePortfolioTaxAndExitLoad } from './taxAndExitLoadEngine.ts';
import {
  INDIA_EQUITY_LTCG_EXEMPTION_INR,
  buildScheduleCgHarvestCsv,
  evaluateTaxHarvestingAndSwitchPlan,
  isRegularPlanScheme,
} from './taxHarvestingEngine.ts';

function buildScenario(
  txs: PortfolioTransaction[],
  latestNavByScheme: Record<string, number>,
  asOfDate: string
) {
  const ledger = evaluatePortfolioLedger(txs, latestNavByScheme);
  assert.equal(ledger.valid, true);
  const tax = evaluatePortfolioTaxAndExitLoad(ledger.holdings, asOfDate);
  return { ledger, tax };
}

test('empty portfolio yields zero harvestable gains, full ₹1.25L headroom, and zero drag', () => {
  const { ledger, tax } = buildScenario([], {}, '2026-03-15');
  const report = evaluateTaxHarvestingAndSwitchPlan(ledger.holdings, tax);

  assert.equal(report.annualLtcgExemptionLimitInr, INDIA_EQUITY_LTCG_EXEMPTION_INR);
  assert.equal(report.remainingExemptionHeadroomInr, 125_000);
  assert.equal(report.harvestableTaxFreeGainInr, 0);
  assert.equal(report.estimatedLtcgTaxSavedInr, 0);
  assert.equal(report.taxFreeHarvestCandidates.length, 0);
  assert.equal(report.lossHarvestCandidates.length, 0);
  assert.equal(report.regularPlanAlerts.length, 0);
});

test('pro-rata splits an exit-load-free Equity LTCG lot strictly at the ₹1,25,000 exemption boundary without breaching cap', () => {
  // 10,000 units bought at ₹50 -> current NAV ₹70 => ₹20 gain/unit => ₹2,00,000 total LTCG gain
  // Remaining ₹1,25,000 headroom / ₹20 per unit = exactly 6,250.0000 units harvestable tax-free
  // Estimated tax saved = ₹1,25,000 * 12.5% = ₹15,625.00
  const txs: PortfolioTransaction[] = [
    {
      id: 'tx_1',
      schemeCode: 'PPFAS',
      schemeName: 'Parag Parikh Flexi Cap Direct Growth',
      assetClass: 'Equity',
      type: 'lump_sum',
      date: '2024-01-10',
      units: 10_000,
      nav: 50,
      amountInr: 500_000,
      createdAt: '2024-01-10T00:00:00.000Z',
    },
  ];
  const { ledger, tax } = buildScenario(txs, { PPFAS: 70 }, '2026-03-15');
  const report = evaluateTaxHarvestingAndSwitchPlan(ledger.holdings, tax);

  assert.equal(report.totalEquityLtcgUnrealizedGainInr, 200_000);
  assert.equal(report.harvestableTaxFreeGainInr, 125_000);
  assert.equal(report.remainingExemptionHeadroomInr, 0);
  assert.equal(report.estimatedLtcgTaxSavedInr, 15_625);
  assert.equal(report.exemptionUtilizationPct, 100);
  assert.equal(report.taxFreeHarvestCandidates.length, 1);

  const candidate = report.taxFreeHarvestCandidates[0];
  assert.equal(candidate.unitsToRedeem, 6250);
  assert.equal(candidate.totalLotUnits, 10_000);
  assert.equal(candidate.isPartialLotSplit, true);
  assert.equal(candidate.redemptionValueInr, 437_500);
});

test('excludes exit-load-locked STCG lots from harvest and detects underwater loss-harvesting lots', () => {
  const txs: PortfolioTransaction[] = [
    // Locked lot (< 365 days) with gain -> must NOT be recommended
    {
      id: 'tx_locked',
      schemeCode: 'MIDCAP',
      schemeName: 'HDFC Mid-Cap Opportunities Direct Growth',
      assetClass: 'Equity',
      type: 'lump_sum',
      date: '2025-11-01',
      units: 1000,
      nav: 100,
      amountInr: 100_000,
      createdAt: '2025-11-01T00:00:00.000Z',
    },
    // Exit-load-free underwater lot -> must appear in lossHarvestCandidates
    {
      id: 'tx_loss',
      schemeCode: 'SMALLCAP',
      schemeName: 'Nippon India Small Cap Direct Growth',
      assetClass: 'Equity',
      type: 'lump_sum',
      date: '2024-02-01',
      units: 500,
      nav: 150,
      amountInr: 75_000,
      createdAt: '2024-02-01T00:00:00.000Z',
    },
  ];
  const { ledger, tax } = buildScenario(txs, { MIDCAP: 140, SMALLCAP: 120 }, '2026-03-15');
  const report = evaluateTaxHarvestingAndSwitchPlan(ledger.holdings, tax);

  assert.equal(report.taxFreeHarvestCandidates.length, 0);
  assert.equal(report.lossHarvestCandidates.length, 1);
  assert.equal(report.totalHarvestableLossInr, 15_000);
  assert.equal(report.lossHarvestCandidates[0].harvestableGainInr, -15_000);
  assert.equal(report.lossHarvestCandidates[0].estimatedTaxSavedInr, 1875); // 12.5% of ₹15,000 LTCG loss
});

test('detects Regular-plan mutual funds, calculates annual + 5Y compounded TER drag, and neutralizes CSV formulas', () => {
  assert.equal(isRegularPlanScheme('SBI Bluechip Regular Plan Growth'), true);
  assert.equal(isRegularPlanScheme('SBI Bluechip Direct Plan Growth'), false);
  assert.equal(isRegularPlanScheme('NIFTYBEES ETF'), false);

  const txs: PortfolioTransaction[] = [
    {
      id: 'tx_reg',
      schemeCode: '119598',
      schemeName: '=CMD|Regular Plan Growth',
      assetClass: 'Equity',
      type: 'lump_sum',
      date: '2024-01-15',
      units: 2000,
      nav: 50,
      amountInr: 100_000,
      createdAt: '2024-01-15T00:00:00.000Z',
    },
  ];
  const { ledger, tax } = buildScenario(txs, { '119598': 60 }, '2026-03-15');
  const report = evaluateTaxHarvestingAndSwitchPlan(ledger.holdings, tax);

  assert.equal(report.regularPlanAlerts.length, 1);
  const alert = report.regularPlanAlerts[0];
  assert.equal(alert.currentValueInr, 120_000);
  assert.equal(alert.estimatedTerDeltaPct, 0.85);
  assert.equal(alert.estimatedAnnualDragInr, 1020); // 0.85% of ₹1,20,000
  assert.ok(alert.estimatedFiveYearDragInr > alert.estimatedAnnualDragInr * 5);
  assert.equal(alert.readyToSwitchNow, true);

  // Verify OWASP CSV formula neutralization on leading '='
  const csv = buildScheduleCgHarvestCsv(report);
  const lines = csv.split('\n');
  assert.equal(lines.length, 2);
  assert.ok(lines[1].includes("'=CMD|Regular Plan Growth"), `Expected formula neutralization in CSV line: ${lines[1]}`);
});
