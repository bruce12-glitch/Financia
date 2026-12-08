import Decimal from 'decimal.js';

// Configure institutional Banker's Rounding (Round Half to Even)
const FinDecimal = Decimal.clone({
  precision: 28,
  rounding: Decimal.ROUND_HALF_EVEN,
});

export type PortfolioAssetClass = 'Equity' | 'Debt' | 'Gold' | 'Hybrid' | 'Commodity' | 'International';
export type PortfolioTxType = 'sip' | 'lump_sum' | 'redemption';

export interface PortfolioTransaction {
  id: string;
  schemeCode: string;
  schemeName: string;
  assetClass: PortfolioAssetClass;
  type: PortfolioTxType;
  /** ISO YYYY-MM-DD */
  date: string;
  /** Indian MF unit precision: 4 decimal places */
  units: number;
  /** NAV / Execution price per unit (4 decimal places) */
  nav: number;
  /** INR cashflow magnitude (2 decimal places, strictly positive) */
  amountInr: number;
  notes?: string;
  createdAt?: string;
}

export interface PortfolioTransactionInput {
  schemeCode: unknown;
  schemeName?: unknown;
  assetClass?: unknown;
  type: unknown;
  date: unknown;
  units?: unknown;
  nav: unknown;
  amountInr?: unknown;
  notes?: unknown;
}

export interface ValidatedTransactionResult {
  valid: boolean;
  error?: string;
  sanitized?: Omit<PortfolioTransaction, 'id' | 'createdAt'>;
}

export interface FifoLot {
  lotId: string;
  txId: string;
  schemeCode: string;
  schemeName: string;
  assetClass: PortfolioAssetClass;
  txType: 'sip' | 'lump_sum';
  date: string;
  unitsOriginal: number;
  unitsRemaining: number;
  nav: number;
  amountInr: number;
  costBasisRemainingInr: number;
}

export interface RealizedDisposalRecord {
  redemptionTxId: string;
  lotId: string;
  schemeCode: string;
  buyDate: string;
  sellDate: string;
  holdingDays: number;
  unitsSold: number;
  buyNav: number;
  sellNav: number;
  costBasisInr: number;
  proceedsInr: number;
  realizedPnlInr: number;
}

export interface SchemeHoldingSummary {
  schemeCode: string;
  schemeName: string;
  assetClass: PortfolioAssetClass;
  unitsHeld: number;
  weightedAvgCostNav: number;
  latestNav: number;
  investedCostBasisInr: number;
  currentValueInr: number;
  unrealizedPnlInr: number;
  unrealizedPnlPct: number;
  realizedPnlInr: number;
  openLots: FifoLot[];
  realizedDisposals: RealizedDisposalRecord[];
  transactions: PortfolioTransaction[];
}

export interface PortfolioLedgerEvaluation {
  valid: boolean;
  error?: string;
  holdings: SchemeHoldingSummary[];
  closedSchemes: SchemeHoldingSummary[];
  allDisposals: RealizedDisposalRecord[];
  totals: {
    totalInvestedInr: number;
    totalCurrentValueInr: number;
    totalUnrealizedPnlInr: number;
    totalUnrealizedPnlPct: number;
    totalRealizedPnlInr: number;
    activeSchemeCount: number;
    transactionCount: number;
  };
  assetAllocationInr: Record<PortfolioAssetClass, number>;
  assetAllocationPct: Record<PortfolioAssetClass, number>;
}

export interface CsvParseRowError {
  rowNumber: number;
  error: string;
  rawLine: string;
}

export interface PortfolioCsvParseResult {
  validRows: Array<Omit<PortfolioTransaction, 'id' | 'createdAt'>>;
  errors: CsvParseRowError[];
  totalDataRows: number;
}

export const PORTFOLIO_LEDGER_LIMITS = Object.freeze({
  MAX_TRANSACTIONS_PER_USER: 2000,
  MAX_IMPORT_BATCH_ROWS: 500,
  MAX_SCHEME_CODE_LEN: 32,
  MAX_SCHEME_NAME_LEN: 120,
  MAX_NOTES_LEN: 200,
  MIN_YEAR: 1990,
  MAX_UNITS: 100_000_000,
  MAX_NAV: 10_000_000,
  MAX_AMOUNT_INR: 10_000_000_000,
});

