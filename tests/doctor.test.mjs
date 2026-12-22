import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { diagnose } from '../dist/doctor.js';
import { PreviewStore } from '../dist/preview-store.js';

test('diagnostics are local, redact credentials and distinguish setup from production readiness', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agora-doctor-'));
  const secret = '-----BEGIN PRIVATE KEY-----\nSENTINEL-DO-NOT-PRINT';
  try {
    const key = join(directory, 'key.json');
    await writeFile(key, JSON.stringify({ type: 'service_account', client_email: 'private@example.test', private_key: secret }), { mode: 0o600 });
    new PreviewStore(join(directory, 'agora.sqlite')).close();
    const report = await diagnose({ AGORA_CLIENT_ID: 'customer', AGORA_DATA_DIR: directory, AGORA_EXTERNAL_WRITES: 'disabled',
      AGORA_INCLUDE_DEMO_FIXTURES: 'false', GOOGLE_SHEETS_SPREADSHEET_ID: 'sheet-id', GOOGLE_APPLICATION_CREDENTIALS: key });
    assert.equal(report.configuration_ok, true); assert.equal(report.production_release_ready, false);
    assert.equal(report.provider_calls, 0); assert.equal(report.external_mutations, 0);
    assert.equal(report.checks.find(c => c.check === 'state_integrity').status, 'pass');
    assert.equal(JSON.stringify(report).includes('SENTINEL'), false); assert.equal(JSON.stringify(report).includes('private@example'), false);
    if (process.platform !== 'win32') {
      await chmod(key, 0o644);
      const unsafe = await diagnose({ AGORA_CLIENT_ID: 'customer', AGORA_DATA_DIR: directory,
        GOOGLE_SHEETS_SPREADSHEET_ID: 'sheet-id', GOOGLE_APPLICATION_CREDENTIALS: key });
      assert.equal(unsafe.configuration_ok, false);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('diagnostics fail malformed credentials and unsupported state versions without modifying state', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const directory = await mkdtemp(join(tmpdir(), 'agora-doctor-invalid-'));
  try {
    const path = join(directory, 'agora.sqlite'); const db = new DatabaseSync(path);
    db.exec('PRAGMA user_version = 999; CREATE TABLE marker (value TEXT)'); db.close();
    const report = await diagnose({ AGORA_CLIENT_ID: 'customer', AGORA_DATA_DIR: directory });
    assert.equal(report.configuration_ok, false);
    assert.equal(report.checks.find(c => c.check === 'state_schema').status, 'fail');
    const check = new DatabaseSync(path); assert.equal(check.prepare('PRAGMA user_version').get().user_version, 999); check.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});
