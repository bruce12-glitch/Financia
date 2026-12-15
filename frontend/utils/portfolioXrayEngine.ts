import Decimal from 'decimal.js';
import {
  evaluateSameAmcOverlap,
  normalizeAmcKey,
  normalizeSecurityKey,
  type SameAmcOverlapEvaluation,
} from './sebiTaxonomyEngine.ts';

const FinDecimal = Decimal.clone({
  precision: 28,
  rounding: Decimal.ROUND_HALF_EVEN,
});

export type AssetSplitBucket =
  | 'Large Cap'
  | 'Mid Cap'
  | 'Small Cap'
  | 'Debt'
  | 'Gold / Commodities'
  | 'REITs / InvITs'
  | 'Cash & Equivalents'
  | 'Other / Undisclosed';

export interface PortfolioXrayHoldingInput {
  isin?: string | null;
  securityName: string;
  sector?: string | null;
  assetClass?: string | null;
  marketCapTier?: string | null;
  weightPct: number | string;
}

export interface PortfolioXraySchemeInput {
  schemeCode: string;
  schemeName: string;
  amc: string;
  category: string;
  marketValueInr: number | string;
  expenseRatioPct: number | string;
  monthEnd?: string | null;
  holdings: PortfolioXrayHoldingInput[];
}

export interface PortfolioXrayInput {
  schemes: PortfolioXraySchemeInput[];
  passiveBenchmarkTerPct?: number | string;
  assumedAnnualReturnPct?: number | string;
}

export interface XrayHoldingContributor {
  schemeCode: string;
  schemeName: string;
  weightInSchemePct: number;
  effectiveWeightPct: number;
  effectiveValueInr: number;
}

export interface XrayLookThroughHolding {
  key: string;
  isin: string | null;
  securityName: string;
  normalizedSector: string;
  assetBucket: AssetSplitBucket;
  effectiveWeightPct: number;
  effectiveValueInr: number;
  contributingSchemesCount: number;
  contributors: XrayHoldingContributor[];
}

export interface XraySlice {
  label: string;
  weightPct: number;
  valueInr: number;
}

export interface XrayAmcConcentration {
  amc: string;
  amcKey: string;
  weightPct: number;
  valueInr: number;
  schemesCount: number;
  exceeds35Pct: boolean;
}

export interface XraySchemeSummary {
  schemeCode: string;
  schemeName: string;
  amc: string;
  category: string;
  marketValueInr: number;
  portfolioWeightPct: number;
  expenseRatioPct: number;
  disclosedWeightPct: number;
  undisclosedWeightPct: number;
  monthEnd: string | null;
}

export interface PortfolioXrayResult {
  totalValueInr: number;
  schemeCount: number;
  disclosureCoveragePct: number;
  undisclosedPortfolioPct: number;
  oldestDataAsOf: string | null;
  schemes: XraySchemeSummary[];
  topHoldings: XrayLookThroughHolding[];
  totalUniqueSecurities: number;
  overlappingSecuritiesCount: number;
  assetSplit: XraySlice[];
  sectorBreakdown: XraySlice[];
  amcConcentration: XrayAmcConcentration[];
  amcConcentrationAlertCount: number;
  sameAmcOverlapWarnings: SameAmcOverlapEvaluation[];
  lookThroughHhi: number;
  effectiveHoldingsCount: number;
  weightedTerPct: number;
  passiveBenchmarkTerPct: number;
  projected1YFeeDragInr: number;
  projected10YFeeDragInr: number;
}

