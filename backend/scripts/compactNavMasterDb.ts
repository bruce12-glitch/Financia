import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

export interface CompactNavMasterResult {
  sourcePath: string;
  targetPath: string;
  sourceBytes: number;
  targetBytes: number;
  sourceRows: number;
  normalizedRows: number;
  distinctSchemes: number;
  durationMs: number;
  savingsPct: number;
}

export function isoDateToYmdInt(isoDate: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate.trim());
  if (!m) return null;
  const val = Number(`${m[1]}${m[2]}${m[3]}`);
  return Number.isInteger(val) && val >= 19000101 && val <= 21001231 ? val : null;
}

export function ymdIntToIsoDate(ymd: number): string {
  const s = String(ymd).padStart(8, '0');
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/**
 * Normalizes legacy flat `nav_master` (repeating scheme_name/isin/source per daily row)
 * into `schemes` + clustered `nav_daily` (`WITHOUT ROWID`) using pure SQLite C-level
 * ATTACH + external-merge-sort bulk append for low RAM and maximum B-tree fill factor.
 */
export function compactNavMasterDb(options: {
  sourcePath: string;
  targetPath: string;
  logger?: Pick<Console, 'info' | 'warn'>;
}): CompactNavMasterResult {
  const logger = options.logger ?? console;
  const sourcePath = path.resolve(options.sourcePath);
  const targetPath = path.resolve(options.targetPath);
  const tempPath = `${targetPath}.tmp.${process.pid}`;

  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Source database not found: ${sourcePath}`);
  }
  const sourceBytes = fs.statSync(sourcePath).size;
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);

  const startedAt = Date.now();
  const dst = new Database(tempPath);

  try {
    // Low-RAM settings (fits cleanly on 1.3 GB+ free RAM hosts) + external file merge sort
    dst.pragma('page_size = 4096');
    dst.pragma('journal_mode = OFF');
    dst.pragma('synchronous = OFF');
    dst.pragma('locking_mode = EXCLUSIVE');
    dst.pragma('temp_store = FILE');
    dst.pragma('cache_size = -32768');

    const escapedSrc = sourcePath.replace(/'/g, "''");
    dst.exec(`ATTACH DATABASE '${escapedSrc}' AS src;`);
    dst.pragma('src.cache_size = -16384');

    dst.exec(`
      CREATE TABLE schemes (
        scheme_code INTEGER PRIMARY KEY,
        scheme_name TEXT NOT NULL,
        isin TEXT,
        source TEXT NOT NULL,
        earliest_date TEXT NOT NULL,
        latest_date TEXT NOT NULL,
        obs_count INTEGER NOT NULL,
        latest_nav REAL NOT NULL
      );

      CREATE TABLE nav_daily (
        scheme_code INTEGER NOT NULL,
        date_ymd INTEGER NOT NULL,
        nav REAL NOT NULL,
        PRIMARY KEY (scheme_code, date_ymd)
      ) WITHOUT ROWID;
    `);

    logger.info('[compactNavMaster] Bulk-loading sorted nav_daily via SQLite engine...');
    // ORDER BY (scheme_code, date_ymd) turns WITHOUT ROWID writes into sequential leaf appends
    const navInsertInfo = dst.exec(`
      INSERT OR REPLACE INTO nav_daily (scheme_code, date_ymd, nav)
      SELECT
        CAST(scheme_code AS INTEGER),
        CAST(substr(date, 1, 4) || substr(date, 6, 2) || substr(date, 9, 2) AS INTEGER),
        CAST(nav AS REAL)
      FROM src.nav_master
      WHERE scheme_code IS NOT NULL
        AND nav IS NOT NULL
        AND CAST(nav AS REAL) > 0
        AND length(date) >= 10
        AND substr(date, 5, 1) = '-'
        AND substr(date, 8, 1) = '-'
      ORDER BY 1 ASC, 2 ASC, rowid ASC;
    `);
    void navInsertInfo;

    logger.info('[compactNavMaster] Building schemes summary table...');
    // SQLite guarantees bare columns (scheme_name, isin, source, nav) come from the MAX(date) row
    dst.exec(`
      CREATE TEMP TABLE tmp_latest AS
      SELECT
        CAST(scheme_code AS INTEGER) AS scheme_code,
        COALESCE(NULLIF(TRIM(scheme_name), ''), 'Scheme ' || CAST(scheme_code AS INTEGER)) AS scheme_name,
        NULLIF(TRIM(COALESCE(isin, '')), '') AS isin,
        COALESCE(NULLIF(TRIM("source"), ''), 'MF') AS source,
        MAX(CAST(substr(date, 1, 4) || substr(date, 6, 2) || substr(date, 9, 2) AS INTEGER)) AS latest_ymd,
        CAST(nav AS REAL) AS latest_nav
      FROM src.nav_master
      WHERE scheme_code IS NOT NULL
        AND nav IS NOT NULL
        AND CAST(nav AS REAL) > 0
        AND length(date) >= 10
        AND substr(date, 5, 1) = '-'
        AND substr(date, 8, 1) = '-'
      GROUP BY 1;

      CREATE TEMP TABLE tmp_agg AS
      SELECT
        scheme_code,
        MIN(date_ymd) AS earliest_ymd,
        MAX(date_ymd) AS latest_ymd,
        COUNT(*) AS obs_count
      FROM nav_daily
      GROUP BY scheme_code;

      INSERT INTO schemes (
        scheme_code, scheme_name, isin, source, earliest_date, latest_date, obs_count, latest_nav
      )
      SELECT
        a.scheme_code,
        COALESCE(l.scheme_name, 'Scheme ' || a.scheme_code),
        l.isin,
        COALESCE(l.source, 'MF'),
        printf('%04d-%02d-%02d', a.earliest_ymd / 10000, (a.earliest_ymd / 100) % 100, a.earliest_ymd % 100),
        printf('%04d-%02d-%02d', a.latest_ymd / 10000, (a.latest_ymd / 100) % 100, a.latest_ymd % 100),
        a.obs_count,
        COALESCE(l.latest_nav, 0)
      FROM tmp_agg a
      LEFT JOIN tmp_latest l ON l.scheme_code = a.scheme_code
      ORDER BY a.scheme_code ASC;

      DROP TABLE tmp_agg;
      DROP TABLE tmp_latest;
    `);

    const sourceRows = (
      dst.prepare('SELECT COUNT(*) AS cnt FROM src.nav_master').get() as { cnt: number }
    ).cnt;
    const normalizedRows =
      (
        dst.prepare('SELECT SUM(obs_count) AS total FROM schemes').get() as {
          total: number | null;
        }
      )?.total ?? 0;
    const distinctSchemes = (
      dst.prepare('SELECT COUNT(*) AS cnt FROM schemes').get() as { cnt: number }
    ).cnt;

    const sampleRow = dst
      .prepare('SELECT scheme_code, latest_date, latest_nav FROM schemes WHERE scheme_code = 122639')
      .get() as { scheme_code: number; latest_date: string; latest_nav: number } | undefined;
    if (sampleRow) {
      const legacyLatest = dst
        .prepare(
          'SELECT date, nav FROM src.nav_master WHERE scheme_code = 122639 ORDER BY date DESC LIMIT 1'
        )
        .get() as { date: string; nav: number } | undefined;
      if (
        legacyLatest &&
        (legacyLatest.date !== sampleRow.latest_date ||
          Math.abs(legacyLatest.nav - sampleRow.latest_nav) > 1e-6)
      ) {
        throw new Error(
          `Checksum mismatch for scheme 122639: normalized=${JSON.stringify(sampleRow)} legacy=${JSON.stringify(legacyLatest)}`
        );
      }
    }

    dst.exec('DETACH DATABASE src;');
    dst.exec('CREATE INDEX idx_schemes_isin ON schemes(isin) WHERE isin IS NOT NULL;');
    dst.exec('ANALYZE;');
    dst.pragma('journal_mode = DELETE');
    dst.close();

    fs.renameSync(tempPath, targetPath);
    const targetBytes = fs.statSync(targetPath).size;
    const savingsPct =
      sourceBytes > 0 ? Number((((sourceBytes - targetBytes) / sourceBytes) * 100).toFixed(1)) : 0;

    return {
      sourcePath,
      targetPath,
      sourceBytes,
      targetBytes,
      sourceRows,
      normalizedRows,
      distinctSchemes,
      durationMs: Date.now() - startedAt,
      savingsPct,
    };
  } catch (err) {
    try {
      dst.close();
    } catch {
      // ignore
    }
    if (fs.existsSync(tempPath)) {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // ignore
      }
    }
    throw err;
  }
}

const isCli =
  typeof process.argv[1] === 'string' &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isCli) {
  const sourcePath = process.argv[2] || 'backend/data/amfi_nav_master.db';
  const targetPath = process.argv[3] || 'backend/data/amfi_nav_master_v2.db';
  const result = compactNavMasterDb({ sourcePath, targetPath });
  console.log('[compactNavMaster] Done:', JSON.stringify(result, null, 2));
}
