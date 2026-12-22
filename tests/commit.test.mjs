import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { getMeetingTranscript } from '../dist/transcript-adapter.js';
import { parseDeliverables } from '../dist/deliverables.js';
import { createPreview, fingerprint } from '../dist/preview.js';
import { PreviewStore } from '../dist/preview-store.js';
import { commitPreview, SheetsWriteError } from '../dist/commit.js';
import { sheetTaskRows } from '../dist/google-sheets-adapter.js';
import { registerCommitTools } from '../dist/commit-tools.js';

const proposals = JSON.parse(await readFile(new URL('../fixtures/preview-proposed-tasks.json', import.meta.url), 'utf8'));
const env = { AGORA_CLIENT_ID: 'northstar-goods', GOOGLE_SHEETS_SPREADSHEET_ID: 'test-sheet', GOOGLE_APPLICATION_CREDENTIALS: '/unused.json' };
const config = { clientId: 'northstar-goods', spreadsheetId: 'test-sheet', tab: 'Deliverables', credentialsPath: '/unused.json' };

async function harness(path = ':memory:') {
  const h = {
    store: new PreviewStore(path), env: { ...env },
    source: await getMeetingTranscript('northstar-001'),
    rows: [['task_id', 'client_id', 'title', 'owner', 'due_date', 'status'],
      ['TASK-014', 'northstar-goods', 'Update landing page', 'Alex', '', 'open']],
    time: new Date('2026-12-22T07:00:00.000Z'), writes: 0, reads: 0, failRead: false, mode: 'success',
  };
  h.now = () => new Date(h.time);
  h.read = async () => {
    h.reads++;
    if (h.failRead) throw new Error('Read failed');
    return parseDeliverables({ values: structuredClone(h.rows) }, config);
  };
  h.write = async (tasks) => {
    h.writes++;
    if (h.mode === 'rejected') throw new SheetsWriteError('SHEETS_ACCESS_DENIED', 'Editor access required.', 'rejected');
    if (h.mode !== 'timeout-before') h.rows.push(...sheetTaskRows(tasks));
    if (h.mode === 'timeout-after' || h.mode === 'timeout-before') throw new SheetsWriteError('SHEETS_TIMEOUT', 'timeout', 'unknown');
    if (h.mode === 'readback-fails') h.failRead = true;
  };
  h.makePreview = async (tasks = structuredClone(proposals)) => {
    const tracker = await h.read();
    const result = await createPreview({ client_id: 'northstar-goods', meeting_id: 'northstar-001',
      source_revision: '1', tracker_snapshot_version: tracker.snapshot_version, proposed_tasks: tasks }, {
      getTranscript: async () => h.source, getDeliverables: h.read, repository: () => h.store, now: h.now,
    });
    return result.preview;
  };
  h.approve = (preview) => h.store.recordApproval({ preview_id: preview.preview_id, client_id: preview.client_id,
    content_hash: preview.content_hash, approved_at: h.now().toISOString(), approved_by: 'human-test-user' });
  h.deps = () => ({ store: h.store, env: h.env, getTranscript: async () => h.source,
    getDeliverables: h.read, writeTasks: h.write, now: h.now });
  h.input = (preview, key = 'test-operation-001') => ({ client_id: 'northstar-goods', preview_id: preview.preview_id, idempotency_key: key });
  return h;
}

test('commit requires recorded approval; model-approved flags cannot authorize writes', async () => {
  const h = await harness();
  try {
    const preview = await h.makePreview();
    await assert.rejects(commitPreview(h.input(preview), h.deps()), { code: 'APPROVAL_REQUIRED' });
    await assert.rejects(commitPreview({ ...h.input(preview), approved: true }, h.deps()));
    assert.equal(h.writes, 0);
    assert.equal(h.store.operationByPreview(preview.preview_id, preview.client_id), undefined);
  } finally { h.store.close(); }
});

test('approved commit writes two exact tasks, preserves the existing row, and verifies read-back', async () => {
  const h = await harness();
  try {
    const preview = await h.makePreview(); h.approve(preview);
    const original = structuredClone(h.rows[1]);
    const result = await commitPreview(h.input(preview), h.deps());
    assert.equal(result.operation.status, 'verified');
    assert.equal(h.writes, 1);
    assert.equal(h.rows.length, 4);
    assert.deepEqual(h.rows[1], original);
    assert.deepEqual(result.operation.existing_task_ids, ['TASK-014']);
    assert.equal(result.operation.created_tasks[1].due_date, null);
    assert.deepEqual(result.operation.created_tasks.map((task) => task.row_number), [3, 4]);
    assert.equal(result.operation.approved_by, 'human-test-user');
    const replay = await commitPreview(h.input(preview), h.deps());
    assert.equal(replay.replayed, true);
    assert.deepEqual(replay.operation, result.operation);
    assert.equal(h.writes, 1);
    await assert.rejects(commitPreview(h.input(preview, 'different-key'), h.deps()), { code: 'IDEMPOTENCY_CONFLICT' });
  } finally { h.store.close(); }
});

