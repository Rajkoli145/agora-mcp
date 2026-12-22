import { loadLocalEnv } from '../dist/config.js';
import { userInfo } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { PreviewStore, previewDatabasePath } from '../dist/preview-store.js';
import { reviewablePreview } from '../dist/commit.js';
import { PreviewError } from '../dist/preview.js';

let store;
let terminal;
try {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new PreviewError('HUMAN_CONFIRMATION_REQUIRED', 'Run this command yourself in an interactive terminal. Piped approval is not accepted.');
  }
  loadLocalEnv();
  const id = process.argv[2];
  if (!id || process.argv.length !== 3) throw new PreviewError('USAGE', 'npm run approve -- <preview_id>');
  const clientId = process.env.AGORA_CLIENT_ID || 'northstar-goods';
  store = new PreviewStore(previewDatabasePath());
  const preview = reviewablePreview(store, id, clientId);
  console.log('Review these exact Google Sheets changes. Slack is not authorized by this approval.');
  console.log(JSON.stringify({
    preview_id: preview.preview_id, content_hash: preview.content_hash,
    destination: preview.destination, expires_at: preview.expires_at,
    items: preview.items, summary: preview.summary,
  }, null, 2));
  terminal = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await terminal.question('Type APPROVE to authorize these exact changes, or anything else to cancel: ');
  if (answer !== 'APPROVE') {
    console.log('Cancelled. No new approval recorded; any previous approval remains in effect.');
  } else {
    // Expiry/configuration are checked again after the human has read the preview.
    const current = reviewablePreview(store, id, clientId);
    if (current.content_hash !== preview.content_hash) throw new PreviewError('APPROVAL_MISMATCH', 'Preview changed during review.');
    store.recordApproval({
      preview_id: id, client_id: clientId, content_hash: current.content_hash,
      approved_at: new Date().toISOString(), approved_by: userInfo().username,
    });
    console.log('Approval recorded. No Sheets write has occurred yet.');
    console.log('Commit with MCP or run:');
    console.log(`npm run commit -- ${id}`);
  }
} catch (error) {
  console.error(error instanceof PreviewError ? `${error.code}: ${error.message}` : 'Unable to record approval. Check local configuration and database access.');
  process.exitCode = 1;
} finally { terminal?.close(); store?.close(); }
