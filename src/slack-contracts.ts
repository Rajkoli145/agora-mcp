import { z } from 'zod';
import { clientIdSchema } from './deliverables.ts';

export const operationIdSchema = z.string().regex(/^op_[0-9a-f-]{36}$/);
export const digestIdSchema = z.string().regex(/^digest_[0-9a-f-]{36}$/);
export const digestSchema = z.strictObject({
  digest_id: digestIdSchema, operation_id: operationIdSchema, client_id: clientIdSchema,
  operation_hash: z.string(), created_at: z.iso.datetime(), expires_at: z.iso.datetime(),
  destination: z.strictObject({ workspace: z.string(), channel: z.string(), webhook_fingerprint: z.string() }),
  text: z.string().min(1).max(20000), content_hash: z.string(),
});
export const digestApprovalSchema = z.strictObject({
  digest_id: digestIdSchema, client_id: clientIdSchema, content_hash: z.string(),
  approved_at: z.iso.datetime(), approved_by: z.string().min(1),
});
export const digestResultSchema = z.strictObject({
  digest: digestSchema, review_status: z.enum(['pending_review', 'expired']),
  approval_status: z.enum(['not_approved', 'approved']),
});
export const slackDeliverySchema = z.strictObject({
  delivery_id: z.string(), digest_id: digestIdSchema, operation_id: operationIdSchema,
  client_id: clientIdSchema, content_hash: z.string(),
  status: z.enum(['sending', 'acknowledged', 'failed', 'unknown']),
  attempt_count: z.number().int().min(1), started_at: z.iso.datetime(), updated_at: z.iso.datetime(),
  approved_by: z.string(), approved_at: z.iso.datetime(),
  next_retry_at: z.iso.datetime().nullable(), error_code: z.string().nullable(), message: z.string(),
});
export const slackDeliveryResultSchema = z.strictObject({ delivery: slackDeliverySchema, replayed: z.boolean() });
export type Digest = z.infer<typeof digestSchema>;
export type DigestApproval = z.infer<typeof digestApprovalSchema>;
export type SlackDelivery = z.infer<typeof slackDeliverySchema>;
export type DigestResult = z.infer<typeof digestResultSchema>;
