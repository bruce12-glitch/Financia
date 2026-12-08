import type Database from 'better-sqlite3';

export type HygieneStatus = 'verified_live' | 'stale_nav' | 'quarantined';

export interface SchemeHygieneInput {
  scheme_code: string;
  scheme_name: string | null;
  nav: number | null;
  nav_date: string | null;
  is_active: number | null;
  sub_category?: string | null;
}

export interface SchemeHygieneRecord {
  scheme_code: string;
  status: HygieneStatus;
  reason: string;
  latest_nav_date: string | null;
  business_days_stale: number;
  checked_at: string;
}

export interface HygieneSummaryReport {
  totalChecked: number;
  verifiedLive: number;
  staleNav: number;
  quarantined: number;
  whitelistedCount: number;
  referenceDate: string;
  checkedAt: string;
  topReasons: Array<{
    status: HygieneStatus;
    reason: string;
    count: number;
  }>;
}

const MONTH_ABBR_MAP: Readonly<Record<string, string>> = Object.freeze({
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
});

export const STALE_BUSINESS_DAYS_THRESHOLD = 30;

const QUARANTINE_NAME_PATTERNS: readonly { pattern: RegExp; reason: string }[] = Object.freeze([
  { pattern: /\bsegregated\s+portfolio\b/i, reason: 'Segregated portfolio side-pocket scheme' },
  { pattern: /\bwound[\s-]?up\b|\bwinding[\s-]?up\b/i, reason: 'Wound-up / liquidating scheme' },
  { pattern: /\bmerged\s+(with|into)\b/i, reason: 'Merged scheme superseded by successor' },
  { pattern: /\bsuspended\b|\bdelisted\b/i, reason: 'Suspended or delisted scheme' },
]);

/**
 * Parses ISO (YYYY-MM-DD), AMFI DD-MMM-YYYY (e.g. 28-Nov-2026), or DD-MM-YYYY into YYYY-MM-DD.
 */
export function parseHygieneNavDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = String(raw).trim();
  if (!text) return null;

  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) {
    const [, y, m, d] = iso;
    const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
    if (
      !Number.isNaN(dt.getTime()) &&
      dt.getUTCFullYear() === Number(y) &&
      dt.getUTCMonth() === Number(m) - 1 &&
      dt.getUTCDate() === Number(d)
    ) {
      return `${y}-${m}-${d}`;
    }
    return null;
  }

  // AMFI NAVAll.txt format: 28-Nov-2026
  const dMonY = /^(\d{1,2})[-/\s]([A-Za-z]{3})[-/\s](\d{4})$/.exec(text);
  if (dMonY) {
    const day = dMonY[1].padStart(2, '0');
    const mon = MONTH_ABBR_MAP[dMonY[2].toLowerCase()];
    const y = dMonY[3];
    if (mon) {
      const dt = new Date(Date.UTC(Number(y), Number(mon) - 1, Number(day)));
      if (
        !Number.isNaN(dt.getTime()) &&
        dt.getUTCFullYear() === Number(y) &&
        dt.getUTCMonth() === Number(mon) - 1 &&
        dt.getUTCDate() === Number(day)
      ) {
        return `${y}-${mon}-${day}`;
      }
    }
    return null;
  }

  // DD-MM-YYYY or DD/MM/YYYY
  const dmy = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(text);
  if (dmy) {
    const [, day, m, y] = dmy;
    const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(day)));
    if (
      !Number.isNaN(dt.getTime()) &&
      dt.getUTCFullYear() === Number(y) &&
      dt.getUTCMonth() === Number(m) - 1 &&
      dt.getUTCDate() === Number(day)
    ) {
      return `${y}-${m}-${day}`;
    }
    return null;
  }

  return null;
}

/**
 * Counts weekday business days strictly between `olderIso` and `newerIso` (excluding Sat/Sun).
 * Returns 0 if `olderIso >= newerIso`.
 */
