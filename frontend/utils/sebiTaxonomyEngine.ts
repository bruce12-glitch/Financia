import Decimal from 'decimal.js';

const FinDecimal = Decimal.clone({
  precision: 28,
  rounding: Decimal.ROUND_HALF_EVEN,
});

export type Sebi2026PrimaryCategory =
  | 'Equity'
  | 'Debt'
  | 'Hybrid'
  | 'Life Cycle Funds'
  | 'Other Schemes';

export type EquityFloorAuditStatus =
  | 'NOT_APPLICABLE'
  | 'COMPLIANT'
  | 'BELOW_80_FLOOR'
  | 'UNVERIFIED';

export type SameAmcOverlapStatus =
  | 'CROSS_AMC'
  | 'WITHIN_LIMIT'
  | 'WATCH_NEAR_CAP'
  | 'BREACH_50_CAP';

export type LiquidityTier =
  | 'High Liquidity'
  | 'Moderate Liquidity'
  | 'Elevated Illiquidity';

export interface Sebi2026ClassificationInput {
  schemeName: string;
  category?: string | null;
  amc?: string | null;
  observedEquityPct?: number | string | null;
  lifecycleMaturityYear?: number | null;
  referenceYear?: number;
}

export interface LifeCycleGlidePathInfo {
  isLifeCycleFund: boolean;
  targetMaturityYear: number | null;
  yearsToMaturity: number | null;
  glidePathStage: string | null;
  indicativeEquityBandPct: [number, number] | null;
  indicativeDebtBandPct: [number, number] | null;
}

export interface EquityFloorAuditResult {
  requires80PctFloor: boolean;
  status: EquityFloorAuditStatus;
  minimumEquityPct: number | null;
  observedEquityPct: number | null;
  shortfallPct: number | null;
  rationale: string;
}

export interface Sebi2026TaxonomyResult {
  primaryCategory: Sebi2026PrimaryCategory;
  subCategory: string;
  requires80PctEquityFloor: boolean;
  equityFloorAudit: EquityFloorAuditResult;
  lifeCycle: LifeCycleGlidePathInfo;
  legacyOrSectoralDebtNotice: string | null;
  circularReference: string;
}

export interface OverlapHoldingLite {
  isin?: string | null;
  securityName: string;
  weightPct: number | string;
}

export interface OverlapSchemeLite {
  schemeCode: string;
  schemeName: string;
  amc: string;
  category?: string | null;
  holdings: OverlapHoldingLite[];
}

export interface SameAmcOverlapEvaluation {
  schemeACode: string;
  schemeAName: string;
  schemeBCode: string;
  schemeBName: string;
  amcA: string;
  amcB: string;
  isSameAmc: boolean;
  overlapPct: number;
  sharedSecuritiesCount: number;
  thresholdPct: number;
  status: SameAmcOverlapStatus;
  warningMessage: string | null;
}

export interface SchemeLiquidityStressRecord {
  schemeCode: string;
  disclosureMonth: string;
  daysToLiquidate25PctNormal: number;
  daysToLiquidate50PctNormal: number;
  daysToLiquidate25PctStressed: number;
  daysToLiquidate50PctStressed: number;
  top20ImpactCostBps: number;
  top10InvestorSharePct: number;
  portfolioPe: number | null;
  benchmarkPe: number | null;
  updatedAt?: string;
}

export interface LiquidityStressAssessment {
  tier: LiquidityTier;
  daysToLiquidate25PctNormal: number;
  daysToLiquidate50PctNormal: number;
  daysToLiquidate25PctStressed: number;
  daysToLiquidate50PctStressed: number;
  stressMultiplier50Pct: number;
  top20ImpactCostBps: number;
  top10InvestorSharePct: number;
  investorConcentrationElevated: boolean;
  portfolioPe: number | null;
  benchmarkPe: number | null;
  peSpreadPct: number | null;
  disclosureMonth: string;
  informationalSummary: string;
  regulatoryCitation: string;
}

