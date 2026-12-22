import { access, readFile, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { stateDatabasePath } from './config.ts';
import { readSheetsConfig, clientIdSchema } from './deliverables.ts';
import { readSlackConfig } from './slack-adapter.ts';
import { currentSchemaVersion } from './database-migrations.ts';

type Finding = { check: string; status: 'pass' | 'warning' | 'fail'; message: string };
export async function diagnose(env: NodeJS.ProcessEnv = process.env) {
  const checks: Finding[] = [];
  const add = (check: string, status: Finding['status'], message: string) => checks.push({ check, status, message });
  add('node', Number(process.versions.node.split('.')[0]) >= 24 ? 'pass' : 'fail', 'Node 24 or later is required.');
  add('client', clientIdSchema.safeParse(env.AGORA_CLIENT_ID).success ? 'pass' : 'fail', 'Set an explicit deployment client ID.');
  add('external_writes', env.AGORA_EXTERNAL_WRITES === 'disabled' ? 'pass'
    : env.AGORA_EXTERNAL_WRITES === 'enabled' || env.AGORA_EXTERNAL_WRITES === undefined ? 'warning' : 'fail',
    env.AGORA_EXTERNAL_WRITES === 'disabled' ? 'External writes are disabled for setup.'
      : env.AGORA_EXTERNAL_WRITES === 'enabled' ? 'External writes are enabled. Exact human approvals are still required.'
        : env.AGORA_EXTERNAL_WRITES === undefined ? 'Legacy default allows approved writes. Set disabled during pilot setup.' : 'Use enabled or disabled. Other values block writes.');
  add('demo_fixture', env.AGORA_INCLUDE_DEMO_FIXTURES === 'false' ? 'pass' : 'warning',
    env.AGORA_INCLUDE_DEMO_FIXTURES === 'false' ? 'Built-in fictional meeting is hidden.' : 'Set AGORA_INCLUDE_DEMO_FIXTURES=false for customers.');
  try {
    const config = readSheetsConfig(env);
    add('sheets_configuration', 'pass', 'Tracker destination fields are valid. Provider access has not been tested.');
    if (!isAbsolute(config.credentialsPath)) throw new Error('Absolute credentials required.');
    const metadata = await stat(config.credentialsPath);
    if (!metadata.isFile() || metadata.size > 128 * 1024) throw new Error('Invalid credential file.');
    const credential = JSON.parse(await readFile(config.credentialsPath, 'utf8'));
    if (credential.type !== 'service_account' || typeof credential.client_email !== 'string'
      || typeof credential.private_key !== 'string' || !credential.private_key.startsWith('-----BEGIN PRIVATE KEY-----')) throw new Error('Invalid credentials.');
    add('google_credentials', process.platform !== 'win32' && (metadata.mode & 0o077) !== 0 ? 'fail' : 'pass',
      'Service-account structure checked locally. Keep key permissions owner-only; no token was requested.');
  } catch {
    add('google_credentials', 'fail', 'Check Sheets configuration and an absolute, readable service-account key with owner-only permissions.');
  }
  try { readSlackConfig(env); add('slack_configuration', 'pass', 'Webhook configuration is valid. Destination labels and provider access are not verified.'); }
  catch { add('slack_configuration', 'warning', 'Slack is not configured. It is optional until sending follow-ups.'); }
  try {
    const path = stateDatabasePath(env);
    try {
      const metadata = await stat(path);
      if (!metadata.isFile()) throw new Error('Invalid state path.');
      add('state_permissions', process.platform !== 'win32' && (metadata.mode & 0o077) !== 0 ? 'fail' : 'pass', 'State file must have owner-only permissions.');
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        const rows = db.prepare('PRAGMA quick_check').all();
        add('state_integrity', rows.length === 1 && rows[0]?.quick_check === 'ok' ? 'pass' : 'fail', 'Read-only SQLite quick integrity check.');
        const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
        add('state_schema', version > currentSchemaVersion ? 'fail' : version < currentSchemaVersion ? 'warning' : 'pass',
          version > currentSchemaVersion ? 'State belongs to a newer release; do not open with this build.'
            : version < currentSchemaVersion ? 'Migration is pending. Stop workers and back up before starting the new build.' : 'State schema matches this build.');
      } finally { db.close(); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      try { await access(dirname(path), constants.R_OK | constants.W_OK); }
      catch { add('state_directory', 'warning', 'State directory must be created with restricted permissions before use.'); }
      add('state_database', 'warning', 'No database exists yet. Import creates it; no database was created by this check.');
    }
  } catch { add('state_database', 'fail', 'Check absolute state directory, permissions, and SQLite readability.'); }
  return { scope: 'single-company local pilot configuration', provider_calls: 0, external_mutations: 0,
    configuration_ok: !checks.some(c => c.status === 'fail'), production_release_ready: false,
    checks, release_gates: [
      'Separate authenticated human approval from agent privileges.',
      'Verify clean install, container smoke test, and CI on the release commit.',
      'Evaluate extraction using authorized representative customer transcripts.',
      'Complete staging onboarding, provider access checks, and backup/restore rehearsal.',
    ] };
}
