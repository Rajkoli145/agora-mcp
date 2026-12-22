import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { PreviewStore } from '../dist/preview-store.js';
import { createPreview } from '../dist/preview.js';
import { getMeetingTranscript } from '../dist/transcript-adapter.js';
import { parseDeliverables } from '../dist/deliverables.js';
import { previewMeetingDigest, postMeetingDigest, reviewableDigest, verifyDigest } from '../dist/slack.js';
import { readSlackConfig, sendSlackDigest, slackPayload, SlackSendError } from '../dist/slack-adapter.js';
import { registerSlackTools } from '../dist/slack-tools.js';
import { registerCommitTools } from '../dist/commit-tools.js';

const fakeUrl = 'https://hooks.slack.com/services/TTEST/BTEST/FAKE_SECRET';
const tasks = JSON.parse(await readFile(new URL('../fixtures/preview-proposed-tasks.json', import.meta.url), 'utf8'));
async function harness(path = ':memory:') {
  const h = { store: new PreviewStore(path), sends: 0, mode: 'ok', time: new Date('2026-12-22T08:00:00.000Z'),
    env: { AGORA_CLIENT_ID: 'northstar-goods', SLACK_WEBHOOK_URL: fakeUrl,
      SLACK_CHANNEL_NAME: 'agora-demo', SLACK_WORKSPACE_NAME: 'agora-team' } };
  h.now = () => new Date(h.time);
  const tracker = parseDeliverables({ values: [
    ['task_id', 'client_id', 'title', 'owner', 'due_date', 'status'],
    ['TASK-014', 'northstar-goods', 'Update landing page', 'Alex', '', 'open'],
  ] }, { clientId: 'northstar-goods', spreadsheetId: 'test-sheet', tab: 'Deliverables', credentialsPath: '/unused' });
  const result = await createPreview({ client_id: 'northstar-goods', meeting_id: 'northstar-001',
    source_revision: '1', tracker_snapshot_version: tracker.snapshot_version, proposed_tasks: tasks,
  }, { getTranscript: getMeetingTranscript, getDeliverables: async () => tracker, repository: () => h.store, now: h.now });
  const preview = result.preview;
  h.operation = { operation_id: `op_${randomUUID()}`, preview_id: preview.preview_id,
    client_id: preview.client_id, meeting_id: preview.meeting_id, idempotency_key: 'slack-test-op',
    content_hash: preview.content_hash, destination: preview.destination, approved_by: 'human',
    approved_at: h.now().toISOString(), started_at: h.now().toISOString(), updated_at: h.now().toISOString(), status: 'verified',
    created_tasks: preview.items.filter((item) => item.action === 'create').map((item, i) => ({
      proposal_id: item.proposal_id, task_id: `TASK-${i + 1}`, client_id: preview.client_id,
      title: item.proposed.title, owner: item.proposed.owner, due_date: item.proposed.due_date, status: 'open', row_number: i + 3,
    })), existing_task_ids: ['TASK-014'], error_code: null, message: 'Verified test operation',
  };
  h.store.saveOperation(h.operation);
  h.draft = () => previewMeetingDigest(h.store, 'northstar-goods', h.operation.operation_id, h.env, h.now()).digest;
  h.approve = (digest) => h.store.recordDigestApproval({ digest_id: digest.digest_id, client_id: digest.client_id,
    content_hash: digest.content_hash, approved_at: h.now().toISOString(), approved_by: 'human' });
  h.send = async (config, text) => {
    h.sends++;
    assert.equal(config.webhookUrl, fakeUrl);
    assert.match(text, /Review the campaign budget/);
    if (h.mode === 'reject') throw new SlackSendError('SLACK_REJECTED', 'Rejected', 'rejected');
    if (h.mode === 'rate') throw new SlackSendError('SLACK_RATE_LIMITED', 'Rate limited', 'rejected', 60);
    if (h.mode === 'unknown') throw new Error('Untrusted raw transport failure');
  };
  h.post = (digest) => postMeetingDigest(h.store, 'northstar-goods', digest.digest_id, { env: h.env, now: h.now, send: h.send });
  return h;
}

