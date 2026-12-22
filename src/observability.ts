import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

const toolNames = new Set(['get_meeting_transcript', 'list_meetings', 'list_client_deliverables',
  'preview_deliverable_updates', 'get_deliverable_preview', 'commit_deliverable_updates',
  'get_operation_status', 'preview_meeting_digest', 'get_meeting_digest', 'post_meeting_digest']);
const errorCodes = new Set(['APPROVAL_REQUIRED', 'DIGEST_APPROVAL_REQUIRED', 'EXTERNAL_WRITES_DISABLED',
  'SOURCE_CHANGED', 'TRACKER_CHANGED', 'PREVIEW_EXPIRED', 'DIGEST_EXPIRED', 'CLIENT_NOT_CONFIGURED',
  'MEETING_NOT_FOUND', 'SHEETS_NOT_CONFIGURED', 'SLACK_NOT_CONFIGURED', 'EXECUTION_BUSY',
  'EXECUTION_CONTEXT_MISMATCH', 'IDEMPOTENCY_CONFLICT', 'MEETING_ALREADY_PROCESSED', 'INVALID_EVIDENCE']);
const operationStatuses = new Set(['prepared', 'applying', 'verified', 'failed', 'unknown']);
const deliveryStatuses = new Set(['sending', 'acknowledged', 'failed', 'unknown']);
type Counter = { calls: number; errors: number; attention: number; duration_ms: number };
type LogEvent = Record<string, string | number | boolean>;
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function safeId(value: unknown, prefix: string): string | undefined {
  return typeof value === 'string' && new RegExp(`^${prefix}_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`).test(value) ? value : undefined;
}

/** Allowlisted operational metadata only. Never serialize args, content, exceptions or provider configuration. */
export class ToolTelemetry {
  private readonly counters = new Map<string, Counter>();
  constructor(private readonly sink: (line: string) => void = line => { process.stderr.write(`${line}\n`); }) {}
  private emit(event: LogEvent): void {
    // Logging failure must never convert a completed provider effect into a failed tool call.
    try { this.sink(JSON.stringify({ timestamp: new Date().toISOString(), ...event })); } catch { /* best-effort diagnostics */ }
  }
  async run<T extends CallToolResult>(tool: string, invoke: () => Promise<T> | T): Promise<T> {
    const name = toolNames.has(tool) ? tool : 'other';
    const requestId = randomUUID();
    const started = performance.now();
    this.emit({ event: 'tool.started', level: 'info', request_id: requestId, tool: name });
    let outcome = 'error';
    let fields: LogEvent = { error_code: 'INTERNAL_ERROR' };
    try {
      const result = await invoke();
      const structured = record(result.structuredContent);
      const operation = record(structured.operation);
      const delivery = record(structured.delivery ?? structured.slack_delivery);
      fields = {};
      if (typeof operation.status === 'string' && operationStatuses.has(operation.status)) fields.operation_status = operation.status;
      if (typeof delivery.status === 'string' && deliveryStatuses.has(delivery.status)) fields.delivery_status = delivery.status;
      for (const [key, value, prefix] of [
        ['operation_id', operation.operation_id ?? record(structured.digest).operation_id, 'op'],
        ['preview_id', operation.preview_id ?? record(structured.preview).preview_id, 'preview'],
        ['digest_id', delivery.digest_id ?? record(structured.digest).digest_id, 'digest'],
        ['delivery_id', delivery.delivery_id, 'delivery'],
      ] as const) {
        const id = safeId(value, prefix); if (id) fields[key] = id;
      }
      if (typeof structured.replayed === 'boolean') fields.replayed = structured.replayed;
      const needsAttention = [fields.operation_status, fields.delivery_status].some(status => status === 'failed' || status === 'unknown');
      outcome = result.isError ? 'error' : needsAttention ? 'attention' : 'ok';
      if (result.isError) {
        const first = Array.isArray(result.content) ? record(result.content[0]) : {};
        const candidate = typeof first.text === 'string' ? first.text.split(':', 1)[0] : undefined;
        fields.error_code = candidate && errorCodes.has(candidate) ? candidate : 'TOOL_ERROR';
      }
      return result;
    } finally {
      const duration = Math.max(0, Math.round(performance.now() - started));
      const counter = this.counters.get(name) ?? { calls: 0, errors: 0, attention: 0, duration_ms: 0 };
      counter.calls++; counter.errors += Number(outcome === 'error'); counter.attention += Number(outcome === 'attention'); counter.duration_ms += duration;
      this.counters.set(name, counter);
      this.emit({ event: 'tool.completed', level: outcome === 'ok' ? 'info' : 'warn', request_id: requestId,
        tool: name, outcome, duration_ms: duration, ...fields });
    }
  }
  snapshot(): Record<string, Counter> {
    return Object.fromEntries([...this.counters].map(([name, counter]) => [name, { ...counter }]));
  }
}
const telemetry = new ToolTelemetry();

/** Keep the SDK's generic registration signature; the adapter only forwards callback arguments. */
export function observedToolRegistration(server: McpServer, observer = telemetry): McpServer['registerTool'] {
  return (name, config, callback) => {
    const invoke = callback as (...args: unknown[]) => Promise<CallToolResult> | CallToolResult;
    const observed = ((...args: unknown[]) => observer.run(name, () => invoke(...args))) as typeof callback;
    return server.registerTool(name, config, observed);
  };
}
