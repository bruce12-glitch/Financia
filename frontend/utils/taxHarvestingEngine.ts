import Decimal from 'decimal.js';
import type { PortfolioAssetClass, SchemeHoldingSummary } from './portfolioLedgerEngine.ts';
import type { PortfolioTaxAndExitLoadSummary } from './taxAndExitLoadEngine.ts';

const FinDecimal = Decimal.clone({
  precision: 28,
  rounding: Decimal.ROUND_HALF_EVEN,
});

/** Union Budget 2024+ Indian Equity LTCG annual tax-free exemption (Sec 112A) */
export const INDIA_EQUITY_LTCG_EXEMPTION_INR = 125_000;
/** Union Budget 2024+ Indian Equity LTCG tax rate above ₹1.25L */
export const INDIA_EQUITY_LTCG_TAX_RATE_PCT = 12.5;
/** Union Budget 2024+ Indian Equity STCG tax rate (Sec 111A) */
export const INDIA_EQUITY_STCG_TAX_RATE_PCT = 20.0;

/** Conservative institutional commission drag estimates (Regular vs Direct TER delta, % p.a.) */
const DEFAULT_EQUITY_REGULAR_DRAG_PCT = 0.85;
const DEFAULT_NON_EQUITY_REGULAR_DRAG_PCT = 0.45;
const COMPOUNDING_HORIZON_YEARS = 5;
const ASSUMED_GROSS_CAGR_EQUITY_PCT = 12.0;
const ASSUMED_GROSS_CAGR_NON_EQUITY_PCT = 7.5;

export interface TaxHarvestRecommendation {
  schemeCode: string;
  schemeName: string;
  assetClass: PortfolioAssetClass;
  lotId: string;
  buyDate: string;
  holdingDays: number;
  unitsToRedeem: number;
  totalLotUnits: number;
  isPartialLotSplit: boolean;
  buyNav: number;
  latestNav: number;
  redemptionValueInr: number;
  harvestableGainInr: number;
  estimatedTaxSavedInr: number;
  actionType: 'LTCG_TAX_FREE_HARVEST' | 'TAX_LOSS_HARVEST';
}

export interface RegularPlanSwitchAlert {
  schemeCode: string;
  schemeName: string;
  assetClass: PortfolioAssetClass;
  currentValueInr: number;
  exitLoadFreeValueInr: number;
  exitLoadLockedValueInr: number;
  estimatedTerDeltaPct: number;
  estimatedAnnualDragInr: number;
  estimatedFiveYearDragInr: number;
  readyToSwitchNow: boolean;
}

export interface TaxHarvestingAndSwitchReport {
  asOfDate: string;
  annualLtcgExemptionLimitInr: number;
  realizedLtcgAlreadyUsedInr: number;
  remainingExemptionHeadroomInr: number;
  totalEquityLtcgUnrealizedGainInr: number;
  harvestableTaxFreeGainInr: number;
  harvestableTaxFreeRedemptionValueInr: number;
  estimatedLtcgTaxSavedInr: number;
  exemptionUtilizationPct: number;
  taxFreeHarvestCandidates: TaxHarvestRecommendation[];
  lossHarvestCandidates: TaxHarvestRecommendation[];
  totalHarvestableLossInr: number;
  regularPlanAlerts: RegularPlanSwitchAlert[];
  totalRegularPlanValueInr: number;
  totalAnnualCommissionDragInr: number;
  totalFiveYearCommissionDragInr: number;
  disclaimer: string;
}

export interface TaxHarvestingOptions {
  /** Realized Equity LTCG already booked in the current FY (default: 0) */
  realizedLtcgUsedInr?: number;
  /** Optional explicit TER delta overrides (% p.a.) by schemeCode */
  regularTerDeltaByScheme?: Record<string, number>;
}

export const TAX_HARVESTING_DISCLAIMER =
  'Estimates follow Indian Sec 112A (₹1.25L annual Equity LTCG exemption, 12.5% above threshold) and Sec 111A (20% STCG). Verify STT, surcharge, cess, and AMC exit-load windows with your CA before executing switches.';

