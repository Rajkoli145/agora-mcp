import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { getMeetingTranscript } from '../dist/transcript-adapter.js';
import { parseDeliverables } from '../dist/deliverables.js';
import { createPreview, previewResult, verifyPreview } from '../dist/preview.js';
import { PreviewStore } from '../dist/preview-store.js';
import { registerPreviewTools } from '../dist/preview-tools.js';

const tasks = JSON.parse(await readFile(new URL('../fixtures/preview-proposed-tasks.json', import.meta.url), 'utf8'));
const config = { clientId: 'northstar-goods', spreadsheetId: 'test-sheet', tab: 'Deliverables', credentialsPath: '/unused.json' };
const tracker = () => parseDeliverables({ values: [
  ['task_id', 'client_id', 'title', 'owner', 'due_date', 'status'],
  ['TASK-014', 'northstar-goods', 'Update landing page', 'Alex', '', 'open'],
] }, config);
const clock = () => new Date('2026-12-22T07:00:00.000Z');
const request = () => ({ client_id: 'northstar-goods', meeting_id: 'northstar-001',
  source_revision: '1', tracker_snapshot_version: tracker().snapshot_version, proposed_tasks: structuredClone(tasks) });
function deps(store, overrides = {}) {
  return { getTranscript: getMeetingTranscript, getDeliverables: async () => tracker(), repository: () => store, now: clock, ...overrides };
}

test('known meeting produces two creates and one explicit existing match, with verified evidence', async () => {
  const store = new PreviewStore(':memory:');
  try {
    const { preview, review_status } = await createPreview(request(), deps(store));
    assert.equal(review_status, 'pending_review');
    assert.deepEqual(preview.summary, { create_count: 2, existing_count: 1, needs_review_count: 0 });
    assert.deepEqual(preview.items.map((item) => item.action), ['create', 'create', 'skip_existing']);
    assert.equal(preview.items[1].proposed.due_date, null);
    assert.deepEqual(preview.items[1].unresolved_fields, ['due_date']);
    assert.equal(preview.items[2].existing_matches[0].task_id, 'TASK-014');
    assert.equal(preview.approval, 'not_approved');
    assert.equal(preview.timezone, 'Asia/Kolkata');
    assert.deepEqual(preview.destination, { spreadsheet_id: 'test-sheet', range: "'Deliverables'!A:F" });
    assert.equal(verifyPreview(preview), true);
    assert.equal(verifyPreview({ ...preview, destination: { ...preview.destination, spreadsheet_id: 'changed' } }), false);
    assert.deepEqual(store.get(preview.preview_id, 'northstar-goods'), preview);
    assert.equal(store.get(preview.preview_id, 'other-client'), undefined);
  } finally { store.close(); }
});

test('invalid evidence and cross-client source fail before reading Sheets or storing', async () => {
  for (const mode of ['quote', 'segment', 'client']) {
    const input = request();
    if (mode === 'quote') input.proposed_tasks[0].evidence[0].quote = 'A fabricated quote';
    if (mode === 'segment') input.proposed_tasks[0].evidence[0].segment_id = 's99';
    if (mode === 'client') input.client_id = 'other-client';
    let reads = 0;
    let saves = 0;
    await assert.rejects(createPreview(input, deps({ save() { saves++; } }, {
      getDeliverables: async () => { reads++; return tracker(); },
    })), { code: mode === 'client' ? 'CLIENT_MISMATCH' : 'INVALID_EVIDENCE' });
    assert.equal(reads, 0);
    assert.equal(saves, 0);
  }
});

test('changed sources, nonexistent task IDs, and duplicate proposals do not persist a preview', async () => {
  for (const mode of ['source', 'snapshot', 'missing-task', 'duplicate']) {
    const input = request();
    if (mode === 'source') input.source_revision = 'old';
    if (mode === 'snapshot') input.tracker_snapshot_version = '0'.repeat(64);
    if (mode === 'missing-task') input.proposed_tasks[2].existing_task_id = 'TASK-999';
    if (mode === 'duplicate') input.proposed_tasks.push(structuredClone(input.proposed_tasks[0]));
    let saves = 0;
    await assert.rejects(createPreview(input, deps({ save() { saves++; } })), {
      code: { source: 'SOURCE_CHANGED', snapshot: 'TRACKER_CHANGED', 'missing-task': 'TASK_NOT_FOUND', duplicate: 'DUPLICATE_PROPOSAL' }[mode],
    });
    assert.equal(saves, 0);
  }
});

