import { Router, type Request, type Response } from 'express';
import crypto from 'crypto';
import {
  type PriceAlert,
  validatePriceAlertInput,
} from '../../frontend/utils/alertEngine.ts';
import { normalizeAlertPriority } from '../../frontend/utils/alertSoundEngine.ts';
import {
  validateInquiryForm,
  validateTickerInput,
} from '../../frontend/utils/stockEngine.ts';
import { validateHoldingNoteInput } from '../../frontend/utils/holdingNotesEngine.ts';
import { validateChartLayoutInput } from '../../frontend/utils/chartLayoutEngine.ts';
import { validateScreenerPresetInput } from '../../frontend/utils/screenerQueryAst.ts';
import {
  buildTransactionFingerprint,
  evaluatePortfolioLedger,
  parsePortfolioCsv,
  PORTFOLIO_LEDGER_LIMITS,
  type PortfolioTransaction,
  type PortfolioTransactionInput,
  validatePortfolioTransactionInput,
} from '../../frontend/utils/portfolioLedgerEngine.ts';
import { getAuthenticatedUser } from '../services/authService.ts';
import { securityAuditLog } from '../services/auditLogService.ts';
import { extractClientIp } from '../middleware/securityMiddleware.ts';
import {
  financiaStore,
  type PersistenceStore,
  type ResearchInquiry,
} from '../services/persistenceService.ts';

