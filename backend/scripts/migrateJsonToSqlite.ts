import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  DEFAULT_WORKSPACE_DB_PATH,
  type FinanciaDatabaseSchema,
  LEGACY_JSON_STORE_PATH,
  UserWorkspaceDb,
  type WorkspaceRowCounts,
} from '../services/userWorkspaceDb.ts';

export interface MigrationResult {
  migrated: boolean;
  reason: string;
  sourceJsonPath: string;
  targetDbPath: string;
  backupJsonPath: string | null;
  rowCounts: WorkspaceRowCounts;
}

export function migrateJsonToSqlite(options: {
  sourceJsonPath?: string;
  targetDbPath?: string;
  createBackup?: boolean;
} = {}): MigrationResult {
  const sourceJsonPath = options.sourceJsonPath ?? LEGACY_JSON_STORE_PATH;
  const targetDbPath = options.targetDbPath ?? DEFAULT_WORKSPACE_DB_PATH;
  const createBackup = options.createBackup !== false;

  const db = new UserWorkspaceDb(targetDbPath);
  try {
    if (!fs.existsSync(sourceJsonPath)) {
      return {
        migrated: false,
        reason: 'No legacy financia-db.json found; initialized empty SQLite user_workspace.db.',
        sourceJsonPath,
        targetDbPath,
        backupJsonPath: null,
        rowCounts: db.getRowCounts(),
      };
    }

    const raw = fs.readFileSync(sourceJsonPath, 'utf8').trim();
    if (!raw) {
      return {
        migrated: false,
        reason: 'Legacy JSON file is empty; nothing to migrate.',
        sourceJsonPath,
        targetDbPath,
        backupJsonPath: null,
        rowCounts: db.getRowCounts(),
      };
    }

    const parsed = JSON.parse(raw) as Partial<FinanciaDatabaseSchema>;

    let backupJsonPath: string | null = null;
    if (createBackup) {
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      backupJsonPath = `${sourceJsonPath}.bak.${ts}`;
      fs.copyFileSync(sourceJsonPath, backupJsonPath);
    }

    const rowCounts = db.importLegacySnapshot(parsed);
    db.checkpointWal('RESTART');

    return {
      migrated: true,
      reason: 'Successfully migrated legacy JSON workspace into WAL-mode SQLite user_workspace.db.',
      sourceJsonPath,
      targetDbPath,
      backupJsonPath,
      rowCounts,
    };
  } finally {
    db.close();
  }
}

const __filename = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  const result = migrateJsonToSqlite();
  console.log('[Financia Workspace Migration]', JSON.stringify(result, null, 2));
}
