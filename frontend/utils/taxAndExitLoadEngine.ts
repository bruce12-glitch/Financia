import Decimal from 'decimal.js';
import {
  calendarDaysBetween,
  type FifoLot,
  type PortfolioAssetClass,
  type SchemeHoldingSummary,
} from './portfolioLedgerEngine.ts';

const FinDecimal = Decimal.clone({
  precision: 28,
  rounding: Decimal.ROUND_HALF_EVEN,
});

export type TaxLotClassification = 'LTCG' | 'STCG' | 'SLAB_TAXED';

export interface LotTaxAndExitLoadDetail {
  lotId: string;
  buyDate: string;
  holdingDays: number;
  unitsRemaining: number;
  buyNav: number;
  latestNav: number;
  unrealizedGainInr: number;
  exitLoadFree: boolean;
  exitLoadUnlockDate: string;
  daysUntilExitLoadFree: number;
  taxClassification: TaxLotClassification;
  taxRuleNote: string;
}

export interface SchemeTaxAndExitLoadSummary {
  schemeCode: string;
  assetClass: PortfolioAssetClass;
  exitLoadDaysThreshold: number;
  ltcgDaysThreshold: number | null;
  totalUnitsHeld: number;
  exitLoadFreeUnits: number;
  exitLoadLockedUnits: number;
  exitLoadFreePct: number;
  nextExitLoadUnlockDate: string | null;
  ltcgEligibleUnits: number;
  stcgUnits: number;
  slabTaxedUnits: number;
  ltcgUnrealizedGainInr: number;
  stcgUnrealizedGainInr: number;
  slabTaxedUnrealizedGainInr: number;
  lots: LotTaxAndExitLoadDetail[];
}

export interface PortfolioTaxAndExitLoadSummary {
  asOfDate: string;
  byScheme: Record<string, SchemeTaxAndExitLoadSummary>;
  totals: {
    exitLoadFreeValueInr: number;
    exitLoadLockedValueInr: number;
    exitLoadFreePctOfPortfolio: number;
    ltcgEligibleValueInr: number;
    stcgValueInr: number;
    slabTaxedValueInr: number;
    ltcgUnrealizedGainInr: number;
    stcgUnrealizedGainInr: number;
  };
  disclaimer: string;
}

export interface TaxAndExitLoadConfig {
  /** Per-scheme exit-load window overrides in calendar days (default: 365; Debt/ETF can be 0) */
  exitLoadDaysByScheme?: Record<string, number>;
  /** Default exit-load holding window in days when not overridden */
  defaultExitLoadDays?: number;
  /** Holding days threshold for Gold / International / Hybrid FoF LTCG (default: 730) */
  nonEquityLtcgDays?: number;
}

export const TAX_AND_EXIT_LOAD_DISCLAIMER =
  'Informational lot tracking only — verify exact tax liability and AMC exit-load schedules with your CAS statement or chartered accountant.';

function addUtcCalendarDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function getLtcgThresholdForAssetClass(
  assetClass: PortfolioAssetClass,
  nonEquityLtcgDays: number,
  buyDate?: string
): { thresholdDays: number | null; note: string } {
  if (assetClass === 'Equity') {
    return {
      thresholdDays: 365,
      note: 'Indian Equity MF/ETF: > 365 days qualifies for LTCG',
    };
  }
  if (assetClass === 'Debt') {
    if (buyDate && buyDate < '2023-04-01') {
      return {
        thresholdDays: nonEquityLtcgDays,
        note: `Grandfathered Debt MF (pre-Apr 2023): > ${nonEquityLtcgDays} days qualifies for LTCG`,
      };
    }
    return {
      thresholdDays: null,
      note: 'Specified Debt MF (post-Apr 2023): gains taxed at applicable income slab rate',
    };
  }
  return {
    thresholdDays: nonEquityLtcgDays,
    note: `${assetClass} / FoF: > ${nonEquityLtcgDays} days qualifies for LTCG`,
  };
}

/**
 * Evaluates Exit-Load Free vs Locked units and LTCG/STCG/Slab-Taxed classification
 * for every open FIFO lot in a single scheme as of `asOfDate`.
 */