const ALLOWED_ASSET_CLASSES: ReadonlySet<PortfolioAssetClass> = new Set([
  'Equity',
  'Debt',
  'Gold',
  'Hybrid',
  'Commodity',
  'International',
]);

const ALLOWED_TX_TYPES: ReadonlySet<PortfolioTxType> = new Set(['sip', 'lump_sum', 'redemption']);

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SCHEME_CODE_RE = /^[A-Z0-9._-]{1,32}$/;

/**
 * Strips leading spreadsheet formula characters (=, +, -, @, tab, CR) from text metadata
 * to prevent formula-injection payloads in CSV imports/exports.
 */
export function sanitizeLedgerText(raw: string, maxLen: number): string {
  let cleaned = String(raw ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .trim();
  while (cleaned.length > 0 && /^[=+\-@]/.test(cleaned)) {
    cleaned = cleaned.slice(1).trim();
  }
  return cleaned.slice(0, maxLen);
}

export function isValidIsoDate(dateStr: string): boolean {
  if (!ISO_DATE_RE.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  if (y < PORTFOLIO_LEDGER_LIMITS.MIN_YEAR || y > 2100) return false;
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function calendarDaysBetween(startIso: string, endIso: string): number {
  const [y1, m1, d1] = startIso.split('-').map(Number);
  const [y2, m2, d2] = endIso.split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.floor((t2 - t1) / 86_400_000);
}

export function normalizeAssetClass(raw: unknown): PortfolioAssetClass {
  const str = String(raw ?? '').trim().toLowerCase();
  if (!str) return 'Equity';
  if (str.includes('gold') || str.includes('bullion') || str.includes('silver')) return 'Gold';
  if (str.includes('commod')) return 'Commodity';
  if (str.includes('debt') || str.includes('gilt') || str.includes('bond') || str.includes('liquid')) return 'Debt';
  if (str.includes('hybrid') || str.includes('balanced') || str.includes('sif')) return 'Hybrid';
  if (str.includes('intl') || str.includes('international') || str.includes('global') || str.includes('us')) {
    return 'International';
  }
  const exact = Array.from(ALLOWED_ASSET_CLASSES).find((c) => c.toLowerCase() === str);
  return exact ?? 'Equity';
}

export function normalizeTxType(raw: unknown): PortfolioTxType | null {
  const str = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (str === 'sip' || str === 'systematic') return 'sip';
  if (str === 'lump_sum' || str === 'lumpsum' || str === 'buy' || str === 'purchase') return 'lump_sum';
  if (str === 'redemption' || str === 'redeem' || str === 'sell' || str === 'switch_out') return 'redemption';
  return ALLOWED_TX_TYPES.has(str as PortfolioTxType) ? (str as PortfolioTxType) : null;
}

function parseStrictPositiveDecimal(raw: unknown): Decimal | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'boolean' || typeof raw === 'object') return null;
  const str = String(raw).trim().replace(/,/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(str)) return null;
  try {
    const dec = new FinDecimal(str);
    if (!dec.isFinite() || dec.lte(0)) return null;
    return dec;
  } catch {
    return null;
  }
}

/**
 * Shared client & server validator for single portfolio ledger transactions.
 * Enforces exact Decimal.js ROUND_HALF_EVEN precision (4 dp for units/NAV, 2 dp for INR).
 * Supports supplying (units + nav), (amountInr + nav), or all three (checked for consistency).
 */
export function validatePortfolioTransactionInput(
  input: PortfolioTransactionInput
): ValidatedTransactionResult {
  const rawCode = String(input.schemeCode ?? '').trim().toUpperCase();
  if (!rawCode || !SCHEME_CODE_RE.test(rawCode)) {
    return {
      valid: false,
      error: 'Scheme code must be 1–32 alphanumeric characters (A-Z, 0-9, ., _, -).',
    };
  }

  const txType = normalizeTxType(input.type);
  if (!txType) {
    return {
      valid: false,
      error: 'Transaction type must be sip, lump_sum, or redemption.',
    };
  }

  const rawDate = String(input.date ?? '').trim();
  if (!isValidIsoDate(rawDate)) {
    return { valid: false, error: 'Date must be a valid calendar date in YYYY-MM-DD format.' };
  }

  const navDec = parseStrictPositiveDecimal(input.nav);
  if (!navDec || navDec.gt(PORTFOLIO_LEDGER_LIMITS.MAX_NAV)) {
    return { valid: false, error: 'NAV must be a positive number within valid bounds.' };
  }
  const navRounded = navDec.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN);

  const unitsProvided = parseStrictPositiveDecimal(input.units);
  const amountProvided = parseStrictPositiveDecimal(input.amountInr);

  if (!unitsProvided && !amountProvided) {
    return { valid: false, error: 'Provide either positive units or positive amountInr.' };
  }

  let unitsRounded: Decimal;
  let amountRounded: Decimal;

  if (unitsProvided && amountProvided) {
    unitsRounded = unitsProvided.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN);
    amountRounded = amountProvided.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
    const impliedAmount = unitsRounded.times(navRounded).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
    const diff = impliedAmount.minus(amountRounded).abs();
    // Allow up to ₹2 or 1% tolerance for AMC stamp-duty / rounding variance
    const tolerance = Decimal.max(new FinDecimal(2), amountRounded.times('0.01'));
    if (diff.gt(tolerance)) {
      return {
        valid: false,
        error: `Amount (₹${amountRounded.toFixed(2)}) diverges from units × NAV (₹${impliedAmount.toFixed(2)}).`,
      };
    }
  } else if (unitsProvided) {
    unitsRounded = unitsProvided.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN);
    amountRounded = unitsRounded.times(navRounded).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
  } else {
    amountRounded = amountProvided!.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
    unitsRounded = amountRounded.div(navRounded).toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN);
  }

  if (unitsRounded.lte(0) || unitsRounded.gt(PORTFOLIO_LEDGER_LIMITS.MAX_UNITS)) {
    return { valid: false, error: 'Units must be strictly positive and within valid bounds.' };
  }
  if (amountRounded.lte(0) || amountRounded.gt(PORTFOLIO_LEDGER_LIMITS.MAX_AMOUNT_INR)) {
    return { valid: false, error: 'Amount (INR) must be strictly positive and within valid bounds.' };
  }

  const rawName =
    typeof input.schemeName === 'string' && input.schemeName.trim().length > 0
      ? sanitizeLedgerText(input.schemeName, PORTFOLIO_LEDGER_LIMITS.MAX_SCHEME_NAME_LEN)
      : rawCode;

  const notes =
    typeof input.notes === 'string' && input.notes.trim().length > 0
      ? sanitizeLedgerText(input.notes, PORTFOLIO_LEDGER_LIMITS.MAX_NOTES_LEN)
      : undefined;

  return {
    valid: true,
    sanitized: {
      schemeCode: rawCode,
      schemeName: rawName || rawCode,
      assetClass: normalizeAssetClass(input.assetClass),
      type: txType,
      date: rawDate,
      units: unitsRounded.toNumber(),
      nav: navRounded.toNumber(),
      amountInr: amountRounded.toNumber(),
      ...(notes ? { notes } : {}),
    },
  };
}

