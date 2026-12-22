import { observedToolRegistration } from './observability.ts';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { clientIdSchema } from './deliverables.ts';
import { PreviewError } from './preview.ts';
import { PreviewStore, previewDatabasePath } from './preview-store.ts';
import { digestIdSchema, digestResultSchema, operationIdSchema, slackDeliveryResultSchema } from './slack-contracts.ts';
import { assertClient, digestResult, postMeetingDigest, previewMeetingDigest } from './slack.ts';
import { sendSlackDigest } from './slack-adapter.ts';
import type { SlackConfig } from './slack-adapter.ts';

export function registerSlackTools(server: McpServer, options: {
  store?: PreviewStore; env?: NodeJS.ProcessEnv; now?: () => Date;
  send?: (config: SlackConfig, text: string) => Promise<void>;
} = {}): () => void {
  const env = options.env ?? process.env;
  const registerTool = observedToolRegistration(server);
  let localStore: PreviewStore | undefined;
  const store = () => options.store ?? (localStore ??= new PreviewStore(previewDatabasePath(env)));
  const failure = (error: unknown) => ({ isError: true, content: [{ type: 'text' as const,
    text: error instanceof PreviewError ? `${error.code}: ${error.message}` : 'SLACK_FAILED: Unable to complete this request. Inspect delivery status before retrying.',
  }] });
  registerTool('preview_meeting_digest', {
    title: 'Preview meeting digest',
    description: 'Save the exact Slack follow-up for a verified Sheets operation and the configured Slack destination. '
      + 'No message is sent. Uses saved verified task data, not arbitrary model text. Returns digest ID, text, hash and 15-minute expiry.',
    inputSchema: z.strictObject({ client_id: clientIdSchema, operation_id: operationIdSchema }), outputSchema: digestResultSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async ({ client_id, operation_id }) => {
    try {
      const result = previewMeetingDigest(store(), client_id, operation_id, env, options.now?.());
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result };
    } catch (error) { return failure(error); }
  });
  registerTool('get_meeting_digest', {
    title: 'Get saved meeting digest',
    description: 'Read the exact saved Slack digest, current approval status, and expiry. Does not post or approve it.',
    inputSchema: z.strictObject({ client_id: clientIdSchema, digest_id: digestIdSchema }), outputSchema: digestResultSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ client_id, digest_id }) => {
    try {
      assertClient(client_id, env);
      const digest = store().getDigest(digest_id, client_id);
      if (!digest) throw new PreviewError('DIGEST_NOT_FOUND', 'No saved digest found for that client and ID.');
      const result = digestResult(digest, store(), options.now?.());
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result };
    } catch (error) { return failure(error); }
  });
  registerTool('post_meeting_digest', {
    title: 'Post approved meeting digest',
    description: 'Post only the exact human-approved saved digest for a verified Sheets operation. '
      + 'User must first run npm run approve:digest in their own terminal; never approve on their behalf. '
      + 'Replays acknowledged/unknown results without posting again. A definite failure can be retried explicitly while approval is valid. '
      + 'Unknown webhook outcomes require manual investigation. No Sheets writes occur.',
    inputSchema: z.strictObject({ client_id: clientIdSchema, digest_id: digestIdSchema }), outputSchema: slackDeliveryResultSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async ({ client_id, digest_id }) => {
    try {
      const result = await postMeetingDigest(store(), client_id, digest_id, { env, now: options.now, send: options.send ?? sendSlackDigest });
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result };
    } catch (error) { return failure(error); }
  });
  return () => localStore?.close();
}
