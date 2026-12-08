import Decimal from 'decimal.js';
import type { ChartDatasetKind, NormalizedChartBar, NormalizedChartDataset } from './chartDataAdapter.ts';
import {
  calculateBollingerSeries,
  calculateEmaSeries,
  calculateMacdSeries,
  calculateRsiSeries,
} from './taIndicatorsEngine.ts';

// Institutional Banker's Rounding (ROUND_HALF_EVEN)
const FinDecimal = Decimal.clone({ precision: 24, rounding: Decimal.ROUND_HALF_EVEN });

export type BacktestStrategyId =
  | 'ema_crossover'
  | 'rsi_mean_reversion'
  | 'bollinger_breakout'
  | 'macd_trend'
  | 'buy_and_hold';

export type BacktestAllocationMode = 'lump_sum' | 'sip';

export interface BacktestStrategyConfig {
  strategyId: BacktestStrategyId;
  allocationMode: BacktestAllocationMode;
  initialCapital: number;
  monthlySipAmount: number;
  // Strategy parameters
  fastEmaPeriod: number;
  slowEmaPeriod: number;
  rsiPeriod: number;
  rsiOversold: number;
  rsiOverbought: number;
  bbPeriod: number;
  bbStdDev: number;
  // Indian Mutual Fund cost model (nav_only)
  terAnnualPct: number;
  exitLoadPct: number;
  exitLoadWindowDays: number;
  /** Set true when backtesting AMFI daily NAVs (already net of TER per SEBI Reg 52) to avoid double-deducting TER */
  triAdjustedNetNav?: boolean;
  // Indian ETF / Commodity cost model (ohlcv)
  brokerageBps: number;
  sttBps: number;
  stampDutyBps: number;
  slippageBps: number;
}

export const DEFAULT_BACKTEST_CONFIG: BacktestStrategyConfig = {
  strategyId: 'ema_crossover',
  allocationMode: 'lump_sum',
  initialCapital: 100_000,
  monthlySipAmount: 10_000,
  fastEmaPeriod: 20,
  slowEmaPeriod: 50,
  rsiPeriod: 14,
  rsiOversold: 32,
  rsiOverbought: 70,
  bbPeriod: 20,
  bbStdDev: 2,
  terAnnualPct: 0.65,
  triAdjustedNetNav: false,
  exitLoadPct: 1.0,
  exitLoadWindowDays: 365,
  brokerageBps: 5,
  sttBps: 10,
  stampDutyBps: 1.5,
  slippageBps: 5,
};

export interface BacktestTrade {
  id: string;
  side: 'BUY' | 'SELL';
  signalTime: string;
  executionTime: string;
  executionPrice: number;
  units: number;
  grossValue: number;
  feesPaid: number;
  exitLoadPaid: number;
  netCashFlow: number;
  realizedPnl: number | null;
  reason: string;
}

export interface BacktestChartMarker {
  time: string;
  position: 'belowBar' | 'aboveBar';
  shape: 'arrowUp' | 'arrowDown';
  color: string;
  text: string;
}

export interface BacktestMetrics {
  totalInvested: number;
  finalEquity: number;
  netProfit: number;
  totalReturnPct: number;
  cagrPct: number;
  benchmarkReturnPct: number;
  benchmarkCagrPct: number;
  alphaPct: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  sortinoRatio: number;
  calmarRatio: number;
  winRatePct: number;
  profitFactor: number;
  totalTrades: number;
  roundTrips: number;
  totalFeesPaid: number;
  totalExitLoadPaid: number;
  totalTerDragPaid: number;
}

export interface BacktestResult {
  dataMode: ChartDatasetKind;
  config: BacktestStrategyConfig;
  equityCurve: Array<{ time: string; value: number }>;
  benchmarkCurve: Array<{ time: string; value: number }>;
  drawdownCurve: Array<{ time: string; value: number }>;
  trades: BacktestTrade[];
  markers: BacktestChartMarker[];
  metrics: BacktestMetrics;
}

export interface ParameterSweepPoint {
  paramA: number;
  paramB: number;
  cagrPct: number;
  sharpeRatio: number;
  maxDrawdownPct: number;
  totalReturnPct: number;
  roundTrips: number;
}

