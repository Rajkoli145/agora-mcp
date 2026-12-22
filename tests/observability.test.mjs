import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ToolTelemetry, observedToolRegistration } from '../dist/observability.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';

const uuid = '64458f62-4ebf-4480-b8cf-cc61eecc4e9b';
test('tool telemetry keeps results unchanged and emits only allowlisted fields, never business text or configuration', async () => {
  const lines = []; const telemetry = new ToolTelemetry(line => lines.push(JSON.parse(line)));
  const result = { content: [{ type: 'text', text: 'SECRET transcript and private email' }],
    structuredContent: { operation: { operation_id: `op_${uuid}`, status: 'verified', title: 'SECRET', destination: { url: 'SECRET' } }, replayed: true, credentials: 'SECRET' } };
  assert.equal(await telemetry.run('commit_deliverable_updates', () => result), result);
  assert.equal(lines.length, 2); const end = lines[1];
  assert.equal(lines[0].request_id, end.request_id); assert.equal(end.operation_id, `op_${uuid}`);
  assert.equal(end.operation_status, 'verified'); assert.equal(end.replayed, true);
  assert.equal(end.outcome, 'ok'); assert.ok(end.duration_ms >= 0);
  assert.equal(JSON.stringify(lines).includes('SECRET'), false);
  const snapshot = telemetry.snapshot(); assert.equal(snapshot.commit_deliverable_updates.calls, 1);
  snapshot.commit_deliverable_updates.calls = 999; assert.equal(telemetry.snapshot().commit_deliverable_updates.calls, 1);
});

test('returned errors, unknown side effects, and thrown errors have distinct counters without raw messages', async () => {
  const lines = []; const telemetry = new ToolTelemetry(line => lines.push(JSON.parse(line)));
  await telemetry.run('post_meeting_digest', () => ({ isError: true, content: [{ type: 'text', text: 'DIGEST_APPROVAL_REQUIRED: SECRET' }] }));
  await telemetry.run('post_meeting_digest', () => ({ content: [], structuredContent: { delivery: { status: 'unknown', delivery_id: 'SECRET' } } }));
  await assert.rejects(telemetry.run('post_meeting_digest', () => { throw new Error('SECRET token at private URL'); }), /SECRET/);
  const completed = lines.filter(l => l.event === 'tool.completed');
  assert.equal(completed[0].error_code, 'DIGEST_APPROVAL_REQUIRED');
  assert.equal(completed[1].outcome, 'attention'); assert.equal(completed[2].error_code, 'INTERNAL_ERROR');
  assert.equal(JSON.stringify(lines).includes('SECRET'), false);
  assert.equal(new Set(completed.map(l => l.request_id)).size, 3);
  assert.deepEqual(telemetry.snapshot().post_meeting_digest, { calls: 3, errors: 2, attention: 1, duration_ms: completed.reduce((sum, l) => sum + l.duration_ms, 0) });
});

test('logging failures cannot change successful mutation results and arbitrary names/errors are not logged', async () => {
  const result = { content: [], structuredContent: { delivery: { status: 'acknowledged' } } };
  const broken = new ToolTelemetry(() => { throw new Error('Disk full'); });
  assert.equal(await broken.run('post_meeting_digest', () => result), result);
  const lines = []; const safe = new ToolTelemetry(line => lines.push(JSON.parse(line)));
  await safe.run('SECRET tool name', () => ({ isError: true, content: [{ type: 'text', text: 'SECRET_ERROR: secret' }] }));
  assert.equal(lines[1].tool, 'other'); assert.equal(lines[1].error_code, 'TOOL_ERROR'); assert.equal(JSON.stringify(lines).includes('SECRET'), false);
});

test('observed SDK registration forwards arguments and preserves MCP structured responses', async () => {
  const lines = []; const telemetry = new ToolTelemetry(line => lines.push(JSON.parse(line)));
  const server = new McpServer({ name: 'observed', version: '0.1.0' });
  const register = observedToolRegistration(server, telemetry);
  register('list_meetings', { inputSchema: { value: z.string() }, outputSchema: { value: z.string() } }, async ({ value }) => ({ content: [{ type: 'text', text: value }], structuredContent: { value } }));
  const client = new Client({ name: 'test', version: '0.1.0' }); const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b); await client.connect(a);
    const result = await client.callTool({ name: 'list_meetings', arguments: { value: 'SECRET' } });
    assert.equal(result.structuredContent.value, 'SECRET'); assert.equal(result.isError, undefined);
    assert.equal(lines.length, 2); assert.equal(JSON.stringify(lines).includes('SECRET'), false);
  } finally { await client.close(); await server.close(); }
});