export const SEBI_2026_CIRCULAR_REF =
  'SEBI Master Circular on Mutual Fund Categorization (20 Mar 2026)';

export const SEBI_STRESS_TEST_CIRCULAR_REF =
  'SEBI/HO/IMD/IMD-PoD-1/P/CIR/2026/32 & AMFI Best Practice Circular No. 103';

export const SAME_AMC_OVERLAP_CAP_PCT = 50;

const FLOOR_80_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'Dividend Yield', regex: /dividend\s*yield/i },
  { label: 'Value', regex: /\bvalue\b/i },
  { label: 'Contra', regex: /\bcontra\b/i },
  { label: 'Focused', regex: /\bfocused\b/i },
  { label: 'Sectoral / Thematic', regex: /thematic|sectoral|infra|pharma|banking|consumption|psu|digital|technology|manufacturing|energy|esg|business\s*cycle|innovation/i },
];

export function normalizeAmcKey(amc: string | null | undefined): string {
  if (!amc) return 'UNKNOWN';
  return amc
    .toLowerCase()
    .replace(/\b(mutual\s*fund|asset\s*management|amc|india|limited|ltd|private|pvt|trustee|investment|managers)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .toUpperCase() || 'UNKNOWN';
}

export function normalizeSecurityKey(isin: string | null | undefined, securityName: string): string {
  const cleanedIsin = (isin ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleanedIsin.length >= 8) {
    return cleanedIsin;
  }
  const normalizedName = securityName
    .toUpperCase()
    .replace(/\b(LIMITED|LTD|INDIA|PVT|PRIVATE|CORP|CORPORATION|INC|PLC|THE)\b/g, ' ')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
  return `NAME::${normalizedName || 'UNKNOWN'}`;
}

export function detectLifeCycleGlidePath(
  schemeName: string,
  category?: string | null,
  explicitMaturityYear?: number | null,
  referenceYear = 2026
): LifeCycleGlidePathInfo {
  const combined = `${schemeName} ${category ?? ''}`;
  const isLifeCycleKeyword = /life\s*cycle|lifecycle|target\s*date|glide\s*path/i.test(combined);

  let targetMaturityYear: number | null =
    typeof explicitMaturityYear === 'number' && Number.isFinite(explicitMaturityYear) && explicitMaturityYear >= 2026
      ? Math.round(explicitMaturityYear)
      : null;

  if (targetMaturityYear === null) {
    const yearMatch = combined.match(/\b(20[3-6][0-9])\b/);
    if (yearMatch && (isLifeCycleKeyword || /retirement|children|maturity/i.test(combined))) {
      targetMaturityYear = Number(yearMatch[1]);
    }
  }

  let yearsToMaturity: number | null = null;
  if (targetMaturityYear !== null) {
    yearsToMaturity = Math.max(0, targetMaturityYear - referenceYear);
  } else if (isLifeCycleKeyword) {
    const horizonMatch = combined.match(/\b(5|10|15|20|25|30)\s*(?:y|yr|yrs|year|years)\b/i);
    if (horizonMatch) {
      yearsToMaturity = Number(horizonMatch[1]);
      targetMaturityYear = referenceYear + yearsToMaturity;
    }
  }

  const isLifeCycleFund = isLifeCycleKeyword || (targetMaturityYear !== null && yearsToMaturity !== null && yearsToMaturity >= 5 && yearsToMaturity <= 35 && !/gilt|bond|sdl|psu|debt|fixed\s*maturity|fmp/i.test(combined));

  if (!isLifeCycleFund) {
    return {
      isLifeCycleFund: false,
      targetMaturityYear: null,
      yearsToMaturity: null,
      glidePathStage: null,
      indicativeEquityBandPct: null,
      indicativeDebtBandPct: null,
    };
  }

  const rem = yearsToMaturity ?? 15;
  if (rem > 15) {
    return {
      isLifeCycleFund: true,
      targetMaturityYear,
      yearsToMaturity: rem,
      glidePathStage: 'Early Accumulation (>15Y to maturity)',
      indicativeEquityBandPct: [75, 90],
      indicativeDebtBandPct: [10, 25],
    };
  }
  if (rem >= 8) {
    return {
      isLifeCycleFund: true,
      targetMaturityYear,
      yearsToMaturity: rem,
      glidePathStage: 'Mid-Horizon De-Risking (8–15Y to maturity)',
      indicativeEquityBandPct: [55, 75],
      indicativeDebtBandPct: [25, 45],
    };
  }
  if (rem >= 3) {
    return {
      isLifeCycleFund: true,
      targetMaturityYear,
      yearsToMaturity: rem,
      glidePathStage: 'Pre-Maturity Glide (3–7Y to maturity)',
      indicativeEquityBandPct: [30, 55],
      indicativeDebtBandPct: [45, 70],
    };
  }
  return {
    isLifeCycleFund: true,
    targetMaturityYear,
    yearsToMaturity: rem,
    glidePathStage: 'Near-Maturity Capital Preservation (≤2Y)',
    indicativeEquityBandPct: [5, 25],
    indicativeDebtBandPct: [75, 95],
  };
}

export function auditEquityAllocationFloor(
  subCategory: string,
  schemeName: string,
  observedEquityPct: number | string | null | undefined
): EquityFloorAuditResult {
  const combined = `${subCategory} ${schemeName}`;
  const isHybridOrDebt = /hybrid|debt|bond|gilt|liquid|arbitrage|gold|silver|etf|index|fof/i.test(subCategory);
  const matched = isHybridOrDebt
    ? undefined
    : FLOOR_80_PATTERNS.find((p) => p.regex.test(combined));

  if (!matched) {
    return {
      requires80PctFloor: false,
      status: 'NOT_APPLICABLE',
      minimumEquityPct: null,
      observedEquityPct:
        observedEquityPct !== null && observedEquityPct !== undefined && Number.isFinite(Number(observedEquityPct))
          ? new FinDecimal(observedEquityPct).toDecimalPlaces(2).toNumber()
          : null,
      shortfallPct: null,
      rationale: 'Standard SEBI category threshold applies; 80% minimum equity rule is specific to Value, Contra, Dividend Yield, Focused, and Thematic/Sectoral mandates.',
    };
  }

  if (observedEquityPct === null || observedEquityPct === undefined || !Number.isFinite(Number(observedEquityPct))) {
    return {
      requires80PctFloor: true,
      status: 'UNVERIFIED',
      minimumEquityPct: 80,
      observedEquityPct: null,
      shortfallPct: null,
      rationale: `${matched.label} schemes require at least 80.00% equity allocation under SEBI 2026 norms. Latest asset-mix disclosure is unavailable.`,
    };
  }

  const eq = new FinDecimal(observedEquityPct).toDecimalPlaces(2);
  const floor = new FinDecimal(80);
  if (eq.greaterThanOrEqualTo(floor)) {
    return {
      requires80PctFloor: true,
      status: 'COMPLIANT',
      minimumEquityPct: 80,
      observedEquityPct: eq.toNumber(),
      shortfallPct: 0,
      rationale: `Observed equity exposure (${eq.toFixed(2)}%) meets the 80.00% SEBI 2026 floor for ${matched.label} funds.`,
    };
  }

  const shortfall = floor.minus(eq).toDecimalPlaces(2);
  return {
    requires80PctFloor: true,
    status: 'BELOW_80_FLOOR',
    minimumEquityPct: 80,
    observedEquityPct: eq.toNumber(),
    shortfallPct: shortfall.toNumber(),
    rationale: `Observed equity exposure (${eq.toFixed(2)}%) is ${shortfall.toFixed(2)}% below the 80.00% SEBI 2026 mandate for ${matched.label} funds.`,
  };
}

export function classifySebi2026Scheme(input: Sebi2026ClassificationInput): Sebi2026TaxonomyResult {
  const name = input.schemeName || '';
  const rawCategory = (input.category || '').trim();
  const combined = `${rawCategory} ${name}`;

  const lifeCycle = detectLifeCycleGlidePath(
    name,
    rawCategory,
    input.lifecycleMaturityYear ?? null,
    input.referenceYear ?? 2026
  );

  let primaryCategory: Sebi2026PrimaryCategory = 'Equity';
  let subCategory = rawCategory || 'Equity';
  let legacyOrSectoralDebtNotice: string | null = null;

  const isLegacySolutionOriented =
    !lifeCycle.isLifeCycleFund && /solution\s*oriented|children|retirement/i.test(combined);
  const isSectoralDebt =
    /sectoral\s*debt|banking\s*&?\s*psu\s*debt|infrastructure\s*debt/i.test(combined);

  if (lifeCycle.isLifeCycleFund) {
    primaryCategory = 'Life Cycle Funds';
    subCategory = lifeCycle.targetMaturityYear
      ? `Life Cycle ${lifeCycle.targetMaturityYear}`
      : 'Life Cycle Fund';
  } else if (
    /\b(etf|index|fof|fund\s*of\s*funds|gold|silver|commodity|commodities|international|global|nasdaq|s&p\s*500)\b/i.test(
      combined
    )
  ) {
    primaryCategory = 'Other Schemes';
    if (/gold|silver|commodity|commodities/i.test(combined)) {
      subCategory = /etf/i.test(combined) ? 'Commodity ETF' : 'Commodity FoF';
    } else if (/etf/i.test(combined)) {
      subCategory = 'Exchange Traded Fund (ETF)';
    } else if (/index/i.test(combined)) {
      subCategory = 'Index Fund';
    } else {
      subCategory = 'Fund of Funds (FoF)';
    }
  } else if (
    /hybrid|balanced|multi\s*asset|dynamic\s*asset|baf|arbitrage|equity\s*savings/i.test(combined)
  ) {
    primaryCategory = 'Hybrid';
    if (/multi\s*asset/i.test(combined)) subCategory = 'Multi Asset Allocation';
    else if (/arbitrage/i.test(combined)) subCategory = 'Arbitrage Fund';
    else if (/equity\s*savings/i.test(combined)) subCategory = 'Equity Savings';
    else if (/dynamic\s*asset|balanced\s*advantage|baf/i.test(combined)) subCategory = 'Dynamic Asset Allocation';
    else if (/conservative/i.test(combined)) subCategory = 'Conservative Hybrid';
    else if (/aggressive/i.test(combined)) subCategory = 'Aggressive Hybrid';
    else subCategory = 'Balanced Hybrid';
  } else if (
    /debt|bond|gilt|liquid|overnight|money\s*market|duration|credit\s*risk|floater|banking\s*&?\s*psu|fixed\s*income|treasury/i.test(
      combined
    )
  ) {
    primaryCategory = 'Debt';
    if (/sectoral\s*debt/i.test(combined)) subCategory = 'Sectoral Debt';
    else if (/banking\s*&?\s*psu/i.test(combined)) subCategory = 'Banking & PSU Debt';
    else if (/gilt/i.test(combined)) subCategory = 'Gilt Fund';
    else if (/corporate\s*bond/i.test(combined)) subCategory = 'Corporate Bond';
    else if (/liquid/i.test(combined)) subCategory = 'Liquid Fund';
    else if (/overnight/i.test(combined)) subCategory = 'Overnight Fund';
    else if (/short\s*duration/i.test(combined)) subCategory = 'Short Duration';
    else if (/medium/i.test(combined)) subCategory = 'Medium Duration';
    else subCategory = rawCategory || 'Debt Scheme';
  } else {
    primaryCategory = 'Equity';
    if (/small\s*cap/i.test(combined)) subCategory = 'Small Cap';
    else if (/large\s*&?\s*mid\s*cap/i.test(combined)) subCategory = 'Large & Mid Cap';
    else if (/mid\s*cap/i.test(combined)) subCategory = 'Mid Cap';
    else if (/large\s*cap/i.test(combined)) subCategory = 'Large Cap';
    else if (/flexi\s*cap/i.test(combined)) subCategory = 'Flexi Cap';
    else if (/multi\s*cap/i.test(combined)) subCategory = 'Multi Cap';
    else if (/elss|tax\s*saver/i.test(combined)) subCategory = 'ELSS';
    else if (/dividend\s*yield/i.test(combined)) subCategory = 'Dividend Yield';
    else if (/contra/i.test(combined)) subCategory = 'Contra';
    else if (/value/i.test(combined)) subCategory = 'Value';
    else if (/focused/i.test(combined)) subCategory = 'Focused';
    else if (/thematic|sectoral|infra|pharma|banking|consumption|psu|digital|technology|manufacturing/i.test(combined)) {
      subCategory = 'Sectoral / Thematic';
    } else {
      subCategory = rawCategory || 'Equity';
    }
  }

  if (isLegacySolutionOriented) {
    legacyOrSectoralDebtNotice =
      'Legacy Solution-Oriented mandate (Children’s / Retirement): Check AMC 2026 status (retained vs. merged into Life Cycle Funds).';
  } else if (isSectoralDebt) {
    legacyOrSectoralDebtNotice =
      'Sectoral / Banking & PSU Debt mandate: Check AMC 2026 status (retained vs. merged under SEBI March 2026 Debt taxonomy).';
  }

  const equityFloorAudit = auditEquityAllocationFloor(
    primaryCategory === 'Equity' ? subCategory : primaryCategory,
    name,
    input.observedEquityPct
  );

  return {
    primaryCategory,
    subCategory,
    requires80PctEquityFloor: equityFloorAudit.requires80PctFloor,
    equityFloorAudit,
    lifeCycle,
    legacyOrSectoralDebtNotice,
    circularReference: SEBI_2026_CIRCULAR_REF,
  };
}

export function evaluateSameAmcOverlap(
  schemeA: OverlapSchemeLite,
  schemeB: OverlapSchemeLite
): SameAmcOverlapEvaluation {
  const mapA = new Map<string, InstanceType<typeof FinDecimal>>();
  for (const h of schemeA.holdings) {
    const w = new FinDecimal(Number.isFinite(Number(h.weightPct)) ? h.weightPct : 0);
    if (w.lte(0)) continue;
    const key = normalizeSecurityKey(h.isin, h.securityName);
    mapA.set(key, (mapA.get(key) ?? new FinDecimal(0)).plus(w));
  }

  const mapB = new Map<string, InstanceType<typeof FinDecimal>>();
  for (const h of schemeB.holdings) {
    const w = new FinDecimal(Number.isFinite(Number(h.weightPct)) ? h.weightPct : 0);
    if (w.lte(0)) continue;
    const key = normalizeSecurityKey(h.isin, h.securityName);
    mapB.set(key, (mapB.get(key) ?? new FinDecimal(0)).plus(w));
  }

  let overlap = new FinDecimal(0);
  let sharedSecuritiesCount = 0;
  for (const [key, wA] of mapA.entries()) {
    const wB = mapB.get(key);
    if (wB && wB.gt(0)) {
      overlap = overlap.plus(FinDecimal.min(wA, wB));
      sharedSecuritiesCount += 1;
    }
  }

  const overlapPct = overlap.toDecimalPlaces(2).toNumber();
  const amcKeyA = normalizeAmcKey(schemeA.amc);
  const amcKeyB = normalizeAmcKey(schemeB.amc);
  const isSameAmc = amcKeyA !== 'UNKNOWN' && amcKeyA === amcKeyB;

  let status: SameAmcOverlapStatus = 'CROSS_AMC';
  let warningMessage: string | null = null;

  if (isSameAmc) {
    if (overlapPct > SAME_AMC_OVERLAP_CAP_PCT) {
      status = 'BREACH_50_CAP';
      warningMessage = `Same-AMC overlap (${overlapPct.toFixed(2)}%) exceeds SEBI 2026's 50% overlap guardrail across ${schemeA.amc} schemes.`;
    } else if (overlapPct >= 42) {
      status = 'WATCH_NEAR_CAP';
      warningMessage = `Same-AMC overlap (${overlapPct.toFixed(2)}%) is approaching SEBI 2026's 50% overlap ceiling.`;
    } else {
      status = 'WITHIN_LIMIT';
    }
  }

  return {
    schemeACode: schemeA.schemeCode,
    schemeAName: schemeA.schemeName,
    schemeBCode: schemeB.schemeCode,
    schemeBName: schemeB.schemeName,
    amcA: schemeA.amc,
    amcB: schemeB.amc,
    isSameAmc,
    overlapPct,
    sharedSecuritiesCount,
    thresholdPct: SAME_AMC_OVERLAP_CAP_PCT,
    status,
    warningMessage,
  };
}

export function classifyLiquidityStress(
  record: SchemeLiquidityStressRecord
): LiquidityStressAssessment {
  const d25Normal = new FinDecimal(record.daysToLiquidate25PctNormal).toDecimalPlaces(2);
  const d50Normal = new FinDecimal(record.daysToLiquidate50PctNormal).toDecimalPlaces(2);
  const d25Stressed = new FinDecimal(record.daysToLiquidate25PctStressed).toDecimalPlaces(2);
  const d50Stressed = new FinDecimal(record.daysToLiquidate50PctStressed).toDecimalPlaces(2);
  const impactBps = new FinDecimal(record.top20ImpactCostBps).toDecimalPlaces(1);
  const top10Pct = new FinDecimal(record.top10InvestorSharePct).toDecimalPlaces(2);

  const stressMultiplier50Pct = d50Normal.gt(0)
    ? d50Stressed.div(d50Normal).toDecimalPlaces(2).toNumber()
    : 1;

  let tier: LiquidityTier = 'Moderate Liquidity';
  if (d50Stressed.lte(5) && impactBps.lte(35)) {
    tier = 'High Liquidity';
  } else if (d50Stressed.gt(20) || impactBps.gt(80)) {
    tier = 'Elevated Illiquidity';
  }

  let peSpreadPct: number | null = null;
  if (
    record.portfolioPe !== null &&
    record.benchmarkPe !== null &&
    Number.isFinite(record.portfolioPe) &&
    Number.isFinite(record.benchmarkPe) &&
    record.benchmarkPe > 0
  ) {
    peSpreadPct = new FinDecimal(record.portfolioPe)
      .minus(record.benchmarkPe)
      .div(record.benchmarkPe)
      .times(100)
      .toDecimalPlaces(2)
      .toNumber();
  }

  const investorConcentrationElevated = top10Pct.gt(25);
  const informationalSummary =
    tier === 'High Liquidity'
      ? `50% portfolio liquidation estimated at ${d50Stressed.toFixed(1)} days under stressed volumes with ${impactBps.toFixed(1)} bps top-20 impact cost.`
      : tier === 'Moderate Liquidity'
        ? `50% portfolio liquidation requires ${d50Stressed.toFixed(1)} days under stressed market volumes (normal: ${d50Normal.toFixed(1)} days).`
        : `Elevated liquidation horizon: ${d50Stressed.toFixed(1)} days required to liquidate 50% under stressed conditions (${impactBps.toFixed(1)} bps impact cost).`;

  return {
    tier,
    daysToLiquidate25PctNormal: d25Normal.toNumber(),
    daysToLiquidate50PctNormal: d50Normal.toNumber(),
    daysToLiquidate25PctStressed: d25Stressed.toNumber(),
    daysToLiquidate50PctStressed: d50Stressed.toNumber(),
    stressMultiplier50Pct,
    top20ImpactCostBps: impactBps.toNumber(),
    top10InvestorSharePct: top10Pct.toNumber(),
    investorConcentrationElevated,
    portfolioPe: record.portfolioPe,
    benchmarkPe: record.benchmarkPe,
    peSpreadPct,
    disclosureMonth: record.disclosureMonth,
    informationalSummary,
    regulatoryCitation: SEBI_STRESS_TEST_CIRCULAR_REF,
  };
}