export interface ParameterSweepResult {
  strategyId: BacktestStrategyId;
  paramALabel: string;
  paramBLabel: string;
  grid: ParameterSweepPoint[];
  best: ParameterSweepPoint | null;
}

interface UnitLot {
  acquiredMs: number;
  units: Decimal;
  unitCost: Decimal;
}

function toMs(isoDate: string): number {
  return Date.parse(`${isoDate}T00:00:00Z`);
}

function roundNum(d: Decimal | number, decimals = 2): number {
  const val = d instanceof Decimal ? d : new FinDecimal(d);
  return Number(val.toDecimalPlaces(decimals, Decimal.ROUND_HALF_EVEN).toString());
}

/**
 * Computes bar-close signals strictly using information available at close of bar `t`.
 * The engine NEVER fills on bar `t`; any signal emitted at bar `t` executes strictly at bar `t + 1`.
 */
function buildSignalArray(
  bars: ReadonlyArray<NormalizedChartBar>,
  config: BacktestStrategyConfig
): Array<'BUY' | 'SELL' | null> {
  const signals: Array<'BUY' | 'SELL' | null> = new Array(bars.length).fill(null);
  if (bars.length < 3) return signals;

  if (config.strategyId === 'buy_and_hold') {
    signals[0] = 'BUY';
    return signals;
  }

  if (config.strategyId === 'ema_crossover') {
    const fastP = Math.max(2, Math.min(config.fastEmaPeriod, config.slowEmaPeriod - 1));
    const slowP = Math.max(fastP + 1, config.slowEmaPeriod);
    const fastMap = new Map(calculateEmaSeries(bars, fastP).map((p) => [p.time, p.value]));
    const slowMap = new Map(calculateEmaSeries(bars, slowP).map((p) => [p.time, p.value]));

    for (let i = 1; i < bars.length; i++) {
      const fPrev = fastMap.get(bars[i - 1].time);
      const sPrev = slowMap.get(bars[i - 1].time);
      const fCur = fastMap.get(bars[i].time);
      const sCur = slowMap.get(bars[i].time);
      if (fPrev === undefined || sPrev === undefined || fCur === undefined || sCur === undefined) {
        continue;
      }
      if (fPrev <= sPrev && fCur > sCur) signals[i] = 'BUY';
      else if (fPrev >= sPrev && fCur < sCur) signals[i] = 'SELL';
    }
    return signals;
  }

  if (config.strategyId === 'rsi_mean_reversion') {
    const rsiMap = new Map(
      calculateRsiSeries(bars, Math.max(2, config.rsiPeriod)).map((p) => [p.time, p.value])
    );
    for (let i = 1; i < bars.length; i++) {
      const prev = rsiMap.get(bars[i - 1].time);
      const cur = rsiMap.get(bars[i].time);
      if (prev === undefined || cur === undefined) continue;
      if (prev <= config.rsiOversold && cur > config.rsiOversold) signals[i] = 'BUY';
      else if (cur >= config.rsiOverbought) signals[i] = 'SELL';
    }
    return signals;
  }

  if (config.strategyId === 'bollinger_breakout') {
    const bb = calculateBollingerSeries(bars, Math.max(5, config.bbPeriod), config.bbStdDev);
    const upperMap = new Map(bb.upper.map((p) => [p.time, p.value]));
    const midMap = new Map(bb.middle.map((p) => [p.time, p.value]));
    const lowerMap = new Map(bb.lower.map((p) => [p.time, p.value]));
    for (let i = 1; i < bars.length; i++) {
      const prevClose = bars[i - 1].close;
      const close = bars[i].close;
      const prevLower = lowerMap.get(bars[i - 1].time);
      const lower = lowerMap.get(bars[i].time);
      const upper = upperMap.get(bars[i].time);
      const mid = midMap.get(bars[i].time);
      if (
        prevLower === undefined ||
        lower === undefined ||
        upper === undefined ||
        mid === undefined
      ) {
        continue;
      }
      // Enter only when closing back above the lower Bollinger band (mean-reversion confirmation) and exit at upper band
      if (prevClose <= prevLower && close > lower) signals[i] = 'BUY';
      else if (close >= upper) signals[i] = 'SELL';
    }
    return signals;
  }

  if (config.strategyId === 'macd_trend') {
    const macd = calculateMacdSeries(bars, 12, 26, 9);
    const mMap = new Map(macd.macd.map((p) => [p.time, p.value]));
    const sMap = new Map(macd.signal.map((p) => [p.time, p.value]));
    for (let i = 1; i < bars.length; i++) {
      const mPrev = mMap.get(bars[i - 1].time);
      const sPrev = sMap.get(bars[i - 1].time);
      const mCur = mMap.get(bars[i].time);
      const sCur = sMap.get(bars[i].time);
      if (mPrev === undefined || sPrev === undefined || mCur === undefined || sCur === undefined) {
        continue;
      }
      if (mPrev <= sPrev && mCur > sCur) signals[i] = 'BUY';
      else if (mPrev >= sPrev && mCur < sCur) signals[i] = 'SELL';
    }
    return signals;
  }

  return signals;
}