test('Slack config restricts the endpoint and errors never expose the supplied URL', () => {
  for (const url of ['http://hooks.slack.com/services/T/B/SECRET', 'https://other.example/services/T/B/SECRET',
    fakeUrl + '?secret=unsafe', 'https://user:pass@hooks.slack.com/services/T/B/SECRET']) {
    assert.throws(() => readSlackConfig({ SLACK_WEBHOOK_URL: url }), (error) => error.code === 'SLACK_NOT_CONFIGURED' && !error.message.includes('SECRET'));
  }
});

test('digest uses verified saved tasks, preserves unknown deadlines, and never includes the webhook secret', async () => {
  const h = await harness();
  try {
    const digest = h.draft();
    assert.equal(verifyDigest(digest), true);
    assert.equal(verifyDigest({ ...digest, text: digest.text + ' changed' }), false);
    assert.match(digest.text, /Due: Not agreed/);
    assert.match(digest.text, /synthetic transcript demo/);
    assert.equal(JSON.stringify(digest).includes('FAKE_SECRET'), false);
    assert.deepEqual(h.store.getDigest(digest.digest_id, digest.client_id), digest);
    assert.equal(h.sends, 0);
    assert.equal(h.store.getDigest(digest.digest_id, 'other-client'), undefined);
    h.store.updateOperation({ ...h.operation, status: 'unknown' });
    assert.throws(h.draft, { code: 'SHEETS_NOT_VERIFIED' });
  } finally { h.store.close(); }
});

test('Sheets approval cannot approve Slack, and no send occurs without digest approval', async () => {
  const h = await harness();
  try {
    h.store.recordApproval({ preview_id: h.operation.preview_id, client_id: h.operation.client_id,
      content_hash: h.operation.content_hash, approved_at: h.now().toISOString(), approved_by: 'human' });
    const digest = h.draft();
    await assert.rejects(h.post(digest), { code: 'DIGEST_APPROVAL_REQUIRED' });
    assert.equal(h.sends, 0);
    assert.equal(h.store.deliveryForDigest(digest.digest_id, digest.client_id), undefined);
  } finally { h.store.close(); }
});

test('approved send is acknowledged once, replayed safely, and leaves the Sheets operation unchanged', async () => {
  const h = await harness();
  try {
    const original = h.store.operationById(h.operation.operation_id, 'northstar-goods');
    const digest = h.draft(); h.approve(digest);
    const first = await h.post(digest);
    assert.equal(first.delivery.status, 'acknowledged');
    const replay = await h.post(digest);
    assert.equal(replay.replayed, true); assert.deepEqual(replay.delivery, first.delivery);
    assert.equal(h.sends, 1);
    assert.deepEqual(h.store.operationById(h.operation.operation_id, 'northstar-goods'), original);
    const second = h.draft(); h.approve(second);
    await assert.rejects(h.post(second), { code: 'DELIVERY_EXISTS' });
    assert.equal(h.sends, 1);
  } finally { h.store.close(); }
});

test('expiry, webhook changes, label changes, and altered operation block sending', async () => {
  for (const mode of ['expiry', 'webhook', 'channel', 'operation']) {
    const h = await harness();
    try {
      const digest = h.draft(); h.approve(digest);
      if (mode === 'expiry') h.time = new Date(digest.expires_at);
      if (mode === 'webhook') h.env.SLACK_WEBHOOK_URL = fakeUrl.replace('FAKE_SECRET', 'NEW_FAKE_SECRET');
      if (mode === 'channel') h.env.SLACK_CHANNEL_NAME = 'other-channel';
      if (mode === 'operation') h.store.updateOperation({ ...h.operation, message: 'changed' });
      await assert.rejects(h.post(digest), { code: mode === 'expiry' ? 'DIGEST_EXPIRED'
        : mode === 'operation' ? 'SHEETS_NOT_VERIFIED' : 'SLACK_DESTINATION_CHANGED' });
      assert.equal(h.sends, 0);
    } finally { h.store.close(); }
  }
});

test('definite Slack rejection can retry delivery alone with a persisted attempt counter', async () => {
  const h = await harness();
  try {
    const digest = h.draft(); h.approve(digest); h.mode = 'reject';
    const failed = await h.post(digest);
    assert.equal(failed.delivery.status, 'failed');
    h.mode = 'ok';
    const success = await h.post(digest);
    assert.equal(success.delivery.status, 'acknowledged');
    assert.equal(success.delivery.delivery_id, failed.delivery.delivery_id);
    assert.equal(success.delivery.attempt_count, 2);
    assert.equal(h.store.operationById(h.operation.operation_id, 'northstar-goods').status, 'verified');
  } finally { h.store.close(); }
});

