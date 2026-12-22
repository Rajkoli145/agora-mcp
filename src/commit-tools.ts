import { observedToolRegistration } from './observability.ts';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { clientIdSchema, listClientDeliverables, readSheetsConfig, SheetsError } from './deliverables.ts';
import { getMeetingTranscript, TranscriptError } from './transcript-adapter.ts';
import { appendGoogleTasks, readGoogleSheetValues } from './google-sheets-adapter.ts';
import { PreviewError } from './preview.ts';
import { PreviewStore, previewDatabasePath } from './preview-store.ts';
import { commitRequestSchema, operationResultSchema } from './commit-contracts.ts';
import { commitPreview } from './commit.ts';
import type { Deliverables } from './deliverables.ts';
import type { MeetingTranscript } from './transcript-adapter.ts';
import type { PlannedTask } from './commit-contracts.ts';

export function registerCommitTools(server: McpServer, options: {
  env?: NodeJS.ProcessEnv; store?: PreviewStore;
  getTranscript?: (id: string) => Promise<MeetingTranscript>;
  getDeliverables?: (clientId: string) => Promise<Deliverables>;
  writeTasks?: (tasks: PlannedTask[]) => Promise<void>;
  now?: () => Date;
} = {}): () => void {
  const env = options.env ?? process.env;
  const registerTool = observedToolRegistration(server);
  let localStore: PreviewStore | undefined;
  const store = () => options.store ?? (localStore ??= new PreviewStore(previewDatabasePath(env)));
  const errorResult = (error: unknown) => ({ isError: true, content: [{ type: 'text' as const,
    text: error instanceof PreviewError || error instanceof SheetsError || error instanceof TranscriptError
      ? `${error.code}: ${error.message}` : 'COMMIT_FAILED: Unable to complete this operation. Inspect operation status before retrying.',
  }] });

  registerTool('commit_deliverable_updates', {
    title: 'Commit approved deliverable updates',
    description: 'Append only stored, human-approved preview tasks to the configured Google Sheet, then verify rows. '
      + 'Human must first run npm run approve in their terminal; never run approval on their behalf. '
      + 'Use an idempotency_key and retain it for retries. No task content, destination, or approved flag is accepted. '
      + 'Repeating an uncertain operation only reconciles its saved task IDs, never appends again. Does not post Slack.',
    inputSchema: commitRequestSchema,
    outputSchema: operationResultSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async (request) => {
    try {
      const result = await commitPreview(request, {
        store: store(), env, now: options.now,
        getTranscript: options.getTranscript ?? ((id) => getMeetingTranscript(id, env)),
        getDeliverables: options.getDeliverables ?? ((id) => listClientDeliverables(id, readGoogleSheetValues, env)),
        writeTasks: options.writeTasks ?? ((tasks) => appendGoogleTasks(readSheetsConfig(env), tasks)),
      });
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result };
    } catch (error) { return errorResult(error); }
  });

  registerTool('get_operation_status', {
    title: 'Get operation status',
    description: 'Read the durable outcome of a Sheets commit by operation ID. Reports planned task IDs, row references, '
      + 'verified/failed/unknown status, approval actor, and latest Slack delivery if present. Does not retry mutations or reconcile external data.',
    inputSchema: { client_id: clientIdSchema, operation_id: z.string().regex(/^op_[0-9a-f-]{36}$/) },
    outputSchema: operationResultSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ client_id, operation_id }) => {
    try {
      if (client_id !== (env.AGORA_CLIENT_ID?.trim() || 'northstar-goods')) {
        throw new PreviewError('CLIENT_NOT_CONFIGURED', 'The requested client is not configured.');
      }
      const operation = store().operationById(operation_id, client_id);
      if (!operation) throw new PreviewError('OPERATION_NOT_FOUND', 'No operation found for that client and ID.');
      const result = { operation, replayed: false, slack_delivery: store().latestDelivery(operation_id, client_id) ?? null };
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result };
    } catch (error) { return errorResult(error); }
  });
  return () => localStore?.close();
}