test('expired, edited tracker, changed source, and changed destination block all writes', async () => {
  for (const mode of ['expired', 'tracker', 'source', 'destination']) {
    const h = await harness();
    try {
      const preview = await h.makePreview(); h.approve(preview);
      if (mode === 'expired') h.time = new Date(Date.parse(preview.expires_at));
      if (mode === 'tracker') h.rows[1][3] = 'Changed owner';
      if (mode === 'source') h.source.segments[0].text += ' Additional source text.';
      if (mode === 'destination') h.env.GOOGLE_SHEETS_SPREADSHEET_ID = 'other-sheet';
      await assert.rejects(commitPreview(h.input(preview), h.deps()), {
        code: { expired: 'PREVIEW_EXPIRED', tracker: 'TRACKER_CHANGED', source: 'SOURCE_CHANGED', destination: 'DESTINATION_CHANGED' }[mode],
      });
      assert.equal(h.writes, 0);
    } finally { h.store.close(); }
  }
});

test('fresh previews of an already processed meeting cannot create duplicates', async () => {
  const h = await harness();
  try {
    const first = await h.makePreview(); h.approve(first);
    await commitPreview(h.input(first), h.deps());
    const alternate = structuredClone(proposals[0]); alternate.title = 'Alternate description';
    const second = await h.makePreview([alternate]); h.approve(second);
    await assert.rejects(commitPreview(h.input(second, 'second-operation'), h.deps()), { code: 'MEETING_ALREADY_PROCESSED' });
    await assert.rejects(commitPreview(h.input(second), h.deps()), { code: 'IDEMPOTENCY_CONFLICT' });
    assert.equal(h.writes, 1);
  } finally { h.store.close(); }
});

test('timeout after an accepted append reconciles saved IDs without repeating the write', async () => {
  const h = await harness();
  try {
    const preview = await h.makePreview(); h.approve(preview); h.mode = 'timeout-after';
    const uncertain = await commitPreview(h.input(preview), h.deps());
    assert.equal(uncertain.operation.status, 'unknown');
    assert.equal(h.rows.length, 4);
    const recovered = await commitPreview(h.input(preview), h.deps());
    assert.equal(recovered.operation.status, 'verified');
    assert.equal(h.writes, 1);
    assert.deepEqual(recovered.operation.created_tasks.map((t) => t.task_id), uncertain.operation.created_tasks.map((t) => t.task_id));
  } finally { h.store.close(); }
});

test('unverifiable timeouts remain unknown and reserve the meeting; no automatic append retry', async () => {
  const h = await harness();
  try {
    const preview = await h.makePreview(); h.approve(preview); h.mode = 'timeout-before';
    await commitPreview(h.input(preview), h.deps());
    assert.equal((await commitPreview(h.input(preview), h.deps())).operation.status, 'unknown');
    const second = await h.makePreview(); h.approve(second);
    await assert.rejects(commitPreview(h.input(second, 'another-operation'), h.deps()), { code: 'MEETING_ALREADY_PROCESSED' });
    assert.equal(h.writes, 1);
    assert.equal(h.rows.length, 2);
  } finally { h.store.close(); }
});

test('successful append with failed read-back is unknown until reconciliation succeeds', async () => {
  const h = await harness();
  try {
    const preview = await h.makePreview(); h.approve(preview); h.mode = 'readback-fails';
    const result = await commitPreview(h.input(preview), h.deps());
    assert.equal(result.operation.status, 'unknown');
    h.failRead = false;
    assert.equal((await commitPreview(h.input(preview), h.deps())).operation.status, 'verified');
    assert.equal(h.writes, 1);
  } finally { h.store.close(); }
});

test('definite rejection is recorded and a new reviewed preview can retry after access is fixed', async () => {
  const h = await harness();
  try {
    const first = await h.makePreview(); h.approve(first); h.mode = 'rejected';
    assert.equal((await commitPreview(h.input(first), h.deps())).operation.status, 'failed');
    h.mode = 'success';
    assert.equal((await commitPreview(h.input(first), h.deps())).operation.status, 'failed');
    assert.equal(h.writes, 1);
    const second = await h.makePreview(); h.approve(second);
    assert.equal((await commitPreview(h.input(second, 'new-approved-attempt'), h.deps())).operation.status, 'verified');
    assert.equal(h.writes, 2);
  } finally { h.store.close(); }
});

test('SQLite lock prevents overlapping writes while a commit awaits its adapter', async () => {
  const h = await harness();
  let release;
  try {
    const preview = await h.makePreview(); h.approve(preview);
    let entered;
    const waiting = new Promise((resolve) => { entered = resolve; });
    const gate = new Promise((resolve) => { release = resolve; });
    const dependencies = h.deps();
    dependencies.writeTasks = async (tasks) => { entered(); await gate; await h.write(tasks); };
    const running = commitPreview(h.input(preview), dependencies);
    await waiting;
    await assert.rejects(commitPreview(h.input(preview), h.deps()), { code: 'EXECUTION_BUSY' });
    release();
    assert.equal((await running).operation.status, 'verified');
    assert.equal(h.writes, 1);
  } finally { release?.(); h.store.close(); }
});

