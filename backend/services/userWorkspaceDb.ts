import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { AuthUser } from '../../frontend/utils/authEngine.ts';
import type { PriceAlert } from '../../frontend/utils/alertEngine.ts';
import type { HoldingNoteRecord } from '../../frontend/utils/holdingNotesEngine.ts';
import {
  buildChartLayoutKey,
  type ChartLayoutRecord,
  MAX_LAYOUTS_PER_USER,
} from '../../frontend/utils/chartLayoutEngine.ts';
import {
  SCREENER_AST_LIMITS,
  type ScreenerPresetRecord,
} from '../../frontend/utils/screenerQueryAst.ts';
import {
  PORTFOLIO_LEDGER_LIMITS,
  type PortfolioAssetClass,
  type PortfolioTransaction,
  type PortfolioTxType,
  sortTransactionsChronologically,
} from '../../frontend/utils/portfolioLedgerEngine.ts';
import type { SecurityAuditEntry } from './auditLogService.ts';

export interface StoredAccountRecord {
  user: AuthUser;
  salt: string;
  passwordHash: string;
  tokenVersion?: number;
  failedLoginAttempts?: number;
  lockedUntilMs?: number;
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export interface UserWatchlistState {
  primaryTicker: string;
  watchlistTickers: string[];
  comparisonTickers: string[];
  updatedAt: string;
}

export interface ResearchInquiry {
  id: string;
  userId: string | null;
  name: string;
  email: string;
  phone: string;
  message: string;
  status: 'received' | 'queued';
  createdAt: string;
}

export interface FinanciaDatabaseSchema {
  version: number;
  accounts: Record<string, StoredAccountRecord>;
  alertsByUser: Record<string, PriceAlert[]>;
  watchlistsByUser: Record<string, UserWatchlistState>;
  holdingNotesByUser: Record<string, HoldingNoteRecord[]>;
  chartLayoutsByUser: Record<string, ChartLayoutRecord[]>;
  screenerPresetsByUser: Record<string, ScreenerPresetRecord[]>;
  portfolioLedgerByUser: Record<string, PortfolioTransaction[]>;
  inquiries: ResearchInquiry[];
}

export interface WorkspaceRowCounts {
  users: number;
  alerts: number;
  watchlists: number;
  inquiries: number;
  holdingNotes: number;
  chartLayouts: number;
  screenerPresets: number;
  portfolioTransactions: number;
  securityAuditLog: number;
}

export interface WorkspacePragmaState {
  journalMode: string;
  synchronous: number;
  busyTimeout: number;
  walAutocheckpoint: number;
  foreignKeys: number;
}

export interface PersistedIdempotencyRecord {
  userId: string;
  scope: string;
  key: string;
  payloadHash: string;
  statusCode: number;
  responseJson: string;
  createdAtMs: number;
  expiresAtMs: number;
}

const DEFAULT_WATCHLIST_TICKERS = [
  'GOLDBEES',
  'PPFAS',
  'NIFTYBEES',
  'SBIGILT',
  'HDFCCORP',
  'LIQUIDBEES',
];

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_WORKSPACE_DB_PATH =
  process.env.FINANCIA_WORKSPACE_DB_PATH ||
  path.resolve(__dirname, '..', 'data', 'user_workspace.db');

export const LEGACY_JSON_STORE_PATH = path.resolve(__dirname, '..', 'data', 'financia-db.json');

export class UserWorkspaceDb {
  public readonly dbPath: string;
  private db: Database.Database;
  private closed = false;

