import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PreviewStore } from '../dist/preview-store.js';
import { createPreview } from '../dist/preview.js';
import { parseDeliverables } from '../dist/deliverables.js';
import { getMeetingTranscript } from '../dist/transcript-adapter.js';
import { commitPreview, SheetsWriteError } from '../dist/commit.js';
import { previewMeetingDigest, postMeetingDigest } from '../dist/slack.js';
import { SlackSendError } from '../dist/slack-adapter.js';

// This demonstration deliberately does not load .env, real credentials, or network adapters.
const env = Object.freeze({ AGORA_CLIENT_ID: 'northstar-goods', GOOGLE_SHEETS_SPREADSHEET_ID: 'simulation-sheet',
  GOOGLE_APPLICATION_CREDENTIALS: '/not-used-in-simulation.json', SLACK_WORKSPACE_NAME: 'simulation',
  SLACK_CHANNEL_NAME: 'simulation-only', SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/SIMULATION/NOTREAL/NOTASECRET' });
const config = { clientId: 'northstar-goods', spreadsheetId: 'simulation-sheet', tab: 'Deliverables', credentialsPath: '/not-used' };
const proposed_tasks = JSON.parse(await readFile(new URL('../fixtures/preview-proposed-tasks.json', import.meta.url), 'utf8'));
const root = await mkdtemp(join(tmpdir(), 'agora-recovery-demo-'));
let counter = 0;

async function scenario({ sheetTimeout = false, slackMode = 'rejection' } = {}) {
  const path = join(root, `case-${++counter}.sqlite`);
  let store = new PreviewStore(path);
  const now = new Date();
  const clock = () => new Date(now);
  const rows = [['task_id', 'client_id', 'title', 'owner', 'due_date', 'status'],
    ['TASK-014', 'northstar-goods', 'Update landing page', 'Alex', '', 'open']];
  let sheetWrites = 0, slackAttempts = 0;
  const read = async () => parseDeliverables({ values: structuredClone(rows) }, config);
  const deps = () => ({ store, env, now: clock, getTranscript: getMeetingTranscript, getDeliverables: read,
    writeTasks: async (tasks) => {
      sheetWrites++;
      rows.push(...tasks.map((task) => [task.task_id, task.client_id, task.title, task.owner ?? '', task.due_date ?? '', task.status]));
      if (sheetTimeout) throw new SheetsWriteError('SIMULATED_TIMEOUT', 'Simulated timeout after accepted append.', 'unknown');
    },
  });
  try {
    const { preview } = await createPreview({ client_id: 'northstar-goods', meeting_id: 'northstar-001',
      source_revision: '1', tracker_snapshot_version: (await read()).snapshot_version, proposed_tasks,
    }, { getTranscript: getMeetingTranscript, getDeliverables: read, repository: () => store, now: clock });
    const request = { client_id: 'northstar-goods', preview_id: preview.preview_id, idempotency_key: 'simulation-commit' };
    await assert.rejects(commitPreview(request, deps()), { code: 'APPROVAL_REQUIRED' });
    assert.equal(sheetWrites, 0);
    // Simulated approval records apply only to this throwaway database and fake adapters.
    store.recordApproval({ preview_id: preview.preview_id, client_id: preview.client_id,
      content_hash: preview.content_hash, approved_at: clock().toISOString(), approved_by: 'simulation-only' });
    let result = await commitPreview(request, deps());
    if (sheetTimeout) {
      assert.equal(result.operation.status, 'unknown');
      store.close(); store = new PreviewStore(path);
      result = await commitPreview(request, deps());
    }
    assert.equal(result.operation.status, 'verified');
    const replay = await commitPreview(request, deps());
    assert.equal(replay.replayed, true); assert.equal(sheetWrites, 1); assert.equal(rows.length, 4);
    if (sheetTimeout) return { sheetWrites, taskCount: rows.length - 1, reconciledAfterRestart: true };

    const { digest } = previewMeetingDigest(store, 'northstar-goods', result.operation.operation_id, env, clock());
    const post = () => postMeetingDigest(store, 'northstar-goods', digest.digest_id, { env, now: clock,
      send: async () => {
        slackAttempts++;
        if (slackMode === 'timeout') throw new SlackSendError('SIMULATED_TIMEOUT', 'Simulated lost webhook response.', 'unknown');
        if (slackAttempts === 1) throw new SlackSendError('SIMULATED_REJECTION', 'Simulated definite webhook rejection.', 'rejected');
      },
    });
    await assert.rejects(post(), { code: 'DIGEST_APPROVAL_REQUIRED' }); assert.equal(slackAttempts, 0);
    store.recordDigestApproval({ digest_id: digest.digest_id, client_id: digest.client_id, content_hash: digest.content_hash,
      approved_at: clock().toISOString(), approved_by: 'simulation-only' });
    const first = await post();
    assert.equal(first.delivery.status, slackMode === 'timeout' ? 'unknown' : 'failed');
    const second = await post();
    assert.equal(second.delivery.status, slackMode === 'timeout' ? 'unknown' : 'acknowledged');
    const third = await post(); assert.equal(third.replayed, true);
    assert.equal(slackAttempts, slackMode === 'timeout' ? 1 : 2);
    assert.equal(sheetWrites, 1); assert.equal(rows.length, 4);
    return { sheetWrites, slackAttempts, deliveryStatus: second.delivery.status, taskCount: rows.length - 1 };
  } finally { store.close(); }
}

try {
  console.log('SIMULATED recovery demo: no live APIs, credentials, messages, or tracker changes.');
  const retry = await scenario();
  console.log(`PASS approval gates: unapproved calls made zero external attempts.`);
  console.log(`PASS delivery-only retry: ${retry.sheetWrites} simulated Sheets write, ${retry.slackAttempts} Slack attempts, ${retry.taskCount} total tracker tasks.`);
  const uncertain = await scenario({ slackMode: 'timeout' });
  console.log(`PASS uncertain Slack outcome: status ${uncertain.deliveryStatus}; ${uncertain.slackAttempts} send attempt despite repeated calls.`);
  const recovery = await scenario({ sheetTimeout: true });
  console.log(`PASS Sheets timeout + restart: saved IDs reconciled; ${recovery.sheetWrites} append and ${recovery.taskCount} total tracker tasks.`);
  console.log('All recovery checks passed. Throwaway databases removed.');
} finally { await rm(root, { recursive: true, force: true }); }