export function evaluateSchemeTaxAndExitLoad(
  holding: Pick<SchemeHoldingSummary, 'schemeCode' | 'assetClass' | 'latestNav' | 'openLots'>,
  asOfDate: string,
  config: TaxAndExitLoadConfig = {}
): SchemeTaxAndExitLoadSummary {
  const defaultExitDays =
    typeof config.defaultExitLoadDays === 'number' && config.defaultExitLoadDays >= 0
      ? Math.floor(config.defaultExitLoadDays)
      : 365;
  const schemeOverride = config.exitLoadDaysByScheme?.[holding.schemeCode.toUpperCase()];
  const exitLoadDaysThreshold =
    typeof schemeOverride === 'number' && schemeOverride >= 0
      ? Math.floor(schemeOverride)
      : defaultExitDays;
  const nonEquityLtcgDays =
    typeof config.nonEquityLtcgDays === 'number' && config.nonEquityLtcgDays > 0
      ? Math.floor(config.nonEquityLtcgDays)
      : 730;

  const { thresholdDays: ltcgDaysThreshold, note: baseTaxNote } = getLtcgThresholdForAssetClass(
    holding.assetClass,
    nonEquityLtcgDays
  );

  let totalUnitsDec = new FinDecimal(0);
  let freeUnitsDec = new FinDecimal(0);
  let lockedUnitsDec = new FinDecimal(0);
  let ltcgUnitsDec = new FinDecimal(0);
  let stcgUnitsDec = new FinDecimal(0);
  let slabUnitsDec = new FinDecimal(0);
  let ltcgGainDec = new FinDecimal(0);
  let stcgGainDec = new FinDecimal(0);
  let slabGainDec = new FinDecimal(0);

  let nextUnlockDate: string | null = null;
  const latestNavDec = new FinDecimal(holding.latestNav);

  const lotDetails: LotTaxAndExitLoadDetail[] = holding.openLots.map((lot: FifoLot) => {
    const holdingDays = Math.max(0, calendarDaysBetween(lot.date, asOfDate));
    const unitsDec = new FinDecimal(lot.unitsRemaining).toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN);
    const buyNavDec = new FinDecimal(lot.nav);
    const unrealizedGainDec = latestNavDec
      .minus(buyNavDec)
      .times(unitsDec)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);

    const exitLoadFree = exitLoadDaysThreshold === 0 || holdingDays >= exitLoadDaysThreshold;
    const unlockDate = addUtcCalendarDays(lot.date, exitLoadDaysThreshold);
    const daysUntilFree = exitLoadFree ? 0 : Math.max(0, exitLoadDaysThreshold - holdingDays);

    totalUnitsDec = totalUnitsDec.plus(unitsDec);
    if (exitLoadFree) {
      freeUnitsDec = freeUnitsDec.plus(unitsDec);
    } else {
      lockedUnitsDec = lockedUnitsDec.plus(unitsDec);
      if (nextUnlockDate === null || unlockDate < nextUnlockDate) {
        nextUnlockDate = unlockDate;
      }
    }

    const { thresholdDays: lotThresholdDays, note: lotTaxNote } = getLtcgThresholdForAssetClass(
      holding.assetClass,
      nonEquityLtcgDays,
      lot.date
    );

    let taxClassification: TaxLotClassification;
    if (lotThresholdDays === null) {
      taxClassification = 'SLAB_TAXED';
      slabUnitsDec = slabUnitsDec.plus(unitsDec);
      slabGainDec = slabGainDec.plus(unrealizedGainDec);
    } else if (holdingDays > lotThresholdDays) {
      taxClassification = 'LTCG';
      ltcgUnitsDec = ltcgUnitsDec.plus(unitsDec);
      ltcgGainDec = ltcgGainDec.plus(unrealizedGainDec);
    } else {
      taxClassification = 'STCG';
      stcgUnitsDec = stcgUnitsDec.plus(unitsDec);
      stcgGainDec = stcgGainDec.plus(unrealizedGainDec);
    }

    return {
      lotId: lot.lotId,
      buyDate: lot.date,
      holdingDays,
      unitsRemaining: unitsDec.toNumber(),
      buyNav: lot.nav,
      latestNav: holding.latestNav,
      unrealizedGainInr: unrealizedGainDec.toNumber(),
      exitLoadFree,
      exitLoadUnlockDate: unlockDate,
      daysUntilExitLoadFree: daysUntilFree,
      taxClassification,
      taxRuleNote: lotTaxNote,
    };
  });

  const exitLoadFreePct = totalUnitsDec.gt(0)
    ? freeUnitsDec.div(totalUnitsDec).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber()
    : 0;

  return {
    schemeCode: holding.schemeCode,
    assetClass: holding.assetClass,
    exitLoadDaysThreshold,
    ltcgDaysThreshold,
    totalUnitsHeld: totalUnitsDec.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toNumber(),
    exitLoadFreeUnits: freeUnitsDec.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toNumber(),
    exitLoadLockedUnits: lockedUnitsDec.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toNumber(),
    exitLoadFreePct,
    nextExitLoadUnlockDate: nextUnlockDate,
    ltcgEligibleUnits: ltcgUnitsDec.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toNumber(),
    stcgUnits: stcgUnitsDec.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toNumber(),
    slabTaxedUnits: slabUnitsDec.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toNumber(),
    ltcgUnrealizedGainInr: ltcgGainDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
    stcgUnrealizedGainInr: stcgGainDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
    slabTaxedUnrealizedGainInr: slabGainDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
    lots: lotDetails,
  };
}

