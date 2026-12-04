import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createBackendApp } from './app.ts';
import { createPersistenceStore } from './services/persistenceService.ts';
import { FinanciaMutualFundDatabase, validateReadOnlySelectSql } from './catalogAdapter.ts';

async function startTestServer(options: { adminEmails?: string[] } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'financia-sql-sec-'));
  const wsPath = path.join(tmpDir, 'user_workspace.db');
  const catalogPath = path.join(tmpDir, 'catalog.sqlite');

  const store = createPersistenceStore(wsPath);
  const mfDb = new FinanciaMutualFundDatabase(catalogPath);
  mfDb.seedFromScreenerUniverse();
  mfDb.runHygieneAudit();

  const app = await createBackendApp(undefined, {
    store,
    mfDb,
    adminEmails: options.adminEmails ?? ['admin@financia.in'],
    skipVite: true,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
      mfDb.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

async function registerUser(
  baseUrl: string,
  email: string,
  name: string
): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password: 'StrongPassword#2026' }),
  });
  assert.equal(res.status, 201);
  const data = (await res.json()) as { token: string };
  return data.token;
}

test('validateReadOnlySelectSql allows clean SELECT and rejects dangerous statements', () => {
  assert.equal(validateReadOnlySelectSql('SELECT scheme_code, nav FROM terminal_schemes LIMIT 5').valid, true);
  assert.equal(validateReadOnlySelectSql('DELETE FROM terminal_schemes').valid, false);
  assert.equal(validateReadOnlySelectSql('PRAGMA table_info(terminal_schemes)').valid, false);
  assert.equal(validateReadOnlySelectSql('ATTACH DATABASE "/tmp/pwn.db" AS pwn').valid, false);
  assert.equal(validateReadOnlySelectSql('SELECT 1; DROP TABLE terminal_schemes').valid, false);
  assert.equal(validateReadOnlySelectSql('SELECT 1 -- trailing comment').valid, false);
  assert.equal(validateReadOnlySelectSql('SELECT /* inline */ 1').valid, false);
  assert.equal(validateReadOnlySelectSql('UPDATE terminal_schemes SET nav = 0').valid, false);
});

test('POST /api/db/query enforces 401 unauthenticated, 403 non-admin, and 200 read-only SELECT for admin', async () => {
  const ctx = await startTestServer({ adminEmails: ['admin@financia.in'] });
  try {
    // 1. Unauthenticated -> 401
    const unauth = await fetch(`${ctx.baseUrl}/api/db/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql: 'SELECT scheme_code FROM terminal_schemes LIMIT 5' }),
    });
    assert.equal(unauth.status, 401);

    // 2. Regular authenticated user -> 403
    const userToken = await registerUser(ctx.baseUrl, 'investor@financia.in', 'Regular Investor');
    const forbidden = await fetch(`${ctx.baseUrl}/api/db/query`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userToken}`,
      },
      body: JSON.stringify({ sql: 'SELECT scheme_code FROM terminal_schemes LIMIT 5' }),
    });
    assert.equal(forbidden.status, 403);

    // 3. Authorized admin -> 200 with rows <= 200
    const adminToken = await registerUser(ctx.baseUrl, 'admin@financia.in', 'Platform Admin');
    const okRes = await fetch(`${ctx.baseUrl}/api/db/query`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        sql: 'SELECT scheme_code, scheme_name, nav FROM terminal_schemes ORDER BY scheme_code ASC LIMIT 10',
      }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get('cache-control'), 'no-store');
    const payload = (await okRes.json()) as {
      rows: Array<Record<string, unknown>>;
      rowCount: number;
      maxRows: number;
      truncated: boolean;
    };
    assert.ok(payload.rowCount > 0 && payload.rowCount <= 10);
    assert.equal(payload.maxRows, 200);
    assert.equal(payload.rows.length, payload.rowCount);

    // 4. Dangerous payloads from admin -> 400
    const dangerousQueries = [
      'DELETE FROM terminal_schemes',
      'PRAGMA journal_mode = DELETE',
      'ATTACH DATABASE ":memory:" AS evil',
      'SELECT 1; DELETE FROM terminal_schemes',
      'SELECT scheme_code FROM terminal_schemes -- comment',
      'SELECT /* block */ scheme_code FROM terminal_schemes',
      'DROP TABLE terminal_schemes',
    ];

    for (const badSql of dangerousQueries) {
      const badRes = await fetch(`${ctx.baseUrl}/api/db/query`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ sql: badSql }),
      });
      assert.equal(badRes.status, 400, `Expected 400 for query: ${badSql}`);
    }

    // 5. Invalid table name returns sanitized 400 (does not leak sqlite error internals)
    const missingTableRes = await fetch(`${ctx.baseUrl}/api/db/query`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ sql: 'SELECT * FROM nonexistent_secret_table_xyz' }),
    });
    assert.equal(missingTableRes.status, 400);
    const errBody = (await missingTableRes.json()) as { error: string };
    assert.ok(!errBody.error.includes('nonexistent_secret_table_xyz'));
    assert.ok(!errBody.error.toLowerCase().includes('sqlite'));
  } finally {
    await ctx.close();
  }
});