/**
 * Zero-Lookahead Quantitative Backtester using exact Decimal.js (ROUND_HALF_EVEN)
 * with Indian Mutual Fund (exit load window + TER drag) and ETF/Commodity (brokerage + STT + stamp duty + slippage) cost parity.
 */
export function runZeroLookaheadBacktest(
  dataset: NormalizedChartDataset,
  partialConfig: Partial<BacktestStrategyConfig> = {}
): BacktestResult {
  const config: BacktestStrategyConfig = { ...DEFAULT_BACKTEST_CONFIG, ...partialConfig };
  const bars = dataset.bars;
  const isNavOnly = dataset.kind === 'nav_only';

  if (bars.length < 3) {
    return {
      dataMode: dataset.kind,
      config,
      equityCurve: [],
      benchmarkCurve: [],
      drawdownCurve: [],
      trades: [],
      markers: [],
      metrics: {
        totalInvested: 0,
        finalEquity: 0,
        netProfit: 0,
        totalReturnPct: 0,
        cagrPct: 0,
        benchmarkReturnPct: 0,
        benchmarkCagrPct: 0,
        alphaPct: 0,
        maxDrawdownPct: 0,
        sharpeRatio: 0,
        sortinoRatio: 0,
        calmarRatio: 0,
        winRatePct: 0,
        profitFactor: 0,
        totalTrades: 0,
        roundTrips: 0,
        totalFeesPaid: 0,
        totalExitLoadPaid: 0,
        totalTerDragPaid: 0,
      },
    };
  }

  const signals = buildSignalArray(bars, config);

  let cash = new FinDecimal(Math.max(1000, config.initialCapital));
  let totalInvested = new FinDecimal(cash);
  const lots: UnitLot[] = [];
  let totalFeesPaid = new FinDecimal(0);
  let totalExitLoadPaid = new FinDecimal(0);
  let totalTerDragPaid = new FinDecimal(0);

  // Benchmark Buy & Hold tracker (enters at bar[1] execution price to align with T+1 strategy execution)
  let benchUnits = new FinDecimal(0);
  const benchCash = new FinDecimal(cash);

  const equityCurve: Array<{ time: string; value: number }> = [];
  const benchmarkCurve: Array<{ time: string; value: number }> = [];
  const drawdownCurve: Array<{ time: string; value: number }> = [];
  const sipAddedPerBar: number[] = [];
  const trades: BacktestTrade[] = [];
  const markers: BacktestChartMarker[] = [];

  let peakEquity = new FinDecimal(cash);
  let maxDrawdownPct = new FinDecimal(0);
  let lastSipMonth = bars[0].time.slice(0, 7);

  const dailyTerRate =
    isNavOnly && !config.triAdjustedNetNav
      ? new FinDecimal(Math.max(0, config.terAnnualPct)).div(100).div(252)
      : new FinDecimal(0);
  const exitLoadRate = new FinDecimal(Math.max(0, config.exitLoadPct)).div(100);
  const exitWindowMs = Math.max(0, config.exitLoadWindowDays) * 86_400_000;

  const etfBuyCostRate = new FinDecimal(
    Math.max(0, config.brokerageBps) + Math.max(0, config.stampDutyBps)
  ).div(10_000);
  const etfSellCostRate = new FinDecimal(
    Math.max(0, config.brokerageBps) + Math.max(0, config.sttBps)
  ).div(10_000);
  const slippageRate = isNavOnly
    ? new FinDecimal(0)
    : new FinDecimal(Math.max(0, config.slippageBps)).div(10_000);

  const totalUnitsHeld = () => lots.reduce((acc, l) => acc.plus(l.units), new FinDecimal(0));

  let pendingSignal: { side: 'BUY' | 'SELL'; signalTime: string } | null = null;
  let tradeSeq = 0;
  let winningRoundTrips = 0;
  let losingRoundTrips = 0;
  let grossWins = new FinDecimal(0);
  let grossLosses = new FinDecimal(0);

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    const barMs = toMs(bar.time);
    const curMonth = bar.time.slice(0, 7);
    let sipAddedThisBar = 0;

    if (i === 1) {
      const alignedBenchPx = new FinDecimal(isNavOnly ? bar.close : bar.open);
      if (alignedBenchPx.gt(0)) {
        benchUnits = benchCash.div(alignedBenchPx);
      }
    }

    // Monthly SIP inflow on first trading day of each new month
    if (config.allocationMode === 'sip' && i > 0 && curMonth !== lastSipMonth) {
      lastSipMonth = curMonth;
      const sipAmt = new FinDecimal(Math.max(0, config.monthlySipAmount));
      if (sipAmt.gt(0)) {
        cash = cash.plus(sipAmt);
        totalInvested = totalInvested.plus(sipAmt);
        sipAddedThisBar = sipAmt.toNumber();
        const benchExecPx = new FinDecimal(isNavOnly ? bar.close : bar.open);
        if (benchExecPx.gt(0)) {
          benchUnits = benchUnits.plus(sipAmt.div(benchExecPx));
        }
        // Only auto-deploy SIP via BUY when there is NOT a pending SELL signal on the same bar
        if (
          pendingSignal?.side !== 'SELL' &&
          (config.strategyId === 'buy_and_hold' || totalUnitsHeld().gt(0))
        ) {
          pendingSignal = { side: 'BUY', signalTime: bars[i - 1].time };
        }
      }
    }

    // 1. STRICT T+1 EXECUTION: Execute any signal emitted at bar t-1 strictly on bar t
    if (pendingSignal) {
      // Mutual Funds fill at day's NAV (bar.close); ETFs/Commodities fill at bar.open +/- slippage
      const rawExecPrice = new FinDecimal(isNavOnly ? bar.close : bar.open);
      const execPrice =
        pendingSignal.side === 'BUY'
          ? rawExecPrice.mul(new FinDecimal(1).plus(slippageRate))
          : rawExecPrice.mul(new FinDecimal(1).minus(slippageRate));

      if (pendingSignal.side === 'BUY' && cash.gt(10)) {
        const feeRate = isNavOnly ? new FinDecimal(0) : etfBuyCostRate;
        const grossDeploy = cash.div(new FinDecimal(1).plus(feeRate));
        const fee = cash.minus(grossDeploy);
        const unitsBought = grossDeploy.div(execPrice);

        if (unitsBought.gt(0)) {
          lots.push({
            acquiredMs: barMs,
            units: unitsBought,
            unitCost: cash.div(unitsBought),
          });
          totalFeesPaid = totalFeesPaid.plus(fee);
          const cashSpent = cash;
          cash = new FinDecimal(0);
          tradeSeq += 1;

          trades.push({
            id: `T-${tradeSeq}`,
            side: 'BUY',
            signalTime: pendingSignal.signalTime,
            executionTime: bar.time,
            executionPrice: roundNum(execPrice, 4),
            units: roundNum(unitsBought, 4),
            grossValue: roundNum(grossDeploy, 2),
            feesPaid: roundNum(fee, 2),
            exitLoadPaid: 0,
            netCashFlow: -roundNum(cashSpent, 2),
            realizedPnl: null,
            reason: `Signal @ ${pendingSignal.signalTime} → Filled T+1 (${isNavOnly ? 'NAV' : 'Open'})`,
          });

          markers.push({
            time: bar.time,
            position: 'belowBar',
            shape: 'arrowUp',
            color: '#059669',
            text: 'BUY',
          });
        }
      } else if (pendingSignal.side === 'SELL' && lots.length > 0) {
        let totalUnitsSold = new FinDecimal(0);
        let totalCostBasis = new FinDecimal(0);
        let exitLoad = new FinDecimal(0);

        // FIFO redemption across lots
        while (lots.length > 0) {
          const lot = lots.shift()!;
          const lotGross = lot.units.mul(execPrice);
          totalUnitsSold = totalUnitsSold.plus(lot.units);
          totalCostBasis = totalCostBasis.plus(lot.units.mul(lot.unitCost));
          if (isNavOnly && exitLoadRate.gt(0) && barMs - lot.acquiredMs < exitWindowMs) {
            exitLoad = exitLoad.plus(lotGross.mul(exitLoadRate));
          }
        }

        const grossProceeds = totalUnitsSold.mul(execPrice);
        const fee = isNavOnly ? new FinDecimal(0) : grossProceeds.mul(etfSellCostRate);
        const netProceeds = Decimal.max(0, grossProceeds.minus(fee).minus(exitLoad));
        const realizedPnl = netProceeds.minus(totalCostBasis);

        cash = cash.plus(netProceeds);
        totalFeesPaid = totalFeesPaid.plus(fee);
        totalExitLoadPaid = totalExitLoadPaid.plus(exitLoad);

        if (realizedPnl.gte(0)) {
          winningRoundTrips += 1;
          grossWins = grossWins.plus(realizedPnl);
        } else {
          losingRoundTrips += 1;
          grossLosses = grossLosses.plus(realizedPnl.abs());
        }

        tradeSeq += 1;
        trades.push({
          id: `T-${tradeSeq}`,
          side: 'SELL',
          signalTime: pendingSignal.signalTime,
          executionTime: bar.time,
          executionPrice: roundNum(execPrice, 4),
          units: roundNum(totalUnitsSold, 4),
          grossValue: roundNum(grossProceeds, 2),
          feesPaid: roundNum(fee, 2),
          exitLoadPaid: roundNum(exitLoad, 2),
          netCashFlow: roundNum(netProceeds, 2),
          realizedPnl: roundNum(realizedPnl, 2),
          reason:
            exitLoad.gt(0)
              ? `Signal @ ${pendingSignal.signalTime} → Filled T+1 (Exit Load Applied)`
              : `Signal @ ${pendingSignal.signalTime} → Filled T+1 (${isNavOnly ? 'NAV' : 'Open'})`,
        });

        markers.push({
          time: bar.time,
          position: 'aboveBar',
          shape: 'arrowDown',
          color: '#e11d48',
          text: 'SELL',
        });
      }

      pendingSignal = null;
    }

    // 2. Accrue daily TER drag on held Mutual Fund units
    if (isNavOnly && dailyTerRate.gt(0) && lots.length > 0) {
      const closeDec = new FinDecimal(bar.close);
      for (const lot of lots) {
        const unitsDeducted = lot.units.mul(dailyTerRate);
        lot.units = lot.units.minus(unitsDeducted);
        totalTerDragPaid = totalTerDragPaid.plus(unitsDeducted.mul(closeDec));
      }
    }

    // 3. Mark-to-market at bar close
    const closePrice = new FinDecimal(bar.close);
    const equity = cash.plus(totalUnitsHeld().mul(closePrice));
    const benchEq = i === 0 ? benchCash : benchUnits.mul(closePrice);

    if (equity.gt(peakEquity)) {
      peakEquity = equity;
    }
    const ddPct = peakEquity.gt(0)
      ? equity.minus(peakEquity).div(peakEquity).mul(100)
      : new FinDecimal(0);
    if (ddPct.lt(maxDrawdownPct)) {
      maxDrawdownPct = ddPct;
    }

    equityCurve.push({ time: bar.time, value: roundNum(equity, 2) });
    benchmarkCurve.push({ time: bar.time, value: roundNum(benchEq, 2) });
    drawdownCurve.push({ time: bar.time, value: roundNum(ddPct, 2) });
    sipAddedPerBar.push(sipAddedThisBar);

    // 4. Queue close-of-bar signal strictly for bar t + 1 (zero look-ahead)
    const sig = signals[i];
    if (sig && i < bars.length - 1) {
      const hasPosition = lots.length > 0;
      if (sig === 'BUY' && !hasPosition && cash.gt(10)) {
        pendingSignal = { side: 'BUY', signalTime: bar.time };
      } else if (sig === 'SELL' && hasPosition) {
        pendingSignal = { side: 'SELL', signalTime: bar.time };
      }
    }
  }

  // Compute institutional risk-adjusted ratios from cashflow-adjusted TWRR daily returns
  const dailyReturns: number[] = [];
  for (let i = 1; i < equityCurve.length; i++) {
    const prev = equityCurve[i - 1].value;
    const inflow = sipAddedPerBar[i] || 0;
    const cur = equityCurve[i].value;
    const denom = isNavOnly ? prev : prev + inflow;
    if (denom > 0) {
      dailyReturns.push((cur - prev - inflow) / denom);
    }
  }

  const meanDaily =
    dailyReturns.length > 0
      ? dailyReturns.reduce((a, b) => a + b, 0) / dailyReturns.length
      : 0;
  const rfDaily = 0.06 / 252; // 6% India T-Bill risk-free benchmark
  const variance =
    dailyReturns.length > 1
      ? dailyReturns.reduce((acc, r) => acc + (r - meanDaily) ** 2, 0) /
        (dailyReturns.length - 1)
      : 0;
  const stdDaily = Math.sqrt(variance);
  const downsideVals = dailyReturns.filter((r) => r < rfDaily);
  const downsideVar =
    downsideVals.length > 0
      ? downsideVals.reduce((acc, r) => acc + (r - rfDaily) ** 2, 0) / downsideVals.length
      : 0;
  const downsideStd = Math.sqrt(downsideVar);

  const sharpeRatio =
    stdDaily > 0 ? roundNum(((meanDaily - rfDaily) / stdDaily) * Math.sqrt(252), 2) : 0;
  const sortinoRatio =
    stdDaily > 0 && downsideStd > 0
      ? roundNum(((meanDaily - rfDaily) / downsideStd) * Math.sqrt(252), 2)
      : 0;

  const finalEqDec = new FinDecimal(equityCurve[equityCurve.length - 1]?.value ?? 0);
  const finalBenchDec = new FinDecimal(benchmarkCurve[benchmarkCurve.length - 1]?.value ?? 0);
  const netProfitDec = finalEqDec.minus(totalInvested);
  const totalReturnPct = totalInvested.gt(0)
    ? roundNum(netProfitDec.div(totalInvested).mul(100), 2)
    : 0;
  const benchmarkReturnPct = totalInvested.gt(0)
    ? roundNum(finalBenchDec.minus(totalInvested).div(totalInvested).mul(100), 2)
    : 0;

  const yearsElapsed = Math.max(
    1 / 12,
    (toMs(bars[bars.length - 1].time) - toMs(bars[0].time)) / (365.25 * 86_400_000)
  );
  const cagrPct =
    totalInvested.gt(0) && finalEqDec.gt(0)
      ? roundNum((Math.pow(finalEqDec.div(totalInvested).toNumber(), 1 / yearsElapsed) - 1) * 100, 2)
      : 0;
  const benchmarkCagrPct =
    totalInvested.gt(0) && finalBenchDec.gt(0)
      ? roundNum(
          (Math.pow(finalBenchDec.div(totalInvested).toNumber(), 1 / yearsElapsed) - 1) * 100,
          2
        )
      : 0;

  const absMaxDd = Math.abs(roundNum(maxDrawdownPct, 2));
  const calmarRatio = absMaxDd > 0 ? roundNum(cagrPct / absMaxDd, 2) : 0;
  const roundTrips = winningRoundTrips + losingRoundTrips;
  const winRatePct =
    roundTrips > 0 ? roundNum((winningRoundTrips / roundTrips) * 100, 1) : 0;
  const profitFactor = grossLosses.gt(0)
    ? roundNum(grossWins.div(grossLosses), 2)
    : grossWins.gt(0)
      ? 9.99
      : 0;

  return {
    dataMode: dataset.kind,
    config,
    equityCurve,
    benchmarkCurve,
    drawdownCurve,
    trades,
    markers,
    metrics: {
      totalInvested: roundNum(totalInvested, 2),
      finalEquity: roundNum(finalEqDec, 2),
      netProfit: roundNum(netProfitDec, 2),
      totalReturnPct,
      cagrPct,
      benchmarkReturnPct,
      benchmarkCagrPct,
      alphaPct: roundNum(cagrPct - benchmarkCagrPct, 2),
      maxDrawdownPct: roundNum(maxDrawdownPct, 2),
      sharpeRatio,
      sortinoRatio,
      calmarRatio,
      winRatePct,
      profitFactor,
      totalTrades: trades.length,
      roundTrips,
      totalFeesPaid: roundNum(totalFeesPaid, 2),
      totalExitLoadPaid: roundNum(totalExitLoadPaid, 2),
      totalTerDragPaid: roundNum(totalTerDragPaid, 2),
    },
  };
}

