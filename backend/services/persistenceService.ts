import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { PriceAlert } from '../../frontend/utils/alertEngine.ts';
import type { HoldingNoteRecord } from '../../frontend/utils/holdingNotesEngine.ts';
import type { ChartLayoutRecord } from '../../frontend/utils/chartLayoutEngine.ts';
import type { ScreenerPresetRecord } from '../../frontend/utils/screenerQueryAst.ts';
import type { PortfolioTransaction } from '../../frontend/utils/portfolioLedgerEngine.ts';
import type { SecurityAuditEntry } from './auditLogService.ts';
import {
  DEFAULT_WORKSPACE_DB_PATH,
  type FinanciaDatabaseSchema,
  LEGACY_JSON_STORE_PATH,
  type PersistedIdempotencyRecord,
  type ResearchInquiry,
  type StoredAccountRecord,
  UserWorkspaceDb,
  type UserWatchlistState,
} from './userWorkspaceDb.ts';

export type {
  FinanciaDatabaseSchema,
  PersistedIdempotencyRecord,
  ResearchInquiry,
  StoredAccountRecord,
  UserWatchlistState,
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_STORE_PATH =
  process.env.FINANCIA_WORKSPACE_DB_PATH ||
  process.env.FINANCIA_DB_PATH ||
  DEFAULT_WORKSPACE_DB_PATH;

function resolveSqlitePath(inputPath: string): {
  sqlitePath: string;
  legacyJsonPath: string | null;
} {
  if (inputPath === ':memory:') {
    return { sqlitePath: ':memory:', legacyJsonPath: null };
  }
  const normalized = path.resolve(inputPath);
  if (normalized.endsWith('.json')) {
    return {
      sqlitePath: `${normalized}.sqlite`,
      legacyJsonPath: normalized,
    };
  }
  const isDefaultWorkspace =
    path.resolve(normalized) === path.resolve(DEFAULT_WORKSPACE_DB_PATH);
  return {
    sqlitePath: normalized,
    legacyJsonPath: isDefaultWorkspace ? LEGACY_JSON_STORE_PATH : null,
  };
}

function autoMigrateIfNeeded(db: UserWorkspaceDb, legacyJsonPath: string | null): void {
  if (!legacyJsonPath || !db.isEmpty()) return;
  try {
    if (!fs.existsSync(legacyJsonPath)) return;
    const raw = fs.readFileSync(legacyJsonPath, 'utf8').trim();
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<FinanciaDatabaseSchema>;
    db.importLegacySnapshot(parsed);
  } catch {
    // Non-fatal: workspace starts clean if legacy JSON is malformed
  }
}

export function createPersistenceStore(filePath: string = DEFAULT_STORE_PATH) {
  const { sqlitePath, legacyJsonPath } = resolveSqlitePath(filePath);
  const workspaceDb = new UserWorkspaceDb(sqlitePath);
  autoMigrateIfNeeded(workspaceDb, legacyJsonPath);

  return {
    filePath: sqlitePath,
    db: workspaceDb,

    reload(): FinanciaDatabaseSchema {
      return workspaceDb.exportSnapshot();
    },

    checkpointWal(mode: 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE' = 'RESTART') {
      return workspaceDb.checkpointWal(mode);
    },

    close(): void {
      workspaceDb.close();
    },

    // Accounts & Security Lifecycle
    getAccount(email: string): StoredAccountRecord | undefined {
      return workspaceDb.getAccount(email);
    },
    getAccountById(userId: string): StoredAccountRecord | undefined {
      return workspaceDb.getAccountById(userId);
    },
    hasAccount(email: string): boolean {
      return workspaceDb.hasAccount(email);
    },
    setAccount(email: string, record: StoredAccountRecord): void {
      workspaceDb.setAccount(email, record);
    },
    deleteUserAccount(userId: string): boolean {
      return workspaceDb.deleteUserAccount(userId);
    },
    recordFailedLoginAttempt(
      email: string,
      maxAttempts?: number,
      lockoutMs?: number,
      nowMs?: number
    ) {
      return workspaceDb.recordFailedLoginAttempt(email, maxAttempts, lockoutMs, nowMs);
    },
    resetFailedLoginAttempts(email: string): void {
      workspaceDb.resetFailedLoginAttempts(email);
    },
    incrementTokenVersion(userId: string): number {
      return workspaceDb.incrementTokenVersion(userId);
    },
    updateUserPassword(userId: string, newSalt: string, newPasswordHash: string): number {
      return workspaceDb.updateUserPassword(userId, newSalt, newPasswordHash);
    },
    revokeTokenJti(jti: string, expiresAtMs: number, nowMs?: number): void {
      workspaceDb.revokeTokenJti(jti, expiresAtMs, nowMs);
    },
    isTokenJtiRevoked(jti: string, nowMs?: number): boolean {
      return workspaceDb.isTokenJtiRevoked(jti, nowMs);
    },
    runInImmediateTransaction<T>(fn: () => T): T {
      return workspaceDb.runInImmediateTransaction(fn);
    },
    exportUserDataBundle(userId: string) {
      return workspaceDb.exportUserDataBundle(userId);
    },
    listAccountCount(): number {
      return workspaceDb.listAccountCount();
    },

    // Price Alerts
    getUserAlerts(userId: string): PriceAlert[] {
      return workspaceDb.getUserAlerts(userId);
    },
    addUserAlert(userId: string, alert: PriceAlert): PriceAlert[] {
      return workspaceDb.addUserAlert(userId, alert);
    },
    updateUserAlert(
      userId: string,
      alertId: string,
      patch: Partial<
        Pick<PriceAlert, 'notificationsEnabled' | 'triggered' | 'targetPrice' | 'note' | 'priority'>
      >
    ): PriceAlert | null {
      return workspaceDb.updateUserAlert(userId, alertId, patch);
    },
    deleteUserAlert(userId: string, alertId: string): boolean {
      return workspaceDb.deleteUserAlert(userId, alertId);
    },

    // Watchlists & Comparisons
    getUserWatchlist(userId: string): UserWatchlistState {
      return workspaceDb.getUserWatchlist(userId);
    },
    setUserWatchlist(
      userId: string,
      input: Partial<Pick<UserWatchlistState, 'primaryTicker' | 'watchlistTickers' | 'comparisonTickers'>>
    ): UserWatchlistState {
      return workspaceDb.setUserWatchlist(userId, input);
    },

    // Portfolio Holding Research Notes (User-scoped)
    getUserHoldingNotes(userId: string, fundCode?: string): HoldingNoteRecord[] {
      return workspaceDb.getUserHoldingNotes(userId, fundCode);
    },
    upsertUserHoldingNote(
      userId: string,
      input: Omit<HoldingNoteRecord, 'id' | 'createdAt' | 'updatedAt'> & { idGenerator: () => string }
    ): { note: HoldingNoteRecord; notes: HoldingNoteRecord[]; created: boolean } {
      return workspaceDb.upsertUserHoldingNote(userId, input);
    },
    deleteUserHoldingNote(userId: string, noteId: string): boolean {
      return workspaceDb.deleteUserHoldingNote(userId, noteId);
    },

    // Saved Chart Layouts (User-scoped)
    getUserChartLayouts(userId: string, symbol?: string): ChartLayoutRecord[] {
      return workspaceDb.getUserChartLayouts(userId, symbol);
    },
    upsertUserChartLayout(
      userId: string,
      input: Omit<ChartLayoutRecord, 'id' | 'createdAt' | 'updatedAt'> & { idGenerator: () => string }
    ): { layout: ChartLayoutRecord; layouts: ChartLayoutRecord[]; created: boolean } {
      return workspaceDb.upsertUserChartLayout(userId, input);
    },
    deleteUserChartLayout(userId: string, layoutId: string): boolean {
      return workspaceDb.deleteUserChartLayout(userId, layoutId);
    },

    // Saved Screener Presets (User-scoped)
    getUserScreenerPresets(userId: string): ScreenerPresetRecord[] {
      return workspaceDb.getUserScreenerPresets(userId);
    },
    upsertUserScreenerPreset(
      userId: string,
      input: Omit<ScreenerPresetRecord, 'id' | 'createdAt' | 'updatedAt'> & { idGenerator: () => string }
    ): { preset: ScreenerPresetRecord; presets: ScreenerPresetRecord[]; created: boolean } {
      return workspaceDb.upsertUserScreenerPreset(userId, input);
    },
    deleteUserScreenerPreset(userId: string, presetId: string): boolean {
      return workspaceDb.deleteUserScreenerPreset(userId, presetId);
    },

    // Portfolio Ledger Transactions (User-scoped)
    getUserPortfolioTransactions(userId: string, schemeCode?: string): PortfolioTransaction[] {
      return workspaceDb.getUserPortfolioTransactions(userId, schemeCode);
    },
    addUserPortfolioTransaction(userId: string, tx: PortfolioTransaction): PortfolioTransaction[] {
      return workspaceDb.addUserPortfolioTransaction(userId, tx);
    },
    importUserPortfolioTransactions(
      userId: string,
      newTxs: PortfolioTransaction[]
    ): PortfolioTransaction[] {
      return workspaceDb.importUserPortfolioTransactions(userId, newTxs);
    },
    deleteUserPortfolioTransaction(userId: string, txId: string): PortfolioTransaction | null {
      return workspaceDb.deleteUserPortfolioTransaction(userId, txId);
    },

    // Research Inquiries
    addInquiry(inquiry: ResearchInquiry): ResearchInquiry {
      return workspaceDb.addInquiry(inquiry);
    },
    listUserInquiries(userId: string): ResearchInquiry[] {
      return workspaceDb.listUserInquiries(userId);
    },

    // Persistent Security Audit Log
    appendAuditEntry(entry: SecurityAuditEntry): void {
      workspaceDb.appendAuditEntry(entry);
    },
    listAuditEntriesForUser(userId: string, limit = 20): SecurityAuditEntry[] {
      return workspaceDb.listAuditEntriesForUser(userId, limit);
    },
    listAuditEntriesForAdmin(limit = 40): SecurityAuditEntry[] {
      return workspaceDb.listAuditEntriesForAdmin(limit);
    },

    // Durable Idempotency Keys
    getIdempotencyRecord(
      userId: string,
      scope: string,
      key: string,
      nowMs?: number
    ): PersistedIdempotencyRecord | null {
      return workspaceDb.getIdempotencyRecord(userId, scope, key, nowMs);
    },
    saveIdempotencyRecord(record: PersistedIdempotencyRecord): void {
      workspaceDb.saveIdempotencyRecord(record);
    },
  };
}

export type PersistenceStore = ReturnType<typeof createPersistenceStore>;
export const financiaStore = createPersistenceStore(DEFAULT_STORE_PATH);
