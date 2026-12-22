import { assertExternalWritesEnabled } from './config.ts';
import { randomUUID } from 'node:crypto';
import { PreviewError, fingerprint } from './preview.ts';
import type { PreviewStore } from './preview-store.ts';
import { digestSchema } from './slack-contracts.ts';
import type { Digest, DigestResult, SlackDelivery } from './slack-contracts.ts';
import { readSlackConfig, SlackSendError } from './slack-adapter.ts';
import type { SlackConfig } from './slack-adapter.ts';

export function verifyDigest(digest: Digest): boolean {
  const { content_hash, ...body } = digest;
  return fingerprint(body) === content_hash;
}
export function digestResult(digest: Digest, store: PreviewStore, now = new Date()): DigestResult {
  return { digest, review_status: now.getTime() >= Date.parse(digest.expires_at) ? 'expired' : 'pending_review',
    approval_status: store.digestApproval(digest.digest_id, digest.client_id)?.content_hash === digest.content_hash ? 'approved' : 'not_approved' };
}
export function previewMeetingDigest(store: PreviewStore, clientId: string, operationId: string,
  env: NodeJS.ProcessEnv = process.env, now = new Date()): DigestResult {
  assertClient(clientId, env);
  const operation = store.operationById(operationId, clientId);
  if (!operation || operation.status !== 'verified') throw new PreviewError('SHEETS_NOT_VERIFIED', 'A verified Sheets operation is required before preparing a Slack digest.');
  const config = readSlackConfig(env);
  const preview = store.get(operation.preview_id, clientId);
  if (!preview || preview.content_hash !== operation.content_hash) throw new PreviewError('PREVIEW_INTEGRITY_FAILED', 'The operation does not match its saved preview.');
  const id = `digest_${randomUUID()}`;
  const lines = [
    `Agora meeting follow-up: ${operation.meeting_id}`,
    `Client: ${clientId}`, preview.source === 'synthetic_fixture' ? 'Source: synthetic transcript demo' : `Source: ${preview.source_name || 'Customer supplied transcript'}`, `Deadline timezone: ${preview.timezone || 'Not supplied'}`, '',
    'Tasks saved to the tracker:',
    ...operation.created_tasks.flatMap((task) => [
      task.title, `Owner: ${task.owner ?? 'Not assigned'} | Due: ${task.due_date ?? 'Not agreed'}`, '',
    ]),
    ...(operation.created_tasks.length ? [] : ['- No new tasks.']),
    '', `Existing tasks preserved: ${operation.existing_task_ids.join(', ') || 'None'}`,
    '', `Reference: ${id}`,
  ];
  const body = { digest_id: id, operation_id: operationId, client_id: clientId,
    operation_hash: fingerprint(operation), created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + 15 * 60 * 1000).toISOString(),
    destination: { workspace: config.workspace, channel: config.channel, webhook_fingerprint: config.webhookFingerprint },
    text: lines.join('\n'),
  };
  const digest = digestSchema.parse({ ...body, content_hash: fingerprint(body) });
  store.saveDigest(digest);
  return digestResult(digest, store, now);
}
export function assertClient(id: string, env: NodeJS.ProcessEnv): void {
  if (id !== (env.AGORA_CLIENT_ID?.trim() || 'northstar-goods')) throw new PreviewError('CLIENT_NOT_CONFIGURED', 'The requested client is not configured.');
}
export function reviewableDigest(store: PreviewStore, id: string, clientId: string,
  env: NodeJS.ProcessEnv = process.env, now = new Date()): Digest {
  assertClient(clientId, env);
  const digest = store.getDigest(id, clientId);
  if (!digest || !verifyDigest(digest)) throw new PreviewError('DIGEST_NOT_FOUND', 'No valid saved digest was found for that client and ID.');
  if (Date.parse(digest.expires_at) <= now.getTime()) throw new PreviewError('DIGEST_EXPIRED', 'Prepare and review a fresh digest.');
  const config = readSlackConfig(env);
  if (digest.destination.webhook_fingerprint !== config.webhookFingerprint
    || digest.destination.workspace !== config.workspace || digest.destination.channel !== config.channel) {
    throw new PreviewError('SLACK_DESTINATION_CHANGED', 'The Slack destination changed. Prepare and approve a fresh digest.');
  }
  const operation = store.operationById(digest.operation_id, clientId);
  if (!operation || operation.status !== 'verified' || fingerprint(operation) !== digest.operation_hash) {
    throw new PreviewError('SHEETS_NOT_VERIFIED', 'The verified operation no longer matches the reviewed digest.');
  }
  return digest;
}

