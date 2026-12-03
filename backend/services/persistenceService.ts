import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { AuthUser } from '../../frontend/utils/authEngine.ts';
import { PriceAlert } from '../../frontend/utils/alertEngine.ts';
import { HoldingNoteRecord } from '../../frontend/utils/holdingNotesEngine.ts';
import {
  buildChartLayoutKey,
  ChartLayoutRecord,
  MAX_LAYOUTS_PER_USER,
} from '../../frontend/utils/chartLayoutEngine.ts';
import {
  SCREENER_AST_LIMITS,
  ScreenerPresetRecord,
} from '../../frontend/utils/screenerQueryAst.ts';

export interface StoredAccountRecord {
  user: AuthUser;
  salt: string;
  passwordHash: string;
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
  inquiries: ResearchInquiry[];
}

const DEFAULT_WATCHLIST_TICKERS = ['GOLDBEES', 'PPFAS', 'NIFTYBEES', 'SBIGILT', 'HDFCCORP', 'LIQUIDBEES'];

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DEFAULT_STORE_PATH =
  process.env.FINANCIA_DB_PATH ||
  path.resolve(__dirname, '..', 'data', 'financia-db.json');

function createEmptyDb(): FinanciaDatabaseSchema {
  return {
    version: 1,
    accounts: {},
    alertsByUser: {},
    watchlistsByUser: {},
    holdingNotesByUser: {},
    chartLayoutsByUser: {},
    screenerPresetsByUser: {},
    inquiries: [],
  };
}

