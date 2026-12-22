import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { importTranscriptFile } from '../dist/transcript-import.js';
import { MeetingRegistry } from '../dist/meeting-registry.js';
import { getMeetingTranscript, listMeetings, transcriptPage } from '../dist/transcript-adapter.js';
import { createPreview } from '../dist/preview.js';
import { PreviewStore } from '../dist/preview-store.js';
import { parseDeliverables } from '../dist/deliverables.js';
import { commitPreview } from '../dist/commit.js';

const sample = () => ({ meeting_id: 'customer-001', client_id: 'customer', title: 'Planning meeting',
  started_at: null, timezone: null, source_name: 'Customer export',
  segments: [{ segment_id: 's1', speaker: 'Raj', text: 'I will send the forecast.' }] });
async function isolated(fn) {
  const directory = await mkdtemp(join(tmpdir(), 'agora-import-'));
  const env = { AGORA_DATA_DIR: directory, AGORA_CLIENT_ID: 'customer', AGORA_INCLUDE_DEMO_FIXTURES: 'false' };
  try { await fn(directory, env); } finally { await rm(directory, { recursive: true, force: true }); }
}

test('customer JSON import persists revisions, identical import replays, and latest metadata is discoverable', () => isolated(async (directory, env) => {
  const path = join(directory, 'transcript.json');
  await writeFile(path, JSON.stringify(sample()));
  const first = await importTranscriptFile(path, {}, env);
  assert.equal(first.imported, true); assert.equal(first.meeting.source_revision, '1');
  assert.equal((await importTranscriptFile(path, {}, env)).imported, false);
  const changed = sample(); changed.segments[0].text += ' Before Friday.';
  await writeFile(path, JSON.stringify(changed));
  assert.equal((await importTranscriptFile(path, {}, env)).meeting.source_revision, '2');
  const result = await getMeetingTranscript('customer-001', env);
  assert.equal(result.source_revision, '2'); assert.equal(result.source, 'customer_upload');
  assert.equal(result.started_at, null); assert.equal(result.timezone, null);
  const list = await listMeetings('customer', 0, 20, env);
  assert.equal(list.meetings.length, 1); assert.equal(list.meetings[0].segment_count, 1);
  assert.equal('segments' in list.meetings[0], false);
  await assert.rejects(listMeetings('different', 0, 20, env), { code: 'CLIENT_NOT_CONFIGURED' });
  await assert.rejects(getMeetingTranscript('customer-001', { ...env, AGORA_CLIENT_ID: 'different' }), { code: 'MEETING_NOT_FOUND' });
  const db = new DatabaseSync(join(directory, 'agora.sqlite'));
  try { assert.equal(db.prepare('SELECT COUNT(*) AS n FROM meeting_revisions').get().n, 2);
    assert.throws(() => db.exec("UPDATE meeting_revisions SET payload = '{}'"), /cannot be updated/);
  } finally { db.close(); }
}));

test('text import preserves original lines, stable source references, and unknown speakers and dates', () => isolated(async (directory, env) => {
  const path = join(directory, 'notes.txt');
  await writeFile(path, 'Raj: I will send the report.\r\n\r\n  Sam: Review next week.\r\n');
  await assert.rejects(importTranscriptFile(path, {}, env), { code: 'IMPORT_METADATA_REQUIRED' });
  await importTranscriptFile(path, { meetingId: 'notes-001', title: 'Notes' }, env);
  const transcript = await getMeetingTranscript('notes-001', env);
  assert.deepEqual(transcript.segments.map(s => [s.segment_id, s.speaker, s.source_line]), [['line-1', null, 1], ['line-3', null, 3]]);
  assert.equal(transcript.segments[1].text, '  Sam: Review next week.');
  assert.equal(transcript.timezone, null);
}));

