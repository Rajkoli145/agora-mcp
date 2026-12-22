import { join, dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadLocalEnv } from '../dist/config.js';
import { previewDatabasePath } from '../dist/preview-store.js';
import { backupState, StateBackupError } from '../dist/state-backup.js';

try {
  if (process.argv.length > 3) throw new Error('Usage: npm run backup -- [destination]');
  loadLocalEnv();
  const source = previewDatabasePath();
  const destination = process.argv[2] ? resolve(process.argv[2])
    : join(dirname(source), 'backups', `agora-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}.sqlite`);
  console.log(JSON.stringify(await backupState(source, destination), null, 2));
  console.log('Verified local state backup created. No integration calls or business-state changes occurred.');
} catch (error) {
  console.error(error instanceof StateBackupError ? `${error.code}: ${error.message}` : 'Unable to back up state. Check the command arguments and local configuration.');
  process.exitCode = 1;
}
