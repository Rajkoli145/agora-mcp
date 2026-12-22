import { DatabaseSync, backup } from 'node:sqlite';
import { mkdir, open, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';

export class StateBackupError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

export async function backupState(source: string, destination: string) {
  if (!isAbsolute(source) || !isAbsolute(destination) || resolve(source) === resolve(destination)) {
    throw new StateBackupError('BACKUP_PATH_INVALID', 'Use different absolute source and destination paths.');
  }
  let sourceDb: DatabaseSync | undefined;
  let checkDb: DatabaseSync | undefined;
  let created = false;
  try {
    if (!(await stat(source)).isFile()) throw new Error('Source is not a file.');
    sourceDb = new DatabaseSync(source, { readOnly: true });
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    const file = await open(destination, 'wx', 0o600);
    created = true;
    await file.close();
    // SQLite's backup API provides a consistent snapshot, including committed WAL data.
    await backup(sourceDb, destination);
    checkDb = new DatabaseSync(destination, { readOnly: true });
    const integrity = checkDb.prepare('PRAGMA integrity_check').all();
    if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok') throw new Error('Invalid snapshot.');
    const counts: Record<string, number> = {};
    for (const table of ['approval_revocations', 'meeting_revisions', 'previews', 'approvals', 'operations', 'digest_previews', 'digest_approvals', 'slack_deliveries', 'slack_delivery_attempts']) {
      const exists = checkDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
      counts[table] = exists ? Number(checkDb.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()?.count) : 0;
    }
    return { backup_path: destination, integrity: 'ok', schema_version: Number(checkDb.prepare('PRAGMA user_version').get()?.user_version), counts };
  } catch (error) {
    checkDb?.close(); checkDb = undefined;
    if (created) await rm(destination, { force: true });
    throw new StateBackupError((error as NodeJS.ErrnoException).code === 'EEXIST' ? 'BACKUP_EXISTS' : 'BACKUP_FAILED',
      (error as NodeJS.ErrnoException).code === 'EEXIST'
        ? 'The backup destination already exists; it was not overwritten.'
        : 'Unable to create a verified backup. Check source, destination, and filesystem permissions.');
  } finally { checkDb?.close(); sourceDb?.close(); }
}
