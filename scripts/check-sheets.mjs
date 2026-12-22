import { fileURLToPath } from 'node:url';
import { loadLocalEnv } from '../dist/config.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// Exercise the actual MCP tool and Google adapter; never print credentials or raw provider errors.
loadLocalEnv();
const client = new Client({ name: 'agora-sheets-check', version: '0.1.0' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL('../dist/server.js', import.meta.url))],
});

try {
  await client.connect(transport);
  const result = await client.callTool({
    name: 'list_client_deliverables',
    arguments: { client_id: process.env.AGORA_CLIENT_ID || 'northstar-goods' },
  }, undefined, { timeout: 45000 });
  if (result.isError) {
    for (const block of result.content) if (block.type === 'text') console.error(block.text);
    process.exitCode = 1;
  } else {
    const data = result.structuredContent;
    console.log(JSON.stringify(data, null, 2));
    console.log('\nGoogle Sheets read succeeded through MCP. No cells were changed.');
  }
} catch {
  console.error('Unable to complete the MCP Sheets check. Check the server build and network connection.');
  process.exitCode = 1;
} finally {
  await client.close();
  await transport.close();
}
