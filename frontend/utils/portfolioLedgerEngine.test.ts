import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTransactionFingerprint,
  evaluatePortfolioLedger,
  parsePortfolioCsv,
  sanitizeLedgerText,
  validatePortfolioTransactionInput,
  type PortfolioTransaction,
} from './portfolioLedgerEngine.ts';

describe('portfolioLedgerEngine (Indian FIFO Lot Accounting)', () => {
  it('consumes oldest SIP lots first on partial redemption and computes exact Realized P&L & Weighted Avg Cost NAV', () => {
    const txs: PortfolioTransaction[] = [
      {
        id: 'tx_1',
        schemeCode: 'PPFAS',
        schemeName: 'Parag Parikh Flexi Cap Direct Growth',
        assetClass: 'Equity',
        type: 'sip',
        date: '2024-01-10',
        units: 100.0,
        nav: 50.0,
        amountInr: 5000.0,
      },
      {
        id: 'tx_2',
        schemeCode: 'PPFAS',
        schemeName: 'Parag Parikh Flexi Cap Direct Growth',
        assetClass: 'Equity',
        type: 'sip',
        date: '2024-06-10',
        units: 100.0,
        nav: 60.0,
        amountInr: 6000.0,
      },
      {
        id: 'tx_3',
        schemeCode: 'PPFAS',
        schemeName: 'Parag Parikh Flexi Cap Direct Growth',
        assetClass: 'Equity',
        type: 'sip',
        date: '2024-11-10',
        units: 100.0,
        nav: 70.0,
        amountInr: 7000.0,
      },
      {
        id: 'tx_4',
        schemeCode: 'PPFAS',
        schemeName: 'Parag Parikh Flexi Cap Direct Growth',
        assetClass: 'Equity',
        type: 'redemption',
        date: '2025-02-15',
        units: 150.0,
        nav: 80.0,
        amountInr: 12000.0,
      },
    ];

    const res = evaluatePortfolioLedger(txs, { PPFAS: 90.0 });
    assert.equal(res.valid, true);
    assert.equal(res.holdings.length, 1);

    const h = res.holdings[0];
    // FIFO: 100 units from Lot 1 (@50 -> gain 3000) + 50 units from Lot 2 (@60 -> gain 1000) = 4000 realized
    assert.equal(h.realizedPnlInr, 4000);
    assert.equal(h.realizedDisposals.length, 2);
    assert.equal(h.realizedDisposals[0].unitsSold, 100);
    assert.equal(h.realizedDisposals[0].buyNav, 50);
    assert.equal(h.realizedDisposals[0].realizedPnlInr, 3000);
    assert.equal(h.realizedDisposals[1].unitsSold, 50);
    assert.equal(h.realizedDisposals[1].buyNav, 60);
    assert.equal(h.realizedDisposals[1].realizedPnlInr, 1000);

    // Remaining open lots: 50 units @60 (₹3000) + 100 units @70 (₹7000) = 150 units, cost ₹10000
    // Weighted Avg Cost NAV = 10000 / 150 = 66.6667 (ROUND_HALF_EVEN)
    assert.equal(h.unitsHeld, 150);
    assert.equal(h.investedCostBasisInr, 10000);
    assert.equal(h.weightedAvgCostNav, 66.6667);
    assert.equal(h.currentValueInr, 13500);
    assert.equal(h.unrealizedPnlInr, 3500);
    assert.equal(h.unrealizedPnlPct, 35);
    assert.equal(h.openLots.length, 2);
    assert.equal(h.openLots[0].unitsRemaining, 50);
    assert.equal(h.openLots[1].unitsRemaining, 100);
  });

  it('rejects over-redemptions cleanly when redeeming more units than held as of redemption date', () => {
    const txs: PortfolioTransaction[] = [
      {
        id: 'tx_1',
        schemeCode: 'GOLDBEES',
        schemeName: 'Nippon India ETF Gold BeES',
        assetClass: 'Gold',
        type: 'lump_sum',
        date: '2024-05-01',
        units: 50.0,
        nav: 60.0,
        amountInr: 3000.0,
      },
      {
        id: 'tx_2',
        schemeCode: 'GOLDBEES',
        schemeName: 'Nippon India ETF Gold BeES',
        assetClass: 'Gold',
        type: 'redemption',
        date: '2024-06-01',
        units: 75.0,
        nav: 65.0,
        amountInr: 4875.0,
      },
      {
        id: 'tx_3',
        schemeCode: 'GOLDBEES',
        schemeName: 'Nippon India ETF Gold BeES',
        assetClass: 'Gold',
        type: 'lump_sum',
        date: '2024-07-01',
        units: 100.0,
        nav: 66.0,
        amountInr: 6600.0,
      },
    ];

    const res = evaluatePortfolioLedger(txs);
    assert.equal(res.valid, false);
    assert.match(res.error ?? '', /Over-redemption rejected/i);
  });

  it('maintains 4-decimal Indian MF unit precision with Decimal.js Banker Rounding', () => {
    const validation = validatePortfolioTransactionInput({
      schemeCode: '122639',
      schemeName: 'Parag Parikh Flexi Cap Direct',
      assetClass: 'Equity',
      type: 'sip',
      date: '2025-01-15',
      nav: 81.2345,
      amountInr: 10000,
    });
    assert.equal(validation.valid, true);
    assert.ok(validation.sanitized);
    // 10000 / 81.2345 = 123.1004068468... -> 123.1004
    assert.equal(validation.sanitized.units, 123.1004);
    assert.equal(validation.sanitized.nav, 81.2345);
    assert.equal(validation.sanitized.amountInr, 10000);
  });

  it('rejects zero/negative amounts, invalid calendar dates, and mismatched amount vs units*nav', () => {
    const zeroNav = validatePortfolioTransactionInput({
      schemeCode: 'NIFTYBEES',
      type: 'sip',
      date: '2025-01-10',
      nav: 0,
      amountInr: 5000,
    });
    assert.equal(zeroNav.valid, false);

    const negAmt = validatePortfolioTransactionInput({
      schemeCode: 'NIFTYBEES',
      type: 'sip',
      date: '2025-01-10',
      nav: 250,
      amountInr: -5000,
    });
    assert.equal(negAmt.valid, false);

    const badDate = validatePortfolioTransactionInput({
      schemeCode: 'NIFTYBEES',
      type: 'sip',
      date: '2025-02-30',
      nav: 250,
      amountInr: 5000,
    });
    assert.equal(badDate.valid, false);

    const mismatch = validatePortfolioTransactionInput({
      schemeCode: 'NIFTYBEES',
      type: 'sip',
      date: '2025-01-10',
      nav: 250,
      units: 10,
      amountInr: 9000,
    });
    assert.equal(mismatch.valid, false);
    assert.match(mismatch.error ?? '', /diverges/i);
  });

  it('parses CSV rows with row-level error reporting and strips spreadsheet formula prefixes', () => {
    assert.equal(sanitizeLedgerText('=CMD("calc")', 50), 'CMD("calc")');
    assert.equal(sanitizeLedgerText('+SUM(A1:A2)', 50), 'SUM(A1:A2)');
    assert.equal(sanitizeLedgerText('@HYPERLINK("x")', 50), 'HYPERLINK("x")');

    const csv = [
      'date,scheme_code,scheme_name,asset_class,type,units,nav,amount,notes',
      '2024-03-01,PPFAS,"=Parag Parikh Flexi Cap, Direct",Equity,sip,,65.50,10000,"+Monthly SIP"',
      '2024-04-31,PPFAS,Invalid Date Row,Equity,sip,10,66.00,660,',
      '2024-05-01,GOLDBEES,Gold BeES ETF,Gold,lump_sum,20,62.25,,@Core hedge',
    ].join('\n');

    const parsed = parsePortfolioCsv(csv);
    assert.equal(parsed.totalDataRows, 3);
    assert.equal(parsed.validRows.length, 2);
    assert.equal(parsed.errors.length, 1);
    assert.equal(parsed.errors[0].rowNumber, 3);
    assert.equal(parsed.validRows[0].schemeName, 'Parag Parikh Flexi Cap, Direct');
    assert.equal(parsed.validRows[0].notes, 'Monthly SIP');
    assert.equal(parsed.validRows[1].notes, 'Core hedge');
    assert.equal(parsed.validRows[1].amountInr, 1245);

    const fp1 = buildTransactionFingerprint(parsed.validRows[0]);
    const fp2 = buildTransactionFingerprint({ ...parsed.validRows[0] });
    assert.equal(fp1, fp2);
  });
});
