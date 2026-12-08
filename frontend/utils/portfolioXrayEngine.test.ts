import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computePortfolioXray,
  normalizeSectorName,
} from './portfolioXrayEngine';

describe('portfolioXrayEngine — Institutional Look-Through Analytics', () => {
  it('merges cross-fund holdings strictly by ISIN without rescaling partial disclosures to 100%', () => {
    const result = computePortfolioXray({
      schemes: [
        {
          schemeCode: 'PPFAS',
          schemeName: 'Parag Parikh Flexi Cap',
          amc: 'PPFAS Mutual Fund',
          category: 'Flexi Cap',
          marketValueInr: 600_000,
          expenseRatioPct: 0.63,
          monthEnd: '2026-02-28',
          holdings: [
            { isin: 'INE040A01034', securityName: 'HDFC Bank Ltd', sector: 'Banks', assetClass: 'Large Cap', weightPct: 8.0 },
            { isin: 'INE009A01021', securityName: 'Infosys Limited', sector: 'IT', assetClass: 'Large Cap', weightPct: 5.0 },
            // Total disclosed = 13%, so 87% MUST go to Other / Undisclosed (never scaled to 100%)
          ],
        },
        {
          schemeCode: 'HDFCMID',
          schemeName: 'HDFC Mid-Cap Opportunities',
          amc: 'HDFC Mutual Fund',
          category: 'Mid Cap',
          marketValueInr: 400_000,
          expenseRatioPct: 0.77,
          monthEnd: '2026-01-31',
          holdings: [
            { isin: 'INE040A01034', securityName: 'HDFC Bank', sector: 'Financials', assetClass: 'Large Cap', weightPct: 5.0 },
            { isin: 'INE154A01025', securityName: 'ITC Ltd', sector: 'FMCG', assetClass: 'Large Cap', weightPct: 5.0 },
            // Total disclosed = 10%, so 90% undisclosed
          ],
        },
      ],
      passiveBenchmarkTerPct: 0.15,
      assumedAnnualReturnPct: 11.0,
    });

    assert.equal(result.totalValueInr, 1_000_000);
    assert.equal(result.oldestDataAsOf, '2026-01-31');

    // HDFC Bank effective weight: 0.6 * 8.0 + 0.4 * 5.0 = 4.8 + 2.0 = 6.8%
    const hdfc = result.topHoldings.find((h) => h.isin === 'INE040A01034');
    assert.ok(hdfc);
    assert.equal(hdfc.effectiveWeightPct, 6.8);
    assert.equal(hdfc.effectiveValueInr, 68_000);
    assert.equal(hdfc.contributingSchemesCount, 2);
    assert.equal(hdfc.normalizedSector, 'Financial Services');

    // Disclosed coverage = 0.6 * 13 + 0.4 * 10 = 7.8 + 4.0 = 11.8%
    assert.equal(result.disclosureCoveragePct, 11.8);
    assert.equal(result.undisclosedPortfolioPct, 88.2);

    const undisclosedBucket = result.assetSplit.find((s) => s.label === 'Other / Undisclosed');
    assert.ok(undisclosedBucket);
    assert.equal(undisclosedBucket.weightPct, 88.2);

    // Weighted TER = 0.6 * 0.63 + 0.4 * 0.77 = 0.378 + 0.308 = 0.686 -> 0.69%
    assert.equal(result.weightedTerPct, 0.69);
    // 1Y Fee Drag vs 0.15% passive = 1,000,000 * (0.686 - 0.15)% = 5,360
    assert.equal(result.projected1YFeeDragInr, 5360);
    assert.ok(result.projected10YFeeDragInr > result.projected1YFeeDragInr * 10);
  });

  it('normalizes cross-AMC sector synonyms deterministically', () => {
    assert.equal(normalizeSectorName('IT'), 'Information Technology');
    assert.equal(normalizeSectorName('Software Services'), 'Information Technology');
    assert.equal(normalizeSectorName('Banks & NBFC'), 'Financial Services');
    assert.equal(normalizeSectorName('BFSI'), 'Financial Services');
    assert.equal(normalizeSectorName('Pharma'), 'Healthcare');
  });

  it('flags AMC concentration >35% and SEBI 2026 same-AMC overlap >50%', () => {
    const result = computePortfolioXray({
      schemes: [
        {
          schemeCode: 'HDFC1',
          schemeName: 'HDFC Value Fund',
          amc: 'HDFC Mutual Fund',
          category: 'Value',
          marketValueInr: 500_000,
          expenseRatioPct: 0.9,
          monthEnd: '2026-03-31',
          holdings: [
            { isin: 'INE040A01034', securityName: 'HDFC Bank', sector: 'Banks', weightPct: 35 },
            { isin: 'INE090A01021', securityName: 'ICICI Bank', sector: 'Banks', weightPct: 25 },
          ],
        },
        {
          schemeCode: 'HDFC2',
          schemeName: 'HDFC Focused 30 Fund',
          amc: 'HDFC Asset Management',
          category: 'Focused',
          marketValueInr: 500_000,
          expenseRatioPct: 0.85,
          monthEnd: '2026-03-31',
          holdings: [
            { isin: 'INE040A01034', securityName: 'HDFC Bank', sector: 'Banks', weightPct: 32 },
            { isin: 'INE090A01021', securityName: 'ICICI Bank', sector: 'Banks', weightPct: 22 },
          ],
        },
      ],
    });

    assert.equal(result.amcConcentration.length, 1);
    assert.equal(result.amcConcentration[0].exceeds35Pct, true);
    assert.equal(result.amcConcentrationAlertCount, 1);
    assert.equal(result.sameAmcOverlapWarnings.length, 1);
    assert.equal(result.sameAmcOverlapWarnings[0].status, 'BREACH_50_CAP');
    assert.equal(result.sameAmcOverlapWarnings[0].overlapPct, 54);
  });

  it('handles empty or zero-value portfolios safely without NaN', () => {
    const empty = computePortfolioXray({
      schemes: [
        {
          schemeCode: 'ZERO',
          schemeName: 'Zero Scheme',
          amc: 'SBI Mutual Fund',
          category: 'Equity',
          marketValueInr: 0,
          expenseRatioPct: 0.5,
          holdings: [],
        },
      ],
    });
    assert.equal(empty.totalValueInr, 0);
    assert.equal(empty.lookThroughHhi, 0);
    assert.equal(empty.effectiveHoldingsCount, 0);
    assert.equal(empty.oldestDataAsOf, null);
  });

  it('uses word-boundary regexes so names like Bondada or Goldiam do not misclassify as Debt or Gold', () => {
    const res = computePortfolioXray({
      schemes: [
        {
          schemeCode: 'SM1',
          schemeName: 'India Small Cap Discovery Fund',
          amc: 'Quant Mutual Fund',
          category: 'Small Cap',
          marketValueInr: 100_000,
          expenseRatioPct: 0.7,
          holdings: [
            { isin: 'INE1', securityName: 'Bondada Engineering Ltd', sector: 'Industrials', weightPct: 20 },
            { isin: 'INE2', securityName: 'Goldiam International Ltd', sector: 'Consumer Discretionary', weightPct: 20 },
          ],
        },
      ],
    });

    const debt = res.assetSplit.find((b) => b.label === 'Debt');
    const gold = res.assetSplit.find((b) => b.label === 'Gold / Commodities');
    const smallCap = res.assetSplit.find((b) => b.label === 'Small Cap');
    assert.equal(debt?.weightPct ?? 0, 0);
    assert.equal(gold?.weightPct ?? 0, 0);
    assert.equal(smallCap?.weightPct, 40);
  });
});
