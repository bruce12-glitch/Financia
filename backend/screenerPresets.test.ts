import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createBackendApp } from './app.ts';
import { createPersistenceStore } from './services/persistenceService.ts';
import { FinanciaMutualFundDatabase } from './catalog/database.ts';
import { CURATED_SCREENER_PRESETS } from '../frontend/utils/screenerQueryAst.ts';

async function startTestServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'financia-presets-test-'));
  const storePath = path.join(tmpDir, 'store.json');
  const dbPath = path.join(tmpDir, 'catalog.sqlite');
  const store = createPersistenceStore(storePath);
  const mfDb = new FinanciaMutualFundDatabase(dbPath);
  mfDb.seedFromScreenerUniverse();

  // Seed one stale_nav scheme and one quarantined scheme alongside live schemes
  const todayIso = new Date().toISOString().slice(0, 10);
  mfDb.upsertTerminalSchemes([
    {
      scheme_code: '999001',
      isin: 'INF999STALE01',
      isin2: null,
      scheme_name: 'Legacy Closed Interval Direct Growth Fund',
      amc: 'Legacy Asset Management',
      instrument_type: 'Mutual Fund',
      asset_class: 'Equity',
      sub_category: 'Flexi Cap',
      plan_type: 'Direct',
      option_type: 'Growth',
      nav: 112.45,
      nav_date: '2024-01-10',
      is_active: 1,
      fund_aum_cr: 1200,
      ter_direct: 0.35,
      ter_regular: 1.15,
      riskometer: 'Very High',
      benchmark: 'NIFTY 500 TRI',
      fund_managers: 'Desk',
      exit_load: 'Nil',
      inception_date: '2015-01-01',
      cagr_1y: 19.2,
      cagr_3y: 18.5,
      cagr_5y: 15.1,
      benchmark_3y: 13.8,
      sharpe: 1.25,
      max_drawdown: -11.4,
    },
    {
      scheme_code: '999002',
      isin: 'INF999QUARN02',
      isin2: null,
      scheme_name: 'Broken Segregated Portfolio Direct Growth',
      amc: 'Legacy Asset Management',
      instrument_type: 'Mutual Fund',
      asset_class: 'Equity',
      sub_category: 'Flexi Cap',
      plan_type: 'Direct',
      option_type: 'Growth',
      nav: 45.0,
      nav_date: todayIso,
      is_active: 1,
      fund_aum_cr: 500,
      ter_direct: 0.25,
      ter_regular: 0.95,
      riskometer: 'Very High',
      benchmark: 'NIFTY 500 TRI',
      fund_managers: 'Desk',
      exit_load: 'Nil',
      inception_date: '2015-01-01',
      cagr_1y: 25.0,
      cagr_3y: 24.0,
      cagr_5y: 20.0,
      benchmark_3y: 13.8,
      sharpe: 1.5,
      max_drawdown: -8.0,
    },
  ]);
  mfDb.runHygieneAudit();

  const app = await createBackendApp(undefined, {
    store,
    mfDb,
    skipVite: true,
    adminEmails: ['hygiene_admin@financia.test'],
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    store,
    mfDb,
    cleanup: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      mfDb.close();
      store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

async function registerUser(baseUrl: string, email: string) {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Quant Analyst', email, password: 'StrongPassword123!' }),
  });
  assert.equal(res.status, 201);
  return (await res.json()) as { token: string; user: { id: string } };
}