test('operation and approval records survive a database reopen and replay without external writes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agora-commit-'));
  const h = await harness(join(directory, 'agora.sqlite'));
  try {
    const preview = await h.makePreview(); h.approve(preview);
    const result = await commitPreview(h.input(preview), h.deps());
    h.store.close(); h.store = new PreviewStore(join(directory, 'agora.sqlite'));
    assert.equal(h.store.isApproved(preview.preview_id, preview.client_id, preview.content_hash), true);
    const replay = await commitPreview(h.input(preview), h.deps());
    assert.deepEqual(replay.operation, result.operation);
    assert.equal(h.writes, 1);
  } finally { h.store.close(); await rm(directory, { recursive: true, force: true }); }
});

test('MCP commits and operation receipts use the persisted preview and reject forged content', { timeout: 15000 }, async () => {
  const h = await harness();
  const server = new McpServer({ name: 'commit-test', version: '0.1.0' });
  registerCommitTools(server, { store: h.store, env: h.env, now: h.now,
    getTranscript: async () => h.source, getDeliverables: h.read, writeTasks: h.write });
  const client = new Client({ name: 'commit-test', version: '0.1.0' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(st); await client.connect(ct);
    const preview = await h.makePreview();
    const blocked = await client.callTool({ name: 'commit_deliverable_updates', arguments: h.input(preview) });
    assert.equal(blocked.isError, true); assert.match(blocked.content[0].text, /APPROVAL_REQUIRED/);
    h.approve(preview);
    const forged = await client.callTool({ name: 'commit_deliverable_updates', arguments: { ...h.input(preview), approved: true, proposed_tasks: [] } });
    assert.equal(forged.isError, true); assert.equal(h.writes, 0);
    const result = await client.callTool({ name: 'commit_deliverable_updates', arguments: h.input(preview) });
    assert.notEqual(result.isError, true); assert.equal(result.structuredContent.operation.status, 'verified');
    const receipt = await client.callTool({ name: 'get_operation_status', arguments: {
      client_id: 'northstar-goods', operation_id: result.structuredContent.operation.operation_id,
    } });
    assert.deepEqual(receipt.structuredContent.operation, result.structuredContent.operation);
    assert.equal(h.writes, 1);
  } finally { await client.close(); await server.close(); h.store.close(); }
});

test('approval cannot be piped, and Sheets task values preserve literal text and nullable fields', () => {
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/approve-preview.mjs', import.meta.url)), 'preview_test'],
    { input: 'APPROVE\n', encoding: 'utf8', timeout: 10000 });
  assert.equal(run.status, 1); assert.match(run.stderr, /HUMAN_CONFIRMATION_REQUIRED/);
  assert.deepEqual(sheetTaskRows([{ task_id: 'TASK-test', client_id: 'northstar-goods', title: '=literal text',
    owner: null, due_date: null, status: 'open', row_number: null, proposal_id: 'proposal-1' }]),
  [['TASK-test', 'northstar-goods', '=literal text', '', '', 'open']]);
});

test('revoked preview stays revoked across reapproval and blocks writes without deleting original approval', async () => {
  const h = await harness();
  try {
    const preview = await h.makePreview(); h.approve(preview);
    assert.throws(() => h.store.revokeApproval('preview', preview.preview_id, 'other-client', 'human', 'Wrong client'), { code: 'APPROVAL_TARGET_NOT_FOUND' });
    const first = h.store.revokeApproval('preview', preview.preview_id, preview.client_id, 'human', 'Incorrect owner');
    assert.equal(first.replayed, false);
    assert.equal(h.store.revokeApproval('preview', preview.preview_id, preview.client_id, 'human', 'Repeat').replayed, true);
    assert.equal(h.store.isApproved(preview.preview_id, preview.client_id, preview.content_hash), false);
    assert.throws(() => h.approve(preview), { code: 'APPROVAL_REVOKED' });
    await assert.rejects(commitPreview({ client_id: preview.client_id, preview_id: preview.preview_id, idempotency_key: 'revoked-test' }, h.deps()), { code: 'APPROVAL_REQUIRED' });
    assert.equal(h.writes, 0);
  } finally { h.store.close(); }
});

test('revocation cannot claim to undo an executed Sheets operation', async () => {
  const h = await harness();
  try {
    const preview = await h.makePreview(); h.approve(preview);
    const result = await commitPreview({ client_id: preview.client_id, preview_id: preview.preview_id, idempotency_key: 'executed-test' }, h.deps());
    assert.equal(result.operation.status, 'verified');
    assert.throws(() => h.store.revokeApproval('preview', preview.preview_id, preview.client_id, 'human', 'Too late'), { code: 'ACTION_ALREADY_STARTED' });
    assert.equal(h.store.isRevoked('preview', preview.preview_id, preview.client_id), false);
  } finally { h.store.close(); }
});
