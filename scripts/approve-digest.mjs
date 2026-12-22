import { loadLocalEnv } from '../dist/config.js';
import { userInfo } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { PreviewStore, previewDatabasePath } from '../dist/preview-store.js';
import { reviewableDigest } from '../dist/slack.js';
import { PreviewError } from '../dist/preview.js';

let store;
let terminal;
try {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new PreviewError('HUMAN_CONFIRMATION_REQUIRED', 'Run this command yourself in an interactive terminal.');
  loadLocalEnv();
  const id = process.argv[2];
  if (!/^digest_[0-9a-f-]{36}$/.test(id ?? '') || process.argv.length !== 3) throw new PreviewError('USAGE', 'npm run approve:digest -- <digest_id>');
  const clientId = process.env.AGORA_CLIENT_ID || 'northstar-goods';
  store = new PreviewStore(previewDatabasePath());
  const digest = reviewableDigest(store, id, clientId);
  console.log('Review the exact message and confirm the webhook was authorized for the destination shown.');
  console.log(JSON.stringify({ digest_id: id, destination: digest.destination,
    text: digest.text, content_hash: digest.content_hash, expires_at: digest.expires_at }, null, 2));
  terminal = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await terminal.question('Type APPROVE to authorize this exact Slack message, or anything else to cancel: ');
  if (answer !== 'APPROVE') console.log('Cancelled. No new approval recorded; previous approvals are not revoked.');
  else {
    const current = reviewableDigest(store, id, clientId);
    if (current.content_hash !== digest.content_hash) throw new PreviewError('APPROVAL_MISMATCH', 'The digest changed during review.');
    store.recordDigestApproval({ digest_id: id, client_id: clientId, content_hash: current.content_hash,
      approved_at: new Date().toISOString(), approved_by: userInfo().username });
    console.log(`Approval recorded. Nothing sent yet. Next: npm run post:digest -- ${id}`);
  }
} catch (error) {
  console.error(error instanceof PreviewError ? `${error.code}: ${error.message}` : 'Unable to record Slack approval. Check local configuration and database access.');
  process.exitCode = 1;
} finally { terminal?.close(); store?.close(); }
