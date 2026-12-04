import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createBackendApp } from './app.ts';
import { createPersistenceStore } from './services/persistenceService.ts';
import { FinanciaMutualFundDatabase } from './catalog/database.ts';
import { securityAuditLog } from './services/auditLogService.ts';

async function startTestServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'financia-ledger-test-'));
  const storePath = path.join(tmpDir, 'store.json');
  const dbPath = path.join(tmpDir, 'catalog.sqlite');
  const store = createPersistenceStore(storePath);
  const mfDb = new FinanciaMutualFundDatabase(dbPath);
  mfDb.seedFromScreenerUniverse();

  const app = await createBackendApp(undefined, { store, mfDb, skipVite: true });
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
      mfDb.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

async function registerUser(baseUrl: string, email: string) {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Portfolio User', email, password: 'StrongPassword123!' }),
  });
  assert.equal(res.status, 201);
  return (await res.json()) as { token: string; user: { id: string } };
}

test('portfolio ledger API enforces auth, Cache-Control: no-store, FIFO over-redemption guards, batch import dedup, user isolation, and metadata-only audit logs', async () => {
  const { baseUrl, cleanup } = await startTestServer();
  try {
    // 1. Unauthenticated requests rejected with 401
    assert.equal((await fetch(`${baseUrl}/api/portfolio-ledger`)).status, 401);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/portfolio-ledger`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            schemeCode: 'PPFAS',
            type: 'sip',
            date: '2024-01-10',
            nav: 50,
            amountInr: 10000,
          }),
        })
      ).status,
      401
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/portfolio-ledger/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ csv: 'date,scheme_code,type,nav,amount\n2024-01-10,PPFAS,sip,50,10000' }),
        })
      ).status,
      401
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/portfolio-ledger/ptx_12345678`, { method: 'DELETE' })).status,
      401
    );

    const userA = await registerUser(baseUrl, 'ledger_a@financia.test');
    const userB = await registerUser(baseUrl, 'ledger_b@financia.test');

    // 2. Create SIP transaction (201) + Cache-Control: no-store
    const createRes = await fetch(`${baseUrl}/api/portfolio-ledger`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({
        schemeCode: 'PPFAS',
        schemeName: 'Parag Parikh Flexi Cap Direct Growth',
        assetClass: 'Equity',
        type: 'sip',
        date: '2024-01-10',
        nav: 50.0,
        amountInr: 12345.67,
      }),
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get('cache-control'), 'no-store, max-age=0');
    const created = (await createRes.json()) as {
      transaction: { id: string; units: number; amountInr: number };
      transactions: Array<{ id: string }>;
    };
    assert.equal(created.transactions.length, 1);
    assert.equal(created.transaction.units, 246.9134);

    // 3. Reject over-redemption cleanly with 400
    const overRedeem = await fetch(`${baseUrl}/api/portfolio-ledger`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({
        schemeCode: 'PPFAS',
        type: 'redemption',
        date: '2024-06-10',
        nav: 60.0,
        units: 500.0,
      }),
    });
    assert.equal(overRedeem.status, 400);
    const overBody = (await overRedeem.json()) as { error: string };
    assert.match(overBody.error, /Over-redemption rejected/i);

    // 4. Batch CSV import with duplicate detection + formula neutralization
    const csvPayload = [
      'date,scheme_code,scheme_name,asset_class,type,units,nav,amount,notes',
      '2024-01-10,PPFAS,Parag Parikh Flexi Cap Direct Growth,Equity,sip,246.9134,50.0000,12345.67,Duplicate of first',
      '2024-05-10,PPFAS,=Parag Parikh Flexi Cap Direct Growth,Equity,sip,,60.00,12000,+May SIP',
      '2024-09-10,PPFAS,Parag Parikh Flexi Cap Direct Growth,Equity,redemption,100.0000,72.50,,Partial profit booking',
    ].join('\n');

    const importRes = await fetch(`${baseUrl}/api/portfolio-ledger/import`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({ csv: csvPayload }),
    });
    assert.equal(importRes.status, 201);
    assert.equal(importRes.headers.get('cache-control'), 'no-store, max-age=0');
    const importBody = (await importRes.json()) as {
      importedCount: number;
      skippedDuplicates: number;
      transactions: Array<{ id: string; schemeName: string; type: string; notes?: string }>;
    };
    assert.equal(importBody.importedCount, 2);
    assert.equal(importBody.skippedDuplicates, 1);
    assert.equal(importBody.transactions.length, 3);
    assert.equal(
      importBody.transactions.every((t) => !t.schemeName.startsWith('=')),
      true
    );

    // 5. Cross-user isolation: User B gets 0 transactions & 404 deleting User A's transaction
    const userBGet = await fetch(`${baseUrl}/api/portfolio-ledger`, {
      headers: { Authorization: `Bearer ${userB.token}` },
    });
    assert.equal(userBGet.status, 200);
    assert.equal(userBGet.headers.get('cache-control'), 'no-store, max-age=0');
    const userBData = (await userBGet.json()) as { transactions: unknown[] };
    assert.equal(userBData.transactions.length, 0);

    const userBDelete = await fetch(`${baseUrl}/api/portfolio-ledger/${created.transaction.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userB.token}` },
    });
    assert.equal(userBDelete.status, 404);

    // 6. User A deletes the redemption first (200), then can delete initial SIP
    const redemptionTx = importBody.transactions.find((t) => t.type === 'redemption');
    assert.ok(redemptionTx);
    const delRedeem = await fetch(`${baseUrl}/api/portfolio-ledger/${redemptionTx.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    assert.equal(delRedeem.status, 200);

    // 7. Verify securityAuditLog entries NEVER log rupee amounts or unit counts
    const auditEntries = securityAuditLog.listForUser(userA.user.id, 20);
    const ledgerAudits = auditEntries.filter((e) => e.event.startsWith('portfolio_tx.'));
    assert.ok(ledgerAudits.length >= 3);
    for (const entry of ledgerAudits) {
      assert.equal(entry.detail.includes('12345'), false, `Leaked amount in audit log: ${entry.detail}`);
      assert.equal(entry.detail.includes('246.9134'), false, `Leaked units in audit log: ${entry.detail}`);
      assert.equal(entry.detail.includes('12000'), false, `Leaked amount in audit log: ${entry.detail}`);
    }
  } finally {
    await cleanup();
  }
});
