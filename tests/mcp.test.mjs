import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('stdio tool discovery, transcript retrieval, and invalid requests', { timeout: 15000 }, async () => {
  const client = new Client({ name: 'meeting-test', version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../dist/server.js', import.meta.url))],
    cwd: tmpdir(), // A host may launch the server outside the project directory.
  });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name), ['get_meeting_transcript']);
    assert.ok(tools[0].outputSchema);

    const result = await client.callTool({ name: 'get_meeting_transcript', arguments: { meeting_id: 'northstar-001' } });
    assert.notEqual(result.isError, true);
    const transcript = result.structuredContent;
    assert.equal(transcript.meeting_id, 'northstar-001');
    assert.equal(transcript.source, 'synthetic_fixture');
    assert.equal(transcript.timezone, 'Asia/Kolkata');
    assert.equal(transcript.segments.length, 4);
    assert.deepEqual(transcript.segments[0], {
      segment_id: 's01', speaker: 'Raj', text: 'I will send the revised forecast by 24 December.',
    });
    assert.deepEqual(JSON.parse(result.content[0].text), transcript);

    const missing = await client.callTool({ name: 'get_meeting_transcript', arguments: { meeting_id: 'unknown-001' } });
    assert.equal(missing.isError, true);
    assert.match(missing.content[0].text, /MEETING_NOT_FOUND/);

    for (const args of [{}, { meeting_id: 42 }, { meeting_id: '../secret' }]) {
      const invalid = await client.callTool({ name: 'get_meeting_transcript', arguments: args });
      assert.equal(invalid.isError, true);
    }
  } finally {
    await client.close();
    await transport.close();
  }
});