/**
 * Deterministic transaction sort order: ascending by date; on same date,
 * purchases (lump_sum / sip) are processed before redemptions so intraday
 * purchase + redemption behaves deterministically, then tie-broken by id.
 */
export function sortTransactionsChronologically(
  transactions: PortfolioTransaction[]
): PortfolioTransaction[] {
  const typeOrder: Record<PortfolioTxType, number> = {
    lump_sum: 0,
    sip: 1,
    redemption: 2,
  };
  return [...transactions].sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (typeOrder[a.type] !== typeOrder[b.type]) return typeOrder[a.type] - typeOrder[b.type];
    return a.id.localeCompare(b.id);
  });
}

/**
 * Deterministic deduplication fingerprint for CSV / batch imports.
 */
export function buildTransactionFingerprint(
  tx: Pick<PortfolioTransaction, 'schemeCode' | 'type' | 'date' | 'units' | 'nav' | 'amountInr'>
): string {
  const unitsKey = new FinDecimal(tx.units).toFixed(4);
  const navKey = new FinDecimal(tx.nav).toFixed(4);
  const amtKey = new FinDecimal(tx.amountInr).toFixed(2);
  return `${tx.schemeCode.trim().toUpperCase()}|${tx.type}|${tx.date}|${unitsKey}|${navKey}|${amtKey}`;
}