/**
 * Identifies Regular-plan Indian mutual fund schemes reliably from scheme names.
 * Direct plans, ETFs, and index symbols without explicit "Regular" designation return false.
 */
export function isRegularPlanScheme(schemeName: string): boolean {
  const normalized = String(schemeName || '').trim();
  if (!normalized) return false;
  if (/\bdirect\b/i.test(normalized)) return false;
  return /\bregular\b/i.test(normalized);
}

/**
 * Computes deterministic 5-year compounded wealth drag caused by Regular-plan commission TER
 * using Decimal.js with Banker's Rounding (ROUND_HALF_EVEN).
 */
function computeCompoundedCommissionDrag(
  principalDec: Decimal,
  grossCagrPct: number,
  terDeltaPct: number,
  years: number
): Decimal {
  if (principalDec.lte(0) || terDeltaPct <= 0 || years <= 0) {
    return new FinDecimal(0);
  }
  const directRate = new FinDecimal(1).plus(new FinDecimal(grossCagrPct).div(100));
  const regularRate = new FinDecimal(1).plus(new FinDecimal(grossCagrPct - terDeltaPct).div(100));
  const directTerminal = principalDec.times(directRate.pow(years));
  const regularTerminal = principalDec.times(regularRate.pow(years));
  return Decimal.max(new FinDecimal(0), directTerminal.minus(regularTerminal)).toDecimalPlaces(
    2,
    Decimal.ROUND_HALF_EVEN
  );
}

/**
 * Evaluates Indian ₹1.25L Equity LTCG Tax-Gain Harvesting, Tax-Loss Harvesting, and
 * Regular-to-Direct Switch Commission Drag using arbitrary-precision Decimal.js arithmetic.
 */
