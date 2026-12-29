/**
 * Minimal scaling port interfaces for Tier 1 -> Tier 2 evolution (docs/SYSTEM_DESIGN.md ADR-003).
 * Tier 1 defaults stay in-process / SQLite WAL; Tier 2 swaps in Redis / PostgreSQL via env flags.
 */

export interface CacheFetchResult<T> {
  data: T;
  cacheStatus: 'HIT' | 'STALE' | 'MISS' | 'FALLBACK';
  updatedAtUtc: string;
}

export interface CachePort {
  getOrFetch<T>(options: {
    key: string;
    provider: string;
    softTtlMs: number;
    hardTtlMs: number;
    fetcher: () => Promise<T>;
    fallback?: () => T | Promise<T>;
  }): Promise<CacheFetchResult<T>>;
  invalidatePrefix(prefix: string): number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface RateLimitPort {
  consume(key: string, maxRequests: number, windowMs: number): RateLimitResult | Promise<RateLimitResult>;
}

export interface WorkspaceRepoPort {
  getAccount(email: string): unknown;
  getAccountById(userId: string): unknown;
  hasAccount(email: string): boolean;
  deleteUserAccount(userId: string): boolean;
  getIdempotencyRecord(userId: string, scope: string, key: string, nowMs?: number): unknown;
  saveIdempotencyRecord(record: unknown): void;
  close(): void;
}
