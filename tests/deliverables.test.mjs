import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDeliverables, listClientDeliverables, readSheetsConfig, trackerRange } from '../dist/deliverables.js';
import { googleFailure, readGoogleSheetValues } from '../dist/google-sheets-adapter.js';

const env = {
  AGORA_CLIENT_ID: 'northstar-goods',
  GOOGLE_SHEETS_SPREADSHEET_ID: 'test-spreadsheet',
  GOOGLE_APPLICATION_CREDENTIALS: '/tmp/unused-test-credentials.json',
};
const config = readSheetsConfig(env);
const header = ['task_id', 'client_id', 'title', 'owner', 'due_date', 'status'];
const row = ['TASK-014', 'northstar-goods', 'Update landing page', 'Alex', '', 'open'];

test('reads the configured client through an injected Sheets reader; preserves unknown fields', async () => {
  let calls = 0;
  const result = await listClientDeliverables('northstar-goods', async (actual) => {
    calls++;
    assert.deepEqual(actual, config);
    return { values: [header, row, [], ['OTHER-1', 'other-client', 'Private other task', '', '', 'open']] };
  }, env);
  assert.equal(calls, 1);
  assert.equal(result.source, 'google_sheets');
  assert.deepEqual(result.tasks, [{
    task_id: 'TASK-014', client_id: 'northstar-goods', title: 'Update landing page',
    owner: 'Alex', due_date: null, status: 'open', row_number: 2,
  }]);
  assert.equal(JSON.stringify(result).includes('Private other task'), false);
  assert.match(result.snapshot_version, /^[0-9a-f]{64}$/);
});

test('unconfigured and different clients cannot invoke the external reader', async () => {
  let calls = 0;
  const reader = async () => { calls++; return { values: [header] }; };
  await assert.rejects(listClientDeliverables('northstar-goods', reader, {}), { code: 'SHEETS_NOT_CONFIGURED' });
  await assert.rejects(listClientDeliverables('other-client', reader, env), { code: 'CLIENT_NOT_CONFIGURED' });
  assert.equal(calls, 0);
});

test('empty tracker is distinct from invalid or unavailable data', () => {
  assert.deepEqual(parseDeliverables({ values: [header] }, config).tasks, []);
  for (const data of [{}, null, { values: 'bad' }, { values: [['wrong_header']] }]) {
    assert.throws(() => parseDeliverables(data, config), { code: 'INVALID_TRACKER' });
  }
});

test('invalid dates, statuses, duplicate IDs, and missing client labels are rejected', () => {
  for (const values of [
    [header, [...row.slice(0, 4), '2026-02-30', 'open']],
    [header, [...row.slice(0, 5), 'invented_status']],
    [header, row, row],
    [header, ['TASK-014', '', 'Unscoped task', '', '', 'open']],
  ]) assert.throws(() => parseDeliverables({ values }, config), { code: 'INVALID_TRACKER' });
});

test('snapshot is stable for the same data and changes with approved-relevant fields', () => {
  const before = parseDeliverables({ values: [header, row] }, config);
  assert.equal(before.snapshot_version, parseDeliverables({ values: [header, row] }, config).snapshot_version);
  const changed = [...row];
  changed[2] = 'Changed title';
  assert.notEqual(before.snapshot_version, parseDeliverables({ values: [header, changed] }, config).snapshot_version);
});

test('quotes tab names safely and rejects URLs in spreadsheet configuration', () => {
  assert.equal(trackerRange({ ...config, tab: "Client's tasks" }), "'Client''s tasks'!A:F");
  assert.throws(() => readSheetsConfig({ ...env, GOOGLE_SHEETS_SPREADSHEET_ID: 'https://example.com' }), { code: 'SHEETS_NOT_CONFIGURED' });
});

test('Google failures are actionable and do not return raw error content', () => {
  for (const [status, code] of [[400, 'INVALID_SHEET_RANGE'], [401, 'GOOGLE_AUTH_FAILED'],
    [403, 'SHEETS_ACCESS_DENIED'], [404, 'SHEET_NOT_FOUND'], [429, 'SHEETS_RATE_LIMITED'],
    [500, 'SHEETS_UNAVAILABLE']]) {
    const failure = googleFailure({ response: { status }, message: 'sensitive-provider-details' });
    assert.equal(failure.code, code);
    assert.equal(failure.message.includes('sensitive-provider-details'), false);
  }
  assert.equal(googleFailure({ code: 'ETIMEDOUT' }).code, 'SHEETS_TIMEOUT');
});

test('bad credential paths fail before attempting a Google request', async () => {
  await assert.rejects(readGoogleSheetValues({ ...config, credentialsPath: 'relative-key.json' }), { code: 'GOOGLE_AUTH_FAILED' });
  await assert.rejects(readGoogleSheetValues({ ...config, credentialsPath: '/agora-test-nonexistent/key.json' }), { code: 'GOOGLE_AUTH_FAILED' });
});