export async function postMeetingDigest(store: PreviewStore, clientId: string, digestId: string, deps: {
  env: NodeJS.ProcessEnv; send: (config: SlackConfig, text: string) => Promise<void>; now?: () => Date;
}): Promise<{ delivery: SlackDelivery; replayed: boolean }> {
  assertExternalWritesEnabled(deps.env);
  assertClient(clientId, deps.env);
  const now = deps.now ?? (() => new Date());
  const release = store.acquireExecutionLock();
  try {
    const stored = store.getDigest(digestId, clientId);
    if (!stored || !verifyDigest(stored)) throw new PreviewError('DIGEST_NOT_FOUND', 'No valid saved digest was found.');
    let delivery = store.deliveryForDigest(digestId, clientId);
    if (delivery?.status === 'acknowledged' || delivery?.status === 'unknown') return { delivery, replayed: true };
    if (delivery?.status === 'sending') {
      delivery = { ...delivery, status: 'unknown', updated_at: now().toISOString(), error_code: 'SLACK_OUTCOME_UNKNOWN',
        message: 'A previous send was interrupted. Check Slack manually; it will not be automatically repeated.' };
      store.saveDelivery(delivery);
      return { delivery, replayed: true };
    }
    const digest = reviewableDigest(store, digestId, clientId, deps.env, now());
    const approval = store.digestApproval(digestId, clientId);
    if (!approval || approval.content_hash !== digest.content_hash || Date.parse(approval.approved_at) < Date.parse(digest.created_at)
      || Date.parse(approval.approved_at) >= Date.parse(digest.expires_at) || Date.parse(approval.approved_at) > now().getTime()) {
      throw new PreviewError('DIGEST_APPROVAL_REQUIRED', 'Review and approve this exact message using npm run approve:digest in your own terminal.');
    }
    const active = store.activeDelivery(digest.operation_id, clientId);
    if (active && active.digest_id !== digestId) throw new PreviewError('DELIVERY_EXISTS', 'This operation already has an acknowledged or uncertain Slack delivery. Inspect it instead of posting again.');
    if (delivery?.next_retry_at && Date.parse(delivery.next_retry_at) > now().getTime()) {
      throw new PreviewError('SLACK_RETRY_LATER', 'The recorded Slack retry time has not been reached.');
    }
    const timestamp = now().toISOString();
    delivery = { delivery_id: delivery?.delivery_id ?? `delivery_${randomUUID()}`, digest_id: digestId,
      operation_id: digest.operation_id, client_id: clientId, content_hash: digest.content_hash,
      status: 'sending', attempt_count: (delivery?.attempt_count ?? 0) + 1,
      started_at: delivery?.started_at ?? timestamp, updated_at: timestamp,
      approved_by: approval.approved_by, approved_at: approval.approved_at,
      next_retry_at: null, error_code: null, message: 'Approved Slack message send started.',
    };
    store.saveDelivery(delivery);
    try {
      await deps.send(readSlackConfig(deps.env), digest.text);
      delivery = { ...delivery, status: 'acknowledged', updated_at: now().toISOString(),
        message: 'Slack acknowledged the webhook request. Confirm the message in the configured channel.' };
    } catch (error) {
      const known = error instanceof SlackSendError;
      delivery = { ...delivery, status: known && error.outcome === 'rejected' ? 'failed' : 'unknown',
        updated_at: now().toISOString(), error_code: known ? error.code : 'SLACK_OUTCOME_UNKNOWN',
        next_retry_at: known && error.retryAfterSeconds > 0 ? new Date(now().getTime() + error.retryAfterSeconds * 1000).toISOString() : null,
        message: known ? error.message : 'Slack outcome uncertain. Check the channel manually; no automatic retry will occur.',
      };
    }
    store.saveDelivery(delivery);
    return { delivery, replayed: false };
  } finally { release(); }
}
