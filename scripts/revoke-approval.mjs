import { loadLocalEnv } from '../dist/config.js';
import { PreviewStore, previewDatabasePath } from '../dist/preview-store.js';
import { PreviewError } from '../dist/errors.js';
import { userInfo } from 'node:os';
import { createInterface } from 'node:readline/promises';
let store, terminal;
try {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new PreviewError('HUMAN_CONFIRMATION_REQUIRED', 'Run revocation yourself in an interactive operator terminal.');
  const [kind, id, reason] = process.argv.slice(2);
  if (!['preview', 'digest'].includes(kind) || !id || !reason?.trim() || reason.length > 300 || process.argv.length !== 5) {
    throw new PreviewError('USAGE', 'npm run revoke -- preview|digest <id> "Reason, up to 300 characters"');
  }
  loadLocalEnv();
  terminal = createInterface({ input: process.stdin, output: process.stdout });
  console.log(`Revoke ${kind} ${id}. This prevents future use; it cannot undo external actions. A new preview/digest will be needed.`);
  if (await terminal.question('Type REVOKE to continue: ') !== 'REVOKE') { console.log('Cancelled. Approval state is unchanged.'); }
  else {
    store = new PreviewStore(previewDatabasePath());
    console.log(JSON.stringify(store.revokeApproval(kind, id, process.env.AGORA_CLIENT_ID || 'northstar-goods', userInfo().username, reason), null, 2));
    console.log('Revocation recorded locally. No provider calls occurred.');
  }
} catch (error) {
  console.error(error instanceof PreviewError ? `${error.code}: ${error.message}` : 'REVOCATION_FAILED: Check arguments, worker activity, and database permissions.');
  process.exitCode = 1;
} finally { terminal?.close(); store?.close(); }