test('screener presets API enforces auth, validates AST, persists idempotently, sets no-store, and isolates users', async () => {
  const { baseUrl, cleanup } = await startTestServer();
  try {
    // 1. Unauthenticated requests rejected with 401
    assert.equal((await fetch(`${baseUrl}/api/screener-presets`)).status, 401);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/screener-presets`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Unauth', ast: CURATED_SCREENER_PRESETS[0].ast }),
        })
      ).status,
      401
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/screener-presets/spst_12345678`, { method: 'DELETE' })).status,
      401
    );

    const userA = await registerUser(baseUrl, 'screener_a@financia.test');
    const userB = await registerUser(baseUrl, 'screener_b@financia.test');

    // 2. Reject invalid AST payload (SQL injection field / depth > 3)
    const badRes = await fetch(`${baseUrl}/api/screener-presets`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({
        name: 'Bad Preset',
        ast: {
          id: 'g1',
          combinator: 'AND',
          rules: [{ id: 'r1', field: '1=1; DROP TABLE terminal_schemes;--', operator: 'eq', value: 1 }],
        },
      }),
    });
    assert.equal(badRes.status, 400);

    // 3. Create preset for User A (201) + Cache-Control: no-store
    const createRes = await fetch(`${baseUrl}/api/screener-presets`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({
        name: 'Core Compounders + Gold',
        description: 'Direct TER < 0.75% and 3Y CAGR > 15% OR Gold',
        ast: CURATED_SCREENER_PRESETS[0].ast,
        includeStale: false,
        sortBy: 'cagr_3y',
        sortDir: 'desc',
      }),
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get('cache-control'), 'no-store, max-age=0');
    const createdPayload = (await createRes.json()) as {
      preset: { id: string; presetKey: string; name: string; includeStale: boolean };
      presets: Array<{ id: string }>;
    };
    assert.equal(createdPayload.preset.presetKey, 'core_compounders_gold');
    assert.equal(createdPayload.presets.length, 1);

    // 4. Idempotent update with same name returns 200 and preserves preset id
    const updateRes = await fetch(`${baseUrl}/api/screener-presets`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({
        name: 'Core Compounders + Gold',
        description: 'Updated description',
        ast: CURATED_SCREENER_PRESETS[1].ast,
        includeStale: true,
        sortBy: 'sharpe',
        sortDir: 'desc',
      }),
    });
    assert.equal(updateRes.status, 200);
    const updatedPayload = (await updateRes.json()) as {
      preset: { id: string; includeStale: boolean; sortBy: string };
      presets: Array<{ id: string }>;
    };
    assert.equal(updatedPayload.preset.id, createdPayload.preset.id);
    assert.equal(updatedPayload.preset.includeStale, true);
    assert.equal(updatedPayload.preset.sortBy, 'sharpe');
    assert.equal(updatedPayload.presets.length, 1);

    // 5. Cross-user isolation: User B gets 0 presets and 404 when attempting to delete User A's preset
    const userBGet = await fetch(`${baseUrl}/api/screener-presets`, {
      headers: { Authorization: `Bearer ${userB.token}` },
    });
    assert.equal(userBGet.status, 200);
    assert.equal(userBGet.headers.get('cache-control'), 'no-store, max-age=0');
    const userBData = (await userBGet.json()) as { presets: unknown[] };
    assert.equal(userBData.presets.length, 0);

    const userBDelete = await fetch(`${baseUrl}/api/screener-presets/${createdPayload.preset.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userB.token}` },
    });
    assert.equal(userBDelete.status, 404);

    // 6. User A retrieves and deletes their preset; second delete returns 404
    const userAGet = await fetch(`${baseUrl}/api/screener-presets`, {
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    assert.equal(userAGet.status, 200);
    const userAData = (await userAGet.json()) as { presets: Array<{ id: string }> };
    assert.equal(userAData.presets.length, 1);

    const userADelete = await fetch(`${baseUrl}/api/screener-presets/${createdPayload.preset.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    assert.equal(userADelete.status, 200);

    const secondDelete = await fetch(`${baseUrl}/api/screener-presets/${createdPayload.preset.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    assert.equal(secondDelete.status, 404);
  } finally {
    await cleanup();
  }
});

test('SQLite screener AST endpoint executes nested (TER < 0.75 AND CAGR_3Y > 15) OR (Category == Gold) with safe hygiene filtering and whitelist override', async () => {
  const { baseUrl, cleanup } = await startTestServer();
  try {
    const nestedAst = {
      id: 'root_or',
      combinator: 'OR',
      rules: [
        {
          id: 'grp_equity',
          combinator: 'AND',
          rules: [
            { id: 'r_ter', field: 'ter_direct', operator: 'lt', value: 0.75 },
            { id: 'r_cagr', field: 'cagr_3y', operator: 'gt', value: 15 },
          ],
        },
        {
          id: 'r_gold',
          field: 'category',
          operator: 'eq',
          value: 'Gold',
        },
      ],
    };

    // 1. Default query excludes both stale_nav (999001) and quarantined (999002)
    const defaultRes = await fetch(`${baseUrl}/api/db/terminal/screener/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ast: nestedAst, sortBy: 'cagr_3y', sortDir: 'desc', limit: 100 }),
    });
    assert.equal(defaultRes.status, 200);
    const defaultData = (await defaultRes.json()) as {
      items: Array<{ scheme_code: string; hygiene_status: string; sub_category: string }>;
      totalCount: number;
      appliedHygieneFilter: string;
      queryTimeMs: number;
    };
    assert.equal(defaultData.appliedHygieneFilter, 'verified_live_only');
    assert.ok(defaultData.totalCount > 0, 'Expected matching verified live schemes');
    assert.ok(defaultData.items.every((item) => item.hygiene_status === 'verified_live'));
    assert.equal(defaultData.items.some((item) => item.scheme_code === '999001'), false);
    assert.equal(defaultData.items.some((item) => item.scheme_code === '999002'), false);

    // 2. includeStale: true includes 999001 (stale_nav) but NEVER includes 999002 (quarantined)
    const staleRes = await fetch(`${baseUrl}/api/db/terminal/screener/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ast: nestedAst, includeStale: true, limit: 100 }),
    });
    assert.equal(staleRes.status, 200);
    const staleData = (await staleRes.json()) as {
      items: Array<{ scheme_code: string; hygiene_status: string }>;
      appliedHygieneFilter: string;
    };
    assert.equal(staleData.appliedHygieneFilter, 'verified_and_stale');
    assert.equal(staleData.items.some((item) => item.scheme_code === '999001'), true);
    assert.equal(staleData.items.some((item) => item.scheme_code === '999002'), false);

    // 3. SQLi injection in sortBy is rejected cleanly with 400
    const sqliRes = await fetch(`${baseUrl}/api/db/terminal/screener/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ast: nestedAst,
        sortBy: 'cagr_3y DESC; DROP TABLE terminal_schemes;--',
      }),
    });
    assert.equal(sqliRes.status, 400);

    // 4. Hygiene summary exposes counts across all 3 tiers
    const summaryRes = await fetch(`${baseUrl}/api/db/hygiene/summary`);
    assert.equal(summaryRes.status, 200);
    const summary = (await summaryRes.json()) as {
      verifiedLive: number;
      staleNav: number;
      quarantined: number;
      whitelistedCount: number;
    };
    assert.ok(summary.verifiedLive > 0);
    assert.equal(summary.staleNav, 1);
    assert.equal(summary.quarantined, 1);

    // 5. Whitelist endpoints require authentication; authenticated PUT promotes 999001 -> verified_live
    const unauthWhitelist = await fetch(`${baseUrl}/api/db/hygiene/whitelist/999001`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Interval fund' }),
    });
    assert.equal(unauthWhitelist.status, 401);

    const nonAdmin = await registerUser(baseUrl, 'hygiene_viewer@financia.test');
    const forbiddenWhitelist = await fetch(`${baseUrl}/api/db/hygiene/whitelist/999001`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${nonAdmin.token}`,
      },
      body: JSON.stringify({ reason: 'Unauthorized attempt' }),
    });
    assert.equal(forbiddenWhitelist.status, 403);

    const analyst = await registerUser(baseUrl, 'hygiene_admin@financia.test');
    const whitelistPut = await fetch(`${baseUrl}/api/db/hygiene/whitelist/999001`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${analyst.token}`,
      },
      body: JSON.stringify({ reason: 'Approved interval scheme' }),
    });
    assert.equal(whitelistPut.status, 200);
    const putPayload = (await whitelistPut.json()) as {
      hygiene: { status: string; reason: string };
      summary: { staleNav: number; whitelistedCount: number };
    };
    assert.equal(putPayload.hygiene.status, 'verified_live');
    assert.equal(putPayload.hygiene.reason, 'Manually whitelisted');
    assert.equal(putPayload.summary.staleNav, 0);
    assert.equal(putPayload.summary.whitelistedCount, 1);

    // 6. Removing whitelist restores stale_nav classification
    const whitelistDel = await fetch(`${baseUrl}/api/db/hygiene/whitelist/999001`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${analyst.token}` },
    });
    assert.equal(whitelistDel.status, 200);
    const delPayload = (await whitelistDel.json()) as {
      hygiene: { status: string };
      summary: { staleNav: number };
    };
    assert.equal(delPayload.hygiene.status, 'stale_nav');
    assert.equal(delPayload.summary.staleNav, 1);
  } finally {
    await cleanup();
  }
});
