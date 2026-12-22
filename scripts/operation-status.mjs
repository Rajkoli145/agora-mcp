import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { loadLocalEnv } from '../dist/config.js';

const id = process.argv[2];
if (!/^op_[0-9a-f-]{36}$/.test(id ?? '') || process.argv.length !== 3) {
  console.error('Usage: npm run status -- <operation_id>'); process.exit(1);
}
const client = new Client({ name: 'agora-status', version: '0.1.0' });
const transport = new StdioClientTransport({ command: process.execPath,
  args: [fileURLToPath(new URL('../dist/server.js', import.meta.url))] });
try {
  loadLocalEnv();
  await client.connect(transport);
  const result = await client.callTool({ name: 'get_operation_status', arguments: {
    client_id: process.env.AGORA_CLIENT_ID || 'northstar-goods', operation_id: id,
  } });
  if (result.isError) {
    for (const block of result.content) if (block.type === 'text') console.error(block.text);
    process.exitCode = 1;
  } else console.log(JSON.stringify(result.structuredContent, null, 2));
} catch {
  console.error('Unable to read the saved operation status. Check the build and local configuration.');
  process.exitCode = 1;
} finally { await client.close(); await transport.close(); }
