import type { DatabaseSync } from 'node:sqlite';
import { PreviewError } from './errors.ts';

export const currentSchemaVersion = 4;
const migrations = [
  { version: 1, sql: `
        CREATE TABLE IF NOT EXISTS previews (
          preview_id TEXT PRIMARY KEY,
          client_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          payload TEXT NOT NULL
        );
        CREATE TRIGGER IF NOT EXISTS previews_immutable BEFORE UPDATE ON previews
        BEGIN SELECT RAISE(ABORT, 'Previews cannot be updated'); END;
        CREATE TABLE IF NOT EXISTS approvals (
          preview_id TEXT PRIMARY KEY, client_id TEXT NOT NULL, payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS operations (
          operation_id TEXT PRIMARY KEY, preview_id TEXT UNIQUE NOT NULL,
          client_id TEXT NOT NULL, meeting_id TEXT NOT NULL,
          idempotency_key TEXT UNIQUE NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS execution_lock (
          id INTEGER PRIMARY KEY CHECK (id = 1), owner TEXT NOT NULL, process_id INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS digest_previews (
          digest_id TEXT PRIMARY KEY, client_id TEXT NOT NULL, payload TEXT NOT NULL
        );
        CREATE TRIGGER IF NOT EXISTS digests_immutable BEFORE UPDATE ON digest_previews
        BEGIN SELECT RAISE(ABORT, 'Digest previews cannot be updated'); END;
        CREATE TABLE IF NOT EXISTS digest_approvals (
          digest_id TEXT PRIMARY KEY, client_id TEXT NOT NULL, payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS slack_deliveries (
          delivery_id TEXT PRIMARY KEY, digest_id TEXT UNIQUE NOT NULL,
          operation_id TEXT NOT NULL, client_id TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS one_active_slack_delivery ON slack_deliveries (operation_id) WHERE status != 'failed';
        CREATE TABLE IF NOT EXISTS slack_delivery_attempts (
          delivery_id TEXT NOT NULL, attempt_number INTEGER NOT NULL, payload TEXT NOT NULL,
          PRIMARY KEY (delivery_id, attempt_number)
        );
` },
  { version: 2, sql: 'ALTER TABLE execution_lock ADD COLUMN process_scope TEXT;' },
  { version: 3, sql: `
    CREATE TABLE IF NOT EXISTS meeting_revisions (
      client_id TEXT NOT NULL, meeting_id TEXT NOT NULL, revision INTEGER NOT NULL,
      content_hash TEXT NOT NULL, imported_at TEXT NOT NULL, payload TEXT NOT NULL,
      PRIMARY KEY (client_id, meeting_id, revision)
    );
    CREATE TRIGGER IF NOT EXISTS meeting_revisions_immutable BEFORE UPDATE ON meeting_revisions
    BEGIN SELECT RAISE(ABORT, 'Meeting revisions cannot be updated'); END;
  ` },
  { version: 4, sql: `
    CREATE TABLE IF NOT EXISTS approval_revocations (
      kind TEXT NOT NULL CHECK (kind IN ('preview', 'digest')), entity_id TEXT NOT NULL,
      client_id TEXT NOT NULL, content_hash TEXT NOT NULL, revoked_by TEXT NOT NULL,
      revoked_at TEXT NOT NULL, reason TEXT NOT NULL,
      PRIMARY KEY (kind, entity_id, client_id)
    );
    CREATE TRIGGER IF NOT EXISTS revocations_immutable BEFORE UPDATE ON approval_revocations
    BEGIN SELECT RAISE(ABORT, 'Revocations cannot be updated'); END;
    CREATE TRIGGER IF NOT EXISTS revocations_retained BEFORE DELETE ON approval_revocations
    BEGIN SELECT RAISE(ABORT, 'Revocations cannot be deleted'); END;
  ` },

];

export function migrateDatabase(db: DatabaseSync): void {
  const version = () => Number(db.prepare('PRAGMA user_version').get()?.user_version);
  if (version() > currentSchemaVersion) {
    throw new PreviewError('DATABASE_VERSION_UNSUPPORTED', 'This state database belongs to a newer Agora release. Upgrade the application; do not downgrade the database.');
  }
  if (version() === currentSchemaVersion) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (version() > currentSchemaVersion) throw new PreviewError('DATABASE_VERSION_UNSUPPORTED', 'The database was upgraded by a newer application.');
    for (const migration of migrations) {
      if (migration.version <= version()) continue;
      db.exec(migration.sql);
      db.exec(`PRAGMA user_version = ${migration.version}`);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