export function createPersistenceStore(filePath: string = DEFAULT_STORE_PATH) {
  let state: FinanciaDatabaseSchema = loadFromDisk(filePath);

  function loadFromDisk(targetPath: string): FinanciaDatabaseSchema {
    try {
      if (!fs.existsSync(targetPath)) {
        return createEmptyDb();
      }
      const raw = fs.readFileSync(targetPath, 'utf8');
      if (!raw.trim()) return createEmptyDb();
      const parsed = JSON.parse(raw) as Partial<FinanciaDatabaseSchema>;
      return {
        version: typeof parsed.version === 'number' ? parsed.version : 1,
        accounts: parsed.accounts && typeof parsed.accounts === 'object' ? parsed.accounts : {},
        alertsByUser:
          parsed.alertsByUser && typeof parsed.alertsByUser === 'object' ? parsed.alertsByUser : {},
        watchlistsByUser:
          parsed.watchlistsByUser && typeof parsed.watchlistsByUser === 'object'
            ? parsed.watchlistsByUser
            : {},
        holdingNotesByUser:
          parsed.holdingNotesByUser && typeof parsed.holdingNotesByUser === 'object'
            ? parsed.holdingNotesByUser
            : {},
        chartLayoutsByUser:
          parsed.chartLayoutsByUser && typeof parsed.chartLayoutsByUser === 'object'
            ? parsed.chartLayoutsByUser
            : {},
        screenerPresetsByUser:
          parsed.screenerPresetsByUser && typeof parsed.screenerPresetsByUser === 'object'
            ? parsed.screenerPresetsByUser
            : {},
        inquiries: Array.isArray(parsed.inquiries) ? parsed.inquiries : [],
      };
    } catch {
      return createEmptyDb();
    }
  }

  function flushToDisk(): void {
    try {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmpPath = `${filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmpPath, filePath);
    } catch {
      // Non-fatal in read-only environments; in-memory state stays intact
    }
  }

  return {
    filePath,
    reload(): FinanciaDatabaseSchema {
      state = loadFromDisk(filePath);
      return state;
    },

    // Accounts
    getAccount(email: string): StoredAccountRecord | undefined {
      return state.accounts[email];
    },
    hasAccount(email: string): boolean {
      return Object.prototype.hasOwnProperty.call(state.accounts, email);
    },
    setAccount(email: string, record: StoredAccountRecord): void {
      state.accounts[email] = record;
      flushToDisk();
    },
    listAccountCount(): number {
      return Object.keys(state.accounts).length;
    },

    // Price Alerts
    getUserAlerts(userId: string): PriceAlert[] {
      return [...(state.alertsByUser[userId] || [])];
    },
    addUserAlert(userId: string, alert: PriceAlert): PriceAlert[] {
      const existing = state.alertsByUser[userId] || [];
      const next = [alert, ...existing];
      state.alertsByUser[userId] = next;
      flushToDisk();
      return [...next];
    },
    updateUserAlert(
      userId: string,
      alertId: string,
      patch: Partial<
        Pick<PriceAlert, 'notificationsEnabled' | 'triggered' | 'targetPrice' | 'note' | 'priority'>
      >
    ): PriceAlert | null {
      const existing = state.alertsByUser[userId] || [];
      const idx = existing.findIndex((a) => a.id === alertId);
      if (idx === -1) return null;
      const updated: PriceAlert = { ...existing[idx], ...patch };
      state.alertsByUser[userId] = existing.map((item, i) => (i === idx ? updated : item));
      flushToDisk();
      return updated;
    },
    deleteUserAlert(userId: string, alertId: string): boolean {
      const existing = state.alertsByUser[userId] || [];
      const next = existing.filter((a) => a.id !== alertId);
      if (next.length === existing.length) return false;
      state.alertsByUser[userId] = next;
      flushToDisk();
      return true;
    },

    // Watchlists & Comparisons
    getUserWatchlist(userId: string): UserWatchlistState {
      const existing = state.watchlistsByUser[userId];
      if (existing) return { ...existing };
      return {
        primaryTicker: 'GOLDBEES',
        watchlistTickers: [...DEFAULT_WATCHLIST_TICKERS],
        comparisonTickers: [],
        updatedAt: new Date().toISOString(),
      };
    },
    setUserWatchlist(
      userId: string,
      input: Partial<Pick<UserWatchlistState, 'primaryTicker' | 'watchlistTickers' | 'comparisonTickers'>>
    ): UserWatchlistState {
      const current = this.getUserWatchlist(userId);
      const next: UserWatchlistState = {
        primaryTicker: (input.primaryTicker || current.primaryTicker).trim().toUpperCase() || 'GOLDBEES',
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
      state.watchlistsByUser[userId] = next;
      flushToDisk();
      return { ...next };
    },

    // Portfolio Holding Research Notes (User-scoped)
    getUserHoldingNotes(userId: string, fundCode?: string): HoldingNoteRecord[] {
      const notes = state.holdingNotesByUser[userId] || [];
      if (!fundCode) return [...notes];
      const normalizedFund = fundCode.trim().toUpperCase();
      return notes.filter((n) => n.fundCode === normalizedFund);
    },
    upsertUserHoldingNote(
      userId: string,
      input: Omit<HoldingNoteRecord, 'id' | 'createdAt' | 'updatedAt'> & { idGenerator: () => string }
    ): { note: HoldingNoteRecord; notes: HoldingNoteRecord[]; created: boolean } {
      const existing = state.holdingNotesByUser[userId] || [];
      const nowIso = new Date().toISOString();
      const match = existing.find((item) => item.holdingKey === input.holdingKey);

      const savedNote: HoldingNoteRecord = match
        ? {
            ...match,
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

      const next = [
        savedNote,
        ...existing.filter((item) => item.holdingKey !== savedNote.holdingKey),
      ].slice(0, 500);

      state.holdingNotesByUser[userId] = next;
      flushToDisk();
      return { note: savedNote, notes: [...next], created: !match };
    },
    deleteUserHoldingNote(userId: string, noteId: string): boolean {
      const existing = state.holdingNotesByUser[userId] || [];
      const next = existing.filter((item) => item.id !== noteId);
      if (next.length === existing.length) return false;
      state.holdingNotesByUser[userId] = next;
      flushToDisk();
      return true;
    },

    // Saved Chart Layouts (User-scoped, bounded to MAX_LAYOUTS_PER_USER)
    getUserChartLayouts(userId: string, symbol?: string): ChartLayoutRecord[] {
      const layouts = state.chartLayoutsByUser[userId] || [];
      if (!symbol) return [...layouts];
      const targetKey = buildChartLayoutKey(symbol);
      return layouts.filter((l) => l.layoutKey === targetKey);
    },
    upsertUserChartLayout(
      userId: string,
      input: Omit<ChartLayoutRecord, 'id' | 'createdAt' | 'updatedAt'> & { idGenerator: () => string }
    ): { layout: ChartLayoutRecord; layouts: ChartLayoutRecord[]; created: boolean } {
      const existing = state.chartLayoutsByUser[userId] || [];
      const nowIso = new Date().toISOString();
      const match = existing.find((item) => item.layoutKey === input.layoutKey);

      const savedLayout: ChartLayoutRecord = match
        ? {
            ...match,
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

      const next = [
        savedLayout,
        ...existing.filter((item) => item.layoutKey !== savedLayout.layoutKey),
      ].slice(0, MAX_LAYOUTS_PER_USER);

      state.chartLayoutsByUser[userId] = next;
      flushToDisk();
      return { layout: savedLayout, layouts: [...next], created: !match };
    },
    deleteUserChartLayout(userId: string, layoutId: string): boolean {
      const existing = state.chartLayoutsByUser[userId] || [];
      const next = existing.filter((item) => item.id !== layoutId);
      if (next.length === existing.length) return false;
      state.chartLayoutsByUser[userId] = next;
      flushToDisk();
      return true;
    },

    // Saved Screener Presets (User-scoped, bounded to SCREENER_AST_LIMITS.MAX_PRESETS_PER_USER)
    getUserScreenerPresets(userId: string): ScreenerPresetRecord[] {
      return [...(state.screenerPresetsByUser[userId] || [])];
    },
    upsertUserScreenerPreset(
      userId: string,
      input: Omit<ScreenerPresetRecord, 'id' | 'createdAt' | 'updatedAt'> & { idGenerator: () => string }
    ): { preset: ScreenerPresetRecord; presets: ScreenerPresetRecord[]; created: boolean } {
      const existing = state.screenerPresetsByUser[userId] || [];
      const nowIso = new Date().toISOString();
      const match = existing.find((item) => item.presetKey === input.presetKey);

      const savedPreset: ScreenerPresetRecord = match
        ? {
            ...match,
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

      const next = [
        savedPreset,
        ...existing.filter((item) => item.presetKey !== savedPreset.presetKey),
      ].slice(0, SCREENER_AST_LIMITS.MAX_PRESETS_PER_USER);

      state.screenerPresetsByUser[userId] = next;
      flushToDisk();
      return { preset: savedPreset, presets: [...next], created: !match };
    },
    deleteUserScreenerPreset(userId: string, presetId: string): boolean {
      const existing = state.screenerPresetsByUser[userId] || [];
      const next = existing.filter((item) => item.id !== presetId);
      if (next.length === existing.length) return false;
      state.screenerPresetsByUser[userId] = next;
      flushToDisk();
      return true;
    },

    // Research Inquiries
    addInquiry(inquiry: ResearchInquiry): ResearchInquiry {
      state.inquiries = [inquiry, ...state.inquiries].slice(0, 500);
      flushToDisk();
      return inquiry;
    },
    listUserInquiries(userId: string): ResearchInquiry[] {
      return state.inquiries.filter((item) => item.userId === userId);
    },
  };
}

export type PersistenceStore = ReturnType<typeof createPersistenceStore>;
export const financiaStore = createPersistenceStore(DEFAULT_STORE_PATH);
