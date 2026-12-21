import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const client = new Client({ name: 'agora-demo', version: '0.1.0' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL('../dist/server.js', import.meta.url))],
});

try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  console.log('Discovered tools:', tools.map((tool) => tool.name).join(', '));
  const result = await client.callTool({
    name: 'get_meeting_transcript',
    arguments: { meeting_id: 'northstar-001' },
  });
  if (result.isError) throw new Error(JSON.stringify(result.content));
  console.log(JSON.stringify(result.structuredContent, null, 2));
  console.log('\nTranscript retrieved through MCP. An AI host can now interpret it and propose tasks.');
} finally {
  await client.close();
  await transport.close();
}
