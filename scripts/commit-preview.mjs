import { fileURLToPath } from 'node:url';
import { loadLocalEnv } from '../dist/config.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const previewId = process.argv[2];
if (!/^preview_[0-9a-f-]{36}$/.test(previewId ?? '') || process.argv.length > 4) {
  console.error('Usage: npm run commit -- <preview_id> [idempotency_key]');
  process.exit(1);
}
loadLocalEnv();
// The default key is stable across repeated terminal invocations for this preview.
const key = process.argv[3] || `commit_${previewId}`;
const client = new Client({ name: 'agora-commit', version: '0.1.0' });
const transport = new StdioClientTransport({ command: process.execPath,
  args: [fileURLToPath(new URL('../dist/server.js', import.meta.url))] });
try {
  await client.connect(transport);
  console.log('Idempotency key:', key);
  const result = await client.callTool({ name: 'commit_deliverable_updates', arguments: {
    client_id: process.env.AGORA_CLIENT_ID || 'northstar-goods',
    preview_id: previewId, idempotency_key: key,
  } }, undefined, { timeout: 90000 });
  if (result.isError) {
    for (const block of result.content) if (block.type === 'text') console.error(block.text);
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(result.structuredContent, null, 2));
    if (result.structuredContent.operation.status !== 'verified') process.exitCode = 1;
  }
} catch {
  console.error('The commit call did not complete. Keep the same idempotency key and inspect operation status before retrying.');
  process.exitCode = 1;
} finally { await client.close(); await transport.close(); }