test('similar titles and unsupported model-suggested matches require review, not automatic skips', async () => {
  const store = new PreviewStore(':memory:');
  try {
    const input = request();
    input.proposed_tasks = [{ ...input.proposed_tasks[0], title: 'Landing page update' }];
    let result = await createPreview(input, deps(store));
    assert.equal(result.preview.items[0].action, 'needs_review');
    assert.equal(result.preview.items[0].match_reason, 'similar_title');
    input.proposed_tasks[0].title = 'A different task';
    input.proposed_tasks[0].existing_task_id = 'TASK-014';
    result = await createPreview(input, deps(store));
    assert.equal(result.preview.items[0].action, 'needs_review');
    assert.equal(result.preview.items[0].match_reason, 'suggested_match');
  } finally { store.close(); }
});

test('a longer task ID in a quote cannot be mistaken for a shorter ID', async () => {
  const store = new PreviewStore(':memory:');
  try {
    const input = request();
    input.proposed_tasks = [input.proposed_tasks[2]];
    const result = await createPreview(input, deps(store, {
      getDeliverables: async () => ({ ...tracker(), tasks: [
        ...tracker().tasks,
        { ...tracker().tasks[0], task_id: 'TASK-01', row_number: 3 },
      ] }),
    }));
    assert.deepEqual(result.preview.items[0].existing_matches.map((item) => item.task_id), ['TASK-014']);
  } finally { store.close(); }
});

test('two commitments in the same segment with different quotes can be proposed separately', async () => {
  const store = new PreviewStore(':memory:');
  try {
    const source = await getMeetingTranscript('northstar-001');
    source.segments[0].text = 'I will send the revised forecast. I will review the budget.';
    const input = request();
    input.proposed_tasks = [
      { ...input.proposed_tasks[0], due_date: null, evidence: [{ segment_id: 's01', quote: 'I will send the revised forecast.' }] },
      { ...input.proposed_tasks[1], evidence: [{ segment_id: 's01', quote: 'I will review the budget.' }] },
    ];
    const result = await createPreview(input, deps(store, { getTranscript: async () => source }));
    assert.equal(result.preview.summary.create_count, 2);
  } finally { store.close(); }
});

test('SQLite preview survives reopen, cannot be overwritten, and expires without content mutation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agora-preview-'));
  const path = join(directory, 'agora.sqlite');
  let store = new PreviewStore(path);
  try {
    const { preview } = await createPreview(request(), deps(store));
    assert.throws(() => store.save(preview), { code: 'PREVIEW_STORAGE_FAILED' });
    const db = new DatabaseSync(path);
    try {
      assert.throws(() => db.prepare('UPDATE previews SET client_id = ? WHERE preview_id = ?').run('other-client', preview.preview_id), /cannot be updated/);
    } finally { db.close(); }
    store.close();
    store = new PreviewStore(path);
    const restored = store.get(preview.preview_id, preview.client_id);
    assert.deepEqual(restored, preview);
    assert.equal(previewResult(restored, new Date(preview.expires_at)).review_status, 'expired');
    assert.equal(verifyPreview(restored), true);
  } finally { store.close(); await rm(directory, { recursive: true, force: true }); }
});

test('MCP preview and retrieval return stored structured results; forged approval and destinations are rejected', { timeout: 15000 }, async () => {
  const store = new PreviewStore(':memory:');
  const server = new McpServer({ name: 'preview-test', version: '0.1.0' });
  let reads = 0;
  registerPreviewTools(server, {
    repository: store, now: clock,
    getDeliverables: async () => { reads++; return tracker(); },
  });
  const client = new Client({ name: 'preview-test', version: '0.1.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const result = await client.callTool({ name: 'preview_deliverable_updates', arguments: request() });
    assert.notEqual(result.isError, true);
    assert.equal(reads, 1);
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    assert.equal(result.structuredContent.preview.summary.create_count, 2);
    const retrieved = await client.callTool({ name: 'get_deliverable_preview', arguments: {
      client_id: 'northstar-goods', preview_id: result.structuredContent.preview.preview_id,
    } });
    assert.deepEqual(retrieved.structuredContent, result.structuredContent);
    for (const field of [{ approved: true }, { destination: 'different-sheet' }]) {
      const invalid = await client.callTool({ name: 'preview_deliverable_updates', arguments: { ...request(), ...field } });
      assert.equal(invalid.isError, true);
    }
    const other = await client.callTool({ name: 'get_deliverable_preview', arguments: {
      client_id: 'other-client', preview_id: result.structuredContent.preview.preview_id,
    } });
    assert.equal(other.isError, true);
    assert.match(other.content[0].text, /CLIENT_NOT_CONFIGURED/);
    assert.equal(reads, 1);
  } finally { await client.close(); await server.close(); store.close(); }
});