const SECTOR_NORMALIZATION_RULES: ReadonlyArray<{ normalized: string; regex: RegExp }> = [
  { normalized: 'Information Technology', regex: /\b(it|software|information\s*tech|tech|digital|saas|internet|it\s*services)\b/i },
  { normalized: 'Financial Services', regex: /\b(bank|banks|banking|financial|financials|bfsi|nbfc|insurance|capital\s*markets|broking|fintech|housing\s*finance)\b/i },
  { normalized: 'Healthcare', regex: /\b(pharma|pharmaceutical|healthcare|health\s*care|hospital|diagnostics|biotech|medical)\b/i },
  { normalized: 'Automobile & Auto Components', regex: /\b(auto|automobile|automobiles|automotive|ancillaries|ev|tyre|two\s*wheeler)\b/i },
  { normalized: 'Energy & Utilities', regex: /\b(energy|oil|gas|petroleum|power|utilities|renewable|coal|refining|fuels)\b/i },
  { normalized: 'Fast Moving Consumer Goods', regex: /\b(fmcg|consumer\s*staples|fast\s*moving|foods|beverages|personal\s*care|tobacco)\b/i },
  { normalized: 'Consumer Discretionary', regex: /\b(consumer\s*discretionary|retail|consumer\s*durables|apparel|media|entertainment|hotels|hospitality|leisure|qsr)\b/i },
  { normalized: 'Industrials & Capital Goods', regex: /\b(industrial|industrials|capital\s*goods|infrastructure|construction|engineering|defence|defense|logistics|transport|aerospace|electrical)\b/i },
  { normalized: 'Materials & Chemicals', regex: /\b(materials|metals|mining|steel|aluminium|chemicals|specialty\s*chemicals|cement|fertilizers|agrochem)\b/i },
  { normalized: 'Telecommunication', regex: /\b(telecom|telecommunication|communication\s*services|wireless)\b/i },
  { normalized: 'Real Estate', regex: /\b(real\s*estate|realty|reit|reits|invit|invits)\b/i },
  { normalized: 'Fixed Income & Sovereign', regex: /\b(sovereign|g-sec|gsec|treasury|t-bill|sdl|corporate\s*bond|debt|fixed\s*income|ncd|debenture|commercial\s*paper|cd)\b/i },
  { normalized: 'Commodities & Bullion', regex: /\b(gold|silver|bullion|commodity|commodities)\b/i },
  { normalized: 'Cash & Equivalents', regex: /\b(cash|treps|tri-party|reverse\s*repo|net\s*current\s*assets|money\s*market|call\s*money|cblo)\b/i },
];

export function normalizeSectorName(rawSector: string | null | undefined, assetBucket?: AssetSplitBucket): string {
  const trimmed = (rawSector ?? '').trim();
  if (trimmed) {
    for (const rule of SECTOR_NORMALIZATION_RULES) {
      if (rule.regex.test(trimmed)) {
        return rule.normalized;
      }
    }
    return trimmed;
  }
  if (assetBucket === 'Debt') return 'Fixed Income & Sovereign';
  if (assetBucket === 'Gold / Commodities') return 'Commodities & Bullion';
  if (assetBucket === 'Cash & Equivalents') return 'Cash & Equivalents';
  if (assetBucket === 'REITs / InvITs') return 'Real Estate';
  return 'Other / Undisclosed';
}

export function classifyAssetBucket(
  holding: PortfolioXrayHoldingInput,
  schemeCategory: string
): AssetSplitBucket {
  const combined = `${holding.assetClass ?? ''} ${holding.marketCapTier ?? ''} ${holding.sector ?? ''} ${holding.securityName}`.toLowerCase();

  if (/\b(treps|reverse\s*repo|cash|net\s*current\s*assets|cblo|money\s*market|t-bill|treasury\s*bill)\b/i.test(combined)) {
    return 'Cash & Equivalents';
  }
  if (/\b(reit|reits|invit|invits|embassy\s*office|mindspace|brookfield\s*india|powergrid\s*invit|indigrid)\b/i.test(combined)) {
    return 'REITs / InvITs';
  }
  if (/\b(gold|silver|bullion|commodity|commodities|sgb|sovereign\s*gold)\b/i.test(combined)) {
    return 'Gold / Commodities';
  }
  if (/\b(sovereign|g-sec|gsec|sdl|bond|debenture|ncd|fixed\s*income|debt|commercial\s*paper|certificate\s*of\s*deposit|goi\s*20)\b/i.test(combined)) {
    return 'Debt';
  }
  if (/small\s*cap/i.test(combined)) return 'Small Cap';
  if (/mid\s*cap/i.test(combined)) return 'Mid Cap';
  if (/large\s*cap/i.test(combined)) return 'Large Cap';

  const catLower = (schemeCategory || '').toLowerCase();
  if (/\b(gold|silver|bullion|commodity|commodities)\b/i.test(catLower)) return 'Gold / Commodities';
  if (/\b(debt|bond|gilt|liquid|overnight|duration|corporate|banking\s*&?\s*psu)\b/i.test(catLower)) return 'Debt';
  if (/small\s*cap/i.test(catLower)) return 'Small Cap';
  if (/mid\s*cap/i.test(catLower)) return 'Mid Cap';
  if (/large\s*cap|nifty\s*50|sensex|bluechip|elss|flexi|multi|focused|value|contra|index|equity|hybrid|thematic|sectoral/i.test(catLower)) {
    return 'Large Cap';
  }
  return 'Other / Undisclosed';
}

