export type MonteCarloMode = 'accumulation' | 'swp';

export interface AssetClassParams {
  weightPct: number;
  expectedAnnualReturnPct: number;
  annualVolatilityPct: number;
}

export interface MonteCarloConfig {
  mode: MonteCarloMode;
  initialCorpusInr: number;
  /** Used in accumulation mode */
  monthlySipInr?: number;
  annualStepUpPct?: number;
  targetGoalInr?: number;
  /** Used in SWP / retirement mode */
  monthlyWithdrawalInr?: number;
  horizonYears: number;
  inflationRatePct: number;
  expenseRatioPct: number;
  pathsCount: number;
  seed: number;
  realTerms: boolean;
  /** Optional sequence-of-returns stress: sharp Year 1 drawdown */
  enableCrashStress?: boolean;
  crashDrawdownPct?: number;
  equity: AssetClassParams;
  debt: AssetClassParams;
  gold: AssetClassParams;
  /** Symmetric 3x3 correlation matrix for [Equity, Debt, Gold] */
  correlationMatrix?: [
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ];
}

export interface MonteCarloPercentilePoint {
  month: number;
  year: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

export interface MonteCarloResult {
  mode: MonteCarloMode;
  pathsCount: number;
  horizonYears: number;
  realTerms: boolean;
  seed: number;
  crashStressApplied: boolean;
  series: MonteCarloPercentilePoint[];
  terminal: {
    p10: number;
    p25: number;
    p50: number;
    p75: number;
    p90: number;
  };
  totalContributedOrWithdrawnInr: number;
  goalSuccessProbabilityPct: number | null;
  survivalProbabilityPct: number | null;
  medianDepletionYear: number | null;
  safeMonthlyWithdrawal90PctInr: number | null;
  portfolioExpectedReturnPct: number;
  portfolioAnnualVolPct: number;
}

export const DEFAULT_INDIA_CORRELATION_MATRIX: [
  [number, number, number],
  [number, number, number],
  [number, number, number],
] = [
  [1.0, 0.1, -0.12],
  [0.1, 1.0, 0.18],
  [-0.12, 0.18, 1.0],
];

export const DEFAULT_MONTE_CARLO_CONFIG: MonteCarloConfig = {
  mode: 'accumulation',
  initialCorpusInr: 1_500_000,
  monthlySipInr: 35_000,
  annualStepUpPct: 10,
  targetGoalInr: 25_000_000,
  monthlyWithdrawalInr: 75_000,
  horizonYears: 15,
  inflationRatePct: 6.0,
  expenseRatioPct: 0.75,
  pathsCount: 2000,
  seed: 20260320,
  realTerms: true,
  enableCrashStress: false,
  crashDrawdownPct: 25,
  equity: { weightPct: 65, expectedAnnualReturnPct: 12.0, annualVolatilityPct: 17.5 },
  debt: { weightPct: 25, expectedAnnualReturnPct: 7.0, annualVolatilityPct: 3.5 },
  gold: { weightPct: 10, expectedAnnualReturnPct: 9.0, annualVolatilityPct: 14.0 },
  correlationMatrix: DEFAULT_INDIA_CORRELATION_MATRIX,
};

/**
 * Deterministic 32-bit Mulberry32 PRNG.
 */
export function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Box-Muller transform producing standard normal Z ~ N(0, 1).
 */
export function sampleStandardNormal(rng: () => number): number {
  const u1 = Math.max(1e-12, rng());
  const u2 = rng();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

function safeNum(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Exact 3x3 Cholesky decomposition L such that L * L^T = M.
 * Enforces finite symmetric input before factoring.
 */
export function computeCholesky3x3(
  matrix: [
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ]
): [
  [number, number, number],
  [number, number, number],
  [number, number, number],
] {
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      if (!Number.isFinite(matrix[i][j])) {
        throw new Error('Correlation matrix must contain finite values');
      }
      if (Math.abs(matrix[i][j] - matrix[j][i]) > 1e-6) {
        throw new Error('Correlation matrix must be symmetric');
      }
    }
  }

  const L: [
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];

  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j <= i; j += 1) {
      let sum = 0;
      for (let k = 0; k < j; k += 1) {
        sum += L[i][k] * L[j][k];
      }
      if (i === j) {
        const diag = matrix[i][i] - sum;
        if (diag <= 1e-12) {
          throw new Error('Correlation matrix is not positive definite');
        }
        L[i][j] = Math.sqrt(diag);
      } else {
        L[i][j] = (matrix[i][j] - sum) / L[j][j];
      }
    }
  }
  return L;
}