  constructor(dbPath: string = DEFAULT_WORKSPACE_DB_PATH) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath);
    if (dbPath !== ':memory:') {
      try {
        fs.chmodSync(dbPath, 0o600);
      } catch {
        // Ignore on filesystems that do not support POSIX chmod
      }
    }
    this.configurePragmas();
    this.initSchema();
  }

  private configurePragmas(): void {
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.db.pragma('busy_timeout = 5000');
    this.db.pragma('wal_autocheckpoint = 1000');
    this.db.pragma('foreign_keys = ON');
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        provider TEXT NOT NULL,
        initials TEXT NOT NULL,
        created_at TEXT NOT NULL,
        salt TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'investor',
        token_version INTEGER NOT NULL DEFAULT 1,
        failed_login_attempts INTEGER NOT NULL DEFAULT 0,
        locked_until_ms INTEGER NOT NULL DEFAULT 0
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

      CREATE TABLE IF NOT EXISTS revoked_tokens (
        jti TEXT PRIMARY KEY,
        expires_at_ms INTEGER NOT NULL
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_revoked_tokens_expires
        ON revoked_tokens(expires_at_ms ASC);

      CREATE TABLE IF NOT EXISTS alerts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        ticker TEXT NOT NULL,
        company_name TEXT NOT NULL,
        target_price REAL NOT NULL,
        current_price_at_set REAL NOT NULL,
        condition TEXT NOT NULL,
        priority TEXT NOT NULL DEFAULT 'medium',
        notifications_enabled INTEGER NOT NULL DEFAULT 1,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        triggered INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_alerts_user_order ON alerts(user_id, sort_order ASC, created_at DESC);

      CREATE TABLE IF NOT EXISTS watchlists (
        user_id TEXT PRIMARY KEY,
        primary_ticker TEXT NOT NULL,
        watchlist_json TEXT NOT NULL,
        comparison_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS inquiries (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        phone TEXT NOT NULL,
        message TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_inquiries_user_created ON inquiries(user_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS holding_notes (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        fund_code TEXT NOT NULL,
        holding_key TEXT NOT NULL,
        security_name TEXT NOT NULL,
        isin TEXT,
        nse_symbol TEXT,
        note_text TEXT NOT NULL,
        stance TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, holding_key)
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_holding_notes_user_fund ON holding_notes(user_id, fund_code, updated_at DESC);

      CREATE TABLE IF NOT EXISTS chart_layouts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        layout_key TEXT NOT NULL,
        series_type TEXT NOT NULL,
        scale_mode TEXT NOT NULL,
        timeframe TEXT NOT NULL,
        indicators_json TEXT NOT NULL,
        drawings_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, layout_key)
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_chart_layouts_user_key ON chart_layouts(user_id, layout_key, updated_at DESC);

      CREATE TABLE IF NOT EXISTS screener_presets (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        preset_key TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        ast_json TEXT NOT NULL,
        include_stale INTEGER NOT NULL DEFAULT 0,
        sort_by TEXT NOT NULL,
        sort_dir TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, preset_key)
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_screener_presets_user_key ON screener_presets(user_id, preset_key, updated_at DESC);

      CREATE TABLE IF NOT EXISTS portfolio_transactions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        scheme_code TEXT NOT NULL,
        scheme_name TEXT NOT NULL,
        asset_class TEXT NOT NULL,
        tx_type TEXT NOT NULL,
        tx_date TEXT NOT NULL,
        units TEXT NOT NULL,
        nav TEXT NOT NULL,
        amount_inr TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_portfolio_tx_user_scheme_date
        ON portfolio_transactions(user_id, scheme_code, tx_date ASC, created_at ASC);

      CREATE TABLE IF NOT EXISTS security_audit_log (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        timestamp_utc TEXT NOT NULL,
        event TEXT NOT NULL,
        masked_ip TEXT NOT NULL,
        detail TEXT NOT NULL,
        severity TEXT NOT NULL
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_security_audit_user_ts
        ON security_audit_log(user_id, timestamp_utc DESC);

      CREATE TABLE IF NOT EXISTS idempotency_keys (
        user_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        response_json TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        PRIMARY KEY (user_id, scope, idempotency_key)
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_idempotency_expires
        ON idempotency_keys(expires_at_ms ASC);
    `);

    const userCols = new Set(
      (
        this.db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>
      ).map((c) => c.name)
    );
    if (!userCols.has('role')) {
      this.db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'investor'");
    }
    if (!userCols.has('token_version')) {
      this.db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1');
    }
    if (!userCols.has('failed_login_attempts')) {
      this.db.exec('ALTER TABLE users ADD COLUMN failed_login_attempts INTEGER NOT NULL DEFAULT 0');
    }
    if (!userCols.has('locked_until_ms')) {
      this.db.exec('ALTER TABLE users ADD COLUMN locked_until_ms INTEGER NOT NULL DEFAULT 0');
    }
  }

  public getRawDb(): Database.Database {
    return this.db;
  }

  public isClosed(): boolean {
    return this.closed;
  }

  public getPragmas(): WorkspacePragmaState {
    const journalMode = String(this.db.pragma('journal_mode', { simple: true }) ?? '');
    const synchronous = Number(this.db.pragma('synchronous', { simple: true }) ?? 0);
    const busyTimeout = Number(this.db.pragma('busy_timeout', { simple: true }) ?? 0);
    const walAutocheckpoint = Number(this.db.pragma('wal_autocheckpoint', { simple: true }) ?? 0);
    const foreignKeys = Number(this.db.pragma('foreign_keys', { simple: true }) ?? 0);
    return { journalMode, synchronous, busyTimeout, walAutocheckpoint, foreignKeys };
  }

  public checkpointWal(mode: 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE' = 'RESTART'): unknown {
    if (this.closed || this.dbPath === ':memory:') return null;
    try {
      return this.db.pragma(`wal_checkpoint(${mode})`);
    } catch {
      return null;
    }
  }

  public getWalSizeBytes(): number {
    if (this.dbPath === ':memory:') return 0;
    const walPath = `${this.dbPath}-wal`;
    try {
      return fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
    } catch {
      return 0;
    }
  }

  public async backupTo(destinationPath: string): Promise<void> {
    fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
    await this.db.backup(destinationPath);
  }

  public verifyIntegrity(): boolean {
    const rows = this.db.pragma('integrity_check') as Array<{ integrity_check: string }>;
    return rows.length === 1 && rows[0]?.integrity_check === 'ok';
  }

  public close(): void {
    if (this.closed) return;
    this.checkpointWal('RESTART');
    this.db.close();
    this.closed = true;
  }

  public getRowCounts(): WorkspaceRowCounts {
    const countOf = (table: string): number => {
      const row = this.db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as { cnt: number };
      return Number(row?.cnt ?? 0);
    };
    return {
      users: countOf('users'),
      alerts: countOf('alerts'),
      watchlists: countOf('watchlists'),
      inquiries: countOf('inquiries'),
      holdingNotes: countOf('holding_notes'),
      chartLayouts: countOf('chart_layouts'),
      screenerPresets: countOf('screener_presets'),
      portfolioTransactions: countOf('portfolio_transactions'),
      securityAuditLog: countOf('security_audit_log'),
    };
  }

  public isEmpty(): boolean {
    const c = this.getRowCounts();
    return (
      c.users === 0 &&
      c.alerts === 0 &&
      c.watchlists === 0 &&
      c.inquiries === 0 &&
      c.holdingNotes === 0 &&
      c.chartLayouts === 0 &&
      c.screenerPresets === 0 &&
      c.portfolioTransactions === 0
    );
  }

  public exportSnapshot(): FinanciaDatabaseSchema {
    const accounts: Record<string, StoredAccountRecord> = {};
    const userRows = this.db.prepare('SELECT * FROM users').all() as Array<{
      id: string;
      email: string;
      name: string;
      provider: AuthUser['provider'];
      initials: string;
      created_at: string;
      salt: string;
      password_hash: string;
    }>;
    for (const row of userRows) {
      accounts[row.email] = {
        user: {
          id: row.id,
          name: row.name,
          email: row.email,
          provider: row.provider,
          initials: row.initials,
          createdAt: row.created_at,
        },
        salt: row.salt,
        passwordHash: row.password_hash,
      };
    }

    const alertsByUser: Record<string, PriceAlert[]> = {};
    const alertRows = this.db
      .prepare('SELECT * FROM alerts ORDER BY sort_order ASC, created_at DESC')
      .all() as Array<Record<string, unknown>>;
    for (const row of alertRows) {
      const uid = String(row.user_id);
      if (!alertsByUser[uid]) alertsByUser[uid] = [];
      alertsByUser[uid].push(this.mapAlertRow(row));
    }

    const watchlistsByUser: Record<string, UserWatchlistState> = {};
    const watchlistRows = this.db.prepare('SELECT * FROM watchlists').all() as Array<{
      user_id: string;
      primary_ticker: string;
      watchlist_json: string;
      comparison_json: string;
      updated_at: string;
    }>;
    for (const row of watchlistRows) {
      watchlistsByUser[row.user_id] = {
        primaryTicker: row.primary_ticker,
        watchlistTickers: safeJsonParse<string[]>(row.watchlist_json, [...DEFAULT_WATCHLIST_TICKERS]),
        comparisonTickers: safeJsonParse<string[]>(row.comparison_json, []),
        updatedAt: row.updated_at,
      };
    }

    const holdingNotesByUser: Record<string, HoldingNoteRecord[]> = {};
    const noteRows = this.db
      .prepare('SELECT * FROM holding_notes ORDER BY updated_at DESC')
      .all() as Array<Record<string, unknown>>;
    for (const row of noteRows) {
      const uid = String(row.user_id);
      if (!holdingNotesByUser[uid]) holdingNotesByUser[uid] = [];
      holdingNotesByUser[uid].push(this.mapHoldingNoteRow(row));
    }

    const chartLayoutsByUser: Record<string, ChartLayoutRecord[]> = {};
    const layoutRows = this.db
      .prepare('SELECT * FROM chart_layouts ORDER BY updated_at DESC')
      .all() as Array<Record<string, unknown>>;
    for (const row of layoutRows) {
      const uid = String(row.user_id);
      if (!chartLayoutsByUser[uid]) chartLayoutsByUser[uid] = [];
      chartLayoutsByUser[uid].push(this.mapChartLayoutRow(row));
    }

    const screenerPresetsByUser: Record<string, ScreenerPresetRecord[]> = {};
    const presetRows = this.db
      .prepare('SELECT * FROM screener_presets ORDER BY updated_at DESC')
      .all() as Array<Record<string, unknown>>;
    for (const row of presetRows) {
      const uid = String(row.user_id);
      if (!screenerPresetsByUser[uid]) screenerPresetsByUser[uid] = [];
      screenerPresetsByUser[uid].push(this.mapScreenerPresetRow(row));
    }

    const portfolioLedgerByUser: Record<string, PortfolioTransaction[]> = {};
    const txRows = this.db
      .prepare('SELECT * FROM portfolio_transactions ORDER BY tx_date ASC, created_at ASC')
      .all() as Array<Record<string, unknown>>;
    for (const row of txRows) {
      const uid = String(row.user_id);
      if (!portfolioLedgerByUser[uid]) portfolioLedgerByUser[uid] = [];
      portfolioLedgerByUser[uid].push(this.mapPortfolioTxRow(row));
    }

    const inquiryRows = this.db
      .prepare('SELECT * FROM inquiries ORDER BY created_at DESC')
      .all() as Array<{
      id: string;
      user_id: string | null;
      name: string;
      email: string;
      phone: string;
      message: string;
      status: 'received' | 'queued';
      created_at: string;
    }>;
    const inquiries: ResearchInquiry[] = inquiryRows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      name: r.name,
      email: r.email,
      phone: r.phone,
      message: r.message,
      status: r.status,
      createdAt: r.created_at,
    }));

    return {
      version: 1,
      accounts,
      alertsByUser,
      watchlistsByUser,
      holdingNotesByUser,
      chartLayoutsByUser,
      screenerPresetsByUser,
      portfolioLedgerByUser,
      inquiries,
    };
  }

  /**
   * Idempotent single-transaction BEGIN IMMEDIATE import from legacy JSON schema.
   * Uses INSERT OR IGNORE and asserts row counts before committing.
   */
  public importLegacySnapshot(snapshot: Partial<FinanciaDatabaseSchema>): WorkspaceRowCounts {
    const accounts = snapshot.accounts && typeof snapshot.accounts === 'object' ? snapshot.accounts : {};
    const alertsByUser =
      snapshot.alertsByUser && typeof snapshot.alertsByUser === 'object' ? snapshot.alertsByUser : {};
    const watchlistsByUser =
      snapshot.watchlistsByUser && typeof snapshot.watchlistsByUser === 'object'
        ? snapshot.watchlistsByUser
        : {};
    const holdingNotesByUser =
      snapshot.holdingNotesByUser && typeof snapshot.holdingNotesByUser === 'object'
        ? snapshot.holdingNotesByUser
        : {};
    const chartLayoutsByUser =
      snapshot.chartLayoutsByUser && typeof snapshot.chartLayoutsByUser === 'object'
        ? snapshot.chartLayoutsByUser
        : {};
    const screenerPresetsByUser =
      snapshot.screenerPresetsByUser && typeof snapshot.screenerPresetsByUser === 'object'
        ? snapshot.screenerPresetsByUser
        : {};
    const portfolioLedgerByUser =
      snapshot.portfolioLedgerByUser && typeof snapshot.portfolioLedgerByUser === 'object'
        ? snapshot.portfolioLedgerByUser
        : {};
    const inquiries = Array.isArray(snapshot.inquiries) ? snapshot.inquiries : [];

    const tx = this.db.transaction(() => {
      const insertUser = this.db.prepare(`
        INSERT OR IGNORE INTO users (id, email, name, provider, initials, created_at, salt, password_hash)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const [emailKey, rec] of Object.entries(accounts)) {
        if (!rec?.user?.id) continue;
        insertUser.run(
          rec.user.id,
          rec.user.email || emailKey,
          rec.user.name || 'Investor',
          rec.user.provider || 'email',
          rec.user.initials || 'IN',
          rec.user.createdAt || new Date().toISOString(),
          rec.salt || '',
          rec.passwordHash || ''
        );
      }

      const insertAlert = this.db.prepare(`
        INSERT OR IGNORE INTO alerts (
          id, user_id, ticker, company_name, target_price, current_price_at_set,
          condition, priority, notifications_enabled, note, created_at, triggered, sort_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const [userId, alerts] of Object.entries(alertsByUser)) {
        if (!Array.isArray(alerts)) continue;
        alerts.forEach((a, idx) => {
          if (!a?.id) return;
          insertAlert.run(
            a.id,
            userId,
            a.ticker,
            a.companyName || a.ticker,
            Number(a.targetPrice) || 0,
            Number(a.currentPriceAtSet) || 0,
            a.condition || 'above',
            a.priority || 'medium',
            a.notificationsEnabled ? 1 : 0,
            a.note || '',
            a.createdAt || new Date().toISOString(),
            a.triggered ? 1 : 0,
            idx
          );
        });
      }

      const insertWatchlist = this.db.prepare(`
        INSERT OR IGNORE INTO watchlists (user_id, primary_ticker, watchlist_json, comparison_json, updated_at)
        VALUES (?, ?, ?, ?, ?)
      `);
      for (const [userId, wl] of Object.entries(watchlistsByUser)) {
        if (!wl) continue;
        insertWatchlist.run(
          userId,
          wl.primaryTicker || 'GOLDBEES',
          JSON.stringify(Array.isArray(wl.watchlistTickers) ? wl.watchlistTickers : DEFAULT_WATCHLIST_TICKERS),
          JSON.stringify(Array.isArray(wl.comparisonTickers) ? wl.comparisonTickers : []),
          wl.updatedAt || new Date().toISOString()
        );
      }

      const insertNote = this.db.prepare(`
        INSERT OR IGNORE INTO holding_notes (
          id, user_id, fund_code, holding_key, security_name, isin, nse_symbol,
          note_text, stance, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const [userId, notes] of Object.entries(holdingNotesByUser)) {
        if (!Array.isArray(notes)) continue;
        for (const n of notes) {
          if (!n?.id) continue;
          insertNote.run(
            n.id,
            userId,
            n.fundCode,
            n.holdingKey,
            n.securityName,
            n.isin ?? null,
            n.nseSymbol ?? null,
            n.noteText,
            n.stance,
            n.createdAt,
            n.updatedAt
          );
        }
      }

      const insertLayout = this.db.prepare(`
        INSERT OR IGNORE INTO chart_layouts (
          id, user_id, symbol, layout_key, series_type, scale_mode, timeframe,
          indicators_json, drawings_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const [userId, layouts] of Object.entries(chartLayoutsByUser)) {
        if (!Array.isArray(layouts)) continue;
        for (const l of layouts) {
          if (!l?.id) continue;
          insertLayout.run(
            l.id,
            userId,
            l.symbol,
            l.layoutKey,
            l.seriesType,
            l.scaleMode,
            l.timeframe,
            JSON.stringify(l.indicators ?? {}),
            JSON.stringify(Array.isArray(l.drawings) ? l.drawings : []),
            l.createdAt,
            l.updatedAt
          );
        }
      }

      const insertPreset = this.db.prepare(`
        INSERT OR IGNORE INTO screener_presets (
          id, user_id, preset_key, name, description, ast_json,
          include_stale, sort_by, sort_dir, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const [userId, presets] of Object.entries(screenerPresetsByUser)) {
        if (!Array.isArray(presets)) continue;
        for (const p of presets) {
          if (!p?.id) continue;
          insertPreset.run(
            p.id,
            userId,
            p.presetKey,
            p.name,
            p.description ?? '',
            JSON.stringify(p.ast),
            p.includeStale ? 1 : 0,
            p.sortBy,
            p.sortDir,
            p.createdAt,
            p.updatedAt
          );
        }
      }

      const insertPortfolioTx = this.db.prepare(`
        INSERT OR IGNORE INTO portfolio_transactions (
          id, user_id, scheme_code, scheme_name, asset_class, tx_type,
          tx_date, units, nav, amount_inr, notes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const [userId, txs] of Object.entries(portfolioLedgerByUser)) {
        if (!Array.isArray(txs)) continue;
        for (const t of txs) {
          if (!t?.id) continue;
          insertPortfolioTx.run(
            t.id,
            userId,
            t.schemeCode,
            t.schemeName,
            t.assetClass,
            t.type,
            t.date,
            String(t.units),
            String(t.nav),
            String(t.amountInr),
            t.notes ?? '',
            t.createdAt ?? new Date().toISOString()
          );
        }
      }

      const insertInquiry = this.db.prepare(`
        INSERT OR IGNORE INTO inquiries (id, user_id, name, email, phone, message, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const inq of inquiries) {
        if (!inq?.id) continue;
        insertInquiry.run(
          inq.id,
          inq.userId ?? null,
          inq.name,
          inq.email,
          inq.phone,
          inq.message,
          inq.status,
          inq.createdAt
        );
      }

      // Assert minimum expected row counts inside the same transaction before committing
      const counts = this.getRowCounts();
      const expectedUsers = Object.values(accounts).filter((r) => Boolean(r?.user?.id)).length;
      const expectedAlerts = Object.values(alertsByUser).reduce(
        (acc, arr) => acc + (Array.isArray(arr) ? arr.filter((x) => Boolean(x?.id)).length : 0),
        0
      );
      const expectedWatchlists = Object.keys(watchlistsByUser).length;
      const expectedNotes = Object.values(holdingNotesByUser).reduce(
        (acc, arr) => acc + (Array.isArray(arr) ? arr.filter((x) => Boolean(x?.id)).length : 0),
        0
      );
      const expectedLayouts = Object.values(chartLayoutsByUser).reduce(
        (acc, arr) => acc + (Array.isArray(arr) ? arr.filter((x) => Boolean(x?.id)).length : 0),
        0
      );
      const expectedPresets = Object.values(screenerPresetsByUser).reduce(
        (acc, arr) => acc + (Array.isArray(arr) ? arr.filter((x) => Boolean(x?.id)).length : 0),
        0
      );
      const expectedTxs = Object.values(portfolioLedgerByUser).reduce(
        (acc, arr) => acc + (Array.isArray(arr) ? arr.filter((x) => Boolean(x?.id)).length : 0),
        0
      );
      const expectedInquiries = inquiries.filter((x) => Boolean(x?.id)).length;

      if (
        counts.users < expectedUsers ||
        counts.alerts < expectedAlerts ||
        counts.watchlists < expectedWatchlists ||
        counts.holdingNotes < expectedNotes ||
        counts.chartLayouts < expectedLayouts ||
        counts.screenerPresets < expectedPresets ||
        counts.portfolioTransactions < expectedTxs ||
        counts.inquiries < expectedInquiries
      ) {
        throw new Error('SQLite workspace migration row-count verification failed; rolling back.');
      }

      return counts;
    });

    return tx.immediate();
  }

  // -------------------- Accounts & Security Lifecycle --------------------
  public getAccount(email: string): StoredAccountRecord | undefined {
    const row = this.db.prepare('SELECT * FROM users WHERE email = ?').get(email) as
      | {
          id: string;
          email: string;
          name: string;
          provider: AuthUser['provider'];
          initials: string;
          created_at: string;
          salt: string;
          password_hash: string;
          role?: string;
          token_version?: number;
          failed_login_attempts?: number;
          locked_until_ms?: number;
        }
      | undefined;
    if (!row) return undefined;
    return {
      user: {
        id: row.id,
        name: row.name,
        email: row.email,
        provider: row.provider,
        initials: row.initials,
        createdAt: row.created_at,
        role: row.role === 'admin' ? 'admin' : 'investor',
      },
      salt: row.salt,
      passwordHash: row.password_hash,
      tokenVersion: Number(row.token_version ?? 1),
      failedLoginAttempts: Number(row.failed_login_attempts ?? 0),
      lockedUntilMs: Number(row.locked_until_ms ?? 0),
    };
  }

  public getAccountById(userId: string): StoredAccountRecord | undefined {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as
      | {
          id: string;
          email: string;
          name: string;
          provider: AuthUser['provider'];
          initials: string;
          created_at: string;
          salt: string;
          password_hash: string;
          role?: string;
          token_version?: number;
          failed_login_attempts?: number;
          locked_until_ms?: number;
        }
      | undefined;
    if (!row) return undefined;
    return {
      user: {
        id: row.id,
        name: row.name,
        email: row.email,
        provider: row.provider,
        initials: row.initials,
        createdAt: row.created_at,
        role: row.role === 'admin' ? 'admin' : 'investor',
      },
      salt: row.salt,
      passwordHash: row.password_hash,
      tokenVersion: Number(row.token_version ?? 1),
      failedLoginAttempts: Number(row.failed_login_attempts ?? 0),
      lockedUntilMs: Number(row.locked_until_ms ?? 0),
    };
  }

  public hasAccount(email: string): boolean {
    const row = this.db.prepare('SELECT 1 AS found FROM users WHERE email = ?').get(email) as
      | { found: number }
      | undefined;
    return Boolean(row?.found);
  }

  public deleteUserAccount(userId: string): boolean {
    const tx = this.db.transaction(() => {
      const existing = this.db
        .prepare('SELECT id FROM users WHERE id = ?')
        .get(userId) as { id?: string } | undefined;
      if (!existing?.id) return false;

      const userOwnedTables = [
        'alerts',
        'watchlists',
        'holding_notes',
        'chart_layouts',
        'screener_presets',
        'portfolio_transactions',
        'idempotency_keys',
      ];
      for (const table of userOwnedTables) {
        this.db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(userId);
      }
      this.db
        .prepare(
          "UPDATE inquiries SET user_id = NULL, name = 'Deleted User', email = '', phone = '' WHERE user_id = ?"
        )
        .run(userId);
      this.db.prepare('UPDATE security_audit_log SET user_id = NULL WHERE user_id = ?').run(userId);
      this.db.prepare('DELETE FROM users WHERE id = ?').run(userId);
      return true;
    });
    return tx.immediate();
  }

  public setAccount(email: string, record: StoredAccountRecord): void {
    const role = record.user.role === 'admin' ? 'admin' : 'investor';
    const tokenVersion = Number.isInteger(record.tokenVersion) && (record.tokenVersion ?? 0) >= 1
      ? Number(record.tokenVersion)
      : 1;
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `
          INSERT INTO users (
            id, email, name, provider, initials, created_at, salt, password_hash,
            role, token_version, failed_login_attempts, locked_until_ms
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(email) DO UPDATE SET
            id = excluded.id,
            name = excluded.name,
            provider = excluded.provider,
            initials = excluded.initials,
            created_at = excluded.created_at,
            salt = excluded.salt,
            password_hash = excluded.password_hash,
            role = excluded.role,
            token_version = excluded.token_version
        `
        )
        .run(
          record.user.id,
          email,
          record.user.name,
          record.user.provider,
          record.user.initials,
          record.user.createdAt,
          record.salt,
          record.passwordHash,
          role,
          tokenVersion,
          Number(record.failedLoginAttempts ?? 0),
          Number(record.lockedUntilMs ?? 0)
        );
    });
    tx.immediate();
  }

  public recordFailedLoginAttempt(
    email: string,
    maxAttempts = 5,
    lockoutMs = 15 * 60 * 1000,
    nowMs = Date.now()
  ): { failedAttempts: number; lockedUntilMs: number; lockedNow: boolean } {
    const tx = this.db.transaction(() => {
      const row = this.db
        .prepare('SELECT failed_login_attempts, locked_until_ms FROM users WHERE email = ?')
        .get(email) as { failed_login_attempts: number; locked_until_ms: number } | undefined;
      if (!row) return { failedAttempts: 0, lockedUntilMs: 0, lockedNow: false };

      const priorAttempts =
        row.locked_until_ms > 0 && row.locked_until_ms <= nowMs ? 0 : Number(row.failed_login_attempts || 0);
      const nextAttempts = priorAttempts + 1;
      const lockedNow = nextAttempts >= maxAttempts;
      const nextLockedUntil = lockedNow ? nowMs + lockoutMs : 0;

      this.db
        .prepare('UPDATE users SET failed_login_attempts = ?, locked_until_ms = ? WHERE email = ?')
        .run(nextAttempts, nextLockedUntil, email);

      return { failedAttempts: nextAttempts, lockedUntilMs: nextLockedUntil, lockedNow };
    });
    return tx.immediate();
  }

  public resetFailedLoginAttempts(email: string): void {
    const tx = this.db.transaction(() => {
      this.db
        .prepare('UPDATE users SET failed_login_attempts = 0, locked_until_ms = 0 WHERE email = ?')
        .run(email);
    });
    tx.immediate();
  }

  public incrementTokenVersion(userId: string): number {
    const tx = this.db.transaction(() => {
      this.db
        .prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ?')
        .run(userId);
      const row = this.db
        .prepare('SELECT token_version FROM users WHERE id = ?')
        .get(userId) as { token_version: number } | undefined;
      return Number(row?.token_version ?? 1);
    });
    return tx.immediate();
  }

  public updateUserPassword(userId: string, newSalt: string, newPasswordHash: string): number {
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `
          UPDATE users
          SET salt = ?, password_hash = ?, token_version = token_version + 1,
              failed_login_attempts = 0, locked_until_ms = 0
          WHERE id = ?
        `
        )
        .run(newSalt, newPasswordHash, userId);
      const row = this.db
        .prepare('SELECT token_version FROM users WHERE id = ?')
        .get(userId) as { token_version: number } | undefined;
      return Number(row?.token_version ?? 1);
    });
    return tx.immediate();
  }

  public revokeTokenJti(jti: string, expiresAtMs: number, nowMs: number = Date.now()): void {
    if (!jti) return;
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM revoked_tokens WHERE expires_at_ms <= ?').run(nowMs);
      this.db
        .prepare('INSERT OR REPLACE INTO revoked_tokens (jti, expires_at_ms) VALUES (?, ?)')
        .run(jti, expiresAtMs);
    });
    tx.immediate();
  }

  public isTokenJtiRevoked(jti: string, nowMs: number = Date.now()): boolean {
    if (!jti) return false;
    const row = this.db
      .prepare('SELECT expires_at_ms FROM revoked_tokens WHERE jti = ?')
      .get(jti) as { expires_at_ms: number } | undefined;
    if (!row) return false;
    if (row.expires_at_ms <= nowMs) {
      this.db.prepare('DELETE FROM revoked_tokens WHERE jti = ?').run(jti);
      return false;
    }
    return true;
  }

  public runInImmediateTransaction<T>(fn: () => T): T {
    const tx = this.db.transaction(fn);
    return tx.immediate();
  }

  public exportUserDataBundle(userId: string) {
    const acct = this.getAccountById(userId);
    return {
      exportedAtUtc: new Date().toISOString(),
      account: acct ? acct.user : null,
      watchlist: this.getUserWatchlist(userId),
      alerts: this.getUserAlerts(userId),
      holdingNotes: this.getUserHoldingNotes(userId),
      chartLayouts: this.getUserChartLayouts(userId),
      screenerPresets: this.getUserScreenerPresets(userId),
      portfolioTransactions: this.getUserPortfolioTransactions(userId),
      inquiries: this.listUserInquiries(userId),
      recentAuditEvents: this.listAuditEntriesForUser(userId, 50),
    };
  }

  public listAccountCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  // -------------------- Price Alerts --------------------
  private mapAlertRow(row: Record<string, unknown>): PriceAlert {
    const alert: PriceAlert = {
      id: String(row.id),
      ticker: String(row.ticker),
      companyName: String(row.company_name),
      targetPrice: Number(row.target_price),
      currentPriceAtSet: Number(row.current_price_at_set),
      condition: row.condition === 'below' ? 'below' : 'above',
      priority: String(row.priority || 'medium') as PriceAlert['priority'],
      notificationsEnabled: Number(row.notifications_enabled) === 1,
      createdAt: String(row.created_at),
      triggered: Number(row.triggered) === 1,
    };
    const noteStr = String(row.note || '');
    if (noteStr) alert.note = noteStr;
    return alert;
  }

  public getUserAlerts(userId: string): PriceAlert[] {
    const rows = this.db
      .prepare('SELECT * FROM alerts WHERE user_id = ? ORDER BY sort_order ASC, created_at DESC')
      .all(userId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAlertRow(r));
  }

  public addUserAlert(userId: string, alert: PriceAlert): PriceAlert[] {
    const tx = this.db.transaction(() => {
      const minRow = this.db
        .prepare('SELECT COALESCE(MIN(sort_order), 0) AS min_order FROM alerts WHERE user_id = ?')
        .get(userId) as { min_order: number };
      const nextOrder = Number(minRow?.min_order ?? 0) - 1;
      this.db
        .prepare(
          `
          INSERT OR REPLACE INTO alerts (
            id, user_id, ticker, company_name, target_price, current_price_at_set,
            condition, priority, notifications_enabled, note, created_at, triggered, sort_order
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `
        )
        .run(
          alert.id,
          userId,
          alert.ticker,
          alert.companyName,
          alert.targetPrice,
          alert.currentPriceAtSet,
          alert.condition,
          alert.priority ?? 'medium',
          alert.notificationsEnabled ? 1 : 0,
          alert.note ?? '',
          alert.createdAt,
          alert.triggered ? 1 : 0,
          nextOrder
        );
      return this.getUserAlerts(userId);
    });
    return tx.immediate();
  }

  public updateUserAlert(
    userId: string,
    alertId: string,
    patch: Partial<
      Pick<PriceAlert, 'notificationsEnabled' | 'triggered' | 'targetPrice' | 'note' | 'priority'>
    >
  ): PriceAlert | null {
    const tx = this.db.transaction(() => {
      const existingRow = this.db
        .prepare('SELECT * FROM alerts WHERE user_id = ? AND id = ?')
        .get(userId, alertId) as Record<string, unknown> | undefined;
      if (!existingRow) return null;
      const existing = this.mapAlertRow(existingRow);
      const updated: PriceAlert = { ...existing, ...patch };
      this.db
        .prepare(
          `
          UPDATE alerts
          SET target_price = ?, priority = ?, notifications_enabled = ?, note = ?, triggered = ?
          WHERE user_id = ? AND id = ?
        `
        )
        .run(
          updated.targetPrice,
          updated.priority ?? 'medium',
          updated.notificationsEnabled ? 1 : 0,
          updated.note ?? '',
          updated.triggered ? 1 : 0,
          userId,
          alertId
        );
      return updated;
    });
    return tx.immediate();
  }

  public deleteUserAlert(userId: string, alertId: string): boolean {
    const tx = this.db.transaction(() => {
      const res = this.db
        .prepare('DELETE FROM alerts WHERE user_id = ? AND id = ?')
        .run(userId, alertId);
      return res.changes > 0;
    });
    return tx.immediate();
  }

  // -------------------- Watchlists & Comparisons --------------------
  public getUserWatchlist(userId: string): UserWatchlistState {
    const row = this.db.prepare('SELECT * FROM watchlists WHERE user_id = ?').get(userId) as
      | {
          primary_ticker: string;
          watchlist_json: string;
          comparison_json: string;
          updated_at: string;
        }
      | undefined;
    if (row) {
      return {
        primaryTicker: row.primary_ticker,
        watchlistTickers: safeJsonParse<string[]>(row.watchlist_json, [...DEFAULT_WATCHLIST_TICKERS]),
        comparisonTickers: safeJsonParse<string[]>(row.comparison_json, []),
        updatedAt: row.updated_at,
      };
    }
    return {
      primaryTicker: 'GOLDBEES',
      watchlistTickers: [...DEFAULT_WATCHLIST_TICKERS],
      comparisonTickers: [],
      updatedAt: new Date().toISOString(),
    };
  }

  public setUserWatchlist(
    userId: string,
    input: Partial<Pick<UserWatchlistState, 'primaryTicker' | 'watchlistTickers' | 'comparisonTickers'>>
  ): UserWatchlistState {
    const tx = this.db.transaction(() => {
      const current = this.getUserWatchlist(userId);
      const next: UserWatchlistState = {
        primaryTicker:
          (input.primaryTicker || current.primaryTicker).trim().toUpperCase() || 'GOLDBEES',
        watchlistTickers: Array.isArray(input.watchlistTickers)
          ? Array.from(
              new Set(
                input.watchlistTickers
                  .map((t) => String(t).trim().toUpperCase())
                  .filter((t) => /^[A-Z0-9.^]{1,12}$/.test(t))
              )
            ).slice(0, 12)
          : current.watchlistTickers,
        comparisonTickers: Array.isArray(input.comparisonTickers)
          ? Array.from(
              new Set(
                input.comparisonTickers
                  .map((t) => String(t).trim().toUpperCase())
                  .filter((t) => /^[A-Z0-9.^]{1,12}$/.test(t))
              )
            ).slice(0, 4)
          : current.comparisonTickers,
        updatedAt: new Date().toISOString(),
      };

      this.db
        .prepare(
          `
          INSERT INTO watchlists (user_id, primary_ticker, watchlist_json, comparison_json, updated_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            primary_ticker = excluded.primary_ticker,
            watchlist_json = excluded.watchlist_json,
            comparison_json = excluded.comparison_json,
            updated_at = excluded.updated_at
        `
        )
        .run(
          userId,
          next.primaryTicker,
          JSON.stringify(next.watchlistTickers),
          JSON.stringify(next.comparisonTickers),
          next.updatedAt
        );
      return next;
    });
    return tx.immediate();
  }

  // -------------------- Holding Notes --------------------
  private mapHoldingNoteRow(row: Record<string, unknown>): HoldingNoteRecord {
    return {
      id: String(row.id),
      fundCode: String(row.fund_code),
      holdingKey: String(row.holding_key),
      securityName: String(row.security_name),
      isin: row.isin ? String(row.isin) : null,
      nseSymbol: row.nse_symbol ? String(row.nse_symbol) : null,
      noteText: String(row.note_text),
      stance: String(row.stance) as HoldingNoteRecord['stance'],
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  public getUserHoldingNotes(userId: string, fundCode?: string): HoldingNoteRecord[] {
    const rows = fundCode
      ? (this.db
          .prepare(
            'SELECT * FROM holding_notes WHERE user_id = ? AND fund_code = ? ORDER BY updated_at DESC'
          )
          .all(userId, fundCode.trim().toUpperCase()) as Array<Record<string, unknown>>)
      : (this.db
          .prepare('SELECT * FROM holding_notes WHERE user_id = ? ORDER BY updated_at DESC')
          .all(userId) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapHoldingNoteRow(r));
  }

  public upsertUserHoldingNote(
    userId: string,
    input: Omit<HoldingNoteRecord, 'id' | 'createdAt' | 'updatedAt'> & { idGenerator: () => string }
  ): { note: HoldingNoteRecord; notes: HoldingNoteRecord[]; created: boolean } {
    const tx = this.db.transaction(() => {
      const nowIso = new Date().toISOString();
      const existingRow = this.db
        .prepare('SELECT * FROM holding_notes WHERE user_id = ? AND holding_key = ?')
        .get(userId, input.holdingKey) as Record<string, unknown> | undefined;

      const created = !existingRow;
      const savedNote: HoldingNoteRecord = existingRow
        ? {
            ...this.mapHoldingNoteRow(existingRow),
            fundCode: input.fundCode,
            securityName: input.securityName,
            isin: input.isin,
            nseSymbol: input.nseSymbol,
            noteText: input.noteText,
            stance: input.stance,
            updatedAt: nowIso,
          }
        : {
            id: input.idGenerator(),
            fundCode: input.fundCode,
            holdingKey: input.holdingKey,
            securityName: input.securityName,
            isin: input.isin,
            nseSymbol: input.nseSymbol,
            noteText: input.noteText,
            stance: input.stance,
            createdAt: nowIso,
            updatedAt: nowIso,
          };

      this.db
        .prepare(
          `
          INSERT INTO holding_notes (
            id, user_id, fund_code, holding_key, security_name, isin, nse_symbol,
            note_text, stance, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id, holding_key) DO UPDATE SET
            fund_code = excluded.fund_code,
            security_name = excluded.security_name,
            isin = excluded.isin,
            nse_symbol = excluded.nse_symbol,
            note_text = excluded.note_text,
            stance = excluded.stance,
            updated_at = excluded.updated_at
        `
        )
        .run(
          savedNote.id,
          userId,
          savedNote.fundCode,
          savedNote.holdingKey,
          savedNote.securityName,
          savedNote.isin ?? null,
          savedNote.nseSymbol ?? null,
          savedNote.noteText,
          savedNote.stance,
          savedNote.createdAt,
          savedNote.updatedAt
        );

      // Enforce 500-note cap per user
      this.db
        .prepare(
          `
          DELETE FROM holding_notes
          WHERE user_id = ? AND id NOT IN (
            SELECT id FROM holding_notes WHERE user_id = ? ORDER BY updated_at DESC LIMIT 500
          )
        `
        )
        .run(userId, userId);

      const notes = this.getUserHoldingNotes(userId);
      return { note: savedNote, notes, created };
    });
    return tx.immediate();
  }

  public deleteUserHoldingNote(userId: string, noteId: string): boolean {
    const tx = this.db.transaction(() => {
      const res = this.db
        .prepare('DELETE FROM holding_notes WHERE user_id = ? AND id = ?')
        .run(userId, noteId);
      return res.changes > 0;
    });
    return tx.immediate();
  }

  // -------------------- Saved Chart Layouts --------------------
  private mapChartLayoutRow(row: Record<string, unknown>): ChartLayoutRecord {
    return {
      id: String(row.id),
      symbol: String(row.symbol),
      layoutKey: String(row.layout_key),
      seriesType: String(row.series_type) as ChartLayoutRecord['seriesType'],
      scaleMode: String(row.scale_mode) as ChartLayoutRecord['scaleMode'],
      timeframe: String(row.timeframe) as ChartLayoutRecord['timeframe'],
      indicators: safeJsonParse<ChartLayoutRecord['indicators']>(String(row.indicators_json), {
        ema20: false,
        ema50: false,
        ema200: false,
        bollinger: false,
        volume: false,
        rsi: false,
        macd: false,
      }),
      drawings: safeJsonParse<ChartLayoutRecord['drawings']>(String(row.drawings_json), []),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  public getUserChartLayouts(userId: string, symbol?: string): ChartLayoutRecord[] {
    const rows = symbol
      ? (this.db
          .prepare(
            'SELECT * FROM chart_layouts WHERE user_id = ? AND layout_key = ? ORDER BY updated_at DESC'
          )
          .all(userId, buildChartLayoutKey(symbol)) as Array<Record<string, unknown>>)
      : (this.db
          .prepare('SELECT * FROM chart_layouts WHERE user_id = ? ORDER BY updated_at DESC')
          .all(userId) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapChartLayoutRow(r));
  }

  public upsertUserChartLayout(
    userId: string,
    input: Omit<ChartLayoutRecord, 'id' | 'createdAt' | 'updatedAt'> & { idGenerator: () => string }
  ): { layout: ChartLayoutRecord; layouts: ChartLayoutRecord[]; created: boolean } {
    const tx = this.db.transaction(() => {
      const nowIso = new Date().toISOString();
      const existingRow = this.db
        .prepare('SELECT * FROM chart_layouts WHERE user_id = ? AND layout_key = ?')
        .get(userId, input.layoutKey) as Record<string, unknown> | undefined;

      const created = !existingRow;
      const savedLayout: ChartLayoutRecord = existingRow
        ? {
            ...this.mapChartLayoutRow(existingRow),
            symbol: input.symbol,
            seriesType: input.seriesType,
            scaleMode: input.scaleMode,
            timeframe: input.timeframe,
            indicators: { ...input.indicators },
            drawings: [...input.drawings],
            updatedAt: nowIso,
          }
        : {
            id: input.idGenerator(),
            symbol: input.symbol,
            layoutKey: input.layoutKey,
            seriesType: input.seriesType,
            scaleMode: input.scaleMode,
            timeframe: input.timeframe,
            indicators: { ...input.indicators },
            drawings: [...input.drawings],
            createdAt: nowIso,
            updatedAt: nowIso,
          };

      this.db
        .prepare(
          `
          INSERT INTO chart_layouts (
            id, user_id, symbol, layout_key, series_type, scale_mode, timeframe,
            indicators_json, drawings_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id, layout_key) DO UPDATE SET
            symbol = excluded.symbol,
            series_type = excluded.series_type,
            scale_mode = excluded.scale_mode,
            timeframe = excluded.timeframe,
            indicators_json = excluded.indicators_json,
            drawings_json = excluded.drawings_json,
            updated_at = excluded.updated_at
        `
        )
        .run(
          savedLayout.id,
          userId,
          savedLayout.symbol,
          savedLayout.layoutKey,
          savedLayout.seriesType,
          savedLayout.scaleMode,
          savedLayout.timeframe,
          JSON.stringify(savedLayout.indicators),
          JSON.stringify(savedLayout.drawings),
          savedLayout.createdAt,
          savedLayout.updatedAt
        );

      this.db
        .prepare(
          `
          DELETE FROM chart_layouts
          WHERE user_id = ? AND id NOT IN (
            SELECT id FROM chart_layouts WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?
          )
        `
        )
        .run(userId, userId, MAX_LAYOUTS_PER_USER);

      const layouts = this.getUserChartLayouts(userId);
      return { layout: savedLayout, layouts, created };
    });
    return tx.immediate();
  }

  public deleteUserChartLayout(userId: string, layoutId: string): boolean {
    const tx = this.db.transaction(() => {
      const res = this.db
        .prepare('DELETE FROM chart_layouts WHERE user_id = ? AND id = ?')
        .run(userId, layoutId);
      return res.changes > 0;
    });
    return tx.immediate();
  }

  // -------------------- Saved Screener Presets --------------------
  private mapScreenerPresetRow(row: Record<string, unknown>): ScreenerPresetRecord {
    return {
      id: String(row.id),
      presetKey: String(row.preset_key),
      name: String(row.name),
      description: String(row.description),
      ast: safeJsonParse<ScreenerPresetRecord['ast']>(String(row.ast_json), {
        id: 'root',
        combinator: 'AND',
        rules: [],
      }),
      includeStale: Number(row.include_stale) === 1,
      sortBy: String(row.sort_by) as ScreenerPresetRecord['sortBy'],
      sortDir: String(row.sort_dir) as ScreenerPresetRecord['sortDir'],
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  public getUserScreenerPresets(userId: string): ScreenerPresetRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM screener_presets WHERE user_id = ? ORDER BY updated_at DESC')
      .all(userId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapScreenerPresetRow(r));
  }

  public upsertUserScreenerPreset(
    userId: string,
    input: Omit<ScreenerPresetRecord, 'id' | 'createdAt' | 'updatedAt'> & { idGenerator: () => string }
  ): { preset: ScreenerPresetRecord; presets: ScreenerPresetRecord[]; created: boolean } {
    const tx = this.db.transaction(() => {
      const nowIso = new Date().toISOString();
      const existingRow = this.db
        .prepare('SELECT * FROM screener_presets WHERE user_id = ? AND preset_key = ?')
        .get(userId, input.presetKey) as Record<string, unknown> | undefined;

      const created = !existingRow;
      const savedPreset: ScreenerPresetRecord = existingRow
        ? {
            ...this.mapScreenerPresetRow(existingRow),
            name: input.name,
            description: input.description,
            ast: input.ast,
            includeStale: input.includeStale,
            sortBy: input.sortBy,
            sortDir: input.sortDir,
            updatedAt: nowIso,
          }
        : {
            id: input.idGenerator(),
            presetKey: input.presetKey,
            name: input.name,
            description: input.description,
            ast: input.ast,
            includeStale: input.includeStale,
            sortBy: input.sortBy,
            sortDir: input.sortDir,
            createdAt: nowIso,
            updatedAt: nowIso,
          };

      this.db
        .prepare(
          `
          INSERT INTO screener_presets (
            id, user_id, preset_key, name, description, ast_json,
            include_stale, sort_by, sort_dir, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id, preset_key) DO UPDATE SET
            name = excluded.name,
            description = excluded.description,
            ast_json = excluded.ast_json,
            include_stale = excluded.include_stale,
            sort_by = excluded.sort_by,
            sort_dir = excluded.sort_dir,
            updated_at = excluded.updated_at
        `
        )
        .run(
          savedPreset.id,
          userId,
          savedPreset.presetKey,
          savedPreset.name,
          savedPreset.description,
          JSON.stringify(savedPreset.ast),
          savedPreset.includeStale ? 1 : 0,
          savedPreset.sortBy,
          savedPreset.sortDir,
          savedPreset.createdAt,
          savedPreset.updatedAt
        );

      this.db
        .prepare(
          `
          DELETE FROM screener_presets
          WHERE user_id = ? AND id NOT IN (
            SELECT id FROM screener_presets WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?
          )
        `
        )
        .run(userId, userId, SCREENER_AST_LIMITS.MAX_PRESETS_PER_USER);

      const presets = this.getUserScreenerPresets(userId);
      return { preset: savedPreset, presets, created };
    });
    return tx.immediate();
  }

  public deleteUserScreenerPreset(userId: string, presetId: string): boolean {
    const tx = this.db.transaction(() => {
      const res = this.db
        .prepare('DELETE FROM screener_presets WHERE user_id = ? AND id = ?')
        .run(userId, presetId);
      return res.changes > 0;
    });
    return tx.immediate();
  }

  // -------------------- Portfolio Ledger Transactions --------------------
  private mapPortfolioTxRow(row: Record<string, unknown>): PortfolioTransaction {
    const tx: PortfolioTransaction = {
      id: String(row.id),
      schemeCode: String(row.scheme_code),
      schemeName: String(row.scheme_name),
      assetClass: String(row.asset_class) as PortfolioAssetClass,
      type: String(row.tx_type) as PortfolioTxType,
      date: String(row.tx_date),
      units: Number(row.units),
      nav: Number(row.nav),
      amountInr: Number(row.amount_inr),
      createdAt: String(row.created_at),
    };
    const notesStr = String(row.notes || '');
    if (notesStr) tx.notes = notesStr;
    return tx;
  }

  public getUserPortfolioTransactions(userId: string, schemeCode?: string): PortfolioTransaction[] {
    const rows = schemeCode
      ? (this.db
          .prepare(
            'SELECT * FROM portfolio_transactions WHERE user_id = ? AND UPPER(scheme_code) = ? ORDER BY tx_date ASC, created_at ASC'
          )
          .all(userId, schemeCode.trim().toUpperCase()) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            'SELECT * FROM portfolio_transactions WHERE user_id = ? ORDER BY tx_date ASC, created_at ASC'
          )
          .all(userId) as Array<Record<string, unknown>>);
    return sortTransactionsChronologically(rows.map((r) => this.mapPortfolioTxRow(r)));
  }

  public addUserPortfolioTransaction(
    userId: string,
    txItem: PortfolioTransaction
  ): PortfolioTransaction[] {
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `
          INSERT OR REPLACE INTO portfolio_transactions (
            id, user_id, scheme_code, scheme_name, asset_class, tx_type,
            tx_date, units, nav, amount_inr, notes, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `
        )
        .run(
          txItem.id,
          userId,
          txItem.schemeCode,
          txItem.schemeName,
          txItem.assetClass,
          txItem.type,
          txItem.date,
          String(txItem.units),
          String(txItem.nav),
          String(txItem.amountInr),
          txItem.notes ?? '',
          txItem.createdAt ?? new Date().toISOString()
        );

      this.assertWithinTransactionCap(userId);
      return this.getUserPortfolioTransactions(userId);
    });
    return tx.immediate();
  }

  public importUserPortfolioTransactions(
    userId: string,
    newTxs: PortfolioTransaction[]
  ): PortfolioTransaction[] {
    const tx = this.db.transaction(() => {
      const stmt = this.db.prepare(
        `
        INSERT OR REPLACE INTO portfolio_transactions (
          id, user_id, scheme_code, scheme_name, asset_class, tx_type,
          tx_date, units, nav, amount_inr, notes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `
      );
      for (const t of newTxs) {
        stmt.run(
          t.id,
          userId,
          t.schemeCode,
          t.schemeName,
          t.assetClass,
          t.type,
          t.date,
          String(t.units),
          String(t.nav),
          String(t.amountInr),
          t.notes ?? '',
          t.createdAt ?? new Date().toISOString()
        );
      }
      this.assertWithinTransactionCap(userId);
      return this.getUserPortfolioTransactions(userId);
    });
    return tx.immediate();
  }

  private assertWithinTransactionCap(userId: string): void {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM portfolio_transactions WHERE user_id = ?')
      .get(userId) as { cnt: number };
    if (Number(row?.cnt ?? 0) > PORTFOLIO_LEDGER_LIMITS.MAX_TRANSACTIONS_PER_USER) {
      throw new Error(
        `Portfolio ledger limit reached (${PORTFOLIO_LEDGER_LIMITS.MAX_TRANSACTIONS_PER_USER} transactions max per account).`
      );
    }
  }

  public deleteUserPortfolioTransaction(
    userId: string,
    txId: string
  ): PortfolioTransaction | null {
    const tx = this.db.transaction(() => {
      const row = this.db
        .prepare('SELECT * FROM portfolio_transactions WHERE user_id = ? AND id = ?')
        .get(userId, txId) as Record<string, unknown> | undefined;
      if (!row) return null;
      this.db
        .prepare('DELETE FROM portfolio_transactions WHERE user_id = ? AND id = ?')
        .run(userId, txId);
      return this.mapPortfolioTxRow(row);
    });
    return tx.immediate();
  }

  // -------------------- Research Inquiries --------------------
  public addInquiry(inquiry: ResearchInquiry): ResearchInquiry {
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `
          INSERT OR REPLACE INTO inquiries (id, user_id, name, email, phone, message, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `
        )
        .run(
          inquiry.id,
          inquiry.userId ?? null,
          inquiry.name,
          inquiry.email,
          inquiry.phone,
          inquiry.message,
          inquiry.status,
          inquiry.createdAt
        );
      if (inquiry.userId) {
        this.db
          .prepare(
            `
            DELETE FROM inquiries
            WHERE user_id = ? AND id NOT IN (
              SELECT id FROM inquiries WHERE user_id = ? ORDER BY created_at DESC LIMIT 200
            )
          `
          )
          .run(inquiry.userId, inquiry.userId);
      } else {
        this.db
          .prepare(
            `
            DELETE FROM inquiries
            WHERE user_id IS NULL AND id NOT IN (
              SELECT id FROM inquiries WHERE user_id IS NULL ORDER BY created_at DESC LIMIT 500
            )
          `
          )
          .run();
      }
      return inquiry;
    });
    return tx.immediate();
  }

  public listUserInquiries(userId: string): ResearchInquiry[] {
    const rows = this.db
      .prepare('SELECT * FROM inquiries WHERE user_id = ? ORDER BY created_at DESC')
      .all(userId) as Array<{
      id: string;
      user_id: string | null;
      name: string;
      email: string;
      phone: string;
      message: string;
      status: 'received' | 'queued';
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      name: r.name,
      email: r.email,
      phone: r.phone,
      message: r.message,
      status: r.status,
      createdAt: r.created_at,
    }));
  }

  // -------------------- Security Audit Log --------------------
  public appendAuditEntry(entry: SecurityAuditEntry): void {
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `
          INSERT OR IGNORE INTO security_audit_log (
            id, user_id, timestamp_utc, event, masked_ip, detail, severity
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `
        )
        .run(
          entry.id,
          entry.userId ?? null,
          entry.timestamp,
          entry.event,
          entry.maskedIp,
          entry.detail,
          entry.severity
        );
      this.db
        .prepare(
          `
          DELETE FROM security_audit_log
          WHERE id NOT IN (
            SELECT id FROM security_audit_log ORDER BY timestamp_utc DESC LIMIT 5000
          )
        `
        )
        .run();
    });
    tx.immediate();
  }

  public listAuditEntriesForAdmin(limit = 40): SecurityAuditEntry[] {
    const safeLimit = Math.max(1, Math.min(100, limit));
    const rows = this.db
      .prepare('SELECT * FROM security_audit_log ORDER BY timestamp_utc DESC LIMIT ?')
      .all(safeLimit) as Array<{
      id: string;
      user_id: string | null;
      timestamp_utc: string;
      event: SecurityAuditEntry['event'];
      masked_ip: string;
      detail: string;
      severity: SecurityAuditEntry['severity'];
    }>;
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      timestamp: r.timestamp_utc,
      event: r.event,
      maskedIp: r.masked_ip,
      detail: r.detail,
      severity: r.severity,
    }));
  }

  public listAuditEntriesForUser(userId: string, limit = 20): SecurityAuditEntry[] {
    const safeLimit = Math.max(1, Math.min(100, limit));
    const rows = this.db
      .prepare(
        'SELECT * FROM security_audit_log WHERE user_id = ? ORDER BY timestamp_utc DESC LIMIT ?'
      )
      .all(userId, safeLimit) as Array<{
      id: string;
      user_id: string | null;
      timestamp_utc: string;
      event: SecurityAuditEntry['event'];
      masked_ip: string;
      detail: string;
      severity: SecurityAuditEntry['severity'];
    }>;
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      timestamp: r.timestamp_utc,
      event: r.event,
      maskedIp: r.masked_ip,
      detail: r.detail,
      severity: r.severity,
    }));
  }

  // -------------------- Durable Idempotency Keys --------------------
  public getIdempotencyRecord(
    userId: string,
    scope: string,
    key: string,
    nowMs: number = Date.now()
  ): PersistedIdempotencyRecord | null {
    const row = this.db
      .prepare(
        `
        SELECT user_id, scope, idempotency_key, payload_hash, status_code, response_json, created_at_ms, expires_at_ms
        FROM idempotency_keys
        WHERE user_id = ? AND scope = ? AND idempotency_key = ?
      `
      )
      .get(userId, scope, key) as
      | {
          user_id: string;
          scope: string;
          idempotency_key: string;
          payload_hash: string;
          status_code: number;
          response_json: string;
          created_at_ms: number;
          expires_at_ms: number;
        }
      | undefined;

    if (!row) return null;
    if (row.expires_at_ms <= nowMs) {
      this.db
        .prepare('DELETE FROM idempotency_keys WHERE user_id = ? AND scope = ? AND idempotency_key = ?')
        .run(userId, scope, key);
      return null;
    }

    return {
      userId: row.user_id,
      scope: row.scope,
      key: row.idempotency_key,
      payloadHash: row.payload_hash,
      statusCode: row.status_code,
      responseJson: row.response_json,
      createdAtMs: row.created_at_ms,
      expiresAtMs: row.expires_at_ms,
    };
  }

  public saveIdempotencyRecord(record: PersistedIdempotencyRecord): void {
    const tx = this.db.transaction(() => {
      this.db
        .prepare('DELETE FROM idempotency_keys WHERE expires_at_ms <= ?')
        .run(record.createdAtMs);
      this.db
        .prepare(
          `
          INSERT OR REPLACE INTO idempotency_keys (
            user_id, scope, idempotency_key, payload_hash, status_code, response_json, created_at_ms, expires_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `
        )
        .run(
          record.userId,
          record.scope,
          record.key,
          record.payloadHash,
          record.statusCode,
          record.responseJson,
          record.createdAtMs,
          record.expiresAtMs
        );
    });
    tx.immediate();
  }
}
