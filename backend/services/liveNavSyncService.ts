import type { FinanciaMutualFundDatabase } from '../catalog/database.ts';

export interface LiveNavRefreshResult {
  schemeCode: string;
  updated: boolean;
  nav: number | null;
  navDate: string | null;
  source: 'mfapi_live' | 'amfi_navall' | 'sqlite_cached' | 'circuit_open';
  reason?: string;
}

export interface AmfiBulkSyncResult {
  updatedCount: number;
  parsedLines: number;
  source: 'amfi_navall' | 'circuit_open' | 'network_unavailable';
  durationMs: number;
  reason?: string;
}

interface CircuitBreakerState {
  consecutiveFailures: number;
  openedUntilMs: number;
}

const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 3_500;

type LiveNavProvider = 'mfapi' | 'amfi';

const circuits: Record<LiveNavProvider, CircuitBreakerState> = {
  mfapi: { consecutiveFailures: 0, openedUntilMs: 0 },
  amfi: { consecutiveFailures: 0, openedUntilMs: 0 },
};

export function resetLiveNavCircuitForTests(): void {
  circuits.mfapi = { consecutiveFailures: 0, openedUntilMs: 0 };
  circuits.amfi = { consecutiveFailures: 0, openedUntilMs: 0 };
}

function isCircuitOpen(provider: LiveNavProvider): boolean {
  return Date.now() < circuits[provider].openedUntilMs;
}

function recordSuccess(provider: LiveNavProvider): void {
  circuits[provider].consecutiveFailures = 0;
  circuits[provider].openedUntilMs = 0;
}

function recordFailure(provider: LiveNavProvider): void {
  circuits[provider].consecutiveFailures += 1;
  if (circuits[provider].consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
    circuits[provider].openedUntilMs = Date.now() + CIRCUIT_COOLDOWN_MS;
  }
}

function parseAmfiDateToIso(raw: string): string | null {
  const clean = (raw || '').trim();
  if (!clean) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;

  // DD-MM-YYYY (MFAPI format)
  const dmy = clean.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  }

  // DD-MMM-YYYY (AMFI NAVAll format)
  const months: Record<string, string> = {
    jan: '01',
    feb: '02',
    mar: '03',
    apr: '04',
    may: '05',
    jun: '06',
    jul: '07',
    aug: '08',
    sep: '09',
    oct: '10',
    nov: '11',
    dec: '12',
  };
  const dMonY = clean.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (dMonY) {
    const m = months[dMonY[2].toLowerCase()];
    if (m) {
      return `${dMonY[3]}-${m}-${dMonY[1].padStart(2, '0')}`;
    }
  }
  return null;
}

