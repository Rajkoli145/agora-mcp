import { fileURLToPath } from 'node:url';
import { loadLocalEnv } from '../dist/config.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const [mode, id] = process.argv.slice(2);
const valid = process.argv.length === 4 && ((mode === 'preview' && /^op_[0-9a-f-]{36}$/.test(id ?? ''))
  || (mode === 'post' && /^digest_[0-9a-f-]{36}$/.test(id ?? '')));
if (!valid) {
  console.error('Use npm run check:digest -- <operation_id> or npm run post:digest -- <digest_id>.');
  process.exit(1);
}
const client = new Client({ name: 'agora-slack', version: '0.1.0' });
const transport = new StdioClientTransport({ command: process.execPath,
  args: [fileURLToPath(new URL('../dist/server.js', import.meta.url))] });
try {
  loadLocalEnv();
  await client.connect(transport);
  const result = await client.callTool({ name: mode === 'preview' ? 'preview_meeting_digest' : 'post_meeting_digest',
    arguments: { client_id: process.env.AGORA_CLIENT_ID || 'northstar-goods',
      ...(mode === 'preview' ? { operation_id: id } : { digest_id: id }) },
  }, undefined, { timeout: 30000 });
  if (result.isError) {
    for (const block of result.content) if (block.type === 'text') console.error(block.text);
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(result.structuredContent, null, 2));
    if (mode === 'preview') console.log('\nDigest saved for review. No Slack message was sent and no Sheets cells changed.');
    else if (result.structuredContent.delivery.status !== 'acknowledged') process.exitCode = 1;
  }
} catch {
  console.error('Unable to complete the Slack MCP request. Inspect operation status before retrying a post.');
  process.exitCode = 1;
} finally { await client.close(); await transport.close(); }
