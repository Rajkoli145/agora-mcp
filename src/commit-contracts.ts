import { z } from 'zod';
import { clientIdSchema } from './deliverables.ts';
import { previewIdSchema } from './preview.ts';
import { slackDeliverySchema } from './slack-contracts.ts';

export const approvalSchema = z.strictObject({
  preview_id: previewIdSchema, client_id: clientIdSchema, content_hash: z.string(),
  approved_at: z.iso.datetime(), approved_by: z.string().min(1),
});
export const plannedTaskSchema = z.strictObject({
  proposal_id: z.string(), task_id: z.string(), client_id: clientIdSchema,
  title: z.string(), owner: z.string().nullable(), due_date: z.iso.date().nullable(),
  status: z.literal('open'), row_number: z.number().int().min(2).nullable(),
});
export const operationSchema = z.strictObject({
  operation_id: z.string(), preview_id: previewIdSchema, client_id: clientIdSchema,
  meeting_id: z.string(), idempotency_key: z.string(), content_hash: z.string(),
  destination: z.strictObject({ spreadsheet_id: z.string(), range: z.string() }),
  approved_by: z.string(), approved_at: z.iso.datetime(),
  started_at: z.iso.datetime(), updated_at: z.iso.datetime(),
  status: z.enum(['prepared', 'applying', 'verified', 'failed', 'unknown']),
  created_tasks: z.array(plannedTaskSchema), existing_task_ids: z.array(z.string()),
  error_code: z.string().nullable(), message: z.string(),
});
export const commitRequestSchema = z.strictObject({
  client_id: clientIdSchema, preview_id: previewIdSchema,
  idempotency_key: z.string().min(8).max(120).regex(/^[a-zA-Z0-9_-]+$/),
});
export const operationResultSchema = z.strictObject({ operation: operationSchema, replayed: z.boolean(), slack_delivery: slackDeliverySchema.nullable().optional() });
export type Approval = z.infer<typeof approvalSchema>;
export type PlannedTask = z.infer<typeof plannedTaskSchema>;
export type Operation = z.infer<typeof operationSchema>;
export type OperationResult = z.infer<typeof operationResultSchema>;
