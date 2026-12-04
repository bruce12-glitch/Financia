import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { UserWorkspaceDb, type FinanciaDatabaseSchema } from './userWorkspaceDb.ts';
import { migrateJsonToSqlite } from '../scripts/migrateJsonToSqlite.ts';
import { backupWorkspaceDb } from '../scripts/backupWorkspaceDb.ts';
import { createPersistenceStore } from './persistenceService.ts';

function makeTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('UserWorkspaceDb configures WAL mode, synchronous NORMAL, busy_timeout 5000, foreign_keys ON, and STRICT tables', () => {
  const dir = makeTmpDir('financia-ws-pragmas-');
  const dbPath = path.join(dir, 'user_workspace.db');
  const ws = new UserWorkspaceDb(dbPath);
  try {
    const pragmas = ws.getPragmas();
    assert.equal(pragmas.journalMode.toLowerCase(), 'wal');
    assert.equal(pragmas.synchronous, 1); // NORMAL = 1
    assert.equal(pragmas.busyTimeout, 5000);
    assert.equal(pragmas.walAutocheckpoint, 1000);
    assert.equal(pragmas.foreignKeys, 1);

    // Verify STRICT type enforcement rejects wrong type on REAL column
    assert.throws(() => {
      ws.getRawDb()
        .prepare(
          `INSERT INTO alerts (
            id, user_id, ticker, company_name, target_price, current_price_at_set,
            condition, priority, notifications_enabled, note, created_at, triggered, sort_order
          ) VALUES ('a1','u1','PPFAS','Parag Parikh','NOT_A_NUMBER',80,'above','high',1,'','2026-01-01',0,0)`
        )
        .run();
    }, /cannot store TEXT value in REAL column/i);

    assert.equal(ws.verifyIntegrity(), true);
  } finally {
    ws.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('UserWorkspaceDb supports atomic CRUD across all 9 workspace tables and survives close/reopen', () => {
  const dir = makeTmpDir('financia-ws-crud-');
  const dbPath = path.join(dir, 'user_workspace.db');

  let ws = new UserWorkspaceDb(dbPath);
  try {
    ws.setAccount('analyst@financia.in', {
      user: {
        id: 'usr_1',
        name: 'Aarav Mehta',
        email: 'analyst@financia.in',
        provider: 'email',
        initials: 'AM',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      salt: 'salt123',
      passwordHash: 'hash456',
    });

    ws.addUserAlert('usr_1', {
      id: 'alt_1',
      ticker: 'PPFAS',
      companyName: 'Parag Parikh Flexi Cap',
      targetPrice: 85.5,
      currentPriceAtSet: 81.2,
      condition: 'above',
      priority: 'high',
      notificationsEnabled: true,
      note: 'Review SIP step-up',
      createdAt: '2026-01-02T00:00:00.000Z',
      triggered: false,
    });
    const updatedAlert = ws.updateUserAlert('usr_1', 'alt_1', { triggered: true });
    assert.equal(updatedAlert?.triggered, true);

    ws.setUserWatchlist('usr_1', {
      primaryTicker: 'PPFAS',
      watchlistTickers: ['PPFAS', 'NIFTYBEES', 'GOLDBEES'],
      comparisonTickers: ['NIFTYBEES'],
    });

    ws.upsertUserHoldingNote('usr_1', {
      fundCode: 'PPFAS',
      holdingKey: 'PPFAS:HDFCBANK',
      securityName: 'HDFC Bank Ltd',
      isin: 'INE040A01034',
      nseSymbol: 'HDFCBANK',
      noteText: 'Core compounder weight',
      stance: 'core',
      idGenerator: () => 'note_1',
    });

    ws.upsertUserChartLayout('usr_1', {
      symbol: 'PPFAS',
      layoutKey: 'PPFAS',
      seriesType: 'area',
      scaleMode: 'normal',
      timeframe: '1Y',
      indicators: {
        ema20: true,
        ema50: true,
        ema200: false,
        bollinger: false,
        volume: false,
        rsi: true,
        macd: false,
      },
      drawings: [],
      idGenerator: () => 'lay_1',
    });

    ws.upsertUserScreenerPreset('usr_1', {
      presetKey: 'high-sharpe',
      name: 'High Sharpe Core',
      description: 'Low TER + Sharpe > 1',
      ast: {
        id: 'grp_root',
        combinator: 'AND',
        rules: [{ id: 'r_1', field: 'sharpe', operator: 'gte', value: 1 }],
      },
      includeStale: false,
      sortBy: 'sharpe',
      sortDir: 'desc',
      idGenerator: () => 'pre_1',
    });

    ws.addUserPortfolioTransaction('usr_1', {
      id: 'tx_1',
      schemeCode: '122639',
      schemeName: 'Parag Parikh Flexi Cap Direct Growth',
      assetClass: 'Equity',
      type: 'sip',
      date: '2025-04-05',
      units: 123.4567,
      nav: 81.0001,
      amountInr: 10000,
      notes: 'Monthly SIP',
      createdAt: '2025-04-05T04:00:00.000Z',
    });

    ws.addInquiry({
      id: 'inq_1',
      userId: 'usr_1',
      name: 'Aarav Mehta',
      email: 'analyst@financia.in',
      phone: '+91-9000000000',
      message: 'Direct plan audit',
      status: 'received',
      createdAt: '2026-01-03T00:00:00.000Z',
    });

    ws.appendAuditEntry({
      id: 'aud_1',
      userId: 'usr_1',
      timestamp: '2026-01-03T00:01:00.000Z',
      event: 'portfolio_tx.create',
      maskedIp: '127.0.0.xxx',
      detail: 'Logged SIP for 122639',
      severity: 'info',
    });

    ws.close();

    // Reopen fresh handle and verify full durability
    ws = new UserWorkspaceDb(dbPath);
    const counts = ws.getRowCounts();
    assert.equal(counts.users, 1);
    assert.equal(counts.alerts, 1);
    assert.equal(counts.watchlists, 1);
    assert.equal(counts.holdingNotes, 1);
    assert.equal(counts.chartLayouts, 1);
    assert.equal(counts.screenerPresets, 1);
    assert.equal(counts.portfolioTransactions, 1);
    assert.equal(counts.inquiries, 1);
    assert.equal(counts.securityAuditLog, 1);

    const txs = ws.getUserPortfolioTransactions('usr_1', '122639');
    assert.equal(txs.length, 1);
    assert.equal(txs[0].units, 123.4567);
    assert.equal(txs[0].nav, 81.0001);
  } finally {
    ws.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('migrateJsonToSqlite is idempotent, creates .bak backup, and matches exact row counts', () => {
  const dir = makeTmpDir('financia-ws-migrate-');
  const jsonPath = path.join(dir, 'financia-db.json');
  const dbPath = path.join(dir, 'user_workspace.db');

  const seed: FinanciaDatabaseSchema = {
    version: 1,
    accounts: {
      'demo@financia.in': {
        user: {
          id: 'usr_demo',
          name: 'Demo User',
          email: 'demo@financia.in',
          provider: 'email',
          initials: 'DU',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
        salt: 's1',
        passwordHash: 'h1',
      },
    },
    alertsByUser: {
      usr_demo: [
        {
          id: 'al_1',
          ticker: 'GOLDBEES',
          companyName: 'Nippon India ETF Gold BeES',
          targetPrice: 70,
          currentPriceAtSet: 68,
          condition: 'above',
          priority: 'medium',
          notificationsEnabled: true,
          createdAt: '2026-01-02T00:00:00.000Z',
          triggered: false,
        },
      ],
    },
    watchlistsByUser: {
      usr_demo: {
        primaryTicker: 'GOLDBEES',
        watchlistTickers: ['GOLDBEES', 'PPFAS'],
        comparisonTickers: ['PPFAS'],
        updatedAt: '2026-01-02T00:00:00.000Z',
      },
    },
    holdingNotesByUser: {},
    chartLayoutsByUser: {},
    screenerPresetsByUser: {},
    portfolioLedgerByUser: {
      usr_demo: [
        {
          id: 'tx_demo_1',
          schemeCode: 'PPFAS',
          schemeName: 'Parag Parikh Flexi Cap',
          assetClass: 'Equity',
          type: 'lump_sum',
          date: '2025-06-15',
          units: 250.5,
          nav: 80.25,
          amountInr: 20102.63,
          createdAt: '2025-06-15T06:00:00.000Z',
        },
      ],
    },
    inquiries: [],
  };

  try {
    fs.writeFileSync(jsonPath, JSON.stringify(seed, null, 2), 'utf8');

    const first = migrateJsonToSqlite({ sourceJsonPath: jsonPath, targetDbPath: dbPath });
    assert.equal(first.migrated, true);
    assert.ok(first.backupJsonPath && fs.existsSync(first.backupJsonPath));
    assert.equal(first.rowCounts.users, 1);
    assert.equal(first.rowCounts.alerts, 1);
    assert.equal(first.rowCounts.watchlists, 1);
    assert.equal(first.rowCounts.portfolioTransactions, 1);

    // Re-running migration is idempotent (no duplicate rows)
    const second = migrateJsonToSqlite({
      sourceJsonPath: jsonPath,
      targetDbPath: dbPath,
      createBackup: false,
    });
    assert.equal(second.rowCounts.users, 1);
    assert.equal(second.rowCounts.alerts, 1);
    assert.equal(second.rowCounts.portfolioTransactions, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('backupWorkspaceDb uses online SQLite backup, verifies integrity_check=ok, and prunes old snapshots', async () => {
  const dir = makeTmpDir('financia-ws-backup-');
  const dbPath = path.join(dir, 'user_workspace.db');
  const backupDir = path.join(dir, 'backups');

  const store = createPersistenceStore(dbPath);
  try {
    store.addUserPortfolioTransaction('usr_bkp', {
      id: 'tx_bkp_1',
      schemeCode: 'NIFTYBEES',
      schemeName: 'Nippon India ETF Nifty 50 BeES',
      assetClass: 'Equity',
      type: 'sip',
      date: '2025-08-01',
      units: 36.4299,
      nav: 274.5,
      amountInr: 10000,
      createdAt: '2025-08-01T04:00:00.000Z',
    });
    store.close();

    // Seed 2 synthetic older snapshot files to verify retentionCount = 2 pruning
    fs.mkdirSync(backupDir, { recursive: true });
    fs.writeFileSync(path.join(backupDir, 'user_workspace_2025-01-01T00-00-00-000Z.db'), 'old1');
    fs.writeFileSync(path.join(backupDir, 'user_workspace_2025-01-02T00-00-00-000Z.db'), 'old2');

    const res = await backupWorkspaceDb({
      sourceDbPath: dbPath,
      backupDir,
      retentionCount: 2,
    });

    assert.equal(res.integrityOk, true);
    assert.ok(fs.existsSync(res.snapshotPath));
    assert.ok(res.sizeBytes > 0);
    assert.equal(res.retainedCount, 2);
    assert.equal(res.prunedFiles.length, 1);
    assert.equal(res.prunedFiles[0], 'user_workspace_2025-01-01T00-00-00-000Z.db');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