export function createWorkspaceRouter(store: PersistenceStore = financiaStore): Router {
  const router = Router();

  // --- Price Alerts CRUD (Authenticated) ---
  router.get('/alerts', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to access saved alerts.' });
      return;
    }
    res.json({ alerts: store.getUserAlerts(user.id) });
  });

  router.post('/alerts', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to save price alerts.' });
      return;
    }

    const body = (req.body || {}) as {
      ticker?: string;
      companyName?: string;
      targetPrice?: number | string;
      currentPriceAtSet?: number;
      condition?: string;
      priority?: string;
      notificationsEnabled?: boolean;
      note?: string;
    };

    const tickerCheck = validateTickerInput(String(body.ticker || ''));
    if (!tickerCheck.valid) {
      res.status(400).json({ error: tickerCheck.error || 'Invalid ticker symbol.' });
      return;
    }

    const currentPrice = Number(body.currentPriceAtSet);
    const safeCurrentPrice = Number.isFinite(currentPrice) && currentPrice > 0 ? currentPrice : 100;
    const priceValidation = validatePriceAlertInput({
      targetPriceRaw: String(body.targetPrice ?? ''),
      currentPrice: safeCurrentPrice,
    });
    if (!priceValidation.valid || typeof priceValidation.parsedPrice !== 'number') {
      res.status(400).json({ error: priceValidation.error || 'Invalid target price.' });
      return;
    }

    const condition = body.condition === 'below' ? 'below' : 'above';
    const alert: PriceAlert = {
      id: `alrt_${crypto.randomUUID().slice(0, 10)}`,
      ticker: tickerCheck.normalized,
      companyName: String(body.companyName || `${tickerCheck.normalized} Holdings`).trim().slice(0, 80),
      targetPrice: priceValidation.parsedPrice,
      currentPriceAtSet: safeCurrentPrice,
      condition,
      priority: normalizeAlertPriority(body.priority),
      notificationsEnabled: body.notificationsEnabled !== false,
      note: typeof body.note === 'string' ? body.note.trim().slice(0, 200) : undefined,
      createdAt: new Date().toISOString(),
      triggered: false,
    };

    const alerts = store.addUserAlert(user.id, alert);
    securityAuditLog.record({
      event: 'alerts.create',
      userId: user.id,
      rawIp: extractClientIp(req),
      detail: `Created ${alert.priority} alert for ${alert.ticker} (${alert.condition} ${alert.targetPrice})`,
    });
    res.status(201).json({ alert, alerts });
  });

  router.patch('/alerts/:id', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to update alerts.' });
      return;
    }

    const alertId = String(req.params.id || '').trim();
    if (!/^[A-Za-z0-9_-]{3,64}$/.test(alertId)) {
      res.status(400).json({ error: 'Invalid alert id.' });
      return;
    }
    const body = (req.body || {}) as {
      notificationsEnabled?: boolean;
      triggered?: boolean;
      targetPrice?: number;
      note?: string;
      priority?: string;
    };

    const patch: Partial<
      Pick<PriceAlert, 'notificationsEnabled' | 'triggered' | 'targetPrice' | 'note' | 'priority'>
    > = {};
    if (typeof body.notificationsEnabled === 'boolean') {
      patch.notificationsEnabled = body.notificationsEnabled;
    }
    if (typeof body.triggered === 'boolean') {
      patch.triggered = body.triggered;
    }
    if (body.targetPrice !== undefined) {
      if (
        typeof body.targetPrice !== 'number' ||
        !Number.isFinite(body.targetPrice) ||
        body.targetPrice <= 0 ||
        body.targetPrice > 10_000_000
      ) {
        res.status(400).json({ error: 'targetPrice must be a finite number between 0 and 10,000,000.' });
        return;
      }
      patch.targetPrice = Number(body.targetPrice.toFixed(4));
    }
    if (typeof body.note === 'string') {
      patch.note = body.note.trim().slice(0, 200);
    }
    if (typeof body.priority === 'string') {
      patch.priority = normalizeAlertPriority(body.priority);
    }

    const updated = store.updateUserAlert(user.id, alertId, patch);
    if (!updated) {
      res.status(404).json({ error: 'Alert not found.' });
      return;
    }
    res.json({ alert: updated });
  });

  router.delete('/alerts/:id', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to delete alerts.' });
      return;
    }

    const alertId = String(req.params.id || '').trim();
    const removed = store.deleteUserAlert(user.id, alertId);
    if (!removed) {
      res.status(404).json({ error: 'Alert not found.' });
      return;
    }
    securityAuditLog.record({
      event: 'alerts.delete',
      userId: user.id,
      rawIp: extractClientIp(req),
      detail: `Deleted price alert ${alertId}`,
    });
    res.json({ ok: true, alerts: store.getUserAlerts(user.id) });
  });

  // --- Watchlist & Side-by-Side Comparison Tickers (Authenticated) ---
  router.get('/watchlist', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to access saved watchlist.' });
      return;
    }
    res.json({ watchlist: store.getUserWatchlist(user.id) });
  });

  router.put('/watchlist', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to update watchlist.' });
      return;
    }

    const body = (req.body || {}) as {
      primaryTicker?: string;
      watchlistTickers?: unknown;
      comparisonTickers?: unknown;
    };

    if (body.primaryTicker !== undefined) {
      const check = validateTickerInput(String(body.primaryTicker));
      if (!check.valid) {
        res.status(400).json({ error: check.error || 'Invalid primary ticker.' });
        return;
      }
    }

    const watchlist = store.setUserWatchlist(user.id, {
      primaryTicker: typeof body.primaryTicker === 'string' ? body.primaryTicker : undefined,
      watchlistTickers: Array.isArray(body.watchlistTickers)
        ? body.watchlistTickers.map(String)
        : undefined,
      comparisonTickers: Array.isArray(body.comparisonTickers)
        ? body.comparisonTickers.map(String)
        : undefined,
    });
    securityAuditLog.record({
      event: 'watchlist.update',
      userId: user.id,
      rawIp: extractClientIp(req),
      detail: `Updated watchlist (${watchlist.watchlistTickers.length} saved, primary ${watchlist.primaryTicker || 'none'})`,
    });
    res.json({ watchlist });
  });

  // --- Institutional Research Inquiries ---
  router.post('/inquiries', (req, res) => {
    const body = (req.body || {}) as {
      name?: string;
      email?: string;
      phone?: string;
      message?: string;
    };

    const validation = validateInquiryForm({
      name: String(body.name || ''),
      email: String(body.email || ''),
      phone: String(body.phone || ''),
      message: String(body.message || ''),
    });

    if (!validation.valid) {
      const firstErr =
        validation.errors.name ||
        validation.errors.email ||
        validation.errors.phone ||
        validation.errors.message ||
        'Invalid inquiry fields.';
      res.status(400).json({ error: firstErr, fieldErrors: validation.errors });
      return;
    }

    const user = getAuthenticatedUser(req, store);
    const inquiry: ResearchInquiry = {
      id: `inq_${crypto.randomUUID().slice(0, 10)}`,
      userId: user?.id || null,
      name: String(body.name).trim().slice(0, 100),
      email: String(body.email).trim().slice(0, 160),
      phone: String(body.phone).trim().slice(0, 40),
      message: String(body.message).trim().slice(0, 2000),
      status: 'received',
      createdAt: new Date().toISOString(),
    };

    store.addInquiry(inquiry);
    res.status(201).json({ inquiry });
  });

  router.get('/inquiries', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to list inquiries.' });
      return;
    }
    res.json({ inquiries: store.listUserInquiries(user.id) });
  });

  // --- Portfolio Holding Research Notes (Authenticated, User-Scoped) ---
  router.get('/holding-notes', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to access holding notes.' });
      return;
    }
    const rawFundCode = typeof req.query.fundCode === 'string' ? req.query.fundCode.trim() : '';
    if (rawFundCode && !/^[A-Za-z0-9._-]{2,40}$/.test(rawFundCode)) {
      res.status(400).json({ error: 'Invalid fundCode filter.' });
      return;
    }
    const notes = store.getUserHoldingNotes(
      user.id,
      rawFundCode ? rawFundCode.toUpperCase() : undefined
    );
    res.json({ notes });
  });

  router.put('/holding-notes', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to save holding notes.' });
      return;
    }

    const body = (req.body || {}) as {
      fundCode?: string;
      holdingKey?: string;
      securityName?: string;
      isin?: string | null;
      nseSymbol?: string | null;
      noteText?: string;
      stance?: string;
    };

    const validation = validateHoldingNoteInput({
      fundCode: String(body.fundCode || ''),
      holdingKey: typeof body.holdingKey === 'string' ? body.holdingKey : undefined,
      securityName: String(body.securityName || ''),
      isin: typeof body.isin === 'string' ? body.isin : null,
      nseSymbol: typeof body.nseSymbol === 'string' ? body.nseSymbol : null,
      noteText: String(body.noteText || ''),
      stance: typeof body.stance === 'string' ? body.stance : undefined,
    });

    if (!validation.valid || !validation.sanitized) {
      res.status(400).json({ error: validation.error || 'Invalid holding note payload.' });
      return;
    }

    const { note, notes, created } = store.upsertUserHoldingNote(user.id, {
      ...validation.sanitized,
      idGenerator: () => `hnote_${crypto.randomUUID().slice(0, 12)}`,
    });

    securityAuditLog.record({
      event: 'notes.upsert',
      userId: user.id,
      rawIp: extractClientIp(req),
      detail: `${created ? 'Created' : 'Updated'} holding note for ${note.holdingKey} (${note.stance})`,
    });

    res.status(created ? 201 : 200).json({ note, notes });
  });

  router.delete('/holding-notes/:id', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to delete holding notes.' });
      return;
    }

    const noteId = String(req.params.id || '').trim();
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(noteId)) {
      res.status(400).json({ error: 'Invalid holding note id.' });
      return;
    }

    const removed = store.deleteUserHoldingNote(user.id, noteId);
    if (!removed) {
      res.status(404).json({ error: 'Holding note not found.' });
      return;
    }

    securityAuditLog.record({
      event: 'notes.delete',
      userId: user.id,
      rawIp: extractClientIp(req),
      detail: `Deleted holding note ${noteId}`,
    });

    res.json({ ok: true, notes: store.getUserHoldingNotes(user.id) });
  });

  // --- Saved Chart Layouts (Authenticated, User-Scoped) ---
  router.get('/chart-layouts', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to access saved chart layouts.' });
      return;
    }

    const rawSymbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim() : '';
    if (rawSymbol && !/^[A-Za-z0-9._:-]{1,40}$/.test(rawSymbol)) {
      res.status(400).json({ error: 'Invalid symbol filter.' });
      return;
    }

    const layouts = store.getUserChartLayouts(user.id, rawSymbol || undefined);
    res.json({ layouts });
  });

  router.put('/chart-layouts', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to save chart layouts.' });
      return;
    }

    const body = (req.body || {}) as {
      symbol?: string;
      seriesType?: string;
      scaleMode?: string;
      timeframe?: string;
      indicators?: Record<string, boolean>;
      drawings?: unknown;
    };

    const validation = validateChartLayoutInput({
      symbol: String(body.symbol || ''),
      seriesType: typeof body.seriesType === 'string' ? body.seriesType : undefined,
      scaleMode: typeof body.scaleMode === 'string' ? body.scaleMode : undefined,
      timeframe: typeof body.timeframe === 'string' ? body.timeframe : undefined,
      indicators: body.indicators && typeof body.indicators === 'object' ? body.indicators : undefined,
      drawings: body.drawings,
    });

    if (!validation.valid || !validation.sanitized) {
      res.status(400).json({ error: validation.error || 'Invalid chart layout payload.' });
      return;
    }

    const { layout, layouts, created } = store.upsertUserChartLayout(user.id, {
      ...validation.sanitized,
      idGenerator: () => `clay_${crypto.randomUUID().slice(0, 12)}`,
    });

    securityAuditLog.record({
      event: 'chart_layout.upsert',
      userId: user.id,
      rawIp: extractClientIp(req),
      detail: `${created ? 'Created' : 'Updated'} chart layout ${layout.layoutKey} (${layout.seriesType}/${layout.scaleMode}/${layout.timeframe}, drawings=${layout.drawings.length})`,
    });

    res.status(created ? 201 : 200).json({ layout, layouts });
  });

  router.delete('/chart-layouts/:id', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to delete chart layouts.' });
      return;
    }

    const layoutId = String(req.params.id || '').trim();
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(layoutId)) {
      res.status(400).json({ error: 'Invalid chart layout id.' });
      return;
    }

    const removed = store.deleteUserChartLayout(user.id, layoutId);
    if (!removed) {
      res.status(404).json({ error: 'Chart layout not found.' });
      return;
    }

    securityAuditLog.record({
      event: 'chart_layout.delete',
      userId: user.id,
      rawIp: extractClientIp(req),
      detail: `Deleted chart layout ${layoutId}`,
    });

    res.json({ ok: true, layouts: store.getUserChartLayouts(user.id) });
  });

  // --- Saved Screener Presets (Authenticated, User-Scoped) ---
  router.get('/screener-presets', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to access saved screener presets.' });
      return;
    }
    res.json({ presets: store.getUserScreenerPresets(user.id) });
  });

  router.put('/screener-presets', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to save screener presets.' });
      return;
    }

    const body = (req.body || {}) as {
      name?: unknown;
      description?: unknown;
      ast?: unknown;
      includeStale?: unknown;
      sortBy?: unknown;
      sortDir?: unknown;
    };

    const validation = validateScreenerPresetInput({
      name: body.name,
      description: body.description,
      ast: body.ast,
      includeStale: body.includeStale,
      sortBy: body.sortBy,
      sortDir: body.sortDir,
    });

    if (!validation.valid || !validation.sanitized) {
      res.status(400).json({ error: validation.error || 'Invalid screener preset payload.' });
      return;
    }

    const { preset, presets, created } = store.upsertUserScreenerPreset(user.id, {
      ...validation.sanitized,
      idGenerator: () => `spst_${crypto.randomUUID().slice(0, 12)}`,
    });

    // Metadata-only audit log entry (no sensitive data or raw query values)
    securityAuditLog.record({
      event: 'screener_preset.upsert',
      userId: user.id,
      rawIp: extractClientIp(req),
      detail: `${created ? 'Created' : 'Updated'} screener preset ${preset.presetKey} (sort=${preset.sortBy}:${preset.sortDir}, includeStale=${preset.includeStale})`,
    });

    res.status(created ? 201 : 200).json({ preset, presets });
  });

  router.delete('/screener-presets/:id', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to delete screener presets.' });
      return;
    }

    const presetId = String(req.params.id || '').trim();
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(presetId)) {
      res.status(400).json({ error: 'Invalid screener preset id.' });
      return;
    }

    const removed = store.deleteUserScreenerPreset(user.id, presetId);
    if (!removed) {
      res.status(404).json({ error: 'Screener preset not found.' });
      return;
    }

    securityAuditLog.record({
      event: 'screener_preset.delete',
      userId: user.id,
      rawIp: extractClientIp(req),
      detail: `Deleted screener preset ${presetId}`,
    });

    res.json({ ok: true, presets: store.getUserScreenerPresets(user.id) });
  });

  // --- Portfolio Ledger Transactions (Authenticated, User-Scoped, Strictly Non-Trading) ---
  router.get('/portfolio-ledger', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to access portfolio ledger.' });
      return;
    }
    const rawScheme = typeof req.query.schemeCode === 'string' ? req.query.schemeCode.trim() : '';
    if (rawScheme && !/^[A-Za-z0-9._-]{1,32}$/.test(rawScheme)) {
      res.status(400).json({ error: 'Invalid schemeCode filter.' });
      return;
    }
    const transactions = store.getUserPortfolioTransactions(user.id, rawScheme || undefined);
    res.json({ transactions });
  });

  // SQLite-persisted user-scoped Idempotency-Key store for mutating portfolio ledger endpoints
  const LEDGER_IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._-]{8,64}$/;
  const LEDGER_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

  const canonicalJsonStringify = (value: unknown): string => {
    if (value === null || typeof value !== 'object') {
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
      return `[${value
        .map((item) => (item === undefined ? 'null' : canonicalJsonStringify(item)))
        .join(',')}]`;
    }
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJsonStringify(v)}`)
      .join(',')}}`;
  };

  const hashLedgerPayload = (payload: unknown): string => {
    const raw = canonicalJsonStringify(payload ?? {});
    return crypto.createHash('sha256').update(raw).digest('hex');
  };

  const resolveIdempotencyHeader = (
    req: Request,
    payload: unknown
  ): {
    idempotencyKey: string | null;
    payloadHash: string;
    errorStatus?: number;
    errorBody?: unknown;
  } => {
    const rawHeader = req.headers['idempotency-key'];
    if (Array.isArray(rawHeader)) {
      return {
        idempotencyKey: null,
        payloadHash: '',
        errorStatus: 400,
        errorBody: {
          error: 'Duplicate Idempotency-Key headers are not allowed.',
          code: 'INVALID_IDEMPOTENCY_KEY',
        },
      };
    }
    const rawKey = typeof rawHeader === 'string' ? rawHeader.trim() : '';
    const payloadHash = hashLedgerPayload(payload);
    if (!rawKey) {
      return { idempotencyKey: null, payloadHash };
    }
    if (!LEDGER_IDEMPOTENCY_KEY_RE.test(rawKey)) {
      return {
        idempotencyKey: null,
        payloadHash,
        errorStatus: 400,
        errorBody: {
          error:
            'Invalid Idempotency-Key header format (8-64 alphanumeric, dot, dash, or underscore characters).',
          code: 'INVALID_IDEMPOTENCY_KEY',
        },
      };
    }
    return { idempotencyKey: rawKey, payloadHash };
  };

  const lookupLedgerIdempotency = (
    userId: string,
    scope: string,
    idempotencyKey: string | null,
    payloadHash: string
  ): { statusCode: number; body: unknown; replayed: boolean } | null => {
    if (!idempotencyKey) return null;
    const existingRec = store.getIdempotencyRecord(userId, scope, idempotencyKey);
    if (!existingRec) return null;
    if (existingRec.payloadHash !== payloadHash) {
      return {
        statusCode: 422,
        body: {
          error: 'Idempotency-Key was already used with a different request payload.',
          code: 'IDEMPOTENCY_CONFLICT',
        },
        replayed: false,
      };
    }
    let parsedBody: unknown = {};
    try {
      parsedBody = JSON.parse(existingRec.responseJson);
    } catch {
      parsedBody = {};
    }
    return {
      statusCode: existingRec.statusCode,
      body: parsedBody,
      replayed: true,
    };
  };

  router.post('/portfolio-ledger', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to log portfolio transactions.' });
      return;
    }

    const body = (req.body || {}) as PortfolioTransactionInput;
    const idemHeader = resolveIdempotencyHeader(req, body);
    if (idemHeader.errorStatus) {
      res.status(idemHeader.errorStatus).json(idemHeader.errorBody);
      return;
    }

    const txOutcome = store.runInImmediateTransaction(() => {
      const replay = lookupLedgerIdempotency(
        user.id,
        'create',
        idemHeader.idempotencyKey,
        idemHeader.payloadHash
      );
      if (replay) {
        return {
          status: replay.statusCode,
          body: replay.body,
          replayed: replay.replayed,
        };
      }

      const existing = store.getUserPortfolioTransactions(user.id);
      if (existing.length >= PORTFOLIO_LEDGER_LIMITS.MAX_TRANSACTIONS_PER_USER) {
        return {
          status: 400,
          body: {
            error: `Portfolio ledger limit reached (${PORTFOLIO_LEDGER_LIMITS.MAX_TRANSACTIONS_PER_USER} transactions max per account).`,
          },
        };
      }

      const validation = validatePortfolioTransactionInput(body);
      if (!validation.valid || !validation.sanitized) {
        return {
          status: 400,
          body: { error: validation.error || 'Invalid portfolio transaction payload.' },
        };
      }

      const candidate: PortfolioTransaction = {
        id: `ptx_${crypto.randomUUID().slice(0, 12)}`,
        ...validation.sanitized,
        createdAt: new Date().toISOString(),
      };

      // Enforce Indian FIFO integrity before persisting (reject over-redemptions cleanly)
      const fifoCheck = evaluatePortfolioLedger([...existing, candidate]);
      if (!fifoCheck.valid) {
        return {
          status: 400,
          body: { error: fifoCheck.error || 'Transaction violates FIFO unit holdings.' },
        };
      }

      const transactions = store.addUserPortfolioTransaction(user.id, candidate);
      const responseBody = { transaction: candidate, transactions };
      if (idemHeader.idempotencyKey) {
        const nowMs = Date.now();
        store.saveIdempotencyRecord({
          userId: user.id,
          scope: 'create',
          key: idemHeader.idempotencyKey,
          payloadHash: idemHeader.payloadHash,
          statusCode: 201,
          responseJson: JSON.stringify(responseBody),
          createdAtMs: nowMs,
          expiresAtMs: nowMs + LEDGER_IDEMPOTENCY_TTL_MS,
        });
      }

      return {
        status: 201,
        body: responseBody,
        auditDetail: `Logged ${candidate.type} transaction for ${candidate.schemeCode} (${candidate.assetClass}, ${candidate.date})`,
      };
    });

    if (txOutcome.replayed) {
      res.setHeader('X-Idempotency-Replayed', 'true');
    }
    if (txOutcome.auditDetail) {
      // Metadata-only audit log (NEVER log rupee amounts, NAVs, or unit counts)
      securityAuditLog.record({
        event: 'portfolio_tx.create',
        userId: user.id,
        rawIp: extractClientIp(req),
        detail: txOutcome.auditDetail,
      });
    }
    res.status(txOutcome.status).json(txOutcome.body);
  });

  router.post('/portfolio-ledger/import', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to import portfolio transactions.' });
      return;
    }

    const body = (req.body || {}) as {
      csv?: unknown;
      transactions?: unknown;
    };
    const idemHeader = resolveIdempotencyHeader(req, body);
    if (idemHeader.errorStatus) {
      res.status(idemHeader.errorStatus).json(idemHeader.errorBody);
      return;
    }

    let validRows: Array<Omit<PortfolioTransaction, 'id' | 'createdAt'>> = [];
    const rowErrors: Array<{ rowNumber: number; error: string }> = [];
    let earlyValidationStatus: number | null = null;
    let earlyValidationError: unknown = null;

    if (typeof body.csv === 'string') {
      if (body.csv.length > 512_000) {
        earlyValidationStatus = 413;
        earlyValidationError = { error: 'CSV payload exceeds maximum allowed size (512 KB).' };
      } else {
        const parsed = parsePortfolioCsv(body.csv);
        validRows = parsed.validRows;
        for (const err of parsed.errors) {
          rowErrors.push({ rowNumber: err.rowNumber, error: err.error });
        }
      }
    } else if (Array.isArray(body.transactions)) {
      if (body.transactions.length > PORTFOLIO_LEDGER_LIMITS.MAX_IMPORT_BATCH_ROWS) {
        earlyValidationStatus = 400;
        earlyValidationError = {
          error: `Batch import supports up to ${PORTFOLIO_LEDGER_LIMITS.MAX_IMPORT_BATCH_ROWS} transactions per request.`,
        };
      } else {
        body.transactions.forEach((rawRow, idx) => {
          const result = validatePortfolioTransactionInput((rawRow || {}) as PortfolioTransactionInput);
          if (result.valid && result.sanitized) {
            validRows.push(result.sanitized);
          } else {
            rowErrors.push({ rowNumber: idx + 1, error: result.error || 'Invalid transaction row.' });
          }
        });
      }
    } else {
      earlyValidationStatus = 400;
      earlyValidationError = { error: 'Provide either a csv string or a transactions array.' };
    }

    const importOutcome = store.runInImmediateTransaction(() => {
      const replay = lookupLedgerIdempotency(
        user.id,
        'import',
        idemHeader.idempotencyKey,
        idemHeader.payloadHash
      );
      if (replay) {
        return {
          status: replay.statusCode,
          body: replay.body,
          replayed: replay.replayed,
        };
      }

      if (earlyValidationStatus !== null) {
        return {
          status: earlyValidationStatus,
          body: earlyValidationError,
        };
      }

      if (validRows.length === 0) {
        return {
          status: 400,
          body: {
            error: rowErrors[0]?.error || 'No valid transactions found in import payload.',
            errors: rowErrors,
          },
        };
      }

      const existing = store.getUserPortfolioTransactions(user.id);
      const seenFingerprints = new Set<string>(existing.map(buildTransactionFingerprint));
      const dedupedRows: Array<Omit<PortfolioTransaction, 'id' | 'createdAt'>> = [];
      let skippedDuplicates = 0;

      for (const row of validRows) {
        const fp = buildTransactionFingerprint(row);
        if (seenFingerprints.has(fp)) {
          skippedDuplicates++;
          continue;
        }
        seenFingerprints.add(fp);
        dedupedRows.push(row);
      }

      if (existing.length + dedupedRows.length > PORTFOLIO_LEDGER_LIMITS.MAX_TRANSACTIONS_PER_USER) {
        return {
          status: 400,
          body: {
            error: `Import would exceed the ${PORTFOLIO_LEDGER_LIMITS.MAX_TRANSACTIONS_PER_USER} transaction limit per account.`,
          },
        };
      }

      const nowIso = new Date().toISOString();
      const candidates: PortfolioTransaction[] = dedupedRows.map((row) => ({
        id: `ptx_${crypto.randomUUID().slice(0, 12)}`,
        ...row,
        createdAt: nowIso,
      }));

      if (candidates.length > 0) {
        const fifoCheck = evaluatePortfolioLedger([...existing, ...candidates]);
        if (!fifoCheck.valid) {
          return {
            status: 400,
            body: {
              error: fifoCheck.error || 'Imported batch violates FIFO unit holdings.',
              errors: rowErrors,
            },
          };
        }
      }

      const transactions =
        candidates.length > 0
          ? store.importUserPortfolioTransactions(user.id, candidates)
          : existing;

      const statusCode = candidates.length > 0 ? 201 : 200;
      const responseBody = {
        importedCount: candidates.length,
        skippedDuplicates,
        errors: rowErrors,
        transactions,
      };
      if (idemHeader.idempotencyKey) {
        const nowMs = Date.now();
        store.saveIdempotencyRecord({
          userId: user.id,
          scope: 'import',
          key: idemHeader.idempotencyKey,
          payloadHash: idemHeader.payloadHash,
          statusCode,
          responseJson: JSON.stringify(responseBody),
          createdAtMs: nowMs,
          expiresAtMs: nowMs + LEDGER_IDEMPOTENCY_TTL_MS,
        });
      }

      return {
        status: statusCode,
        body: responseBody,
        auditDetail: `Imported ${candidates.length} portfolio transactions (${skippedDuplicates} duplicates, ${rowErrors.length} invalid rows)`,
      };
    });

    if (importOutcome.replayed) {
      res.setHeader('X-Idempotency-Replayed', 'true');
    }
    if (importOutcome.auditDetail) {
      // Metadata-only audit log (NEVER log rupee amounts, NAVs, or unit counts)
      securityAuditLog.record({
        event: 'portfolio_tx.import',
        userId: user.id,
        rawIp: extractClientIp(req),
        detail: importOutcome.auditDetail,
      });
    }

    res.status(importOutcome.status).json(importOutcome.body);
  });

  router.delete('/portfolio-ledger/:id', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to delete portfolio transactions.' });
      return;
    }

    const txId = String(req.params.id || '').trim();
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(txId)) {
      res.status(400).json({ error: 'Invalid portfolio transaction id.' });
      return;
    }

    const deleteOutcome = store.runInImmediateTransaction(() => {
      const existing = store.getUserPortfolioTransactions(user.id);
      const target = existing.find((tx) => tx.id === txId);
      if (!target) {
        return {
          status: 404,
          body: { error: 'Portfolio transaction not found.' },
        };
      }

      // Ensure deleting a purchase does not orphan subsequent redemptions
      const remaining = existing.filter((tx) => tx.id !== txId);
      const fifoCheck = evaluatePortfolioLedger(remaining);
      if (!fifoCheck.valid) {
        return {
          status: 409,
          body: {
            error:
              'Cannot delete this purchase because later redemptions depend on these FIFO units. Delete the redemption first.',
          },
        };
      }

      const deleted = store.deleteUserPortfolioTransaction(user.id, txId);
      if (!deleted) {
        return {
          status: 404,
          body: { error: 'Portfolio transaction not found.' },
        };
      }

      return {
        status: 200,
        body: { ok: true, transactions: store.getUserPortfolioTransactions(user.id) },
        auditDetail: `Deleted portfolio ${deleted.type} transaction ${txId} for ${deleted.schemeCode}`,
      };
    });

    if (deleteOutcome.auditDetail) {
      // Metadata-only audit log (NEVER log rupee amounts, NAVs, or unit counts)
      securityAuditLog.record({
        event: 'portfolio_tx.delete',
        userId: user.id,
        rawIp: extractClientIp(req),
        detail: deleteOutcome.auditDetail,
      });
    }

    res.status(deleteOutcome.status).json(deleteOutcome.body);
  });

  // --- DPDP / GDPR Workspace Data Portability Export (Authenticated) ---
  router.get('/security/export', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to export workspace data.' });
      return;
    }

    const bundle = store.exportUserDataBundle(user.id);
    if (!bundle) {
      res.status(404).json({ error: 'Account record not found.' });
      return;
    }

    securityAuditLog.record({
      event: 'security.data_export',
      userId: user.id,
      rawIp: extractClientIp(req),
      detail: `Exported portable workspace bundle (${bundle.alerts.length} alerts, ${bundle.holdingNotes.length} notes, ${bundle.portfolioTransactions.length} ledger rows)`,
    });

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', 'attachment; filename="financia-workspace-export.json"');
    res.json(bundle);
  });

  return router;
}