/**
 * Runs a structured grid parameter sweep for EMA Crossover or RSI Mean Reversion.
 * Designed to execute inside `backtestWorker.ts` off the main thread.
 */
export function runBacktestParameterSweep(
  dataset: NormalizedChartDataset,
  baseConfig: BacktestStrategyConfig
): ParameterSweepResult {
  const grid: ParameterSweepPoint[] = [];

  if (baseConfig.strategyId === 'rsi_mean_reversion') {
    const oversoldGrid = [25, 30, 35, 40];
    const overboughtGrid = [65, 70, 75, 80];
    for (const os of oversoldGrid) {
      for (const ob of overboughtGrid) {
        const res = runZeroLookaheadBacktest(dataset, {
          ...baseConfig,
          rsiOversold: os,
          rsiOverbought: ob,
        });
        grid.push({
          paramA: os,
          paramB: ob,
          cagrPct: res.metrics.cagrPct,
          sharpeRatio: res.metrics.sharpeRatio,
          maxDrawdownPct: res.metrics.maxDrawdownPct,
          totalReturnPct: res.metrics.totalReturnPct,
          roundTrips: res.metrics.roundTrips,
        });
      }
    }
    const qualified = grid.filter((g) => g.roundTrips >= 2);
    const pool = qualified.length > 0 ? qualified : grid;
    const best =
      pool.length > 0
        ? pool.reduce((b, c) => (c.sharpeRatio > b.sharpeRatio ? c : b))
        : null;
    return {
      strategyId: baseConfig.strategyId,
      paramALabel: 'RSI Oversold',
      paramBLabel: 'RSI Overbought',
      grid,
      best,
    };
  }

  // Default EMA Crossover sweep
  const fastGrid = [9, 12, 20, 30];
  const slowGrid = [35, 50, 100, 150];
  for (const fast of fastGrid) {
    for (const slow of slowGrid) {
      if (fast >= slow) continue;
      const res = runZeroLookaheadBacktest(dataset, {
        ...baseConfig,
        strategyId: 'ema_crossover',
        fastEmaPeriod: fast,
        slowEmaPeriod: slow,
      });
      grid.push({
        paramA: fast,
        paramB: slow,
        cagrPct: res.metrics.cagrPct,
        sharpeRatio: res.metrics.sharpeRatio,
        maxDrawdownPct: res.metrics.maxDrawdownPct,
        totalReturnPct: res.metrics.totalReturnPct,
        roundTrips: res.metrics.roundTrips,
      });
    }
  }
  const qualified = grid.filter((g) => g.roundTrips >= 2);
  const pool = qualified.length > 0 ? qualified : grid;
  const best =
    pool.length > 0
      ? pool.reduce((b, c) => (c.sharpeRatio > b.sharpeRatio ? c : b))
      : null;

  return {
    strategyId: 'ema_crossover',
    paramALabel: 'Fast EMA',
    paramBLabel: 'Slow EMA',
    grid,
    best,
  };
}