/**
 * Computes portfolio-wide Exit-Load & Capital Gains holding-period summary.
 */
export function evaluatePortfolioTaxAndExitLoad(
  holdings: SchemeHoldingSummary[],
  asOfDate: string,
  config: TaxAndExitLoadConfig = {}
): PortfolioTaxAndExitLoadSummary {
  const byScheme: Record<string, SchemeTaxAndExitLoadSummary> = {};
  let freeValDec = new FinDecimal(0);
  let lockedValDec = new FinDecimal(0);
  let ltcgValDec = new FinDecimal(0);
  let stcgValDec = new FinDecimal(0);
  let slabValDec = new FinDecimal(0);
  let ltcgGainDec = new FinDecimal(0);
  let stcgGainDec = new FinDecimal(0);

  for (const h of holdings) {
    const schemeSummary = evaluateSchemeTaxAndExitLoad(h, asOfDate, config);
    byScheme[h.schemeCode] = schemeSummary;

    const navDec = new FinDecimal(h.latestNav);
    freeValDec = freeValDec.plus(new FinDecimal(schemeSummary.exitLoadFreeUnits).times(navDec));
    lockedValDec = lockedValDec.plus(new FinDecimal(schemeSummary.exitLoadLockedUnits).times(navDec));
    ltcgValDec = ltcgValDec.plus(new FinDecimal(schemeSummary.ltcgEligibleUnits).times(navDec));
    stcgValDec = stcgValDec.plus(new FinDecimal(schemeSummary.stcgUnits).times(navDec));
    slabValDec = slabValDec.plus(new FinDecimal(schemeSummary.slabTaxedUnits).times(navDec));
    ltcgGainDec = ltcgGainDec.plus(new FinDecimal(schemeSummary.ltcgUnrealizedGainInr));
    stcgGainDec = stcgGainDec.plus(new FinDecimal(schemeSummary.stcgUnrealizedGainInr));
  }

  const totalValDec = freeValDec.plus(lockedValDec);
  const exitLoadFreePctOfPortfolio = totalValDec.gt(0)
    ? freeValDec.div(totalValDec).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber()
    : 0;

  return {
    asOfDate,
    byScheme,
    totals: {
      exitLoadFreeValueInr: freeValDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
      exitLoadLockedValueInr: lockedValDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
      exitLoadFreePctOfPortfolio,
      ltcgEligibleValueInr: ltcgValDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
      stcgValueInr: stcgValDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
      slabTaxedValueInr: slabValDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
      ltcgUnrealizedGainInr: ltcgGainDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
      stcgUnrealizedGainInr: stcgGainDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
    },
    disclaimer: TAX_AND_EXIT_LOAD_DISCLAIMER,
  };
}
