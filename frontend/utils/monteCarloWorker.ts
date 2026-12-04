import {
  runMonteCarloSimulation,
  type MonteCarloConfig,
  type MonteCarloResult,
} from './monteCarloEngine';

export interface MonteCarloWorkerRequest {
  requestId: number;
  config: MonteCarloConfig;
}

export interface MonteCarloWorkerResponse {
  requestId: number;
  result?: MonteCarloResult;
  error?: string;
  durationMs: number;
}

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<MonteCarloWorkerRequest>) => void) | null;
  postMessage: (msg: MonteCarloWorkerResponse) => void;
};

workerScope.onmessage = (event: MessageEvent<MonteCarloWorkerRequest>) => {
  const { requestId, config } = event.data;
  const started = performance.now();
  try {
    const result = runMonteCarloSimulation(config);
    const durationMs = Math.round(performance.now() - started);
    workerScope.postMessage({
      requestId,
      result,
      durationMs,
    });
  } catch (err) {
    const durationMs = Math.round(performance.now() - started);
    workerScope.postMessage({
      requestId,
      error: err instanceof Error ? err.message : 'Monte Carlo simulation failed',
      durationMs,
    });
  }
};
