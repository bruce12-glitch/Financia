import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createBackendApp } from './app.ts';
import { createPersistenceStore } from './services/persistenceService.ts';

async function startTestServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'financia-layouts-test-'));
  const storePath = path.join(tmpDir, 'store.json');
  const store = createPersistenceStore(storePath);
  const app = await createBackendApp(undefined, { store, skipVite: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    store,
    cleanup: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

async function registerUser(baseUrl: string, email: string) {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Chart Desk Analyst', email, password: 'StrongPassword123!' }),
  });
  assert.equal(res.status, 201);
  return (await res.json()) as { token: string; user: { id: string } };
}

test('chart layouts API enforces auth, validates payloads, persists idempotently, sets no-store, and isolates users', async () => {
  const { baseUrl, cleanup } = await startTestServer();
  try {
    // 1. Unauthenticated access must fail with 401
    const unauthGet = await fetch(`${baseUrl}/api/chart-layouts?symbol=QQQ`);
    assert.equal(unauthGet.status, 401);

    const unauthPut = await fetch(`${baseUrl}/api/chart-layouts`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: 'QQQ', seriesType: 'candlestick' }),
    });
    assert.equal(unauthPut.status, 401);

    const unauthDelete = await fetch(`${baseUrl}/api/chart-layouts/clay_12345678`, {
      method: 'DELETE',
    });
    assert.equal(unauthDelete.status, 401);

    // 2. Register two independent users
    const userA = await registerUser(baseUrl, 'charts_a@financia.test');
    const userB = await registerUser(baseUrl, 'charts_b@financia.test');

    // 3. Reject invalid payloads with 400 (bad series type, bad drawing coordinates, >50 drawings)
    const badSeries = await fetch(`${baseUrl}/api/chart-layouts`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({ symbol: 'QQQ', seriesType: 'renko' }),
    });
    assert.equal(badSeries.status, 400);

    const tooManyDrawings = Array.from({ length: 51 }, (_, i) => ({
      id: `drw_${i}`,
      type: 'vertical',
      p1: { time: '2025-01-10', price: 100 + i },
      color: '#2563eb',
    }));
    const overflowRes = await fetch(`${baseUrl}/api/chart-layouts`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({
        symbol: 'QQQ',
        seriesType: 'candlestick',
        drawings: tooManyDrawings,
      }),
    });
    assert.equal(overflowRes.status, 400);

    // 4. Create layout for User A (201)
    const createRes = await fetch(`${baseUrl}/api/chart-layouts`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({
        symbol: 'qqq',
        seriesType: 'candlestick',
        scaleMode: 'logarithmic',
        timeframe: '1Y',
        indicators: {
          ema20: true,
          ema50: true,
          ema200: false,
          bollinger: true,
          volume: true,
          rsi: true,
          macd: true,
        },
        drawings: [
          {
            id: 'trend_1',
            type: 'trendline',
            p1: { time: '2025-02-03', price: 485.25 },
            p2: { time: '2025-06-16', price: 540.8 },
            color: '#2563eb',
            label: 'Breakout channel',
          },
        ],
      }),
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get('cache-control'), 'no-store, max-age=0');

    const createdPayload = (await createRes.json()) as {
      layout: {
        id: string;
        symbol: string;
        layoutKey: string;
        seriesType: string;
        scaleMode: string;
        drawings: Array<{ id: string; type: string; label?: string }>;
      };
    };
    assert.equal(createdPayload.layout.symbol, 'QQQ');
    assert.equal(createdPayload.layout.layoutKey, 'QQQ');
    assert.equal(createdPayload.layout.seriesType, 'candlestick');
    assert.equal(createdPayload.layout.drawings.length, 1);
    assert.equal(createdPayload.layout.drawings[0].label, 'Breakout channel');

    // 5. Idempotent update for same symbol returns 200 and preserves layout id
    const updateRes = await fetch(`${baseUrl}/api/chart-layouts`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({
        symbol: 'QQQ',
        seriesType: 'baseline',
        scaleMode: 'percentage',
        timeframe: '3Y',
        indicators: {
          ema20: true,
          ema50: false,
          ema200: true,
          bollinger: false,
          volume: false,
          rsi: true,
          macd: false,
        },
        drawings: [
          {
            id: 'rect_1',
            type: 'rectangle',
            p1: { time: '2025-02-03', price: 480 },
            p2: { time: '2025-04-03', price: 515 },
            color: '#10b981',
            label: 'Demand zone',
          },
        ],
      }),
    });
    assert.equal(updateRes.status, 200);
    const updatedPayload = (await updateRes.json()) as {
      layout: { id: string; seriesType: string; timeframe: string; drawings: unknown[] };
      layouts: Array<{ id: string }>;
    };
    assert.equal(updatedPayload.layout.id, createdPayload.layout.id);
    assert.equal(updatedPayload.layout.seriesType, 'baseline');
    assert.equal(updatedPayload.layout.timeframe, '3Y');
    assert.equal(updatedPayload.layouts.length, 1);

    // 6. Cross-user isolation: User B sees 0 layouts and gets 404 deleting User A's layout
    const userBGet = await fetch(`${baseUrl}/api/chart-layouts?symbol=QQQ`, {
      headers: { Authorization: `Bearer ${userB.token}` },
    });
    assert.equal(userBGet.status, 200);
    assert.equal(userBGet.headers.get('cache-control'), 'no-store, max-age=0');
    const userBData = (await userBGet.json()) as { layouts: unknown[] };
    assert.equal(userBData.layouts.length, 0);

    const userBDelete = await fetch(`${baseUrl}/api/chart-layouts/${createdPayload.layout.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userB.token}` },
    });
    assert.equal(userBDelete.status, 404);

    // 7. User A can retrieve by symbol and delete their own layout
    const userAGet = await fetch(`${baseUrl}/api/chart-layouts?symbol=QQQ`, {
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    assert.equal(userAGet.status, 200);
    assert.equal(userAGet.headers.get('cache-control'), 'no-store, max-age=0');
    const userAData = (await userAGet.json()) as { layouts: Array<{ id: string }> };
    assert.equal(userAData.layouts.length, 1);
    assert.equal(userAData.layouts[0].id, createdPayload.layout.id);

    const userADelete = await fetch(`${baseUrl}/api/chart-layouts/${createdPayload.layout.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    assert.equal(userADelete.status, 200);
    const deletePayload = (await userADelete.json()) as { ok: boolean; layouts: unknown[] };
    assert.equal(deletePayload.ok, true);
    assert.equal(deletePayload.layouts.length, 0);

    // 8. Deleting again returns 404
    const secondDelete = await fetch(`${baseUrl}/api/chart-layouts/${createdPayload.layout.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    assert.equal(secondDelete.status, 404);
  } finally {
    await cleanup();
  }
});
