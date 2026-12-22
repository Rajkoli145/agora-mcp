import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { migrateDatabase } from './database-migrations.ts';
import { PreviewError } from './errors.ts';

export function openStateDatabase(path: string): DatabaseSync {
  let db: DatabaseSync | undefined;
  try {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    db = new DatabaseSync(path);
    if (path !== ':memory:') chmodSync(path, 0o600);
    db.exec('PRAGMA busy_timeout = 5000');
    migrateDatabase(db);
    return db;
  } catch (error) {
    db?.close();
    if (error instanceof PreviewError) throw error;
    throw new PreviewError('PREVIEW_STORAGE_FAILED', 'Unable to open the local state database. Check the data directory permissions.');
  }
}
