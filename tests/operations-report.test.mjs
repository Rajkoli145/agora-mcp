import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { PreviewStore } from '../dist/preview-store.js';
import { operationsReport } from '../dist/operations-report.js';
const time = '2026-12-22T10:00:00.000Z';
const opId = 'op_64458f62-4ebf-4480-b8cf-cc61eecc4e9b';
function operation(client = 'customer', status = 'unknown', id = opId) {
  return { operation_id: id, client_id: client, preview_id: 'preview_66c9d5a2-53dd-4f4d-8c0b-956c5464edcb', meeting_id: 'meeting-001', idempotency_key: 'test-key', content_hash: 'hash',
    destination: { spreadsheet_id: 'SECRET', range: 'SECRET' }, approved_by: 'PRIVATE', approved_at: time, started_at: time, updated_at: time,
    status, created_tasks: [], existing_task_ids: [], error_code: null, message: 'SECRET transcript' };
}
async function isolated(fn) {
  const directory = await mkdtemp(join(tmpdir(), 'agora-ops-report-'));
  try { await fn(directory, { AGORA_DATA_DIR: directory, AGORA_CLIENT_ID: 'customer' }); } finally { await rm(directory, { recursive: true, force: true }); }
}
test('operations report is read-only, client-scoped, redacted and flags unknown effects', () => isolated(async (directory, env) => {
  const path = join(directory, 'agora.sqlite'); const store = new PreviewStore(path);
  store.saveOperation(operation());
  const other = operation('other-company', 'unknown', 'op_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  other.preview_id = 'preview_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'; other.idempotency_key = 'other-key'; store.saveOperation(other); store.close();
  const before = await readFile(path);
  const report = operationsReport(env, new Date('2026-12-22T10:10:00.000Z'));
  assert.equal(report.provider_calls, 0); assert.equal(report.state_modified, false);
  assert.equal(report.counts.operations.unknown, 1); assert.equal(report.attention_required, true);
  assert.deepEqual(report.alerts, ['SHEETS_OUTCOME_UNKNOWN']);
  assert.equal(report.attention.operations.length, 1); assert.equal(report.attention.operations[0].operation_id, opId);
  assert.equal(JSON.stringify(report).includes('SECRET'), false); assert.equal(JSON.stringify(report).includes('PRIVATE'), false);
  assert.equal(JSON.stringify(report).includes('other-company'), false);
  assert.deepEqual(await readFile(path), before);
}));

test('stalled operations and deliveries are flagged with a configurable threshold', () => isolated(async (directory, env) => {
  const store = new PreviewStore(join(directory, 'agora.sqlite')); store.saveOperation(operation('customer', 'applying'));
  store.saveDelivery({ delivery_id: 'delivery_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', digest_id: 'digest_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    operation_id: opId, client_id: 'customer', content_hash: 'hash', status: 'sending', attempt_count: 1, started_at: time, updated_at: time,
    approved_by: 'PRIVATE', approved_at: time, next_retry_at: null, error_code: null, message: 'SECRET' }); store.close();
  const now = new Date('2026-12-22T10:10:00.000Z');
  assert.ok(operationsReport(env, now).alerts.includes('STALLED_EXECUTION'));
  assert.equal(operationsReport({ ...env, AGORA_STALLED_AFTER_SECONDS: '1200' }, now).alerts.includes('STALLED_EXECUTION'), false);
  assert.throws(() => operationsReport({ ...env, AGORA_STALLED_AFTER_SECONDS: 'NaN' }, now), { code: 'OPERATIONS_CONFIG_INVALID' });
}));

test('completed effects do not create false alerts; missing state is not created', () => isolated(async (directory, env) => {
  assert.throws(() => operationsReport(env), { code: 'OPERATIONS_REPORT_UNAVAILABLE' });
  await assert.rejects(readFile(join(directory, 'agora.sqlite')));
  const store = new PreviewStore(join(directory, 'agora.sqlite')); store.saveOperation(operation('customer', 'verified')); store.close();
  const report = operationsReport(env); assert.equal(report.attention_required, false); assert.deepEqual(report.alerts, []);
}));

test('future schema and invalid receipts fail without exposing data or migrating state', () => isolated(async (directory, env) => {
  const path = join(directory, 'agora.sqlite'); new PreviewStore(path).close();
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA user_version = 999');
    assert.throws(() => operationsReport(env), { code: 'DATABASE_VERSION_UNSUPPORTED' });
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 999);
    db.exec('PRAGMA user_version = 4');
    db.prepare('INSERT INTO operations VALUES (?, ?, ?, ?, ?, ?, ?)').run('op-secret', 'preview-secret', 'customer', 'meeting', 'key', 'unknown', 'SECRET invalid JSON');
    assert.throws(() => operationsReport(env), e => e.code === 'OPERATIONS_REPORT_UNAVAILABLE' && !e.message.includes('SECRET'));
  } finally { db.close(); }
}));
