import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { importTranscriptFile } from '../dist/transcript-import.js';
import { getMeetingTranscript, listMeetings } from '../dist/transcript-adapter.js';
import { PreviewStore } from '../dist/preview-store.js';
import { parseDeliverables } from '../dist/deliverables.js';
import { sheetTaskRows } from '../dist/google-sheets-adapter.js';
import { registerPreviewTools } from '../dist/preview-tools.js';
import { registerCommitTools } from '../dist/commit-tools.js';
import { registerSlackTools } from '../dist/slack-tools.js';

console.log('CUSTOMER INPUT REHEARSAL: fictional imported data, simulated human approval, fake Sheets/Slack. No live APIs or model calls.');
const directory = await mkdtemp(join(tmpdir(), 'agora-customer-demo-'));
const env = { AGORA_DATA_DIR: directory, AGORA_CLIENT_ID: 'example-company', AGORA_INCLUDE_DEMO_FIXTURES: 'false',
  AGORA_EXTERNAL_WRITES: 'enabled', GOOGLE_SHEETS_SPREADSHEET_ID: 'fake-sheet', GOOGLE_APPLICATION_CREDENTIALS: '/unused',
  SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/TDEMO/BDEMO/FAKE', SLACK_CHANNEL_NAME: 'test', SLACK_WORKSPACE_NAME: 'test' };
let store, client, server;
try {
  const imported = await importTranscriptFile(fileURLToPath(new URL('../fixtures/import-example.json', import.meta.url)), {}, env);
  assert.equal(imported.meeting.source_revision, '1');
  assert.equal((await listMeetings('example-company', 0, 20, env)).meetings.length, 1);
  const source = await getMeetingTranscript('planning-001', env);
  assert.equal(source.source, 'customer_upload');
  console.log('PASS import, persistent revision, meeting discovery, source retrieval.');
  store = new PreviewStore(join(directory, 'agora.sqlite'));
  const rows = [['task_id', 'client_id', 'title', 'owner', 'due_date', 'status'],
    ['TASK-014', 'example-company', 'Update landing page', 'Alex', '', 'open']];
  const config = { clientId: 'example-company', spreadsheetId: 'fake-sheet', tab: 'Deliverables', credentialsPath: '/unused' };
  const tracker = async () => parseDeliverables({ values: rows }, config);
  let writes = 0, sends = 0;
  server = new McpServer({ name: 'customer-demo', version: '0.1.0' });
  registerPreviewTools(server, { env, repository: store, getDeliverables: tracker });
  registerCommitTools(server, { env, store, getDeliverables: tracker,
    writeTasks: async tasks => { writes++; rows.push(...sheetTaskRows(tasks)); } });
  registerSlackTools(server, { env, store, send: async (_config, text) => {
    assert.match(text, /Fictional export example/); assert.doesNotMatch(text, /Source: synthetic transcript demo/); sends++;
  } });
  client = new Client({ name: 'customer-demo', version: '0.1.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError) throw new Error(`${name}: ${result.content[0].text}`);
    return result.structuredContent;
  };
  // These proposals are handwritten test inputs, not an evaluated model extraction.
  const proposals = JSON.parse(await readFile(new URL('../fixtures/preview-proposed-tasks.json', import.meta.url), 'utf8'));
  const draft = await call('preview_deliverable_updates', { client_id: env.AGORA_CLIENT_ID, meeting_id: 'planning-001',
    source_revision: '1', tracker_snapshot_version: (await tracker()).snapshot_version, proposed_tasks: proposals });
  assert.deepEqual(draft.preview.summary, { create_count: 2, existing_count: 1, needs_review_count: 0 });
  assert.equal(draft.preview.items[1].proposed.due_date, null);
  const commitArgs = { client_id: env.AGORA_CLIENT_ID, preview_id: draft.preview.preview_id, idempotency_key: 'customer-demo-commit' };
  const blocked = await client.callTool({ name: 'commit_deliverable_updates', arguments: commitArgs });
  assert.equal(blocked.isError, true); assert.equal(writes, 0);
  console.log('PASS evidence-linked preview: two creates, one existing match, unknown deadline preserved; unapproved commit blocked.');
  store.recordApproval({ client_id: env.AGORA_CLIENT_ID, preview_id: draft.preview.preview_id, content_hash: draft.preview.content_hash,
    approved_by: 'simulated-reviewer', approved_at: new Date().toISOString() });
  const committed = await call('commit_deliverable_updates', commitArgs);
  assert.equal(committed.operation.status, 'verified');
  assert.equal((await call('commit_deliverable_updates', commitArgs)).replayed, true);
  assert.equal(writes, 1); assert.equal(rows.length, 4);
  console.log('PASS approved simulated Sheets write, read-back verification, replay without duplicate rows.');
  const digest = (await call('preview_meeting_digest', { client_id: env.AGORA_CLIENT_ID, operation_id: committed.operation.operation_id })).digest;
  const postArgs = { client_id: env.AGORA_CLIENT_ID, digest_id: digest.digest_id };
  assert.equal((await client.callTool({ name: 'post_meeting_digest', arguments: postArgs })).isError, true);
  assert.equal(sends, 0);
  store.recordDigestApproval({ client_id: env.AGORA_CLIENT_ID, digest_id: digest.digest_id, content_hash: digest.content_hash,
    approved_by: 'simulated-reviewer', approved_at: new Date().toISOString() });
  assert.equal((await call('post_meeting_digest', postArgs)).delivery.status, 'acknowledged');
  assert.equal((await call('post_meeting_digest', postArgs)).replayed, true); assert.equal(sends, 1);
  const receipt = await call('get_operation_status', { client_id: env.AGORA_CLIENT_ID, operation_id: committed.operation.operation_id });
  assert.equal(receipt.slack_delivery.status, 'acknowledged');
  console.log('PASS separately approved simulated Slack delivery, replay suppression, combined operation receipt.');
  console.log('Customer-input rehearsal passed. Temporary state removed. Live customer staging and model extraction evaluation remain required.');
} finally {
  await client?.close(); await server?.close(); store?.close();
  await rm(directory, { recursive: true, force: true });
}
