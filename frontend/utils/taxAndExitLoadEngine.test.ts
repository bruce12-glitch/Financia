import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePortfolioLedger, type PortfolioTransaction } from './portfolioLedgerEngine.ts';
import {
  evaluatePortfolioTaxAndExitLoad,
  evaluateSchemeTaxAndExitLoad,
  TAX_AND_EXIT_LOAD_DISCLAIMER,
} from './taxAndExitLoadEngine.ts';

describe('taxAndExitLoadEngine (Indian Exit-Load & Capital Gains Classification)', () => {
  it('classifies Equity FIFO lots at the exact 365-day Exit-Load & LTCG boundary', () => {
    const txs: PortfolioTransaction[] = [
      {
        id: 't1',
        schemeCode: 'PPFAS',
        schemeName: 'Parag Parikh Flexi Cap',
        assetClass: 'Equity',
        type: 'sip',
        date: '2024-01-01', // 366 days before 2025-01-01 -> Exit-Load Free & LTCG
        units: 100,
        nav: 50,
        amountInr: 5000,
      },
      {
        id: 't2',
        schemeCode: 'PPFAS',
        schemeName: 'Parag Parikh Flexi Cap',
        assetClass: 'Equity',
        type: 'sip',
        date: '2024-01-03', // 364 days before 2025-01-01 -> Locked (1d left) & STCG
        units: 50,
        nav: 60,
        amountInr: 3000,
      },
    ];

    const ledger = evaluatePortfolioLedger(txs, { PPFAS: 80 });
    assert.equal(ledger.valid, true);

    const tax = evaluateSchemeTaxAndExitLoad(ledger.holdings[0], '2025-01-01');
    assert.equal(tax.exitLoadFreeUnits, 100);
    assert.equal(tax.exitLoadLockedUnits, 50);
    assert.equal(tax.exitLoadFreePct, 66.67);
    assert.equal(tax.ltcgEligibleUnits, 100);
    assert.equal(tax.stcgUnits, 50);
    assert.equal(tax.ltcgUnrealizedGainInr, 3000); // 100 * (80 - 50)
    assert.equal(tax.stcgUnrealizedGainInr, 1000); // 50 * (80 - 60)
    assert.equal(tax.nextExitLoadUnlockDate, '2025-01-02');
    assert.equal(tax.lots[1].daysUntilExitLoadFree, 1);
  });

  it('applies 730-day LTCG rule for Gold/Commodity and slab-taxed classification for Debt MFs', () => {
    const txs: PortfolioTransaction[] = [
      {
        id: 'g1',
        schemeCode: 'GOLDBEES',
        schemeName: 'Gold BeES ETF',
        assetClass: 'Gold',
        type: 'lump_sum',
        date: '2023-01-01', // > 730 days by 2025-02-01 -> LTCG
        units: 40,
        nav: 50,
        amountInr: 2000,
      },
      {
        id: 'g2',
        schemeCode: 'GOLDBEES',
        schemeName: 'Gold BeES ETF',
        assetClass: 'Gold',
        type: 'lump_sum',
        date: '2023-10-01', // ~489 days -> STCG under 730d Gold rule, but Exit-Load Free (> 365d)
        units: 20,
        nav: 55,
        amountInr: 1100,
      },
      {
        id: 'd1',
        schemeCode: 'SBIGILT',
        schemeName: 'SBI Magnum Gilt Direct',
        assetClass: 'Debt',
        type: 'lump_sum',
        date: '2023-06-01',
        units: 100,
        nav: 40,
        amountInr: 4000,
      },
    ];

    const ledger = evaluatePortfolioLedger(txs, { GOLDBEES: 70, SBIGILT: 45 });
    const portfolioTax = evaluatePortfolioTaxAndExitLoad(ledger.holdings, '2025-02-01', {
      exitLoadDaysByScheme: { GOLDBEES: 0, SBIGILT: 0 },
    });

    assert.equal(portfolioTax.disclaimer, TAX_AND_EXIT_LOAD_DISCLAIMER);

    const goldSummary = portfolioTax.byScheme.GOLDBEES;
    assert.equal(goldSummary.exitLoadFreeUnits, 60);
    assert.equal(goldSummary.ltcgEligibleUnits, 40);
    assert.equal(goldSummary.stcgUnits, 20);
    assert.equal(goldSummary.ltcgUnrealizedGainInr, 800);
    assert.equal(goldSummary.stcgUnrealizedGainInr, 300);

    const debtSummary = portfolioTax.byScheme.SBIGILT;
    assert.equal(debtSummary.ltcgDaysThreshold, null);
    assert.equal(debtSummary.slabTaxedUnits, 100);
    assert.equal(debtSummary.slabTaxedUnrealizedGainInr, 500);
    assert.equal(debtSummary.lots[0].taxClassification, 'SLAB_TAXED');
  });
});
