/**
 * Institutional resilient external feed client:
 * - Strict per-attempt AbortController timeouts
 * - Exponential backoff with bounded jitter on retryable failures (network / 429 / 5xx)
 * - Per-service circuit breaker (CLOSED -> OPEN -> HALF_OPEN)
 * - Stale-while-revalidate TTL cache for graceful upstream outage degradation
 */

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface ResilientFetchOptions<T> {
  serviceKey: string;
  cacheKey: string;
  fetcher: (signal: AbortSignal) => Promise<T>;
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  cacheTtlMs?: number;
  staleTtlMs?: number;
  failureThreshold?: number;
  resetTimeoutMs?: number;
  nowFn?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  randomFn?: () => number;
}

export interface ResilientFetchResult<T> {
  data: T;
  source: 'live' | 'cache' | 'stale-fallback';
  circuitState: CircuitState;
  attempts: number;
}

interface CircuitRecord {
  state: CircuitState;
  consecutiveFailures: number;
  openedAtMs: number | null;
}

interface CacheEntry<T> {
  data: T;
  storedAtMs: number;
  freshUntilMs: number;
  staleUntilMs: number;
}

export class CircuitOpenError extends Error {
  public readonly serviceKey: string;
  constructor(serviceKey: string) {
    super(`Circuit breaker is OPEN for upstream service "${serviceKey}".`);
    this.name = 'CircuitOpenError';
    this.serviceKey = serviceKey;
  }
}

export class ResilientFeedClient {
  private readonly circuits = new Map<string, CircuitRecord>();
  private readonly cache = new Map<string, CacheEntry<unknown>>();
  private readonly maxCacheEntries: number;

  constructor(maxCacheEntries = 500) {
    this.maxCacheEntries = maxCacheEntries;
  }

  public getCircuitState(serviceKey: string, nowMs = Date.now(), resetTimeoutMs = 30_000): CircuitState {
    const rec = this.circuits.get(serviceKey);
    if (!rec) return 'CLOSED';
    if (rec.state === 'OPEN' && rec.openedAtMs !== null && nowMs - rec.openedAtMs >= resetTimeoutMs) {
      return 'HALF_OPEN';
    }
    return rec.state;
  }

  public reset(): void {
    this.circuits.clear();
    this.cache.clear();
  }

  private recordSuccess(serviceKey: string): void {
    this.circuits.set(serviceKey, {
      state: 'CLOSED',
      consecutiveFailures: 0,
      openedAtMs: null,
    });
  }

  private recordFailure(serviceKey: string, failureThreshold: number, nowMs: number): void {
    const prev = this.circuits.get(serviceKey) ?? {
      state: 'CLOSED' as CircuitState,
      consecutiveFailures: 0,
      openedAtMs: null,
    };
    const nextFailures = prev.consecutiveFailures + 1;
    if (nextFailures >= failureThreshold) {
      this.circuits.set(serviceKey, {
        state: 'OPEN',
        consecutiveFailures: nextFailures,
        openedAtMs: nowMs,
      });
    } else {
      this.circuits.set(serviceKey, {
        state: 'CLOSED',
        consecutiveFailures: nextFailures,
        openedAtMs: null,
      });
    }
  }

  private setCache<T>(
    cacheKey: string,
    data: T,
    nowMs: number,
    cacheTtlMs: number,
    staleTtlMs: number
  ): void {
    if (this.cache.size >= this.maxCacheEntries && !this.cache.has(cacheKey)) {
      const oldest = this.cache.keys().next().value;
      if (oldest) this.cache.delete(oldest);
    }
    this.cache.set(cacheKey, {
      data,
      storedAtMs: nowMs,
      freshUntilMs: nowMs + cacheTtlMs,
      staleUntilMs: nowMs + Math.max(cacheTtlMs, staleTtlMs),
    });
  }

  public async execute<T>(options: ResilientFetchOptions<T>): Promise<ResilientFetchResult<T>> {
    const timeoutMs = options.timeoutMs ?? 6000;
    const maxRetries = Math.max(0, options.maxRetries ?? 2);
    const baseBackoffMs = Math.max(10, options.baseBackoffMs ?? 200);
    const cacheTtlMs = Math.max(0, options.cacheTtlMs ?? 60_000);
    const staleTtlMs = Math.max(cacheTtlMs, options.staleTtlMs ?? 15 * 60_000);
    const failureThreshold = Math.max(1, options.failureThreshold ?? 3);
    const resetTimeoutMs = Math.max(100, options.resetTimeoutMs ?? 30_000);
    const nowFn = options.nowFn ?? (() => Date.now());
    const sleepFn =
      options.sleepFn ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const randomFn = options.randomFn ?? (() => Math.random());

    const nowMs = nowFn();
    const cached = this.cache.get(options.cacheKey) as CacheEntry<T> | undefined;

    if (cached && nowMs < cached.freshUntilMs) {
      return {
        data: cached.data,
        source: 'cache',
        circuitState: this.getCircuitState(options.serviceKey, nowMs, resetTimeoutMs),
        attempts: 0,
      };
    }

    const circuitState = this.getCircuitState(options.serviceKey, nowMs, resetTimeoutMs);
    if (circuitState === 'OPEN') {
      if (cached && nowMs < cached.staleUntilMs) {
        return {
          data: cached.data,
          source: 'stale-fallback',
          circuitState: 'OPEN',
          attempts: 0,
        };
      }
      throw new CircuitOpenError(options.serviceKey);
    }

    let lastError: unknown = null;
    let attempts = 0;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      attempts++;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const data = await options.fetcher(controller.signal);
        clearTimeout(timer);
        this.recordSuccess(options.serviceKey);
        if (cacheTtlMs > 0 || staleTtlMs > 0) {
          this.setCache(options.cacheKey, data, nowFn(), cacheTtlMs, staleTtlMs);
        }
        return {
          data,
          source: 'live',
          circuitState: 'CLOSED',
          attempts,
        };
      } catch (err) {
        clearTimeout(timer);
        lastError = err;
        if (attempt < maxRetries) {
          const expDelay = baseBackoffMs * 2 ** attempt;
          const jitter = Math.floor(randomFn() * baseBackoffMs);
          await sleepFn(expDelay + jitter);
        }
      }
    }

    this.recordFailure(options.serviceKey, failureThreshold, nowFn());

    if (cached && nowFn() < cached.staleUntilMs) {
      return {
        data: cached.data,
        source: 'stale-fallback',
        circuitState: this.getCircuitState(options.serviceKey, nowFn(), resetTimeoutMs),
        attempts,
      };
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError || 'Upstream fetch failed'));
  }
}

export const sharedFeedClient = new ResilientFeedClient();