/**
 * Mandatory Indian FIFO Lot Accounting Engine.
 * - Every purchase (sip / lump_sum) creates an immutable lot.
 * - Every redemption consumes oldest open lots first using Decimal.js (ROUND_HALF_EVEN).
 * - Rejects over-redemptions cleanly (cannot redeem more units than held as of tx.date).
 */
export function evaluatePortfolioLedger(
  transactions: PortfolioTransaction[],
  latestNavByScheme: Record<string, number> = {}
): PortfolioLedgerEvaluation {
  const emptyAlloc: Record<PortfolioAssetClass, number> = {
    Equity: 0,
    Debt: 0,
    Gold: 0,
    Hybrid: 0,
    Commodity: 0,
    International: 0,
  };

  const sorted = sortTransactionsChronologically(transactions);
  const txByScheme = new Map<string, PortfolioTransaction[]>();
  for (const tx of sorted) {
    const code = tx.schemeCode.trim().toUpperCase();
    const list = txByScheme.get(code) ?? [];
    list.push(tx);
    txByScheme.set(code, list);
  }

  const holdings: SchemeHoldingSummary[] = [];
  const closedSchemes: SchemeHoldingSummary[] = [];
  const allDisposals: RealizedDisposalRecord[] = [];

  let totalInvestedDec = new FinDecimal(0);
  let totalCurrentValDec = new FinDecimal(0);
  let totalRealizedDec = new FinDecimal(0);

  const allocInrDec: Record<PortfolioAssetClass, Decimal> = {
    Equity: new FinDecimal(0),
    Debt: new FinDecimal(0),
    Gold: new FinDecimal(0),
    Hybrid: new FinDecimal(0),
    Commodity: new FinDecimal(0),
    International: new FinDecimal(0),
  };

  for (const [schemeCode, schemeTxs] of txByScheme.entries()) {
    interface MutableLot {
      lotId: string;
      txId: string;
      schemeCode: string;
      schemeName: string;
      assetClass: PortfolioAssetClass;
      txType: 'sip' | 'lump_sum';
      date: string;
      unitsOriginal: Decimal;
      unitsRemaining: Decimal;
      nav: Decimal;
      amountInr: Decimal;
      costBasisRemainingDec: Decimal;
    }

    const lots: MutableLot[] = [];
    const disposals: RealizedDisposalRecord[] = [];
    let schemeRealizedDec = new FinDecimal(0);
    let lotSeq = 1;
    let latestTxNav = new FinDecimal(0);
    let schemeName = schemeCode;
    let assetClass: PortfolioAssetClass = 'Equity';

    for (const tx of schemeTxs) {
      schemeName = tx.schemeName || schemeName;
      if (tx.assetClass) assetClass = tx.assetClass;
      const txUnits = new FinDecimal(tx.units).toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN);
      const txNav = new FinDecimal(tx.nav).toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN);
      const txAmount = new FinDecimal(tx.amountInr).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
      latestTxNav = txNav;

      if (tx.type === 'sip' || tx.type === 'lump_sum') {
        lots.push({
          lotId: `${schemeCode}_LOT_${String(lotSeq++).padStart(3, '0')}`,
          txId: tx.id,
          schemeCode,
          schemeName,
          assetClass: tx.assetClass || assetClass,
          txType: tx.type,
          date: tx.date,
          unitsOriginal: txUnits,
          unitsRemaining: txUnits,
          nav: txNav,
          amountInr: txAmount,
          costBasisRemainingDec: txAmount,
        });
      } else {
        // Redemption: verify total held units as of tx.date >= txUnits
        const heldNow = lots.reduce((acc, l) => acc.plus(l.unitsRemaining), new FinDecimal(0));
        // Allow tiny 0.0001 rounding tolerance only when redeeming entire position
        const epsilon = new FinDecimal('0.0001');
        if (txUnits.gt(heldNow.plus(epsilon))) {
          return {
            valid: false,
            error: `Over-redemption rejected for ${schemeCode} on ${tx.date}: attempted to redeem ${txUnits.toFixed(4)} units with only ${heldNow.toFixed(4)} units held.`,
            holdings: [],
            closedSchemes: [],
            allDisposals: [],
            totals: {
              totalInvestedInr: 0,
              totalCurrentValueInr: 0,
              totalUnrealizedPnlInr: 0,
              totalUnrealizedPnlPct: 0,
              totalRealizedPnlInr: 0,
              activeSchemeCount: 0,
              transactionCount: sorted.length,
            },
            assetAllocationInr: { ...emptyAlloc },
            assetAllocationPct: { ...emptyAlloc },
          };
        }

        const totalUnitsToRedeem = Decimal.min(txUnits, heldNow);
        let remainingToRedeem = totalUnitsToRedeem;
        let remainingProceeds =
          txUnits.gt(0) && totalUnitsToRedeem.lt(txUnits)
            ? txAmount.times(totalUnitsToRedeem).div(txUnits).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
            : txAmount;

        for (const lot of lots) {
          if (remainingToRedeem.lte(0)) break;
          if (lot.unitsRemaining.lte(0)) continue;

          const lotUnitsBefore = lot.unitsRemaining;
          const consumed = Decimal.min(lotUnitsBefore, remainingToRedeem).toDecimalPlaces(
            4,
            Decimal.ROUND_HALF_EVEN
          );
          const isFullLotExhausted = consumed.eq(lotUnitsBefore);
          const isFinalSlice = consumed.eq(remainingToRedeem);

          const costBasis = isFullLotExhausted
            ? lot.costBasisRemainingDec
            : lot.costBasisRemainingDec
                .times(consumed)
                .div(lotUnitsBefore)
                .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
          lot.costBasisRemainingDec = Decimal.max(
            new FinDecimal(0),
            lot.costBasisRemainingDec.minus(costBasis)
          ).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);

          lot.unitsRemaining = lotUnitsBefore
            .minus(consumed)
            .toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN);
          remainingToRedeem = remainingToRedeem
            .minus(consumed)
            .toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN);

          const proceeds = isFinalSlice
            ? remainingProceeds
            : totalUnitsToRedeem.gt(0)
              ? txAmount.times(consumed).div(totalUnitsToRedeem).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
              : consumed.times(txNav).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
          remainingProceeds = Decimal.max(
            new FinDecimal(0),
            remainingProceeds.minus(proceeds)
          ).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);

          const pnl = proceeds.minus(costBasis).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
          schemeRealizedDec = schemeRealizedDec.plus(pnl);

          const record: RealizedDisposalRecord = {
            redemptionTxId: tx.id,
            lotId: lot.lotId,
            schemeCode,
            buyDate: lot.date,
            sellDate: tx.date,
            holdingDays: Math.max(0, calendarDaysBetween(lot.date, tx.date)),
            unitsSold: consumed.toNumber(),
            buyNav: lot.nav.toNumber(),
            sellNav: txNav.toNumber(),
            costBasisInr: costBasis.toNumber(),
            proceedsInr: proceeds.toNumber(),
            realizedPnlInr: pnl.toNumber(),
          };
          disposals.push(record);
          allDisposals.push(record);
        }
      }
    }

    const openLots: FifoLot[] = lots
      .filter((l) => l.unitsRemaining.gt(0))
      .map((l) => {
        const remCost = l.costBasisRemainingDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
        return {
          lotId: l.lotId,
          txId: l.txId,
          schemeCode: l.schemeCode,
          schemeName: l.schemeName,
          assetClass: l.assetClass,
          txType: l.txType,
          date: l.date,
          unitsOriginal: l.unitsOriginal.toNumber(),
          unitsRemaining: l.unitsRemaining.toNumber(),
          nav: l.nav.toNumber(),
          amountInr: l.amountInr.toNumber(),
          costBasisRemainingInr: remCost.toNumber(),
        };
      });

    const unitsHeldDec = openLots.reduce(
      (acc, l) => acc.plus(new FinDecimal(l.unitsRemaining)),
      new FinDecimal(0)
    ).toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN);

    const investedCostDec = openLots.reduce(
      (acc, l) => acc.plus(new FinDecimal(l.costBasisRemainingInr)),
      new FinDecimal(0)
    ).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);

    const weightedAvgNavDec = unitsHeldDec.gt(0)
      ? investedCostDec.div(unitsHeldDec).toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN)
      : new FinDecimal(0);

    const rawExternalNav = latestNavByScheme[schemeCode];
    const latestNavDec =
      typeof rawExternalNav === 'number' && Number.isFinite(rawExternalNav) && rawExternalNav > 0
        ? new FinDecimal(rawExternalNav).toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN)
        : latestTxNav;

    const currentValDec = unitsHeldDec
      .times(latestNavDec)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
    const unrealizedPnlDec = currentValDec
      .minus(investedCostDec)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
    const unrealizedPnlPctDec = investedCostDec.gt(0)
      ? unrealizedPnlDec.div(investedCostDec).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      : new FinDecimal(0);

    const summary: SchemeHoldingSummary = {
      schemeCode,
      schemeName,
      assetClass,
      unitsHeld: unitsHeldDec.toNumber(),
      weightedAvgCostNav: weightedAvgNavDec.toNumber(),
      latestNav: latestNavDec.toNumber(),
      investedCostBasisInr: investedCostDec.toNumber(),
      currentValueInr: currentValDec.toNumber(),
      unrealizedPnlInr: unrealizedPnlDec.toNumber(),
      unrealizedPnlPct: unrealizedPnlPctDec.toNumber(),
      realizedPnlInr: schemeRealizedDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
      openLots,
      realizedDisposals: disposals,
      transactions: schemeTxs,
    };

    totalRealizedDec = totalRealizedDec.plus(schemeRealizedDec);

    if (unitsHeldDec.gt(0)) {
      holdings.push(summary);
      totalInvestedDec = totalInvestedDec.plus(investedCostDec);
      totalCurrentValDec = totalCurrentValDec.plus(currentValDec);
      allocInrDec[assetClass] = allocInrDec[assetClass].plus(currentValDec);
    } else {
      closedSchemes.push(summary);
    }
  }

  holdings.sort((a, b) => b.currentValueInr - a.currentValueInr);

  const totalUnrealizedDec = totalCurrentValDec
    .minus(totalInvestedDec)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
  const totalUnrealizedPctDec = totalInvestedDec.gt(0)
    ? totalUnrealizedDec
        .div(totalInvestedDec)
        .times(100)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
    : new FinDecimal(0);

  const assetAllocationInr = { ...emptyAlloc };
  const assetAllocationPct = { ...emptyAlloc };
  for (const key of Object.keys(allocInrDec) as PortfolioAssetClass[]) {
    const val = allocInrDec[key].toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
    assetAllocationInr[key] = val.toNumber();
    assetAllocationPct[key] = totalCurrentValDec.gt(0)
      ? val.div(totalCurrentValDec).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber()
      : 0;
  }

  return {
    valid: true,
    holdings,
    closedSchemes,
    allDisposals,
    totals: {
      totalInvestedInr: totalInvestedDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
      totalCurrentValueInr: totalCurrentValDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
      totalUnrealizedPnlInr: totalUnrealizedDec.toNumber(),
      totalUnrealizedPnlPct: totalUnrealizedPctDec.toNumber(),
      totalRealizedPnlInr: totalRealizedDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
      activeSchemeCount: holdings.length,
      transactionCount: sorted.length,
    },
    assetAllocationInr,
    assetAllocationPct,
  };
}