function linearPercentile(sortedValues: Float64Array, p: number): number {
  const n = sortedValues.length;
  if (n === 0) return 0;
  const idx = (p / 100) * (n - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedValues[lo];
  const frac = idx - lo;
  return sortedValues[lo] + frac * (sortedValues[hi] - sortedValues[lo]);
}

function normalizeWeights(eq: number, debt: number, gold: number): [number, number, number] {
  const e = Math.max(0, Number.isFinite(eq) ? eq : 0);
  const d = Math.max(0, Number.isFinite(debt) ? debt : 0);
  const g = Math.max(0, Number.isFinite(gold) ? gold : 0);
  const sum = e + d + g;
  if (sum <= 0) return [0.6, 0.3, 0.1];
  return [e / sum, d / sum, g / sum];
}

interface InternalSimStats {
  survivalProbabilityPct: number;
  terminalWealths: Float64Array;
}

function simulateSwpSurvivalFast(
  config: MonteCarloConfig,
  monthlyWithdrawalInr: number,
  chol: [
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ],
  weights: [number, number, number]
): InternalSimStats {
  const pathsCount = Math.min(5000, Math.max(1000, Math.round(safeNum(config.pathsCount, 2000))));
  const totalMonths = Math.min(480, Math.max(12, Math.round(safeNum(config.horizonYears, 15) * 12)));
  const rng = createMulberry32(Math.round(safeNum(config.seed, 20260320)));

  const mus = [
    safeNum(config.equity.expectedAnnualReturnPct, 12) / 100,
    safeNum(config.debt.expectedAnnualReturnPct, 7) / 100,
    safeNum(config.gold.expectedAnnualReturnPct, 9) / 100,
  ];
  const sigmas = [
    Math.max(0, safeNum(config.equity.annualVolatilityPct, 17.5) / 100),
    Math.max(0, safeNum(config.debt.annualVolatilityPct, 3.5) / 100),
    Math.max(0, safeNum(config.gold.annualVolatilityPct, 14) / 100),
  ];
  // Convert discrete annual CAGR expectation `m` cleanly into monthly log drift so E[exp(12*drift + 0.5*s^2)] = 1 + m
  const drifts = mus.map((m, i) => Math.log(Math.max(1e-6, 1 + m)) / 12 - 0.5 * (sigmas[i] * sigmas[i]) / 12);
  const monthVols = sigmas.map((s) => s / Math.sqrt(12));
  const monthlyTerDrag = Math.max(0, safeNum(config.expenseRatioPct, 0)) / 100 / 12;
  const inflAnnual = Math.max(0, safeNum(config.inflationRatePct, 0)) / 100;
  const crashDrawdown = config.enableCrashStress
    ? Math.min(0.65, Math.max(0, safeNum(config.crashDrawdownPct, 25) / 100))
    : 0;
  const monthlyCrashFactor = crashDrawdown > 0 ? Math.pow(1 - crashDrawdown, 1 / 12) : 1;

  const terminalWealths = new Float64Array(pathsCount);
  let survived = 0;

  for (let p = 0; p < pathsCount; p += 1) {
    let wealth = Math.max(0, safeNum(config.initialCorpusInr, 0));
    for (let m = 1; m <= totalMonths; m += 1) {
      if (wealth <= 0) {
        // Consume RNG consistently so seeds stay synchronized across paths
        sampleStandardNormal(rng);
        sampleStandardNormal(rng);
        sampleStandardNormal(rng);
        continue;
      }
      const e0 = sampleStandardNormal(rng);
      const e1 = sampleStandardNormal(rng);
      const e2 = sampleStandardNormal(rng);

      const z0 = chol[0][0] * e0;
      const z1 = chol[1][0] * e0 + chol[1][1] * e1;
      const z2 = chol[2][0] * e0 + chol[2][1] * e1 + chol[2][2] * e2;

      const r0 = Math.exp(drifts[0] + monthVols[0] * z0) - 1;
      const r1 = Math.exp(drifts[1] + monthVols[1] * z1) - 1;
      const r2 = Math.exp(drifts[2] + monthVols[2] * z2) - 1;

      let portRet = weights[0] * r0 + weights[1] * r1 + weights[2] * r2 - monthlyTerDrag;
      if (m <= 12 && crashDrawdown > 0) {
        // Apply Year-1 crash shock predominantly to equity leg + mild spill
        const eqShock = weights[0] * (monthlyCrashFactor - 1);
        portRet += eqShock;
      }

      const yearIdx = Math.floor((m - 1) / 12);
      const nominalWithdrawal = Math.max(0, monthlyWithdrawalInr) * Math.pow(1 + inflAnnual, yearIdx);

      const growthFactor = Math.max(0, 1 + portRet);
      wealth = wealth * growthFactor - nominalWithdrawal;
      if (wealth < 0 || !Number.isFinite(wealth)) wealth = 0;
    }
    if (wealth > 0) survived += 1;
    terminalWealths[p] = wealth;
  }

  return {
    survivalProbabilityPct: (survived / pathsCount) * 100,
    terminalWealths,
  };
}

export function runMonteCarloSimulation(inputConfig: MonteCarloConfig): MonteCarloResult {
  const pathsCount = Math.min(5000, Math.max(1000, Math.round(safeNum(inputConfig.pathsCount, 2000))));
  const horizonYears = Math.min(40, Math.max(1, Math.round(safeNum(inputConfig.horizonYears, 15))));
  const totalMonths = horizonYears * 12;

  const config: MonteCarloConfig = {
    ...inputConfig,
    pathsCount,
    horizonYears,
    initialCorpusInr: Math.max(0, safeNum(inputConfig.initialCorpusInr, 0)),
    inflationRatePct: Math.max(0, safeNum(inputConfig.inflationRatePct, 0)),
    expenseRatioPct: Math.max(0, safeNum(inputConfig.expenseRatioPct, 0)),
    seed: Math.round(safeNum(inputConfig.seed, 20260320)),
    correlationMatrix: inputConfig.correlationMatrix ?? DEFAULT_INDIA_CORRELATION_MATRIX,
  };

  const weights = normalizeWeights(
    config.equity.weightPct,
    config.debt.weightPct,
    config.gold.weightPct
  );
  const chol = computeCholesky3x3(config.correlationMatrix!);

  const mus = [
    safeNum(config.equity.expectedAnnualReturnPct, 12) / 100,
    safeNum(config.debt.expectedAnnualReturnPct, 7) / 100,
    safeNum(config.gold.expectedAnnualReturnPct, 9) / 100,
  ];
  const sigmas = [
    Math.max(0, safeNum(config.equity.annualVolatilityPct, 17.5) / 100),
    Math.max(0, safeNum(config.debt.annualVolatilityPct, 3.5) / 100),
    Math.max(0, safeNum(config.gold.annualVolatilityPct, 14) / 100),
  ];

  // Analytical portfolio expected return & annualized vol
  const portfolioExpectedReturnPct = Number(
    ((weights[0] * mus[0] + weights[1] * mus[1] + weights[2] * mus[2]) * 100).toFixed(2)
  );
  const corr = config.correlationMatrix!;
  let portVar = 0;
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      portVar += weights[i] * weights[j] * sigmas[i] * sigmas[j] * corr[i][j];
    }
  }
  const portfolioAnnualVolPct = Number((Math.sqrt(Math.max(0, portVar)) * 100).toFixed(2));

  const drifts = mus.map((m, i) => Math.log(Math.max(1e-6, 1 + m)) / 12 - 0.5 * (sigmas[i] * sigmas[i]) / 12);
  const monthVols = sigmas.map((s) => s / Math.sqrt(12));
  const monthlyTerDrag = Math.max(0, config.expenseRatioPct) / 100 / 12;
  const inflAnnual = Math.max(0, config.inflationRatePct) / 100;

  const crashDrawdown = config.enableCrashStress
    ? Math.min(0.65, Math.max(0, safeNum(config.crashDrawdownPct, 25) / 100))
    : 0;
  const monthlyCrashFactor = crashDrawdown > 0 ? Math.pow(1 - crashDrawdown, 1 / 12) : 1;

  // Store wealth per month across paths (sample every month for exact P10..P90 fan chart)
  const snapshotStride = totalMonths > 240 ? 3 : 1; // quarterly points above 20Y, monthly <= 20Y
  const sampleMonths: number[] = [0];
  for (let m = snapshotStride; m <= totalMonths; m += snapshotStride) {
    sampleMonths.push(m);
  }
  if (sampleMonths[sampleMonths.length - 1] !== totalMonths) {
    sampleMonths.push(totalMonths);
  }
  const monthToSlot = new Map<number, number>();
  sampleMonths.forEach((m, idx) => monthToSlot.set(m, idx));

  const snapshots: Float64Array[] = sampleMonths.map(() => new Float64Array(pathsCount));
  const depletionMonths: number[] = [];

  const rng = createMulberry32(config.seed);
  const baseSip = Math.max(0, safeNum(config.monthlySipInr, 0));
  const stepUpAnnual = Math.max(0, safeNum(config.annualStepUpPct, 0)) / 100;
  const baseWithdrawal = Math.max(0, safeNum(config.monthlyWithdrawalInr, 0));

  let totalContributedOrWithdrawnInr = 0;
  if (config.mode === 'accumulation') {
    totalContributedOrWithdrawnInr = Math.max(0, config.initialCorpusInr);
    for (let m = 1; m <= totalMonths; m += 1) {
      const yearIdx = Math.floor((m - 1) / 12);
      totalContributedOrWithdrawnInr += baseSip * Math.pow(1 + stepUpAnnual, yearIdx);
    }
  } else {
    for (let m = 1; m <= totalMonths; m += 1) {
      const yearIdx = Math.floor((m - 1) / 12);
      totalContributedOrWithdrawnInr += baseWithdrawal * Math.pow(1 + inflAnnual, yearIdx);
    }
  }

  let goalHits = 0;
  let survivedPaths = 0;
  const targetGoal = Math.max(0, config.targetGoalInr ?? 0);

  for (let p = 0; p < pathsCount; p += 1) {
    let wealth = Math.max(0, config.initialCorpusInr);
    let depletedMonth: number | null = wealth <= 0 && config.mode === 'swp' ? 0 : null;
    snapshots[0][p] = wealth;

    for (let m = 1; m <= totalMonths; m += 1) {
      const e0 = sampleStandardNormal(rng);
      const e1 = sampleStandardNormal(rng);
      const e2 = sampleStandardNormal(rng);

      const z0 = chol[0][0] * e0;
      const z1 = chol[1][0] * e0 + chol[1][1] * e1;
      const z2 = chol[2][0] * e0 + chol[2][1] * e1 + chol[2][2] * e2;

      const r0 = Math.exp(drifts[0] + monthVols[0] * z0) - 1;
      const r1 = Math.exp(drifts[1] + monthVols[1] * z1) - 1;
      const r2 = Math.exp(drifts[2] + monthVols[2] * z2) - 1;

      let portRet = weights[0] * r0 + weights[1] * r1 + weights[2] * r2 - monthlyTerDrag;
      if (m <= 12 && crashDrawdown > 0) {
        portRet += weights[0] * (monthlyCrashFactor - 1);
      }

      const yearIdx = Math.floor((m - 1) / 12);

      const growthFactor = Math.max(0, 1 + portRet);

      if (config.mode === 'accumulation') {
        const sipThisMonth = baseSip * Math.pow(1 + stepUpAnnual, yearIdx);
        wealth = Math.max(0, wealth * growthFactor + sipThisMonth);
      } else {
        if (wealth > 0) {
          const withdrawalThisMonth = baseWithdrawal * Math.pow(1 + inflAnnual, yearIdx);
          wealth = wealth * growthFactor - withdrawalThisMonth;
          if (wealth <= 0 || !Number.isFinite(wealth)) {
            wealth = 0;
            if (depletedMonth === null) depletedMonth = m;
          }
        }
      }

      const slot = monthToSlot.get(m);
      if (slot !== undefined) {
        const deflator = config.realTerms ? Math.pow(1 + inflAnnual, m / 12) : 1;
        snapshots[slot][p] = wealth / deflator;
      }
    }

    const finalDeflator = config.realTerms ? Math.pow(1 + inflAnnual, totalMonths / 12) : 1;
    const finalEvaluatedWealth = wealth / finalDeflator;

    if (config.mode === 'accumulation') {
      if (finalEvaluatedWealth >= targetGoal) goalHits += 1;
    } else {
      if (wealth > 0) {
        survivedPaths += 1;
      } else if (depletedMonth !== null) {
        depletionMonths.push(depletedMonth);
      }
    }
  }

  const series: MonteCarloPercentilePoint[] = sampleMonths.map((month, idx) => {
    const arr = snapshots[idx];
    arr.sort();
    const p10 = Math.round(linearPercentile(arr, 10));
    const p25 = Math.max(p10, Math.round(linearPercentile(arr, 25)));
    const p50 = Math.max(p25, Math.round(linearPercentile(arr, 50)));
    const p75 = Math.max(p50, Math.round(linearPercentile(arr, 75)));
    const p90 = Math.max(p75, Math.round(linearPercentile(arr, 90)));
    return {
      month,
      year: Number((month / 12).toFixed(2)),
      p10,
      p25,
      p50,
      p75,
      p90,
    };
  });

  const lastPoint = series[series.length - 1];
  const terminal = {
    p10: lastPoint.p10,
    p25: lastPoint.p25,
    p50: lastPoint.p50,
    p75: lastPoint.p75,
    p90: lastPoint.p90,
  };

  let medianDepletionYear: number | null = null;
  let safeMonthlyWithdrawal90PctInr: number | null = null;

  if (config.mode === 'swp') {
    const survivalProb = (survivedPaths / pathsCount) * 100;
    if (survivalProb < 50 && depletionMonths.length > 0) {
      depletionMonths.sort((a, b) => a - b);
      // Median across all paths (since >50% depleted, index floor(pathsCount/2) lies inside depletionMonths)
      const medianIdx = Math.min(
        depletionMonths.length - 1,
        Math.floor(pathsCount * 0.5)
      );
      medianDepletionYear = Number((depletionMonths[medianIdx] / 12).toFixed(1));
    }

    // Solve for Safe Monthly Withdrawal at >= 90.0% survival confidence using full configured pathsCount
    if (config.initialCorpusInr > 0) {
      const searchConfig: MonteCarloConfig = { ...config, pathsCount };
      let lo = 0;
      let hi = Math.max(
        1000,
        baseWithdrawal * 2,
        config.initialCorpusInr / Math.max(1, horizonYears * 3)
      );
      while (
        hi < config.initialCorpusInr &&
        simulateSwpSurvivalFast(searchConfig, hi, chol, weights).survivalProbabilityPct >= 90.0
      ) {
        hi = Math.min(config.initialCorpusInr, hi * 2);
        if (hi >= config.initialCorpusInr) break;
      }
      for (let iter = 0; iter < 18; iter += 1) {
        const mid = (lo + hi) / 2;
        const probe = simulateSwpSurvivalFast(searchConfig, mid, chol, weights);
        if (probe.survivalProbabilityPct >= 90.0) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      safeMonthlyWithdrawal90PctInr = Math.floor(lo / 500) * 500;
    } else {
      safeMonthlyWithdrawal90PctInr = 0;
    }
  }

  return {
    mode: config.mode,
    pathsCount,
    horizonYears,
    realTerms: config.realTerms,
    seed: config.seed,
    crashStressApplied: crashDrawdown > 0,
    series,
    terminal,
    totalContributedOrWithdrawnInr: Math.round(totalContributedOrWithdrawnInr),
    goalSuccessProbabilityPct:
      config.mode === 'accumulation'
        ? Number(((goalHits / pathsCount) * 100).toFixed(1))
        : null,
    survivalProbabilityPct:
      config.mode === 'swp'
        ? Number(((survivedPaths / pathsCount) * 100).toFixed(1))
        : null,
    medianDepletionYear,
    safeMonthlyWithdrawal90PctInr,
    portfolioExpectedReturnPct,
    portfolioAnnualVolPct,
  };
}