export function evaluateTaxHarvestingAndSwitchPlan(
  holdings: SchemeHoldingSummary[],
  taxSummary: PortfolioTaxAndExitLoadSummary,
  options: TaxHarvestingOptions = {}
): TaxHarvestingAndSwitchReport {
  const limitDec = new FinDecimal(INDIA_EQUITY_LTCG_EXEMPTION_INR);
  const usedRaw =
    typeof options.realizedLtcgUsedInr === 'number' &&
    Number.isFinite(options.realizedLtcgUsedInr) &&
    options.realizedLtcgUsedInr > 0
      ? options.realizedLtcgUsedInr
      : 0;
  const usedDec = new FinDecimal(usedRaw).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
  let remainingHeadroomDec = Decimal.max(new FinDecimal(0), limitDec.minus(usedDec));
  const initialHeadroomDec = remainingHeadroomDec;

  const taxRateLtcgDec = new FinDecimal(INDIA_EQUITY_LTCG_TAX_RATE_PCT).div(100);
  const taxRateStcgDec = new FinDecimal(INDIA_EQUITY_STCG_TAX_RATE_PCT).div(100);

  let totalEquityLtcgGainDec = new FinDecimal(0);
  let harvestableTaxFreeGainDec = new FinDecimal(0);
  let harvestableTaxFreeValueDec = new FinDecimal(0);
  let totalHarvestableLossDec = new FinDecimal(0);

  const taxFreeHarvestCandidates: TaxHarvestRecommendation[] = [];
  const lossHarvestCandidates: TaxHarvestRecommendation[] = [];
  const regularPlanAlerts: RegularPlanSwitchAlert[] = [];

  // Sort holdings deterministically by schemeCode so lot allocation is 100% reproducible
  const sortedHoldings = [...holdings].sort((a, b) => a.schemeCode.localeCompare(b.schemeCode));

  for (const holding of sortedHoldings) {
    const schemeTax = taxSummary.byScheme[holding.schemeCode];
    if (!schemeTax) continue;

    // Track total unrealized Equity LTCG gain across all open lots (exit-load-free or locked)
    if (holding.assetClass === 'Equity') {
      for (const lot of schemeTax.lots) {
        if (lot.taxClassification === 'LTCG' && lot.unrealizedGainInr > 0) {
          totalEquityLtcgGainDec = totalEquityLtcgGainDec.plus(new FinDecimal(lot.unrealizedGainInr));
        }
      }
    }

    // Evaluate each exit-load-free open lot in FIFO chronological order
    const fifoLots = [...schemeTax.lots].sort((a, b) => a.buyDate.localeCompare(b.buyDate));
    for (const lot of fifoLots) {
      if (!lot.exitLoadFree) continue;
      const unitsDec = new FinDecimal(lot.unitsRemaining);
      if (unitsDec.lte(0)) continue;

      const buyNavDec = new FinDecimal(lot.buyNav);
      const latestNavDec = new FinDecimal(lot.latestNav);
      const gainPerUnitDec = latestNavDec.minus(buyNavDec);
      const lotGainDec = new FinDecimal(lot.unrealizedGainInr);

      // 1. Indian Equity LTCG Tax-Gain Harvesting within remaining ₹1.25L tax-free headroom
      if (
        holding.assetClass === 'Equity' &&
        lot.taxClassification === 'LTCG' &&
        gainPerUnitDec.gt(0) &&
        lotGainDec.gt(0) &&
        remainingHeadroomDec.gt(0)
      ) {
        let unitsToRedeemDec = unitsDec;
        let isPartialLotSplit = false;
        let harvestedGainDec = lotGainDec;

        if (lotGainDec.gt(remainingHeadroomDec)) {
          // Pro-rata exact unit split capped strictly at remaining ₹1.25L headroom (floor at 4dp so we never breach cap)
          const rawUnits = remainingHeadroomDec.div(gainPerUnitDec);
          unitsToRedeemDec = Decimal.min(
            unitsDec,
            rawUnits.toDecimalPlaces(4, Decimal.ROUND_DOWN)
          );
          if (unitsToRedeemDec.lte(0)) continue;
          isPartialLotSplit = unitsToRedeemDec.lt(unitsDec);
          harvestedGainDec = gainPerUnitDec
            .times(unitsToRedeemDec)
            .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
        }

        const redemptionValDec = latestNavDec
          .times(unitsToRedeemDec)
          .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
        const taxSavedDec = harvestedGainDec
          .times(taxRateLtcgDec)
          .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);

        remainingHeadroomDec = Decimal.max(
          new FinDecimal(0),
          remainingHeadroomDec.minus(harvestedGainDec)
        );
        harvestableTaxFreeGainDec = harvestableTaxFreeGainDec.plus(harvestedGainDec);
        harvestableTaxFreeValueDec = harvestableTaxFreeValueDec.plus(redemptionValDec);

        taxFreeHarvestCandidates.push({
          schemeCode: holding.schemeCode,
          schemeName: holding.schemeName,
          assetClass: holding.assetClass,
          lotId: lot.lotId,
          buyDate: lot.buyDate,
          holdingDays: lot.holdingDays,
          unitsToRedeem: unitsToRedeemDec.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toNumber(),
          totalLotUnits: unitsDec.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toNumber(),
          isPartialLotSplit,
          buyNav: buyNavDec.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toNumber(),
          latestNav: latestNavDec.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toNumber(),
          redemptionValueInr: redemptionValDec.toNumber(),
          harvestableGainInr: harvestedGainDec.toNumber(),
          estimatedTaxSavedInr: taxSavedDec.toNumber(),
          actionType: 'LTCG_TAX_FREE_HARVEST',
        });
      }

      // 2. Tax-Loss Harvesting candidate (exit-load-free underwater lot)
      if (lotGainDec.lt(0)) {
        const absLossDec = lotGainDec.abs();
        const redemptionValDec = latestNavDec
          .times(unitsDec)
          .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
        const offsetRateDec =
          lot.taxClassification === 'SLAB_TAXED' ||
          (lot.taxClassification === 'STCG' && holding.assetClass !== 'Equity')
            ? new FinDecimal('0.30')
            : lot.taxClassification === 'STCG'
              ? taxRateStcgDec
              : taxRateLtcgDec;
        const estimatedOffsetSavedDec = absLossDec
          .times(offsetRateDec)
          .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);

        totalHarvestableLossDec = totalHarvestableLossDec.plus(absLossDec);

        lossHarvestCandidates.push({
          schemeCode: holding.schemeCode,
          schemeName: holding.schemeName,
          assetClass: holding.assetClass,
          lotId: lot.lotId,
          buyDate: lot.buyDate,
          holdingDays: lot.holdingDays,
          unitsToRedeem: unitsDec.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toNumber(),
          totalLotUnits: unitsDec.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toNumber(),
          isPartialLotSplit: false,
          buyNav: buyNavDec.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toNumber(),
          latestNav: latestNavDec.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toNumber(),
          redemptionValueInr: redemptionValDec.toNumber(),
          harvestableGainInr: lotGainDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
          estimatedTaxSavedInr: estimatedOffsetSavedDec.toNumber(),
          actionType: 'TAX_LOSS_HARVEST',
        });
      }
    }

    // 3. Regular-to-Direct Plan Commission Drag Detection
    if (isRegularPlanScheme(holding.schemeName) && holding.currentValueInr > 0) {
      const overrideDelta = options.regularTerDeltaByScheme?.[holding.schemeCode.toUpperCase()];
      const terDeltaPct =
        typeof overrideDelta === 'number' && Number.isFinite(overrideDelta) && overrideDelta > 0
          ? overrideDelta
          : holding.assetClass === 'Equity'
            ? DEFAULT_EQUITY_REGULAR_DRAG_PCT
            : DEFAULT_NON_EQUITY_REGULAR_DRAG_PCT;

      const currentValDec = new FinDecimal(holding.currentValueInr);
      const latestNavDec = new FinDecimal(holding.latestNav);
      const freeValDec = new FinDecimal(schemeTax.exitLoadFreeUnits)
        .times(latestNavDec)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
      const lockedValDec = new FinDecimal(schemeTax.exitLoadLockedUnits)
        .times(latestNavDec)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);

      const annualDragDec = currentValDec
        .times(new FinDecimal(terDeltaPct).div(100))
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);

      const grossCagr =
        holding.assetClass === 'Equity'
          ? ASSUMED_GROSS_CAGR_EQUITY_PCT
          : ASSUMED_GROSS_CAGR_NON_EQUITY_PCT;
      const fiveYearDragDec = computeCompoundedCommissionDrag(
        currentValDec,
        grossCagr,
        terDeltaPct,
        COMPOUNDING_HORIZON_YEARS
      );

      regularPlanAlerts.push({
        schemeCode: holding.schemeCode,
        schemeName: holding.schemeName,
        assetClass: holding.assetClass,
        currentValueInr: currentValDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
        exitLoadFreeValueInr: freeValDec.toNumber(),
        exitLoadLockedValueInr: lockedValDec.toNumber(),
        estimatedTerDeltaPct: new FinDecimal(terDeltaPct)
          .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
          .toNumber(),
        estimatedAnnualDragInr: annualDragDec.toNumber(),
        estimatedFiveYearDragInr: fiveYearDragDec.toNumber(),
        readyToSwitchNow: freeValDec.gt(0),
      });
    }
  }

  const estimatedLtcgTaxSavedDec = harvestableTaxFreeGainDec
    .times(taxRateLtcgDec)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);

  const effectiveUsedAndHarvestedDec = usedDec.plus(harvestableTaxFreeGainDec);
  const exemptionUtilizationPct = limitDec.gt(0)
    ? Decimal.min(
        new FinDecimal(100),
        effectiveUsedAndHarvestedDec.div(limitDec).times(100)
      )
        .toDecimalPlaces(1, Decimal.ROUND_HALF_EVEN)
        .toNumber()
    : 0;

  const totalRegularPlanValueDec = regularPlanAlerts.reduce(
    (acc, a) => acc.plus(new FinDecimal(a.currentValueInr)),
    new FinDecimal(0)
  );
  const totalAnnualDragDec = regularPlanAlerts.reduce(
    (acc, a) => acc.plus(new FinDecimal(a.estimatedAnnualDragInr)),
    new FinDecimal(0)
  );
  const totalFiveYearDragDec = regularPlanAlerts.reduce(
    (acc, a) => acc.plus(new FinDecimal(a.estimatedFiveYearDragInr)),
    new FinDecimal(0)
  );

  return {
    asOfDate: taxSummary.asOfDate,
    annualLtcgExemptionLimitInr: INDIA_EQUITY_LTCG_EXEMPTION_INR,
    realizedLtcgAlreadyUsedInr: usedDec.toNumber(),
    remainingExemptionHeadroomInr: initialHeadroomDec
      .minus(harvestableTaxFreeGainDec)
      .clamp(0, INDIA_EQUITY_LTCG_EXEMPTION_INR)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      .toNumber(),
    totalEquityLtcgUnrealizedGainInr: totalEquityLtcgGainDec
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      .toNumber(),
    harvestableTaxFreeGainInr: harvestableTaxFreeGainDec
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      .toNumber(),
    harvestableTaxFreeRedemptionValueInr: harvestableTaxFreeValueDec
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      .toNumber(),
    estimatedLtcgTaxSavedInr: estimatedLtcgTaxSavedDec.toNumber(),
    exemptionUtilizationPct,
    taxFreeHarvestCandidates,
    lossHarvestCandidates,
    totalHarvestableLossInr: totalHarvestableLossDec
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      .toNumber(),
    regularPlanAlerts,
    totalRegularPlanValueInr: totalRegularPlanValueDec
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      .toNumber(),
    totalAnnualCommissionDragInr: totalAnnualDragDec
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      .toNumber(),
    totalFiveYearCommissionDragInr: totalFiveYearDragDec
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      .toNumber(),
    disclaimer: TAX_HARVESTING_DISCLAIMER,
  };
}

