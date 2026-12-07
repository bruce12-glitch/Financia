import test from 'node:test';
import assert from 'node:assert/strict';
import { CircuitOpenError, ResilientFeedClient } from './resilientFetch.ts';

test('ResilientFeedClient caches fresh responses, retries transient failures with backoff, and trips circuit breaker with stale fallback', async () => {
  let clock = 1_000_000;
  const sleeps: number[] = [];
  const client = new ResilientFeedClient();

  // 1. Live fetch populates fresh cache
  let liveCalls = 0;
  const first = await client.execute({
    serviceKey: 'amfi-nav',
    cacheKey: 'scheme:122639',
    cacheTtlMs: 10_000,
    staleTtlMs: 60_000,
    nowFn: () => clock,
    sleepFn: async (ms) => {
      sleeps.push(ms);
    },
    randomFn: () => 0.5,
    fetcher: async () => {
      liveCalls++;
      return { nav: 85.42 };
    },
  });
  assert.equal(first.source, 'live');
  assert.equal(first.attempts, 1);
  assert.equal(first.data.nav, 85.42);

  // 2. Subsequent call within TTL hits fresh cache without calling fetcher
  clock += 5_000;
  const cached = await client.execute({
    serviceKey: 'amfi-nav',
    cacheKey: 'scheme:122639',
    cacheTtlMs: 10_000,
    staleTtlMs: 60_000,
    nowFn: () => clock,
    fetcher: async () => {
      liveCalls++;
      return { nav: 99.99 };
    },
  });
  assert.equal(cached.source, 'cache');
  assert.equal(cached.attempts, 0);
  assert.equal(liveCalls, 1);

  // 3. Past fresh TTL: retries on transient error and falls back to stale cache while recording circuit failure
  clock += 10_000;
  const fallback = await client.execute<{ nav: number }>({
    serviceKey: 'amfi-nav',
    cacheKey: 'scheme:122639',
    cacheTtlMs: 10_000,
    staleTtlMs: 60_000,
    maxRetries: 2,
    baseBackoffMs: 100,
    failureThreshold: 2,
    nowFn: () => clock,
    sleepFn: async (ms) => {
      sleeps.push(ms);
    },
    randomFn: () => 0.5,
    fetcher: async () => {
      throw new Error('Upstream 503');
    },
  });
  assert.equal(fallback.source, 'stale-fallback');
  assert.equal(fallback.attempts, 3);
  assert.equal(fallback.data.nav, 85.42);
  assert.deepEqual(sleeps, [150, 250]); // 100*1 + 50, 100*2 + 50

  // 4. Second failure trips circuit to OPEN; uncached key throws CircuitOpenError immediately
  await assert.rejects(
    () =>
      client.execute({
        serviceKey: 'amfi-nav',
        cacheKey: 'scheme:uncached',
        maxRetries: 0,
        failureThreshold: 2,
        resetTimeoutMs: 30_000,
        nowFn: () => clock,
        fetcher: async () => {
          throw new Error('Upstream 503');
        },
      }),
    /Upstream 503/
  );
  assert.equal(client.getCircuitState('amfi-nav', clock, 30_000), 'OPEN');

  await assert.rejects(
    () =>
      client.execute({
        serviceKey: 'amfi-nav',
        cacheKey: 'scheme:uncached-2',
        maxRetries: 0,
        failureThreshold: 2,
        resetTimeoutMs: 30_000,
        nowFn: () => clock,
        fetcher: async () => ({ nav: 1 }),
      }),
    CircuitOpenError
  );

  // 5. After resetTimeoutMs, circuit enters HALF_OPEN and recovers on live success
  clock += 31_000;
  assert.equal(client.getCircuitState('amfi-nav', clock, 30_000), 'HALF_OPEN');
  const recovered = await client.execute({
    serviceKey: 'amfi-nav',
    cacheKey: 'scheme:122639',
    cacheTtlMs: 10_000,
    staleTtlMs: 60_000,
    resetTimeoutMs: 30_000,
    nowFn: () => clock,
    fetcher: async () => ({ nav: 86.1 }),
  });
  assert.equal(recovered.source, 'live');
  assert.equal(recovered.circuitState, 'CLOSED');
  assert.equal(recovered.data.nav, 86.1);
});