test('invalid formats, unsafe metadata, duplicate IDs, invalid dates and UTF8 do not import', () => isolated(async (directory, env) => {
  const path = join(directory, 'invalid.json');
  for (const value of [
    { ...sample(), meeting_id: '../secret' }, { ...sample(), client_id: 'other' },
    { ...sample(), started_at: 'yesterday' }, { ...sample(), timezone: 'Invalid/Zone' },
    { ...sample(), source: 'synthetic_fixture' }, { ...sample(), source_revision: '99' },
    { ...sample(), segments: [...sample().segments, ...sample().segments] },
    { ...sample(), segments: [] },
  ]) { await writeFile(path, JSON.stringify(value)); await assert.rejects(importTranscriptFile(path, {}, env)); }
  await writeFile(path, Buffer.from([0xc3, 0x28]));
  await assert.rejects(importTranscriptFile(path, {}, env), { code: 'INVALID_TRANSCRIPT_FILE' });
  await writeFile(path, 'a'.repeat(1024 * 1024 + 1));
  await assert.rejects(importTranscriptFile(path, {}, env), { code: 'TRANSCRIPT_TOO_LARGE' });
  await assert.rejects(importTranscriptFile(join(directory, 'recording.mp3'), {}, env), { code: 'UNSUPPORTED_TRANSCRIPT' });
  const registry = new MeetingRegistry(join(directory, 'agora.sqlite'));
  try { assert.equal(registry.count('customer'), 0); } finally { registry.close(); }
}));

test('transcript paging bounds text and visits each segment exactly once', () => isolated(async (directory, env) => {
  const path = join(directory, 'long.json'); const data = sample();
  data.segments = Array.from({ length: 60 }, (_, i) => ({ segment_id: `s${i}`, speaker: null, text: 'a'.repeat(10000) }));
  await writeFile(path, JSON.stringify(data)); await importTranscriptFile(path, {}, env);
  const transcript = await getMeetingTranscript(data.meeting_id, env); const seen = [];
  let offset = 0;
  do { const page = transcriptPage(transcript, offset, 100);
    assert.ok(page.segments.reduce((n, s) => n + s.text.length, 0) <= 50000);
    seen.push(...page.segments.map(s => s.segment_id)); offset = page.pagination.next_offset;
  } while (offset !== null);
  assert.deepEqual(seen, data.segments.map(s => s.segment_id));
}));

test('imported meetings preview, approve and commit through the same pipeline; revision changes block commit', () => isolated(async (directory, env) => {
  const path = join(directory, 'meeting.json'); await writeFile(path, JSON.stringify(sample()));
  await importTranscriptFile(path, {}, env);
  const config = { clientId: 'customer', spreadsheetId: 'test-sheet', tab: 'Deliverables', credentialsPath: '/unused.json' };
  env.GOOGLE_SHEETS_SPREADSHEET_ID = config.spreadsheetId; env.GOOGLE_SHEETS_TAB = config.tab; env.GOOGLE_APPLICATION_CREDENTIALS = config.credentialsPath;
  let rows = [['task_id', 'client_id', 'title', 'owner', 'due_date', 'status']];
  const tracker = async () => parseDeliverables({ values: rows }, config);
  const store = new PreviewStore(join(directory, 'agora.sqlite')); const now = new Date();
  const dependencies = { getTranscript: id => getMeetingTranscript(id, env), getDeliverables: tracker, repository: () => store, now: () => now };
  const request = { client_id: 'customer', meeting_id: 'customer-001', source_revision: '1', tracker_snapshot_version: (await tracker()).snapshot_version,
    proposed_tasks: [{ title: 'Send the forecast', owner: 'Raj', due_date: null, evidence: [{ segment_id: 's1', quote: 'I will send the forecast.' }] }] };
  let writes = 0;
  const deps = { store, env, getTranscript: dependencies.getTranscript, getDeliverables: tracker, now: () => now,
    writeTasks: async tasks => { writes++; rows.push(...tasks.map(t => [t.task_id, t.client_id, t.title, t.owner ?? '', t.due_date ?? '', t.status])); } };
  try {
    const { preview } = await createPreview(request, dependencies);
    assert.equal(preview.source, 'customer_upload'); assert.equal(preview.source_name, 'Customer export');
    assert.ok(preview.warnings.some(w => /timezone/.test(w)));
    store.recordApproval({ preview_id: preview.preview_id, client_id: 'customer', content_hash: preview.content_hash, approved_by: 'operator', approved_at: now.toISOString() });
    const changed = sample(); changed.title = 'Corrected meeting title'; await writeFile(path, JSON.stringify(changed)); await importTranscriptFile(path, {}, env);
    await assert.rejects(commitPreview({ client_id: 'customer', preview_id: preview.preview_id, idempotency_key: 'customer-commit-1' }, deps), { code: 'SOURCE_CHANGED' });
    assert.equal(writes, 0);
    const fresh = (await createPreview({ ...request, source_revision: '2' }, dependencies)).preview;
    store.recordApproval({ preview_id: fresh.preview_id, client_id: 'customer', content_hash: fresh.content_hash, approved_by: 'operator', approved_at: now.toISOString() });
    const input = { client_id: 'customer', preview_id: fresh.preview_id, idempotency_key: 'customer-commit-2' };
    const result = await commitPreview(input, deps); assert.equal(result.operation.status, 'verified');
    assert.equal((await commitPreview(input, deps)).replayed, true); assert.equal(writes, 1);
  } finally { store.close(); }
}));