export function countBusinessDaysBetween(olderIso: string, newerIso: string): number {
  const start = new Date(`${olderIso}T00:00:00Z`);
  const end = new Date(`${newerIso}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 0;
  if (end.getTime() <= start.getTime()) return 0;

  const totalDays = Math.floor((end.getTime() - start.getTime()) / 86_400_000);
  const fullWeeks = Math.floor(totalDays / 7);
  let businessDays = fullWeeks * 5;

  const remainder = totalDays % 7;
  let dow = start.getUTCDay();
  for (let i = 0; i < remainder; i++) {
    dow = (dow + 1) % 7;
    if (dow !== 0 && dow !== 6) {
      businessDays += 1;
    }
  }
  return businessDays;
}

/**
 * Pure 3-tier classifier for a single AMFI / ETF / Commodity scheme.
 */
export function classifySchemeHygiene(
  scheme: SchemeHygieneInput,
  referenceIsoDate: string,
  options?: {
    isWhitelisted?: boolean;
    whitelistReason?: string | null;
    checkedAt?: string;
  }
): SchemeHygieneRecord {
  const checkedAt = options?.checkedAt || new Date().toISOString();
  const parsedNavDate = parseHygieneNavDate(scheme.nav_date);
  const businessDaysStale = parsedNavDate
    ? countBusinessDaysBetween(parsedNavDate, referenceIsoDate)
    : 9999;

  // 1. Manual Whitelist Override takes precedence (e.g., closed-ended FMPs, SGBs, illiquid G-Secs)
  if (options?.isWhitelisted) {
    return {
      scheme_code: scheme.scheme_code,
      status: 'verified_live',
      reason: 'Manually whitelisted',
      latest_nav_date: parsedNavDate,
      business_days_stale: parsedNavDate ? businessDaysStale : 0,
      checked_at: checkedAt,
    };
  }

  // 2. Quarantined tier: broken metadata, zero/negative NAV, or explicit merged/wound-up/segregated flags
  const cleanName = (scheme.scheme_name || '').trim();
  if (cleanName.length < 3 || /^[-_.\s0-9]+$/.test(cleanName)) {
    return {
      scheme_code: scheme.scheme_code,
      status: 'quarantined',
      reason: 'Malformed or empty scheme name',
      latest_nav_date: parsedNavDate,
      business_days_stale: parsedNavDate ? businessDaysStale : 9999,
      checked_at: checkedAt,
    };
  }

  if (scheme.nav === null || scheme.nav === undefined || !Number.isFinite(scheme.nav) || scheme.nav <= 0) {
    return {
      scheme_code: scheme.scheme_code,
      status: 'quarantined',
      reason: 'Missing, zero, or negative NAV',
      latest_nav_date: parsedNavDate,
      business_days_stale: parsedNavDate ? businessDaysStale : 9999,
      checked_at: checkedAt,
    };
  }

  for (const rule of QUARANTINE_NAME_PATTERNS) {
    if (rule.pattern.test(cleanName)) {
      return {
        scheme_code: scheme.scheme_code,
        status: 'quarantined',
        reason: rule.reason,
        latest_nav_date: parsedNavDate,
        business_days_stale: parsedNavDate ? businessDaysStale : 9999,
        checked_at: checkedAt,
      };
    }
  }

  if (scheme.is_active === 0) {
    return {
      scheme_code: scheme.scheme_code,
      status: 'quarantined',
      reason: 'Scheme flagged inactive / closed in AMFI catalog',
      latest_nav_date: parsedNavDate,
      business_days_stale: parsedNavDate ? businessDaysStale : 9999,
      checked_at: checkedAt,
    };
  }

  if (!parsedNavDate) {
    return {
      scheme_code: scheme.scheme_code,
      status: 'quarantined',
      reason: 'Missing or unparseable NAV date',
      latest_nav_date: null,
      business_days_stale: 9999,
      checked_at: checkedAt,
    };
  }

  // 3. Stale NAV tier: valid NAV, older than 30 business days relative to catalog's latest global sync date
  if (businessDaysStale > STALE_BUSINESS_DAYS_THRESHOLD) {
    return {
      scheme_code: scheme.scheme_code,
      status: 'stale_nav',
      reason: `NAV stale by ${businessDaysStale} business days (> ${STALE_BUSINESS_DAYS_THRESHOLD}d threshold)`,
      latest_nav_date: parsedNavDate,
      business_days_stale: businessDaysStale,
      checked_at: checkedAt,
    };
  }

  // 4. Verified Live tier
  return {
    scheme_code: scheme.scheme_code,
    status: 'verified_live',
    reason: 'Active NAV verified against latest AMFI feed',
    latest_nav_date: parsedNavDate,
    business_days_stale: businessDaysStale,
    checked_at: checkedAt,
  };
}

/**
 * Resolves the latest valid ISO NAV date across all active schemes so offline dev snapshots
 * never falsely classify the entire local SQLite database as stale.
 */
export function resolveCatalogReferenceDate(
  schemes: ReadonlyArray<Pick<SchemeHygieneInput, 'nav_date' | 'nav' | 'is_active'>>,
  explicitReferenceDate?: string
): string {
  const parsedExplicit = parseHygieneNavDate(explicitReferenceDate);
  if (parsedExplicit) return parsedExplicit;

  let maxIso = '';
  for (const s of schemes) {
    if (s.is_active === 0 || !s.nav || s.nav <= 0) continue;
    const iso = parseHygieneNavDate(s.nav_date);
    if (iso && iso > maxIso) {
      maxIso = iso;
    }
  }
  return maxIso || new Date().toISOString().slice(0, 10);
}

/**
 * Evaluates every scheme in `terminal_schemes`, persists batch updates to `scheme_hygiene_status`
 * inside a single SQLite transaction, and logs summary anomaly counts into `data_quality_issues`.
 */
export function runDataHygieneAudit(
  db: Database.Database,
  options?: { referenceDate?: string }
): HygieneSummaryReport {
  const schemes = db
    .prepare(
      'SELECT scheme_code, scheme_name, nav, nav_date, is_active, sub_category FROM terminal_schemes'
    )
    .all() as SchemeHygieneInput[];

  const whitelistRows = db
    .prepare('SELECT scheme_code, reason FROM scheme_hygiene_whitelist')
    .all() as Array<{ scheme_code: string; reason: string }>;
  const whitelistMap = new Map<string, string>(
    whitelistRows.map((row) => [row.scheme_code.trim().toUpperCase(), row.reason])
  );

  const referenceDate = resolveCatalogReferenceDate(schemes, options?.referenceDate);
  const checkedAt = new Date().toISOString();

  const records: SchemeHygieneRecord[] = [];
  let verifiedLive = 0;
  let staleNav = 0;
  let quarantined = 0;
  let whitelistedCount = 0;

  const reasonBuckets = new Map<string, { status: HygieneStatus; reason: string; count: number }>();

  for (const scheme of schemes) {
    const upperCode = scheme.scheme_code.trim().toUpperCase();
    const isWhitelisted = whitelistMap.has(upperCode);
    if (isWhitelisted) whitelistedCount += 1;

    const record = classifySchemeHygiene(scheme, referenceDate, {
      isWhitelisted,
      whitelistReason: whitelistMap.get(upperCode) ?? null,
      checkedAt,
    });
    records.push(record);

    if (record.status === 'verified_live') verifiedLive += 1;
    else if (record.status === 'stale_nav') staleNav += 1;
    else quarantined += 1;

    const bucketKey = `${record.status}::${record.reason}`;
    const existing = reasonBuckets.get(bucketKey);
    if (existing) existing.count += 1;
    else reasonBuckets.set(bucketKey, { status: record.status, reason: record.reason, count: 1 });
  }

  const upsertStmt = db.prepare(`
    INSERT INTO scheme_hygiene_status (
      scheme_code, status, reason, latest_nav_date, business_days_stale, checked_at
    ) VALUES (
      @scheme_code, @status, @reason, @latest_nav_date, @business_days_stale, @checked_at
    )
    ON CONFLICT(scheme_code) DO UPDATE SET
      status = excluded.status,
      reason = excluded.reason,
      latest_nav_date = excluded.latest_nav_date,
      business_days_stale = excluded.business_days_stale,
      checked_at = excluded.checked_at
  `);

  const insertIssueStmt = db.prepare(`
    INSERT INTO data_quality_issues (
      issue_type, severity, affected_count, summary, detected_at
    ) VALUES (?, ?, ?, ?, ?)
  `);

  const tx = db.transaction(() => {
    for (const rec of records) {
      upsertStmt.run(rec);
    }

    // Record summary anomaly counts in data_quality_issues
    if (staleNav > 0) {
      insertIssueStmt.run(
        'stale_nav',
        'warning',
        staleNav,
        `${staleNav} schemes exceeded ${STALE_BUSINESS_DAYS_THRESHOLD} business days stale relative to ${referenceDate}`,
        checkedAt
      );
    }
    if (quarantined > 0) {
      insertIssueStmt.run(
        'quarantined_scheme',
        'error',
        quarantined,
        `${quarantined} schemes quarantined due to invalid NAV, broken metadata, or merged/wound-up status`,
        checkedAt
      );
    }
  });

  tx();

  const topReasons = Array.from(reasonBuckets.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  return {
    totalChecked: records.length,
    verifiedLive,
    staleNav,
    quarantined,
    whitelistedCount,
    referenceDate,
    checkedAt,
    topReasons,
  };
}
