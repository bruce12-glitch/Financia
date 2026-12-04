import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  DEFAULT_WORKSPACE_DB_PATH,
  UserWorkspaceDb,
} from '../services/userWorkspaceDb.ts';

export interface WorkspaceBackupResult {
  sourceDbPath: string;
  snapshotPath: string;
  integrityOk: boolean;
  sizeBytes: number;
  retainedCount: number;
  prunedFiles: string[];
  createdAtUtc: string;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DEFAULT_BACKUP_DIR = path.resolve(__dirname, '..', 'data', 'backups');

export async function backupWorkspaceDb(options: {
  sourceDbPath?: string;
  backupDir?: string;
  retentionCount?: number;
} = {}): Promise<WorkspaceBackupResult> {
  const sourceDbPath = options.sourceDbPath ?? DEFAULT_WORKSPACE_DB_PATH;
  const backupDir = options.backupDir ?? DEFAULT_BACKUP_DIR;
  const retentionCount = Math.max(1, Math.floor(options.retentionCount ?? 14));

  fs.mkdirSync(backupDir, { recursive: true });

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const snapshotFilename = `user_workspace_${ts}.db`;
  const snapshotPath = path.join(backupDir, snapshotFilename);

  const workspace = new UserWorkspaceDb(sourceDbPath);
  try {
    // Native SQLite Online Backup API — safe under concurrent WAL writes (never raw file copy)
    await workspace.backupTo(snapshotPath);
  } finally {
    workspace.close();
  }

  // Open freshly written snapshot read-only to assert PRAGMA integrity_check === 'ok'
  const verifyDb = new Database(snapshotPath, { readonly: true, fileMustExist: true });
  let integrityOk = false;
  try {
    const rows = verifyDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
    integrityOk = rows.length === 1 && rows[0]?.integrity_check === 'ok';
  } finally {
    verifyDb.close();
  }

  if (!integrityOk) {
    fs.rmSync(snapshotPath, { force: true });
    throw new Error(`Backup integrity_check failed for ${snapshotPath}`);
  }

  const sizeBytes = fs.statSync(snapshotPath).size;

  // Prune older snapshots beyond retentionCount
  const allSnapshots = fs
    .readdirSync(backupDir)
    .filter((name) => /^user_workspace_.*\.db$/.test(name))
    .sort()
    .reverse();

  const prunedFiles: string[] = [];
  for (const staleName of allSnapshots.slice(retentionCount)) {
    const staleFullPath = path.join(backupDir, staleName);
    fs.rmSync(staleFullPath, { force: true });
    prunedFiles.push(staleName);
  }

  return {
    sourceDbPath,
    snapshotPath,
    integrityOk,
    sizeBytes,
    retainedCount: Math.min(allSnapshots.length, retentionCount),
    prunedFiles,
    createdAtUtc: new Date().toISOString(),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  backupWorkspaceDb()
    .then((result) => {
      console.log('[Financia Workspace Backup]', JSON.stringify(result, null, 2));
    })
    .catch((err) => {
      console.error('[Financia Workspace Backup FAILED]', err instanceof Error ? err.message : err);
      process.exitCode = 1;
    });
}
