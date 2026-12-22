import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadLocalEnv } from '../dist/config.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

loadLocalEnv();
const client = new Client({ name: 'agora-preview-check', version: '0.1.0' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL('../dist/server.js', import.meta.url))],
});
class ToolFailure extends Error {}
async function call(name, args) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 45000 });
  if (result.isError) {
    throw new ToolFailure(result.content.filter((block) => block.type === 'text').map((block) => block.text).join('\n'));
  }
  return result.structuredContent;
}

try {
  await client.connect(transport);
  const transcript = await call('get_meeting_transcript', { meeting_id: 'northstar-001' });
  const tracker = await call('list_client_deliverables', { client_id: transcript.client_id });
  // Deliberate, labelled example proposals. No model call or automatic extraction is simulated.
  const proposed_tasks = JSON.parse(await readFile(new URL('../fixtures/preview-proposed-tasks.json', import.meta.url), 'utf8'));
  const result = await call('preview_deliverable_updates', {
    client_id: transcript.client_id,
    meeting_id: transcript.meeting_id,
    source_revision: transcript.source_revision,
    tracker_snapshot_version: tracker.snapshot_version,
    proposed_tasks,
  });
  const restored = await call('get_deliverable_preview', {
    client_id: transcript.client_id, preview_id: result.preview.preview_id,
  });
  assert.deepEqual(restored.preview, result.preview);
  console.log(JSON.stringify({
    preview_id: result.preview.preview_id,
    content_hash: result.preview.content_hash,
    review_status: result.review_status,
    approval: result.preview.approval,
    expires_at: result.preview.expires_at,
    summary: result.preview.summary,
    items: result.preview.items.map((item) => ({
      action: item.action, title: item.proposed.title, owner: item.proposed.owner,
      due_date: item.proposed.due_date, existing_task_ids: item.existing_matches.map((task) => task.task_id),
      evidence: item.proposed.evidence, unresolved_fields: item.unresolved_fields,
    })),
  }, null, 2));
  console.log('\nExample proposals saved and retrieved through MCP. No Sheets cells changed or Slack messages sent.');
} catch (error) {
  console.error(error instanceof ToolFailure ? error.message : 'Preview check failed. Check the build, local configuration, and network connection.');
  process.exitCode = 1;
} finally {
  await client.close();
  await transport.close();
}
