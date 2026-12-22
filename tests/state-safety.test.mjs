import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm, readFile, writeFile, stat, access } from 'node:fs/promises';
import { tmpdir, platform } from 'node:os';
import { join } from 'node:path';
import { PreviewStore } from '../dist/preview-store.js';
import { currentSchemaVersion } from '../dist/database-migrations.js';
import { backupState } from '../dist/state-backup.js';
import { executionScope } from '../dist/execution-scope.js';

test('database migrations create the current schema and reopen without changing records', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agora-migrate-'));
  const path = join(directory, 'state.sqlite');
  try {
    new PreviewStore(path).close();
    let db = new DatabaseSync(path);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, currentSchemaVersion);
    db.prepare('INSERT INTO approvals VALUES (?, ?, ?)').run('preview-marker', 'client', '{"marker":1}'); db.close();
    new PreviewStore(path).close();
    db = new DatabaseSync(path);
    assert.equal(db.prepare('SELECT payload FROM approvals').get().payload, '{"marker":1}');
    assert.ok(db.prepare('PRAGMA table_info(execution_lock)').all().some((column) => column.name === 'process_scope'));
    db.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('unversioned legacy state upgrades without rewriting existing approvals or operations', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agora-legacy-'));
  const path = join(directory, 'legacy.sqlite');
  try {
    new PreviewStore(path).close();
    let db = new DatabaseSync(path);
    db.exec('ALTER TABLE execution_lock DROP COLUMN process_scope; PRAGMA user_version = 0;');
    db.prepare('INSERT INTO approvals VALUES (?, ?, ?)').run('legacy-preview', 'client', '{"original":"approval"}');
    db.prepare('INSERT INTO operations VALUES (?, ?, ?, ?, ?, ?, ?)').run('legacy-op', 'legacy-preview', 'client', 'meeting', 'original-key', 'verified', '{"original":"receipt"}');
    db.close();
    new PreviewStore(path).close();
    db = new DatabaseSync(path);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, currentSchemaVersion);
    assert.equal(db.prepare('SELECT payload FROM approvals').get().payload, '{"original":"approval"}');
    assert.equal(db.prepare('SELECT payload FROM operations').get().payload, '{"original":"receipt"}');
    db.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('newer database versions are rejected instead of downgraded', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agora-future-'));
  const path = join(directory, 'future.sqlite');
  try {
    const db = new DatabaseSync(path);
    db.exec(`PRAGMA user_version = ${currentSchemaVersion + 1}; CREATE TABLE future_state (value TEXT); INSERT INTO future_state VALUES ('keep');`);
    db.close();
    assert.throws(() => new PreviewStore(path), { code: 'DATABASE_VERSION_UNSUPPORTED' });
    const check = new DatabaseSync(path);
    assert.equal(check.prepare('SELECT value FROM future_state').get().value, 'keep');
    assert.equal(check.prepare('PRAGMA user_version').get().user_version, currentSchemaVersion + 1);
    check.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('locks from other or unknown process contexts are not reclaimed, even with an absent PID', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agora-scope-'));
  const path = join(directory, 'state.sqlite');
  const store = new PreviewStore(path);
  const db = new DatabaseSync(path);
  try {
    for (const scope of ['other-host-or-container', null]) {
      db.prepare('INSERT INTO execution_lock VALUES (1, ?, ?, ?)').run('preserve-lock', 2147483647, scope);
      assert.throws(() => store.acquireExecutionLock(), { code: 'EXECUTION_CONTEXT_MISMATCH' });
      assert.equal(db.prepare('SELECT owner FROM execution_lock').get().owner, 'preserve-lock');
      db.exec('DELETE FROM execution_lock');
    }
    db.prepare('INSERT INTO execution_lock VALUES (1, ?, ?, ?)').run('dead-local-process', 2147483647, executionScope());
    const release = store.acquireExecutionLock();
    assert.notEqual(db.prepare('SELECT owner FROM execution_lock').get().owner, 'dead-local-process');
    release();
  } finally { db.close(); store.close(); await rm(directory, { recursive: true, force: true }); }
});

test('SQLite backup captures committed WAL data and an isolated restore copy leaves the source unchanged', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agora-backup-'));
  const source = join(directory, 'source.sqlite'), target = join(directory, 'backup.sqlite');
  const db = new DatabaseSync(source);
  try {
    db.exec('PRAGMA journal_mode = WAL; CREATE TABLE operations (payload TEXT);');
    db.prepare('INSERT INTO operations VALUES (?)').run('verified-operation');
    const result = await backupState(source, target);
    assert.equal(result.integrity, 'ok'); assert.equal(result.counts.operations, 1);
    if (platform() !== 'win32') assert.equal((await stat(target)).mode & 0o777, 0o600);
    const restored = new DatabaseSync(target);
    try {
      assert.equal(restored.prepare('SELECT payload FROM operations').get().payload, 'verified-operation');
      restored.prepare('INSERT INTO operations VALUES (?)').run('isolated-restore-drill');
    } finally { restored.close(); }
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operations').get().count, 1);
  } finally { db.close(); await rm(directory, { recursive: true, force: true }); }
});

test('backup refuses to overwrite an existing file or the source database', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agora-backup-path-'));
  const source = join(directory, 'source.sqlite'), target = join(directory, 'existing.txt');
  try {
    const db = new DatabaseSync(source); db.exec('CREATE TABLE marker (value TEXT)'); db.close();
    await writeFile(target, 'keep-existing-content');
    await assert.rejects(backupState(source, target), { code: 'BACKUP_EXISTS' });
    assert.equal(await readFile(target, 'utf8'), 'keep-existing-content');
    await assert.rejects(backupState(source, source), { code: 'BACKUP_PATH_INVALID' });
    const check = new DatabaseSync(source); assert.ok(check.prepare('SELECT * FROM marker').all()); check.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('a failed backup removes only its own partial destination', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agora-backup-failure-'));
  const source = join(directory, 'invalid.sqlite'), target = join(directory, 'partial.sqlite');
  try {
    await writeFile(source, 'not a SQLite database');
    await assert.rejects(backupState(source, target), { code: 'BACKUP_FAILED' });
    await assert.rejects(access(target));
    assert.equal(await readFile(source, 'utf8'), 'not a SQLite database');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('revocation records survive reopen and verified backup without alteration', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agora-revocation-backup-'));
  const path = join(directory, 'state.sqlite'), target = join(directory, 'backup.sqlite');
  try {
    new PreviewStore(path).close();
    let db = new DatabaseSync(path);
    db.prepare('INSERT INTO approval_revocations VALUES (?, ?, ?, ?, ?, ?, ?)').run('preview', 'preview-test', 'customer', 'hash', 'operator', new Date().toISOString(), 'Withdrawn');
    assert.throws(() => db.exec('DELETE FROM approval_revocations'), /cannot be deleted/); db.close();
    const store = new PreviewStore(path);
    try { assert.equal(store.isRevoked('preview', 'preview-test', 'customer'), true); } finally { store.close(); }
    const result = await backupState(path, target); assert.equal(result.counts.approval_revocations, 1);
    db = new DatabaseSync(target); assert.equal(db.prepare('SELECT reason FROM approval_revocations').get().reason, 'Withdrawn'); db.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});
