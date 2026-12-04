import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MONTE_CARLO_CONFIG,
  computeCholesky3x3,
  runMonteCarloSimulation,
} from './monteCarloEngine';

describe('monteCarloEngine — Correlated Stochastic Accumulation & SWP Simulation', () => {
  it('computes exact lower-triangular Cholesky decomposition L * L^T = M', () => {
    const M: [[number, number, number], [number, number, number], [number, number, number]] = [
      [1.0, 0.1, -0.12],
      [0.1, 1.0, 0.18],
      [-0.12, 0.18, 1.0],
    ];
    const L = computeCholesky3x3(M);
    for (let i = 0; i < 3; i += 1) {
      for (let j = 0; j < 3; j += 1) {
        let dot = 0;
        for (let k = 0; k < 3; k += 1) {
          dot += L[i][k] * L[j][k];
        }
        assert.ok(Math.abs(dot - M[i][j]) < 1e-10, `Mismatch at (${i},${j})`);
      }
    }
  });

  it('is 100% deterministic for identical seeds and preserves P10 <= P25 <= P50 <= P75 <= P90 at every timestep', () => {
    const resA = runMonteCarloSimulation({
      ...DEFAULT_MONTE_CARLO_CONFIG,
      mode: 'accumulation',
      pathsCount: 1000,
      horizonYears: 10,
      seed: 424242,
    });
    const resB = runMonteCarloSimulation({
      ...DEFAULT_MONTE_CARLO_CONFIG,
      mode: 'accumulation',
      pathsCount: 1000,
      horizonYears: 10,
      seed: 424242,
    });

    assert.deepEqual(resA.terminal, resB.terminal);
    assert.equal(resA.goalSuccessProbabilityPct, resB.goalSuccessProbabilityPct);
    assert.ok(resA.series.length > 10);

    for (const pt of resA.series) {
      assert.ok(pt.p10 <= pt.p25, `Month ${pt.month}: p10 <= p25`);
      assert.ok(pt.p25 <= pt.p50, `Month ${pt.month}: p25 <= p50`);
      assert.ok(pt.p50 <= pt.p75, `Month ${pt.month}: p50 <= p75`);
      assert.ok(pt.p75 <= pt.p90, `Month ${pt.month}: p75 <= p90`);
    }
  });

  it('lowers terminal wealth under real inflation-adjusted mode compared to nominal mode', () => {
    const nominal = runMonteCarloSimulation({
      ...DEFAULT_MONTE_CARLO_CONFIG,
      mode: 'accumulation',
      pathsCount: 1000,
      horizonYears: 15,
      realTerms: false,
      seed: 999,
    });
    const real = runMonteCarloSimulation({
      ...DEFAULT_MONTE_CARLO_CONFIG,
      mode: 'accumulation',
      pathsCount: 1000,
      horizonYears: 15,
      realTerms: true,
      seed: 999,
    });

    assert.ok(real.terminal.p50 < nominal.terminal.p50);
  });

  it('models SWP sequence-of-returns Year-1 crash shock and solves 90%-confidence safe monthly withdrawal', () => {
    const baseline = runMonteCarloSimulation({
      ...DEFAULT_MONTE_CARLO_CONFIG,
      mode: 'swp',
      initialCorpusInr: 20_000_000,
      monthlyWithdrawalInr: 85_000,
      horizonYears: 25,
      pathsCount: 1000,
      enableCrashStress: false,
      seed: 7777,
    });

    const stressed = runMonteCarloSimulation({
      ...DEFAULT_MONTE_CARLO_CONFIG,
      mode: 'swp',
      initialCorpusInr: 20_000_000,
      monthlyWithdrawalInr: 85_000,
      horizonYears: 25,
      pathsCount: 1000,
      enableCrashStress: true,
      crashDrawdownPct: 30,
      seed: 7777,
    });

    assert.ok(baseline.survivalProbabilityPct !== null);
    assert.ok(stressed.survivalProbabilityPct !== null);
    assert.ok(stressed.survivalProbabilityPct! <= baseline.survivalProbabilityPct!);
    assert.ok(
      baseline.safeMonthlyWithdrawal90PctInr !== null &&
        baseline.safeMonthlyWithdrawal90PctInr > 0
    );
    assert.ok(
      stressed.safeMonthlyWithdrawal90PctInr !== null &&
        stressed.safeMonthlyWithdrawal90PctInr <= baseline.safeMonthlyWithdrawal90PctInr!
    );
  });
});
