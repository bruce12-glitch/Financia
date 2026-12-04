import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifySebi2026Scheme,
  evaluateSameAmcOverlap,
  classifyLiquidityStress,
  detectLifeCycleGlidePath,
} from './sebiTaxonomyEngine';

describe('sebiTaxonomyEngine — SEBI 2026 Taxonomy & Compliance Rules', () => {
  it('classifies all 5 SEBI Master Circular (20 Mar 2026) primary categories accurately', () => {
    assert.equal(
      classifySebi2026Scheme({ schemeName: 'Parag Parikh Flexi Cap Fund Direct Growth', category: 'Flexi Cap' }).primaryCategory,
      'Equity'
    );
    assert.equal(
      classifySebi2026Scheme({ schemeName: 'HDFC Corporate Bond Fund Direct Growth', category: 'Corporate Bond' }).primaryCategory,
      'Debt'
    );
    assert.equal(
      classifySebi2026Scheme({ schemeName: 'ICICI Prudential Multi Asset Fund', category: 'Hybrid' }).primaryCategory,
      'Hybrid'
    );
    assert.equal(
      classifySebi2026Scheme({ schemeName: 'SBI Life Cycle 2045 Fund Direct Growth', category: 'Life Cycle' }).primaryCategory,
      'Life Cycle Funds'
    );
    assert.equal(
      classifySebi2026Scheme({ schemeName: 'Nippon India ETF Gold BeES', category: 'Commodity ETF' }).primaryCategory,
      'Other Schemes'
    );
  });

  it('audits the 80% minimum equity floor for Value, Contra, Dividend Yield, Focused, and Thematic mandates', () => {
    const compliant = classifySebi2026Scheme({
      schemeName: 'SBI Contra Fund Direct Growth',
      category: 'Contra',
      observedEquityPct: 84.25,
    });
    assert.equal(compliant.requires80PctEquityFloor, true);
    assert.equal(compliant.equityFloorAudit.status, 'COMPLIANT');
    assert.equal(compliant.equityFloorAudit.shortfallPct, 0);

    const breach = classifySebi2026Scheme({
      schemeName: 'HDFC Dividend Yield Fund',
      category: 'Dividend Yield',
      observedEquityPct: 74.5,
    });
    assert.equal(breach.requires80PctEquityFloor, true);
    assert.equal(breach.equityFloorAudit.status, 'BELOW_80_FLOOR');
    assert.equal(breach.equityFloorAudit.shortfallPct, 5.5);

    const notApplicable = classifySebi2026Scheme({
      schemeName: 'Nifty 50 Index Fund',
      category: 'Index Fund',
      observedEquityPct: 99.5,
    });
    assert.equal(notApplicable.requires80PctEquityFloor, false);
    assert.equal(notApplicable.equityFloorAudit.status, 'NOT_APPLICABLE');
  });

  it('detects Life Cycle glide-path bands and flags legacy Solution-Oriented & Sectoral Debt schemes', () => {
    const lc = detectLifeCycleGlidePath('HDFC Life Cycle 2045 Fund', 'Life Cycle', null, 2026);
    assert.equal(lc.isLifeCycleFund, true);
    assert.equal(lc.targetMaturityYear, 2045);
    assert.equal(lc.yearsToMaturity, 19);
    assert.deepEqual(lc.indicativeEquityBandPct, [75, 90]);

    const legacy = classifySebi2026Scheme({
      schemeName: 'HDFC Children Gift Fund',
      category: 'Solution Oriented',
    });
    assert.ok(legacy.legacyOrSectoralDebtNotice?.includes('Check AMC 2026 status'));

    const sectoralDebt = classifySebi2026Scheme({
      schemeName: 'ICICI Prudential Banking & PSU Debt Fund',
      category: 'Debt',
    });
    assert.ok(sectoralDebt.legacyOrSectoralDebtNotice?.includes('Check AMC 2026 status'));
  });

  it('flags >50% same-AMC overlap breach while keeping cross-AMC pairs informational', () => {
    const holdingsA = [
      { isin: 'INE040A01034', securityName: 'HDFC Bank', weightPct: 30 },
      { isin: 'INE090A01021', securityName: 'ICICI Bank', weightPct: 26 },
      { isin: 'INE009A01021', securityName: 'Infosys', weightPct: 14 },
    ];
    const holdingsB = [
      { isin: 'INE040A01034', securityName: 'HDFC Bank Ltd', weightPct: 28 },
      { isin: 'INE090A01021', securityName: 'ICICI Bank Ltd', weightPct: 25 },
      { isin: 'INE467B01029', securityName: 'TCS', weightPct: 20 },
    ];

    // Exact overlap = min(30,28) + min(26,25) = 28 + 25 = 53%
    const sameAmc = evaluateSameAmcOverlap(
      { schemeCode: 'HDFCVAL', schemeName: 'HDFC Value Fund', amc: 'HDFC Mutual Fund', holdings: holdingsA },
      { schemeCode: 'HDFCCON', schemeName: 'HDFC Contra Fund', amc: 'HDFC Asset Management Ltd', holdings: holdingsB }
    );
    assert.equal(sameAmc.isSameAmc, true);
    assert.equal(sameAmc.overlapPct, 53);
    assert.equal(sameAmc.status, 'BREACH_50_CAP');
    assert.ok(sameAmc.warningMessage?.includes('50%'));

    const crossAmc = evaluateSameAmcOverlap(
      { schemeCode: 'HDFCVAL', schemeName: 'HDFC Value Fund', amc: 'HDFC Mutual Fund', holdings: holdingsA },
      { schemeCode: 'SBICON', schemeName: 'SBI Contra Fund', amc: 'SBI Mutual Fund', holdings: holdingsB }
    );
    assert.equal(crossAmc.isSameAmc, false);
    assert.equal(crossAmc.overlapPct, 53);
    assert.equal(crossAmc.status, 'CROSS_AMC');
  });

  it('classifies SEBI/AMFI liquidity stress records cleanly across liquidity tiers', () => {
    const elevated = classifyLiquidityStress({
      schemeCode: 'NIPSMALL',
      disclosureMonth: '2026-03',
      daysToLiquidate25PctNormal: 13.5,
      daysToLiquidate50PctNormal: 27.0,
      daysToLiquidate25PctStressed: 18.0,
      daysToLiquidate50PctStressed: 36.0,
      top20ImpactCostBps: 92,
      top10InvestorSharePct: 3.8,
      portfolioPe: 31.4,
      benchmarkPe: 28.0,
    });
    assert.equal(elevated.tier, 'Elevated Illiquidity');
    assert.equal(elevated.stressMultiplier50Pct, 1.33);
    assert.equal(elevated.peSpreadPct, 12.14);
    assert.equal(elevated.investorConcentrationElevated, false);

    const highLiq = classifyLiquidityStress({
      schemeCode: 'HDFCCORP',
      disclosureMonth: '2026-03',
      daysToLiquidate25PctNormal: 1.0,
      daysToLiquidate50PctNormal: 2.0,
      daysToLiquidate25PctStressed: 1.5,
      daysToLiquidate50PctStressed: 3.0,
      top20ImpactCostBps: 18,
      top10InvestorSharePct: 28.5,
      portfolioPe: null,
      benchmarkPe: null,
    });
    assert.equal(highLiq.tier, 'High Liquidity');
    assert.equal(highLiq.investorConcentrationElevated, true);
    assert.equal(highLiq.peSpreadPct, null);
  });
});