async function fetchWithTimeout(
  url: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  customFetcher?: typeof fetch
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    if (customFetcher) {
      return await customFetcher(url, { signal: controller.signal });
    }
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json, text/plain',
        'User-Agent': 'FinanciaResearchPlatform/1.0',
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches latest NAV for a numeric AMFI scheme code via MFAPI with strict timeout,
 * single jittered retry, and circuit breaker protection. Falls back cleanly to SQLite cache.
 */
export async function refreshSchemeNavLive(
  mfDb: FinanciaMutualFundDatabase,
  schemeCode: string,
  options?: { fetcher?: typeof fetch; timeoutMs?: number }
): Promise<LiveNavRefreshResult> {
  const clean = schemeCode.trim();
  const existing = mfDb.getTerminalFundDossier(clean);
  const canonicalCode = existing?.scheme_code ?? clean;

  if (!/^\d{5,7}$/.test(canonicalCode)) {
    return {
      schemeCode: canonicalCode,
      updated: false,
      nav: existing?.nav ?? null,
      navDate: existing?.nav_date ?? null,
      source: 'sqlite_cached',
      reason: 'Non-AMFI numeric code; serving cached SQLite catalog NAV.',
    };
  }

  if (isCircuitOpen('mfapi')) {
    return {
      schemeCode: canonicalCode,
      updated: false,
      nav: existing?.nav ?? null,
      navDate: existing?.nav_date ?? null,
      source: 'circuit_open',
      reason: 'Live NAV circuit breaker active after upstream errors; serving SQLite cache.',
    };
  }

  const url = `https://api.mfapi.in/mf/${encodeURIComponent(canonicalCode)}/latest`;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetchWithTimeout(url, timeoutMs, options?.fetcher);
      if (!res.ok) {
        const statusErr = new Error(`HTTP_${res.status}`) as Error & { status?: number };
        statusErr.status = res.status;
        throw statusErr;
      }
      const json = (await res.json()) as {
        data?: Array<{ date?: string; nav?: string }>;
      };
      const latest = Array.isArray(json?.data) ? json.data[0] : null;
      const parsedNav = latest?.nav ? Number(latest.nav) : NaN;
      const parsedDate = latest?.date ? parseAmfiDateToIso(latest.date) : null;

      if (!Number.isFinite(parsedNav) || parsedNav <= 0 || !parsedDate) {
        throw new Error('INVALID_MFAPI_PAYLOAD');
      }

      mfDb.updateSchemeNavLive(canonicalCode, Number(parsedNav.toFixed(4)), parsedDate);
      recordSuccess('mfapi');

      return {
        schemeCode: canonicalCode,
        updated: true,
        nav: Number(parsedNav.toFixed(4)),
        navDate: parsedDate,
        source: 'mfapi_live',
      };
    } catch (err) {
      const httpStatus = (err as { status?: number })?.status;
      const nonRetryable4xx =
        typeof httpStatus === 'number' && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 429;
      if (attempt === 0 && !nonRetryable4xx) {
        const jitterMs = 80 + Math.floor(Math.random() * 120);
        await new Promise((r) => setTimeout(r, jitterMs));
        continue;
      }
      if (!nonRetryable4xx) {
        recordFailure('mfapi');
      }
      return {
        schemeCode: canonicalCode,
        updated: false,
        nav: existing?.nav ?? null,
        navDate: existing?.nav_date ?? null,
        source: 'sqlite_cached',
        reason: err instanceof Error ? err.message : 'Upstream MFAPI unreachable',
      };
    }
  }

  return {
    schemeCode: canonicalCode,
    updated: false,
    nav: existing?.nav ?? null,
    navDate: existing?.nav_date ?? null,
    source: 'sqlite_cached',
  };
}

/**
 * Parses AMFI India's official semicolon-delimited NAVAll.txt feed and updates matching
 * schemes inside SQLite inside a single ACID transaction.
 */
export function parseAmfiNavAllText(
  rawText: string
): Array<{ schemeCode: string; nav: number; navDate: string }> {
  const rows: Array<{ schemeCode: string; nav: number; navDate: string }> = [];
  const lines = rawText.split(/\r?\n/);
  for (const line of lines) {
    if (!line || !line.includes(';')) continue;
    const parts = line.split(';');
    if (parts.length < 6) continue;
    const schemeCode = parts[0].trim();
    if (!/^\d{5,7}$/.test(schemeCode)) continue;
    const nav = Number(parts[4].trim());
    const navDate = parseAmfiDateToIso(parts[5].trim());
    if (!Number.isFinite(nav) || nav <= 0 || !navDate) continue;
    rows.push({
      schemeCode,
      nav: Number(nav.toFixed(4)),
      navDate,
    });
  }
  return rows;
}

export async function syncCatalogFromAmfiNavAll(
  mfDb: FinanciaMutualFundDatabase,
  options?: { fetcher?: typeof fetch; timeoutMs?: number }
): Promise<AmfiBulkSyncResult> {
  const started = Date.now();
  if (isCircuitOpen('amfi')) {
    return {
      updatedCount: 0,
      parsedLines: 0,
      source: 'circuit_open',
      durationMs: Date.now() - started,
      reason: 'AMFI sync circuit breaker open; retry after cooldown.',
    };
  }

  const amfiUrl = 'https://www.amfiindia.com/spages/NAVAll.txt';
  try {
    const res = await fetchWithTimeout(amfiUrl, options?.timeoutMs ?? 8_000, options?.fetcher);
    if (!res.ok) {
      throw new Error(`AMFI_HTTP_${res.status}`);
    }
    const text = await res.text();
    const parsed = parseAmfiNavAllText(text);
    const updatedCount = mfDb.bulkUpdateSchemeNavs(parsed);
    if (updatedCount > 0) {
      mfDb.runHygieneAudit();
    }
    recordSuccess('amfi');
    return {
      updatedCount,
      parsedLines: parsed.length,
      source: 'amfi_navall',
      durationMs: Date.now() - started,
    };
  } catch (err) {
    recordFailure('amfi');
    return {
      updatedCount: 0,
      parsedLines: 0,
      source: 'network_unavailable',
      durationMs: Date.now() - started,
      reason: err instanceof Error ? err.message : 'Unable to reach AMFI NAVAll.txt feed',
    };
  }
}