function toSafeDecimal(value: number | string | null | undefined, fallback = 0): InstanceType<typeof FinDecimal> {
  if (value === null || value === undefined) return new FinDecimal(fallback);
  const str = String(value).trim();
  if (!str) return new FinDecimal(fallback);
  try {
    const d = new FinDecimal(str);
    return d.isFinite() ? d : new FinDecimal(fallback);
  } catch {
    return new FinDecimal(fallback);
  }
}

export function computePortfolioXray(input: PortfolioXrayInput): PortfolioXrayResult {
  const passiveBenchmarkTer = FinDecimal.max(
    new FinDecimal(0),
    toSafeDecimal(input.passiveBenchmarkTerPct, 0.15)
  );
  const assumedAnnualReturn = FinDecimal.max(
    new FinDecimal(0),
    toSafeDecimal(input.assumedAnnualReturnPct, 11.0)
  );

  const validSchemes = (input.schemes || []).filter((s) => toSafeDecimal(s.marketValueInr, 0).gt(0));

  if (validSchemes.length === 0) {
    return {
      totalValueInr: 0,
      schemeCount: 0,
      disclosureCoveragePct: 0,
      undisclosedPortfolioPct: 0,
      oldestDataAsOf: null,
      schemes: [],
      topHoldings: [],
      totalUniqueSecurities: 0,
      overlappingSecuritiesCount: 0,
      assetSplit: [],
      sectorBreakdown: [],
      amcConcentration: [],
      amcConcentrationAlertCount: 0,
      sameAmcOverlapWarnings: [],
      lookThroughHhi: 0,
      effectiveHoldingsCount: 0,
      weightedTerPct: 0,
      passiveBenchmarkTerPct: passiveBenchmarkTer.toDecimalPlaces(2).toNumber(),
      projected1YFeeDragInr: 0,
      projected10YFeeDragInr: 0,
    };
  }

  let totalValue = new FinDecimal(0);
  for (const s of validSchemes) {
    totalValue = totalValue.plus(toSafeDecimal(s.marketValueInr, 0));
  }

  const holdingAccumulator = new Map<
    string,
    {
      key: string;
      isin: string | null;
      securityName: string;
      normalizedSector: string;
      assetBucket: AssetSplitBucket;
      effectiveWeightPct: InstanceType<typeof FinDecimal>;
      effectiveValueInr: InstanceType<typeof FinDecimal>;
      contributors: Map<
        string,
        {
          schemeCode: string;
          schemeName: string;
          weightInSchemePct: InstanceType<typeof FinDecimal>;
          effectiveWeightPct: InstanceType<typeof FinDecimal>;
          effectiveValueInr: InstanceType<typeof FinDecimal>;
        }
      >;
    }
  >();

  const assetBucketTotals = new Map<AssetSplitBucket, InstanceType<typeof FinDecimal>>();
  const sectorTotals = new Map<string, InstanceType<typeof FinDecimal>>();
  const amcTotals = new Map<
    string,
    { amc: string; valueInr: InstanceType<typeof FinDecimal>; schemesCount: number }
  >();

  let weightedTer = new FinDecimal(0);
  let disclosureCoveragePct = new FinDecimal(0);
  let undisclosedPortfolioPct = new FinDecimal(0);
  let oldestDataAsOf: string | null = null;

  const schemeSummaries: XraySchemeSummary[] = [];

  for (const scheme of validSchemes) {
    const schemeValue = toSafeDecimal(scheme.marketValueInr, 0);
    const schemeWeightFrac = schemeValue.div(totalValue);
    const schemeWeightPct = schemeWeightFrac.times(100);
    const schemeTer = FinDecimal.max(new FinDecimal(0), toSafeDecimal(scheme.expenseRatioPct, 0));
    weightedTer = weightedTer.plus(schemeWeightFrac.times(schemeTer));

    const monthEndClean = (scheme.monthEnd ?? '').trim() || null;
    if (monthEndClean && (!oldestDataAsOf || monthEndClean < oldestDataAsOf)) {
      oldestDataAsOf = monthEndClean;
    }

    // Track AMC concentration
    const amcKey = normalizeAmcKey(scheme.amc);
    const existingAmc = amcTotals.get(amcKey);
    if (existingAmc) {
      existingAmc.valueInr = existingAmc.valueInr.plus(schemeValue);
      existingAmc.schemesCount += 1;
    } else {
      amcTotals.set(amcKey, {
        amc: scheme.amc || 'Unknown AMC',
        valueInr: schemeValue,
        schemesCount: 1,
      });
    }

    // Aggregate holdings strictly WITHOUT rescaling partial disclosures to 100%
    let rawDisclosedSumPct = new FinDecimal(0);
    for (const h of scheme.holdings || []) {
      const wInScheme = toSafeDecimal(h.weightPct, 0);
      if (wInScheme.lte(0)) continue;
      rawDisclosedSumPct = rawDisclosedSumPct.plus(wInScheme);

      const effWeightPct = schemeWeightFrac.times(wInScheme);
      const effValueInr = totalValue.times(effWeightPct).div(100);
      const key = normalizeSecurityKey(h.isin, h.securityName);
      const cleanedIsin =
        h.isin && h.isin.trim().length >= 8 ? h.isin.trim().toUpperCase() : null;
      const assetBucket = classifyAssetBucket(h, scheme.category);
      const normalizedSector = normalizeSectorName(h.sector, assetBucket);

      assetBucketTotals.set(
        assetBucket,
        (assetBucketTotals.get(assetBucket) ?? new FinDecimal(0)).plus(effWeightPct)
      );
      sectorTotals.set(
        normalizedSector,
        (sectorTotals.get(normalizedSector) ?? new FinDecimal(0)).plus(effWeightPct)
      );

      const existing = holdingAccumulator.get(key);
      if (existing) {
        existing.effectiveWeightPct = existing.effectiveWeightPct.plus(effWeightPct);
        existing.effectiveValueInr = existing.effectiveValueInr.plus(effValueInr);
        if (!existing.isin && cleanedIsin) {
          existing.isin = cleanedIsin;
        }
        const existingContrib = existing.contributors.get(scheme.schemeCode);
        if (existingContrib) {
          existingContrib.weightInSchemePct = existingContrib.weightInSchemePct.plus(wInScheme);
          existingContrib.effectiveWeightPct = existingContrib.effectiveWeightPct.plus(effWeightPct);
          existingContrib.effectiveValueInr = existingContrib.effectiveValueInr.plus(effValueInr);
        } else {
          existing.contributors.set(scheme.schemeCode, {
            schemeCode: scheme.schemeCode,
            schemeName: scheme.schemeName,
            weightInSchemePct: wInScheme,
            effectiveWeightPct: effWeightPct,
            effectiveValueInr: effValueInr,
          });
        }
      } else {
        const contributors = new Map<
          string,
          {
            schemeCode: string;
            schemeName: string;
            weightInSchemePct: InstanceType<typeof FinDecimal>;
            effectiveWeightPct: InstanceType<typeof FinDecimal>;
            effectiveValueInr: InstanceType<typeof FinDecimal>;
          }
        >();
        contributors.set(scheme.schemeCode, {
          schemeCode: scheme.schemeCode,
          schemeName: scheme.schemeName,
          weightInSchemePct: wInScheme,
          effectiveWeightPct: effWeightPct,
          effectiveValueInr: effValueInr,
        });
        holdingAccumulator.set(key, {
          key,
          isin: cleanedIsin,
          securityName: h.securityName.trim(),
          normalizedSector,
          assetBucket,
          effectiveWeightPct: effWeightPct,
          effectiveValueInr: effValueInr,
          contributors,
        });
      }
    }

    const cappedDisclosed = FinDecimal.min(new FinDecimal(100), rawDisclosedSumPct);
    const undisclosedInScheme = FinDecimal.max(
      new FinDecimal(0),
      new FinDecimal(100).minus(rawDisclosedSumPct)
    );

    disclosureCoveragePct = disclosureCoveragePct.plus(schemeWeightFrac.times(cappedDisclosed));
    const effUndisclosedPct = schemeWeightFrac.times(undisclosedInScheme);
    undisclosedPortfolioPct = undisclosedPortfolioPct.plus(effUndisclosedPct);

    if (effUndisclosedPct.gt(0)) {
      assetBucketTotals.set(
        'Other / Undisclosed',
        (assetBucketTotals.get('Other / Undisclosed') ?? new FinDecimal(0)).plus(effUndisclosedPct)
      );
      sectorTotals.set(
        'Other / Undisclosed',
        (sectorTotals.get('Other / Undisclosed') ?? new FinDecimal(0)).plus(effUndisclosedPct)
      );
    }

    schemeSummaries.push({
      schemeCode: scheme.schemeCode,
      schemeName: scheme.schemeName,
      amc: scheme.amc,
      category: scheme.category,
      marketValueInr: schemeValue.toDecimalPlaces(2).toNumber(),
      portfolioWeightPct: schemeWeightPct.toDecimalPlaces(2).toNumber(),
      expenseRatioPct: schemeTer.toDecimalPlaces(2).toNumber(),
      disclosedWeightPct: rawDisclosedSumPct.toDecimalPlaces(2).toNumber(),
      undisclosedWeightPct: undisclosedInScheme.toDecimalPlaces(2).toNumber(),
      monthEnd: monthEndClean,
    });
  }

  // Build look-through holdings list & HHI
  let hhi = new FinDecimal(0);
  let overlappingSecuritiesCount = 0;

  const allHoldings: XrayLookThroughHolding[] = Array.from(holdingAccumulator.values())
    .map((entry) => {
      hhi = hhi.plus(entry.effectiveWeightPct.pow(2));
      const contribList = Array.from(entry.contributors.values())
        .sort((a, b) => b.effectiveWeightPct.comparedTo(a.effectiveWeightPct))
        .map((c) => ({
          schemeCode: c.schemeCode,
          schemeName: c.schemeName,
          weightInSchemePct: c.weightInSchemePct.toDecimalPlaces(2).toNumber(),
          effectiveWeightPct: c.effectiveWeightPct.toDecimalPlaces(4).toNumber(),
          effectiveValueInr: c.effectiveValueInr.toDecimalPlaces(2).toNumber(),
        }));
      if (contribList.length >= 2) {
        overlappingSecuritiesCount += 1;
      }
      return {
        key: entry.key,
        isin: entry.isin,
        securityName: entry.securityName,
        normalizedSector: entry.normalizedSector,
        assetBucket: entry.assetBucket,
        effectiveWeightPct: entry.effectiveWeightPct.toDecimalPlaces(4).toNumber(),
        effectiveValueInr: entry.effectiveValueInr.toDecimalPlaces(2).toNumber(),
        contributingSchemesCount: contribList.length,
        contributors: contribList,
      };
    })
    .sort((a, b) => b.effectiveWeightPct - a.effectiveWeightPct);

  const effectiveHoldingsCount = hhi.gt(0)
    ? new FinDecimal(10000).div(hhi).toDecimalPlaces(1).toNumber()
    : 0;

  const assetSplit: XraySlice[] = Array.from(assetBucketTotals.entries())
    .filter(([, w]) => w.gt(0))
    .sort((a, b) => b[1].comparedTo(a[1]))
    .map(([label, w]) => ({
      label,
      weightPct: w.toDecimalPlaces(2).toNumber(),
      valueInr: totalValue.times(w).div(100).toDecimalPlaces(2).toNumber(),
    }));

  const sectorBreakdown: XraySlice[] = Array.from(sectorTotals.entries())
    .filter(([, w]) => w.gt(0))
    .sort((a, b) => b[1].comparedTo(a[1]))
    .map(([label, w]) => ({
      label,
      weightPct: w.toDecimalPlaces(2).toNumber(),
      valueInr: totalValue.times(w).div(100).toDecimalPlaces(2).toNumber(),
    }));

  const amcConcentration: XrayAmcConcentration[] = Array.from(amcTotals.entries())
    .map(([amcKey, info]) => {
      const weightPct = info.valueInr.div(totalValue).times(100);
      return {
        amc: info.amc,
        amcKey,
        weightPct: weightPct.toDecimalPlaces(2).toNumber(),
        valueInr: info.valueInr.toDecimalPlaces(2).toNumber(),
        schemesCount: info.schemesCount,
        exceeds35Pct: weightPct.gt(35),
      };
    })
    .sort((a, b) => b.weightPct - a.weightPct);

  // Pairwise same-AMC overlap warnings (SEBI 2026 50% cap)
  const sameAmcOverlapWarnings: SameAmcOverlapEvaluation[] = [];
  for (let i = 0; i < validSchemes.length; i += 1) {
    for (let j = i + 1; j < validSchemes.length; j += 1) {
      const evalRes = evaluateSameAmcOverlap(validSchemes[i], validSchemes[j]);
      if (evalRes.isSameAmc && (evalRes.status === 'BREACH_50_CAP' || evalRes.status === 'WATCH_NEAR_CAP')) {
        sameAmcOverlapWarnings.push(evalRes);
      }
    }
  }
  sameAmcOverlapWarnings.sort((a, b) => b.overlapPct - a.overlapPct);

  // Fee Drag vs Low-Cost Passive Benchmark
  const excessTerPct = FinDecimal.max(new FinDecimal(0), weightedTer.minus(passiveBenchmarkTer));
  const projected1YFeeDragInr = totalValue.times(excessTerPct).div(100).toDecimalPlaces(2).toNumber();

  const passiveNetRate = FinDecimal.max(
    new FinDecimal(-0.99),
    assumedAnnualReturn.minus(passiveBenchmarkTer).div(100)
  );
  const activeNetRate = FinDecimal.max(
    new FinDecimal(-0.99),
    assumedAnnualReturn.minus(weightedTer).div(100)
  );
  const passive10Y = totalValue.times(new FinDecimal(1).plus(passiveNetRate).pow(10));
  const active10Y = totalValue.times(new FinDecimal(1).plus(activeNetRate).pow(10));
  const projected10YFeeDragInr = FinDecimal.max(new FinDecimal(0), passive10Y.minus(active10Y))
    .toDecimalPlaces(2)
    .toNumber();

  return {
    totalValueInr: totalValue.toDecimalPlaces(2).toNumber(),
    schemeCount: validSchemes.length,
    disclosureCoveragePct: disclosureCoveragePct.toDecimalPlaces(2).toNumber(),
    undisclosedPortfolioPct: undisclosedPortfolioPct.toDecimalPlaces(2).toNumber(),
    oldestDataAsOf,
    schemes: schemeSummaries.sort((a, b) => b.marketValueInr - a.marketValueInr),
    topHoldings: allHoldings.slice(0, 25),
    totalUniqueSecurities: allHoldings.length,
    overlappingSecuritiesCount,
    assetSplit,
    sectorBreakdown,
    amcConcentration,
    amcConcentrationAlertCount: amcConcentration.filter((a) => a.exceeds35Pct).length,
    sameAmcOverlapWarnings,
    lookThroughHhi: hhi.toDecimalPlaces(2).toNumber(),
    effectiveHoldingsCount,
    weightedTerPct: weightedTer.toDecimalPlaces(2).toNumber(),
    passiveBenchmarkTerPct: passiveBenchmarkTer.toDecimalPlaces(2).toNumber(),
    projected1YFeeDragInr,
    projected10YFeeDragInr,
  };
}
