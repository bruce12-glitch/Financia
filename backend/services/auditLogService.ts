import crypto from 'crypto';
import { anonymizeClientIp } from '../middleware/securityMiddleware.ts';

export type AuditEventType =
  | 'auth.login.success'
  | 'auth.login.failed'
  | 'auth.lockout'
  | 'auth.password_changed'
  | 'auth.logout_all'
  | 'auth.account_deleted'
  | 'auth.oauth.rejected'
  | 'auth.register'
  | 'auth.logout'
  | 'alerts.create'
  | 'alerts.delete'
  | 'watchlist.update'
  | 'notes.upsert'
  | 'notes.delete'
  | 'chart_layout.upsert'
  | 'chart_layout.delete'
  | 'screener_preset.upsert'
  | 'screener_preset.delete'
  | 'screener.compare'
  | 'portfolio_tx.create'
  | 'portfolio_tx.delete'
  | 'portfolio_tx.import'
  | 'portfolio.cas_pdf_parsed'
  | 'portfolio.cas_pdf_error'
  | 'hygiene.whitelist.update'
  | 'hygiene.whitelist.delete'
  | 'catalog.sync'
  | 'db_inspector.query'
  | 'db_inspector.denied'
  | 'security.data_export'
  | 'security.rate_limited';

export interface SecurityAuditEntry {
  id: string;
  timestamp: string;
  event: AuditEventType;
  userId: string | null;
  maskedIp: string;
  detail: string;
  severity: 'info' | 'warning';
}

const MAX_AUDIT_ENTRIES = 300;

export interface AuditPersistenceSink {
  appendAuditEntry(entry: SecurityAuditEntry): void;
  listAuditEntriesForUser(userId: string, limit?: number): SecurityAuditEntry[];
  listAuditEntriesForAdmin?(limit?: number): SecurityAuditEntry[];
}

export class AuditLogService {
  private entries: SecurityAuditEntry[] = [];
  private persistentSink: AuditPersistenceSink | null = null;

  setPersistentSink(sink: AuditPersistenceSink | null): void {
    this.persistentSink = sink;
  }

  record(input: {
    event: AuditEventType;
    userId?: string | null;
    rawIp?: string;
    detail: string;
    severity?: 'info' | 'warning';
  }): SecurityAuditEntry {
    const entry: SecurityAuditEntry = {
      id: `aud_${crypto.randomUUID().slice(0, 10)}`,
      timestamp: new Date().toISOString(),
      event: input.event,
      userId: input.userId ?? null,
      maskedIp: anonymizeClientIp(input.rawIp),
      detail: input.detail.slice(0, 180),
      severity:
        input.severity ??
        (input.event === 'auth.login.failed' ||
        input.event === 'auth.lockout' ||
        input.event === 'auth.oauth.rejected' ||
        input.event === 'db_inspector.denied' ||
        input.event === 'security.rate_limited'
          ? 'warning'
          : 'info'),
    };
    this.entries.unshift(entry);
    if (this.entries.length > MAX_AUDIT_ENTRIES) {
      this.entries.length = MAX_AUDIT_ENTRIES;
    }
    try {
      this.persistentSink?.appendAuditEntry(entry);
    } catch {
      // Non-fatal: keep in-memory audit ring intact if sink is closed during test teardown
    }
    return entry;
  }

  listForUser(userId: string, limit = 20): SecurityAuditEntry[] {
    const safeLimit = Math.max(1, Math.min(50, limit));
    try {
      if (this.persistentSink) {
        const persisted = this.persistentSink.listAuditEntriesForUser(userId, safeLimit);
        if (persisted.length > 0) return persisted;
      }
    } catch {
      // Fallback to in-memory ring buffer
    }
    return this.entries.filter((e) => e.userId === userId).slice(0, safeLimit);
  }

  listForAdmin(limit = 40): SecurityAuditEntry[] {
    const safeLimit = Math.max(1, Math.min(100, limit));
    try {
      if (this.persistentSink?.listAuditEntriesForAdmin) {
        const persisted = this.persistentSink.listAuditEntriesForAdmin(safeLimit);
        if (persisted.length > 0) return persisted;
      }
    } catch {
      // Fallback to in-memory ring buffer
    }
    return this.entries.slice(0, safeLimit);
  }
}

export const securityAuditLog = new AuditLogService();
