import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('stdio tool discovery, transcript retrieval, and invalid requests', { timeout: 15000 }, async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'agora-mcp-test-'));
  const client = new Client({ name: 'meeting-test', version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../dist/server.js', import.meta.url))],
    cwd: tmpdir(), // A host may launch the server outside the project directory.
    env: { ...process.env, AGORA_DATA_DIR: dataDir, AGORA_CLIENT_ID: 'northstar-goods', GOOGLE_SHEETS_SPREADSHEET_ID: '', GOOGLE_APPLICATION_CREDENTIALS: '' },
  });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [
      'commit_deliverable_updates', 'get_deliverable_preview', 'get_meeting_transcript', 'get_operation_status',
      'get_meeting_digest', 'list_meetings', 'list_client_deliverables', 'post_meeting_digest', 'preview_deliverable_updates', 'preview_meeting_digest',
    ].sort());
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

    const unconfigured = await client.callTool({ name: 'list_client_deliverables', arguments: { client_id: 'northstar-goods' } });
    assert.equal(unconfigured.isError, true);
    assert.match(unconfigured.content[0].text, /SHEETS_NOT_CONFIGURED/);
    const invalidClient = await client.callTool({ name: 'list_client_deliverables', arguments: { client_id: '../other' } });
    assert.equal(invalidClient.isError, true);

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
    await rm(dataDir, { recursive: true, force: true });
  }
});