/**
 * Neutralizes spreadsheet formula injection (OWASP CSV injection defense) before quoting CSV cells.
 */
function safeCsvCell(value: string | number | boolean): string {
  const raw = String(value ?? '');
  const singleLine = raw.replace(/\r?\n/g, ' ');
  const isFormula =
    /^[=+\-@\t\r]/.test(singleLine) || /^[=+\-@]/.test(singleLine.trimStart());
  const neutralized = isFormula ? `'${singleLine}` : singleLine;
  if (/[",]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

/**
 * Exports a CA-ready Indian Schedule CG & Tax-Harvesting Action Plan CSV with formula neutralization.
 */
export function buildScheduleCgHarvestCsv(report: TaxHarvestingAndSwitchReport): string {
  const header = [
    'as_of_date',
    'action_type',
    'scheme_code',
    'scheme_name',
    'asset_class',
    'lot_id',
    'buy_date',
    'holding_days',
    'units_to_redeem',
    'partial_lot_split',
    'buy_nav_inr',
    'latest_nav_inr',
    'redemption_value_inr',
    'gain_or_loss_inr',
    'estimated_tax_benefit_inr',
  ].join(',');

  const allCandidates = [
    ...report.taxFreeHarvestCandidates,
    ...report.lossHarvestCandidates,
  ];

  const rows = allCandidates.map((item) =>
    [
      safeCsvCell(report.asOfDate),
      safeCsvCell(item.actionType),
      safeCsvCell(item.schemeCode),
      safeCsvCell(item.schemeName),
      safeCsvCell(item.assetClass),
      safeCsvCell(item.lotId),
      safeCsvCell(item.buyDate),
      safeCsvCell(item.holdingDays),
      safeCsvCell(item.unitsToRedeem.toFixed(4)),
      safeCsvCell(item.isPartialLotSplit ? 'YES' : 'NO'),
      safeCsvCell(item.buyNav.toFixed(4)),
      safeCsvCell(item.latestNav.toFixed(4)),
      safeCsvCell(item.redemptionValueInr.toFixed(2)),
      safeCsvCell(item.harvestableGainInr.toFixed(2)),
      safeCsvCell(item.estimatedTaxSavedInr.toFixed(2)),
    ].join(',')
  );

  return [header, ...rows].join('\n');
}
