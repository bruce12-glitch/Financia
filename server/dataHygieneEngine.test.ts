import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  classifySchemeHygiene,
  countBusinessDaysBetween,
  parseHygieneNavDate,
  resolveCatalogReferenceDate,
  runDataHygieneAudit,
} from './dataHygieneEngine.ts';

function createHygieneTestDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE terminal_schemes (
      scheme_code TEXT PRIMARY KEY,
      scheme_name TEXT NOT NULL,
      nav REAL NOT NULL DEFAULT 0,
      nav_date TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      sub_category TEXT
    );
    CREATE TABLE scheme_hygiene_status (
      scheme_code TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      reason TEXT NOT NULL,
      latest_nav_date TEXT,
      business_days_stale INTEGER NOT NULL DEFAULT 0,
      checked_at TEXT NOT NULL
    );
    CREATE TABLE scheme_hygiene_whitelist (
      scheme_code TEXT PRIMARY KEY,
      reason TEXT NOT NULL,
      added_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE data_quality_issues (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      issue_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      affected_count INTEGER NOT NULL DEFAULT 0,
      summary TEXT NOT NULL,
      detected_at TEXT NOT NULL
    );
  `);
  return db;
}

test('parses ISO, AMFI DD-MMM-YYYY, and DD-MM-YYYY dates accurately', () => {
  assert.equal(parseHygieneNavDate('2026-11-28'), '2026-11-28');
  assert.equal(parseHygieneNavDate('28-Nov-2026'), '2026-11-28');
  assert.equal(parseHygieneNavDate('05-03-2026'), '2026-03-05');
  assert.equal(parseHygieneNavDate('invalid-date'), null);
});

test('counts business days strictly excluding Saturdays and Sundays', () => {
  // Friday 2026-11-20 to Monday 2026-11-23 is 1 business day (Sat/Sun excluded)
  assert.equal(countBusinessDaysBetween('2026-11-20', '2026-11-23'), 1);
  // 2 full calendar weeks = 10 business days
  assert.equal(countBusinessDaysBetween('2026-11-02', '2026-11-16'), 10);
  // Same or future date = 0
  assert.equal(countBusinessDaysBetween('2026-11-25', '2026-11-25'), 0);
  assert.equal(countBusinessDaysBetween('2026-11-28', '2026-11-25'), 0);
});

test('classifies verified_live, stale_nav (>30 business days), quarantined, and manual whitelist overrides', () => {
  const refDate = '2026-11-30';

  const live = classifySchemeHygiene(
    { scheme_code: '122639', scheme_name: 'Parag Parikh Flexi Cap Direct Growth', nav: 84.12, nav_date: '27-Nov-2026', is_active: 1 },
    refDate
  );
  assert.equal(live.status, 'verified_live');
  assert.equal(live.business_days_stale, 1);

  // ~45 calendar days (~32 business days) -> stale_nav
  const stale = classifySchemeHygiene(
    { scheme_code: '119001', scheme_name: 'Legacy Debt Direct Growth', nav: 22.4, nav_date: '2026-10-12', is_active: 1 },
    refDate
  );
  assert.equal(stale.status, 'stale_nav');
  assert.ok(stale.business_days_stale > 30);

  // Manual whitelist overrides stale_nav -> verified_live with explicit reason
  const whitelisted = classifySchemeHygiene(
    { scheme_code: '119001', scheme_name: 'Legacy FMP Tranche IV', nav: 22.4, nav_date: '2026-10-12', is_active: 1 },
    refDate,
    { isWhitelisted: true, whitelistReason: 'Closed-ended FMP weekly NAV' }
  );
  assert.equal(whitelisted.status, 'verified_live');
  assert.equal(whitelisted.reason, 'Manually whitelisted');

  // Zero NAV -> quarantined
  const zeroNav = classifySchemeHygiene(
    { scheme_code: '900001', scheme_name: 'Broken Zero NAV Fund', nav: 0, nav_date: '2026-11-30', is_active: 1 },
    refDate
  );
  assert.equal(zeroNav.status, 'quarantined');

  // Segregated portfolio -> quarantined
  const segregated = classifySchemeHygiene(
    { scheme_code: '900002', scheme_name: 'Credit Risk Fund - Segregated Portfolio 1', nav: 1.45, nav_date: '2026-11-30', is_active: 1 },
    refDate
  );
  assert.equal(segregated.status, 'quarantined');
  assert.match(segregated.reason, /segregated/i);

  // Empty/malformed name -> quarantined
  const badName = classifySchemeHygiene(
    { scheme_code: '900003', scheme_name: '---', nav: 12.5, nav_date: '2026-11-30', is_active: 1 },
    refDate
  );
  assert.equal(badName.status, 'quarantined');
});

test('runDataHygieneAudit uses catalog max sync date (offline-safe), updates SQLite transactionally, and logs data_quality_issues', () => {
  const db = createHygieneTestDb();
  try {
    // Offline snapshot anchored at 2025-05-15 (must NOT mark everything stale vs current wall-clock 2026!)
    const insert = db.prepare(
      'INSERT INTO terminal_schemes (scheme_code, scheme_name, nav, nav_date, is_active, sub_category) VALUES (?, ?, ?, ?, ?, ?)'
    );
    insert.run('100001', 'Parag Parikh Flexi Cap Direct Growth', 82.4, '2025-05-15', 1, 'Flexi Cap');
    insert.run('100002', 'Nippon India ETF Gold BeES', 68.1, '2025-05-14', 1, 'Gold & Bullion');
    insert.run('100003', 'Stale Illiquid Income Fund', 19.2, '2025-03-20', 1, 'Debt');
    insert.run('100004', 'Whitelisted SGB Tranche VII', 6250.0, '2025-03-01', 1, 'Gold & Bullion');
    insert.run('100005', 'Franklin Credit - Segregated Portfolio 2', 2.1, '2025-05-15', 1, 'Debt');
    insert.run('100006', 'Zero Nav Broken Scheme', 0, '2025-05-15', 1, 'Equity');

    db.prepare(
      'INSERT INTO scheme_hygiene_whitelist (scheme_code, reason, added_by, created_at) VALUES (?, ?, ?, ?)'
    ).run('100004', 'Sovereign Gold Bond low-frequency NAV', 'admin@financia.test', '2025-05-15T00:00:00Z');

    const ref = resolveCatalogReferenceDate(
      db.prepare('SELECT nav_date, nav, is_active FROM terminal_schemes').all() as Array<{
        nav_date: string;
        nav: number;
        is_active: number;
      }>
    );
    assert.equal(ref, '2025-05-15');

    const report = runDataHygieneAudit(db);
    assert.equal(report.referenceDate, '2025-05-15');
    assert.equal(report.totalChecked, 6);
    assert.equal(report.verifiedLive, 3); // 100001, 100002, and whitelisted 100004
    assert.equal(report.staleNav, 1); // 100003
    assert.equal(report.quarantined, 2); // 100005, 100006
    assert.equal(report.whitelistedCount, 1);

    const statusRows = db
      .prepare('SELECT scheme_code, status, reason FROM scheme_hygiene_status ORDER BY scheme_code')
      .all() as Array<{ scheme_code: string; status: string; reason: string }>;
    assert.equal(statusRows.length, 6);
    assert.equal(statusRows.find((r) => r.scheme_code === '100004')?.status, 'verified_live');
    assert.equal(statusRows.find((r) => r.scheme_code === '100004')?.reason, 'Manually whitelisted');
    assert.equal(statusRows.find((r) => r.scheme_code === '100003')?.status, 'stale_nav');
    assert.equal(statusRows.find((r) => r.scheme_code === '100005')?.status, 'quarantined');

    const issues = db.prepare('SELECT issue_type, affected_count FROM data_quality_issues').all() as Array<{
      issue_type: string;
      affected_count: number;
    }>;
    assert.equal(issues.length, 2);
    assert.equal(issues.find((i) => i.issue_type === 'stale_nav')?.affected_count, 1);
    assert.equal(issues.find((i) => i.issue_type === 'quarantined_scheme')?.affected_count, 2);
  } finally {
    db.close();
  }
});