test('unknown delivery is never automatically retried, including through a different digest', async () => {
  const h = await harness();
  try {
    const digest = h.draft(); h.approve(digest); h.mode = 'unknown';
    assert.equal((await h.post(digest)).delivery.status, 'unknown');
    assert.equal((await h.post(digest)).replayed, true);
    const second = h.draft(); h.approve(second);
    await assert.rejects(h.post(second), { code: 'DELIVERY_EXISTS' });
    assert.equal(h.sends, 1);
  } finally { h.store.close(); }
});

test('rate-limited delivery honors the recorded retry time', async () => {
  const h = await harness();
  try {
    const digest = h.draft(); h.approve(digest); h.mode = 'rate';
    const result = await h.post(digest);
    assert.ok(result.delivery.next_retry_at);
    await assert.rejects(h.post(digest), { code: 'SLACK_RETRY_LATER' });
    assert.equal(h.sends, 1);
    h.time = new Date(h.time.getTime() + 61000); h.mode = 'ok';
    assert.equal((await h.post(digest)).delivery.status, 'acknowledged');
    assert.equal(h.sends, 2);
  } finally { h.store.close(); }
});

test('interrupted sending state is converted to unknown without a second post', async () => {
  const h = await harness();
  try {
    const digest = h.draft(); h.approve(digest);
    h.store.saveDelivery({ delivery_id: 'delivery-interrupted', digest_id: digest.digest_id,
      operation_id: digest.operation_id, client_id: digest.client_id, content_hash: digest.content_hash,
      status: 'sending', attempt_count: 1, started_at: h.now().toISOString(), updated_at: h.now().toISOString(),
      approved_by: 'human', approved_at: h.now().toISOString(), next_retry_at: null, error_code: null, message: 'interrupted' });
    assert.equal((await h.post(digest)).delivery.status, 'unknown');
    assert.equal(h.sends, 0);
  } finally { h.store.close(); }
});

test('digest, approval, and acknowledgment survive SQLite reopen', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agora-slack-'));
  const path = join(directory, 'agora.sqlite');
  const h = await harness(path);
  try {
    const digest = h.draft(); h.approve(digest);
    await h.post(digest);
    h.store.close(); h.store = new PreviewStore(path);
    assert.equal(h.store.digestApproval(digest.digest_id, digest.client_id).content_hash, digest.content_hash);
    assert.deepEqual(h.store.getDigest(digest.digest_id, digest.client_id), digest);
    assert.equal((await h.post(digest)).replayed, true);
    assert.equal(h.sends, 1);
  } finally { h.store.close(); await rm(directory, { recursive: true, force: true }); }
});

test('concurrent posts are serialized before the network call', async () => {
  const h = await harness(); let release;
  try {
    const digest = h.draft(); h.approve(digest);
    let entered; const started = new Promise((resolve) => { entered = resolve; });
    const gate = new Promise((resolve) => { release = resolve; });
    const running = postMeetingDigest(h.store, digest.client_id, digest.digest_id, { env: h.env, now: h.now,
      send: async (...args) => { entered(); await gate; await h.send(...args); } });
    await started;
    await assert.rejects(h.post(digest), { code: 'EXECUTION_BUSY' });
    release(); await running;
    assert.equal(h.sends, 1);
  } finally { release?.(); h.store.close(); }
});