test('external write switch blocks both integrations before creating execution records or invoking ports', () => isolated(async (directory, env) => {
  const { postMeetingDigest } = await import('../dist/slack.js');
  const store = new PreviewStore(join(directory, 'agora.sqlite'));
  let calls = 0;
  const blocked = { ...env, AGORA_EXTERNAL_WRITES: 'disabled' };
  try {
    await assert.rejects(commitPreview({}, { store, env: blocked, getTranscript: async () => { calls++; },
      getDeliverables: async () => { calls++; }, writeTasks: async () => { calls++; } }), { code: 'EXTERNAL_WRITES_DISABLED' });
    await assert.rejects(postMeetingDigest(store, 'customer', 'unused', { env: blocked, send: async () => { calls++; } }), { code: 'EXTERNAL_WRITES_DISABLED' });
    assert.equal(calls, 0);
    const db = new DatabaseSync(join(directory, 'agora.sqlite'));
    try { assert.equal(db.prepare('SELECT COUNT(*) AS n FROM operations').get().n, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM slack_deliveries').get().n, 0);
    } finally { db.close(); }
  } finally { store.close(); }
}));

test('stdio MCP discovers and pages imported customer input with strict client checks', { timeout: 15000 }, () => isolated(async (directory, env) => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const { fileURLToPath } = await import('node:url');
  const path = join(directory, 'meeting.json'); const data = sample();
  data.segments.push({ segment_id: 's2', speaker: null, text: 'Maybe consider a dashboard.' });
  await writeFile(path, JSON.stringify(data)); await importTranscriptFile(path, {}, env);
  const client = new Client({ name: 'customer-import-test', version: '0.1.0' });
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [fileURLToPath(new URL('../dist/server.js', import.meta.url))], cwd: tmpdir(),
    env: { ...process.env, ...env, GOOGLE_SHEETS_SPREADSHEET_ID: '', GOOGLE_APPLICATION_CREDENTIALS: '', SLACK_WEBHOOK_URL: '' },
  });
  try {
    await client.connect(transport);
    const list = await client.callTool({ name: 'list_meetings', arguments: { client_id: 'customer' } });
    assert.notEqual(list.isError, true); assert.equal(list.structuredContent.meetings.length, 1);
    assert.equal(list.structuredContent.meetings[0].meeting_id, data.meeting_id);
    const first = await client.callTool({ name: 'get_meeting_transcript', arguments: { meeting_id: data.meeting_id, limit: 1 } });
    assert.notEqual(first.isError, true); assert.equal(first.structuredContent.source, 'customer_upload');
    assert.equal(first.structuredContent.pagination.next_offset, 1);
    const second = await client.callTool({ name: 'get_meeting_transcript', arguments: { meeting_id: data.meeting_id, offset: 1, limit: 1 } });
    assert.equal(second.structuredContent.segments[0].segment_id, 's2'); assert.equal(second.structuredContent.pagination.next_offset, null);
    const denied = await client.callTool({ name: 'list_meetings', arguments: { client_id: 'other' } });
    assert.equal(denied.isError, true); assert.match(denied.content[0].text, /CLIENT_NOT_CONFIGURED/);
    const file = await client.callTool({ name: 'get_meeting_transcript', arguments: { meeting_id: path } }); assert.equal(file.isError, true);
  } finally { await client.close(); await transport.close(); }
}));

test('transcript revisions cannot change while an external execution lock is held', () => isolated(async (directory, env) => {
  const path = join(directory, 'meeting.json'); await writeFile(path, JSON.stringify(sample()));
  await importTranscriptFile(path, {}, env);
  const store = new PreviewStore(join(directory, 'agora.sqlite'));
  const release = store.acquireExecutionLock();
  try {
    const changed = sample(); changed.title = 'Changed'; await writeFile(path, JSON.stringify(changed));
    await assert.rejects(importTranscriptFile(path, {}, env), { code: 'EXECUTION_BUSY' });
    assert.equal((await getMeetingTranscript('customer-001', env)).source_revision, '1');
  } finally { release(); store.close(); }
  assert.equal((await importTranscriptFile(path, {}, env)).meeting.source_revision, '2');
}));
