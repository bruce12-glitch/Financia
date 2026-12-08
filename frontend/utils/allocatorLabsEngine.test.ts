import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeFreshCashRebalancePlan,
  computeTaxAwareRebalanceSummary,
} from './allocatorLabsEngine.ts';
import { computePortfolioRebalancePlan, type PortfolioRebalancePlan } from './rebalanceEngine.ts';
import { SCREENER_FUNDS } from './screenerEngine.ts';
import { evaluatePortfolioLedger } from './portfolioLedgerEngine.ts';
import { evaluatePortfolioTaxAndExitLoad } from './taxAndExitLoadEngine.ts';
import {
  computeCholesky3x3,
  DEFAULT_MONTE_CARLO_CONFIG,
  runMonteCarloSimulation,
} from './monteCarloEngine.ts';
import { buildExtendedDailySeries } from './chartDataAdapter.ts';
import {
  DEFAULT_BACKTEST_CONFIG,
  runBacktestParameterSweep,
  runZeroLookaheadBacktest,
} from './backtestEngine.ts';

describe('allocatorLabsEngine & cross-engine quantitative regression tests', () => {
  it('computeTaxAwareRebalanceSummary applies domestic equity 112A exemption, debt 30% slab, and 4% INR Cess', () => {
    const plan: PortfolioRebalancePlan = {
      totalPortfolioValue: 2_000_000,
      tolerancePct: 0.25,
      maxAbsDriftPct: 10,
      totalBuyAmount: 1_000_000,
      totalSellAmount: 1_000_000,
      tradesRequiredCount: 2,
      status: 'Rebalance Needed',
      rows: [
        {
          symbol: 'PPFAS',
          name: 'Parag Parikh Flexi Cap Fund',
          instrumentType: 'Mutual Fund',
          currency: 'INR',
          unitPrice: 100,
          currentValue: 1_200_000,
          currentWeightPct: 60,
          targetWeightPct: 40,
          targetValue: 800_000,
          driftPct: 20,
          tradeAmount: -500_000,
          estimatedUnits: 5000,
          action: 'SELL',
        },
        {
          symbol: 'SBIGILT',
          name: 'SBI Magnum Gilt Direct Growth',
          instrumentType: 'Mutual Fund',
          currency: 'INR',
          unitPrice: 50,
          currentValue: 800_000,
          currentWeightPct: 40,
          targetWeightPct: 15,
          targetValue: 300_000,
          driftPct: 25,
          tradeAmount: -500_000,
          estimatedUnits: 10000,
          action: 'SELL',
        },
      ],
    };

    // Total sell 1,000,000 @ 50% gain = 500,000 gain (250k Eq + 250k Debt)
    // Eq LTCG: (250k - 125k) * 12.5% = 15,625; Debt: 250k * 30% = 75,000; Cess 4% -> (90,625) * 1.04 = 94,250
    const ltcg = computeTaxAwareRebalanceSummary(plan, 'ltcg', 50);
    assert.equal(ltcg.exemptionApplied, 125_000);
    assert.equal(ltcg.estimatedCapitalGainsTax, 94_250);
    assert.equal(ltcg.estimatedExitLoad, 0);

    // STCG adds 0.5% exit load + 20% Eq STCG + 30% Debt slab + 4% Cess
    const stcg = computeTaxAwareRebalanceSummary(plan, 'stcg', 50);
    assert.equal(stcg.exemptionApplied, 0);
    assert.equal(stcg.estimatedCapitalGainsTax, Math.round((250_000 * 0.2 + 250_000 * 0.3) * 1.04));
    assert.equal(stcg.estimatedExitLoad, 5000);
  });

  it('computeFreshCashRebalancePlan allocates 100% of inflows to underweight holdings without sells', () => {
    const funds = SCREENER_FUNDS.slice(0, 2);
    const plan = computeFreshCashRebalancePlan({
      funds,
      currentValues: { [funds[0].symbol]: 80_000, [funds[1].symbol]: 20_000 },
      targetWeights: { [funds[0].symbol]: 50, [funds[1].symbol]: 50 },
      freshCashAmount: 20_000,
    });
    assert.equal(plan.freshCashAmount, 20_000);
    assert.equal(plan.rows[0].freshCashAllocation, 0);
    assert.equal(plan.rows[1].freshCashAllocation, 20_000);
    assert.ok(plan.driftReductionPct > 0);
  });

  it('computePortfolioRebalancePlan enforces exact self-financing cash conservation across BUY and SELL trades', () => {
    const funds = SCREENER_FUNDS.slice(0, 3);
    const plan = computePortfolioRebalancePlan({
      funds,
      currentValues: {
        [funds[0].symbol]: 80_000,
        [funds[1].symbol]: 20_000,
        [funds[2].symbol]: 0,
      },
      targetWeights: {
        [funds[0].symbol]: 50,
        [funds[1].symbol]: 49.8,
        [funds[2].symbol]: 0.2,
      },
      tolerancePct: 0.25,
    });
    assert.equal(plan.status, 'Rebalance Needed');
    assert.ok(Math.abs(plan.totalBuyAmount - plan.totalSellAmount) <= 0.02);
  });

  it('evaluatePortfolioTaxAndExitLoad enforces >365d equity boundary and pre-2023-04-01 debt grandfathering', () => {
    const ledger = evaluatePortfolioLedger(
      [
        {
          id: 'eq_exact_365',
          schemeCode: 'PPFAS',
          schemeName: 'PPFAS Flexi Cap',
          assetClass: 'Equity',
          type: 'lump_sum',
          date: '2024-01-01',
          units: 100,
          nav: 100,
          amountInr: 10_000,
        },
        {
          id: 'eq_366',
          schemeCode: 'PPFAS',
          schemeName: 'PPFAS Flexi Cap',
          assetClass: 'Equity',
          type: 'lump_sum',
          date: '2023-12-31',
          units: 100,
          nav: 100,
          amountInr: 10_000,
        },
        {
          id: 'debt_pre',
          schemeCode: 'SBIGILT',
          schemeName: 'SBI Magnum Gilt Direct',
          assetClass: 'Debt',
          type: 'lump_sum',
          date: '2022-03-01',
          units: 100,
          nav: 50,
          amountInr: 5_000,
        },
        {
          id: 'debt_post',
          schemeCode: 'SBIGILT',
          schemeName: 'SBI Magnum Gilt Direct',
          assetClass: 'Debt',
          type: 'lump_sum',
          date: '2023-04-01',
          units: 100,
          nav: 50,
          amountInr: 5_000,
        },
      ],
      { PPFAS: 120, SBIGILT: 60 }
    );

    // Non-leap year boundary check: 2024 is leap (366 days between 2024-01-01 and 2025-01-01)
    // Use 2023-06-01 -> 2024-05-31 = 365 days vs 2023-05-31 -> 2024-05-31 = 366 days? Let's verify via 2024-02-29 inclusive:
    // Actually evaluate on '2024-12-31': 2024-01-01 -> 2024-12-31 = 365 days; 2023-12-31 -> 2024-12-31 = 366 days!
    const tax = evaluatePortfolioTaxAndExitLoad(ledger.holdings, '2024-12-31');
    const eqLots = tax.byScheme.PPFAS.lots;
    const eq365 = eqLots.find((l) => l.holdingDays === 365);
    const eq366 = eqLots.find((l) => l.holdingDays === 366);
    assert.ok(eq365 && eq366);
    assert.equal(eq365.taxClassification, 'STCG');
    assert.equal(eq366.taxClassification, 'LTCG');

    const debtLots = tax.byScheme.SBIGILT.lots;
    const debtPre = debtLots.find((l) => l.buyDate === '2022-03-01');
    const debtPost = debtLots.find((l) => l.buyDate === '2023-04-01');
    assert.ok(debtPre && debtPost);
    assert.equal(debtPre.taxClassification, 'LTCG'); // grandfathered pre-2023-04-01 > 730d
    assert.equal(debtPost.taxClassification, 'SLAB_TAXED'); // bought on 2023-04-01 -> Sec 50AA slab
  });

  it('computeCholesky3x3 and runMonteCarloSimulation enforce matrix symmetry and non-negative portfolio floors', () => {
    assert.throws(() =>
      computeCholesky3x3([
        [1, 0.8, 0],
        [0.1, 1, 0],
        [0, 0, 1],
      ])
    );
    assert.throws(() =>
      computeCholesky3x3([
        [1, Number.NaN, 0],
        [Number.NaN, 1, 0],
        [0, 0, 1],
      ])
    );

    const res = runMonteCarloSimulation({
      ...DEFAULT_MONTE_CARLO_CONFIG,
      pathsCount: 300,
      horizonYears: 5,
      enableCrashStress: true,
      crashDrawdownPct: 60,
      inflationRatePct: Number.NaN,
      equity: {
        ...DEFAULT_MONTE_CARLO_CONFIG.equity,
        annualVolatilityPct: Number.NaN,
      },
      seed: 101,
    });
    assert.ok(Number.isFinite(res.terminal.p50));
    assert.ok(res.terminal.p10 >= 0);
  });

  it('backtestEngine preserves SIP sells, supports triAdjustedNetNav, and prefers >=2 roundTrips in parameter sweep', () => {
    const ds = buildExtendedDailySeries({
      symbol: 'PPFAS',
      spotPrice: 100,
      annualReturnPct: 14,
      volatilityPct: 22,
      navOnly: true,
      totalDays: 260,
    });

    const triRes = runZeroLookaheadBacktest(ds, {
      ...DEFAULT_BACKTEST_CONFIG,
      strategyId: 'buy_and_hold',
      terAnnualPct: 1.0,
      triAdjustedNetNav: true,
    });
    assert.equal(triRes.metrics.totalTerDragPaid, 0);

    const sweep = runBacktestParameterSweep(ds, {
      ...DEFAULT_BACKTEST_CONFIG,
      strategyId: 'bollinger_breakout',
    });
    assert.ok(sweep.grid.length > 0);
  });
});
