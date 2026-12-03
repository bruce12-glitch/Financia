import type { NormalizedChartDataset } from './chartDataAdapter.ts';
import {
  runBacktestParameterSweep,
  type BacktestStrategyConfig,
  type ParameterSweepResult,
} from './backtestEngine.ts';

export interface BacktestWorkerRequest {
  requestId: string;
  dataset: NormalizedChartDataset;
  baseConfig: BacktestStrategyConfig;
}

export interface BacktestWorkerResponse {
  requestId: string;
  result?: ParameterSweepResult;
  error?: string;
}

self.onmessage = (event: MessageEvent<BacktestWorkerRequest>) => {
  const { requestId, dataset, baseConfig } = event.data;
  try {
    const result = runBacktestParameterSweep(dataset, baseConfig);
    const response: BacktestWorkerResponse = { requestId, result };
    self.postMessage(response);
  } catch (err) {
    const response: BacktestWorkerResponse = {
      requestId,
      error: err instanceof Error ? err.message : 'Backtest parameter sweep failed',
    };
    self.postMessage(response);
  }
};