/**
 * Splits a single RFC-4180 CSV line respecting quoted commas and escaped double-quotes.
 */
function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

/**
 * Parses a portfolio transactions CSV with row-level error reporting and
 * formula-injection sanitization.
 * Supported headers (case-insensitive):
 * date, scheme_code, scheme_name, asset_class, type, units, nav, amount (or amount_inr), notes
 */
export function parsePortfolioCsv(rawCsv: string): PortfolioCsvParseResult {
  const lines = String(rawCsv ?? '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    return {
      validRows: [],
      errors: [
        {
          rowNumber: 1,
          error: 'CSV must include a header row and at least one transaction row.',
          rawLine: lines[0] ?? '',
        },
      ],
      totalDataRows: 0,
    };
  }

  const rawHeaders = splitCsvLine(lines[0]).map((h) =>
    h.toLowerCase().replace(/[\s-]+/g, '_')
  );

  const colIdx = (aliases: string[]): number =>
    rawHeaders.findIndex((h) => aliases.includes(h));

  const dateIdx = colIdx(['date', 'tx_date', 'transaction_date']);
  const codeIdx = colIdx(['scheme_code', 'schemecode', 'symbol', 'ticker', 'code']);
  const nameIdx = colIdx(['scheme_name', 'schemename', 'name', 'fund_name']);
  const assetIdx = colIdx(['asset_class', 'assetclass', 'category']);
  const typeIdx = colIdx(['type', 'tx_type', 'transaction_type', 'action']);
  const unitsIdx = colIdx(['units', 'qty', 'quantity']);
  const navIdx = colIdx(['nav', 'price', 'execution_nav']);
  const amountIdx = colIdx(['amount', 'amount_inr', 'amountinr', 'value']);
  const notesIdx = colIdx(['notes', 'note', 'remarks']);

  if (dateIdx === -1 || codeIdx === -1 || typeIdx === -1 || navIdx === -1) {
    return {
      validRows: [],
      errors: [
        {
          rowNumber: 1,
          error: 'Missing required CSV columns. Expected at least: date, scheme_code, type, nav (plus units or amount).',
          rawLine: lines[0],
        },
      ],
      totalDataRows: 0,
    };
  }

  const dataLines = lines.slice(1, PORTFOLIO_LEDGER_LIMITS.MAX_IMPORT_BATCH_ROWS + 1);
  const validRows: Array<Omit<PortfolioTransaction, 'id' | 'createdAt'>> = [];
  const errors: CsvParseRowError[] = [];

  if (lines.length - 1 > PORTFOLIO_LEDGER_LIMITS.MAX_IMPORT_BATCH_ROWS) {
    errors.push({
      rowNumber: PORTFOLIO_LEDGER_LIMITS.MAX_IMPORT_BATCH_ROWS + 2,
      error: `Batch exceeds maximum of ${PORTFOLIO_LEDGER_LIMITS.MAX_IMPORT_BATCH_ROWS} rows per import; extra rows were skipped.`,
      rawLine: '',
    });
  }

  dataLines.forEach((line, idx) => {
    const rowNumber = idx + 2;
    const cols = splitCsvLine(line);
    const result = validatePortfolioTransactionInput({
      date: cols[dateIdx] ?? '',
      schemeCode: cols[codeIdx] ?? '',
      schemeName: nameIdx !== -1 ? cols[nameIdx] : undefined,
      assetClass: assetIdx !== -1 ? cols[assetIdx] : undefined,
      type: cols[typeIdx] ?? '',
      units: unitsIdx !== -1 ? cols[unitsIdx] : undefined,
      nav: cols[navIdx] ?? '',
      amountInr: amountIdx !== -1 ? cols[amountIdx] : undefined,
      notes: notesIdx !== -1 ? cols[notesIdx] : undefined,
    });

    if (result.valid && result.sanitized) {
      validRows.push(result.sanitized);
    } else {
      errors.push({
        rowNumber,
        error: result.error ?? 'Invalid transaction row.',
        rawLine: line.slice(0, 140),
      });
    }
  });

  return {
    validRows,
    errors,
    totalDataRows: dataLines.length,
  };
}