test('webhook adapter sends one plain-text request and sanitizes uncertain errors', async () => {
  const config = readSlackConfig({ SLACK_WEBHOOK_URL: fakeUrl, SLACK_CHANNEL_NAME: 'agora-demo', SLACK_WORKSPACE_NAME: 'agora-team' });
  let calls = 0;
  await sendSlackDigest(config, '<!channel> literal', async (url, options) => {
    calls++; assert.equal(url, fakeUrl); assert.equal(options.redirect, 'error');
    const body = JSON.parse(options.body);
    assert.equal(body.blocks[0].text.type, 'plain_text'); assert.equal(body.parse, 'none');
    assert.equal(body.mrkdwn, false); assert.equal('channel' in body, false);
    return new Response('ok', { status: 200 });
  });
  assert.equal(calls, 1);
  for (const status of [200, 500, 408]) {
    await assert.rejects(sendSlackDigest(config, 'test', async () => new Response('unexpected', { status })), { outcome: 'unknown' });
  }
  await assert.rejects(sendSlackDigest(config, 'test', async () => new Response('rate_limited', { status: 429, headers: { 'Retry-After': '60' } })), { outcome: 'rejected', retryAfterSeconds: 60 });
  await assert.rejects(sendSlackDigest(config, 'test', async () => { throw new Error(fakeUrl); }),
    (error) => error.outcome === 'unknown' && !error.message.includes('FAKE_SECRET'));
  const payload = slackPayload('a'.repeat(2799) + '😀' + 'b'.repeat(3000));
  assert.equal(payload.blocks.map((block) => block.text.text).join(''), payload.text);
  assert.ok(payload.blocks.every((block) => block.text.text.length <= 2800));
  const paragraphs = slackPayload('Task one\nOwner: Raj\n\nTask two\nOwner: Sam');
  assert.equal(paragraphs.blocks.length, 2);
  assert.equal(paragraphs.blocks.map((block) => block.text.text).join(''), paragraphs.text);
  assert.ok(slackPayload('Task\n\n'.repeat(100)).blocks.length <= 50);
});

test('MCP digest preview, approval gate, post, retrieval and operation status work together', { timeout: 15000 }, async () => {
  const h = await harness();
  const server = new McpServer({ name: 'slack-test', version: '0.1.0' });
  registerSlackTools(server, { store: h.store, env: h.env, now: h.now, send: h.send });
  registerCommitTools(server, { store: h.store, env: h.env });
  const client = new Client({ name: 'slack-test', version: '0.1.0' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(st); await client.connect(ct);
    const draft = await client.callTool({ name: 'preview_meeting_digest', arguments: { client_id: 'northstar-goods', operation_id: h.operation.operation_id } });
    assert.notEqual(draft.isError, true);
    const digest = draft.structuredContent.digest;
    const args = { client_id: 'northstar-goods', digest_id: digest.digest_id };
    const blocked = await client.callTool({ name: 'post_meeting_digest', arguments: args });
    assert.equal(blocked.isError, true); assert.equal(h.sends, 0);
    h.approve(digest);
    const forged = await client.callTool({ name: 'post_meeting_digest', arguments: { ...args, text: 'unreviewed message', approved: true } });
    assert.equal(forged.isError, true); assert.equal(h.sends, 0);
    const reopened = await client.callTool({ name: 'get_meeting_digest', arguments: args });
    assert.equal(reopened.structuredContent.approval_status, 'approved');
    const posted = await client.callTool({ name: 'post_meeting_digest', arguments: args });
    assert.equal(posted.structuredContent.delivery.status, 'acknowledged');
    const status = await client.callTool({ name: 'get_operation_status', arguments: { client_id: 'northstar-goods', operation_id: h.operation.operation_id } });
    assert.equal(status.structuredContent.operation.status, 'verified');
    assert.equal(status.structuredContent.slack_delivery.status, 'acknowledged');
    assert.equal(h.sends, 1);
  } finally { await client.close(); await server.close(); h.store.close(); }
});

test('Slack approval cannot be piped into the human confirmation command', () => {
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/approve-digest.mjs', import.meta.url)), 'digest_test'],
    { input: 'APPROVE\n', encoding: 'utf8', timeout: 10000 });
  assert.equal(run.status, 1); assert.match(run.stderr, /HUMAN_CONFIRMATION_REQUIRED/);
});

test('digest revocation blocks delivery and reapproval; acknowledgments cannot be undone by revocation', async () => {
  const h = await harness();
  try {
    const digest = h.draft(); h.approve(digest);
    h.store.revokeApproval('digest', digest.digest_id, digest.client_id, 'human', 'Wrong wording');
    assert.throws(() => h.approve(digest), { code: 'APPROVAL_REVOKED' });
    await assert.rejects(h.post(digest), { code: 'DIGEST_APPROVAL_REQUIRED' });
    assert.equal(h.sends, 0);
    const fresh = h.draft(); h.approve(fresh);
    assert.equal((await h.post(fresh)).delivery.status, 'acknowledged');
    assert.throws(() => h.store.revokeApproval('digest', fresh.digest_id, fresh.client_id, 'human', 'Already sent'), { code: 'ACTION_ALREADY_STARTED' });
  } finally { h.store.close(); }
});
