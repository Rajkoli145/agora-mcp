import { assertExternalWritesEnabled } from './config.ts';
import { randomUUID } from 'node:crypto';
import { readSheetsConfig, trackerRange, deliverablesSchema } from './deliverables.ts';
import type { Deliverables } from './deliverables.ts';
import { PreviewError, fingerprint, verifyPreview } from './preview.ts';
import type { Preview } from './preview.ts';
import { commitRequestSchema } from './commit-contracts.ts';
import type { Operation, OperationResult, PlannedTask } from './commit-contracts.ts';
import type { PreviewStore } from './preview-store.ts';
import type { MeetingTranscript } from './transcript-adapter.ts';

export class SheetsWriteError extends Error {
  constructor(readonly code: string, message: string, readonly outcome: 'rejected' | 'unknown') { super(message); }
}

export function reviewablePreview(store: PreviewStore, id: string, clientId: string,
  env: NodeJS.ProcessEnv = process.env, now = new Date()): Preview {
  const config = readSheetsConfig(env);
  if (clientId !== config.clientId) throw new PreviewError('CLIENT_NOT_CONFIGURED', 'The requested client is not configured.');
  const preview = store.get(id, clientId);
  if (!preview) throw new PreviewError('PREVIEW_NOT_FOUND', 'No saved preview was found for that client and ID.');
  if (!verifyPreview(preview)) throw new PreviewError('PREVIEW_INTEGRITY_FAILED', 'Create a new preview.');
  if (Date.parse(preview.expires_at) <= now.getTime()) throw new PreviewError('PREVIEW_EXPIRED', 'Create and review a fresh preview.');
  if (preview.items.some((item) => item.action === 'needs_review')) {
    throw new PreviewError('UNRESOLVED_MATCH', 'Resolve potential duplicates in a new preview before approving.');
  }
  if (preview.destination.spreadsheet_id !== config.spreadsheetId || preview.destination.range !== trackerRange(config)) {
    throw new PreviewError('DESTINATION_CHANGED', 'The configured tracker differs from the reviewed preview. Create a new preview.');
  }
  return preview;
}

export async function commitPreview(input: unknown, deps: {
  store: PreviewStore;
  env: NodeJS.ProcessEnv;
  getTranscript: (id: string) => Promise<MeetingTranscript>;
  getDeliverables: (clientId: string) => Promise<Deliverables>;
  writeTasks: (tasks: PlannedTask[]) => Promise<void>;
  now?: () => Date;
}): Promise<OperationResult> {
  assertExternalWritesEnabled(deps.env);
  const request = commitRequestSchema.parse(input);
  const config = readSheetsConfig(deps.env);
  if (request.client_id !== config.clientId) throw new PreviewError('CLIENT_NOT_CONFIGURED', 'The requested client is not configured.');
  const now = deps.now ?? (() => new Date());
  const release = deps.store.acquireExecutionLock();
  try {
    const byKey = deps.store.operationByKey(request.idempotency_key);
    const byPreview = deps.store.operationByPreview(request.preview_id, request.client_id);
    if ((byKey && (byKey.client_id !== request.client_id || byKey.preview_id !== request.preview_id))
      || (byPreview && byPreview.idempotency_key !== request.idempotency_key)) {
      throw new PreviewError('IDEMPOTENCY_CONFLICT', 'Use the original key for this operation; keys cannot identify different previews.');
    }
    const existing = byKey ?? byPreview;
    if (existing) {
      if (existing.status === 'verified' || existing.status === 'failed') return { operation: existing, replayed: true };
      if (existing.destination.spreadsheet_id !== config.spreadsheetId || existing.destination.range !== trackerRange(config)) {
        throw new PreviewError('DESTINATION_CHANGED', 'Restore the original tracker configuration before reconciling this operation.');
      }
      return { operation: await reconcile(existing), replayed: true };
    }

    const preview = reviewablePreview(deps.store, request.preview_id, request.client_id, deps.env, now());
    const approval = deps.store.getApproval(preview.preview_id, preview.client_id);
    if (!approval || approval.content_hash !== preview.content_hash
      || Date.parse(approval.approved_at) < Date.parse(preview.created_at)
      || Date.parse(approval.approved_at) >= Date.parse(preview.expires_at)
      || Date.parse(approval.approved_at) > now().getTime()) {
      throw new PreviewError('APPROVAL_REQUIRED', 'Run the human approval command for this exact preview before committing.');
    }
    const previous = deps.store.meetingOperation(preview.meeting_id, preview.client_id);
    if (previous) {
      throw new PreviewError('MEETING_ALREADY_PROCESSED', `This meeting already has operation ${previous.operation_id}. Inspect or reconcile that operation instead of writing again.`);
    }
    const source = await deps.getTranscript(preview.meeting_id);
    if (source.client_id !== preview.client_id || fingerprint(source) !== preview.source_hash) {
      throw new PreviewError('SOURCE_CHANGED', 'The transcript changed since review. Prepare a new preview.');
    }
    const tracker = deliverablesSchema.parse(await deps.getDeliverables(preview.client_id));
    if (tracker.client_id !== preview.client_id || tracker.spreadsheet_id !== preview.destination.spreadsheet_id
      || tracker.range !== preview.destination.range) throw new PreviewError('DESTINATION_CHANGED', 'The current tracker does not match the preview.');
    if (tracker.snapshot_version !== preview.tracker_snapshot_version) {
      throw new PreviewError('TRACKER_CHANGED', 'The tracker changed since review. Prepare a new preview.');
    }
    if (tracker.tasks.length + preview.items.filter((item) => item.action === 'create').length > 1000) {
      throw new PreviewError('TRACKER_TOO_LARGE', 'The proposed changes exceed the demo limit of 1000 tasks.');
    }
    // Recheck after network reads, immediately before recording execution intent.
    reviewablePreview(deps.store, request.preview_id, request.client_id, deps.env, now());
    const timestamp = now().toISOString();
    let operation: Operation = {
      operation_id: `op_${randomUUID()}`, preview_id: preview.preview_id,
      client_id: preview.client_id, meeting_id: preview.meeting_id, idempotency_key: request.idempotency_key,
      content_hash: preview.content_hash, destination: preview.destination,
      approved_by: approval.approved_by, approved_at: approval.approved_at,
      started_at: timestamp, updated_at: timestamp, status: 'prepared',
      created_tasks: preview.items.filter((item) => item.action === 'create').map((item) => ({
        proposal_id: item.proposal_id, task_id: `TASK-${randomUUID()}`, client_id: preview.client_id,
        title: item.proposed.title, owner: item.proposed.owner, due_date: item.proposed.due_date,
        status: 'open', row_number: null,
      })),
      existing_task_ids: preview.items.filter((item) => item.action === 'skip_existing')
        .flatMap((item) => item.existing_matches.map((task) => task.task_id)),
      error_code: null, message: 'Execution intent recorded; no write attempted yet.',
    };
    deps.store.saveOperation(operation);
    if (!operation.created_tasks.length) {
      operation = { ...operation, status: 'verified', message: 'No new tasks to write; existing matches preserved.' };
      deps.store.updateOperation(operation);
      return { operation, replayed: false };
    }
    operation = { ...operation, status: 'applying', message: 'Sheets append started; outcome must be verified.' };
    deps.store.updateOperation(operation);
    try {
      await deps.writeTasks(operation.created_tasks);
    } catch (error) {
      const rejected = error instanceof SheetsWriteError && error.outcome === 'rejected';
      operation = { ...operation, updated_at: now().toISOString(), status: rejected ? 'failed' : 'unknown',
        error_code: rejected ? error.code : 'WRITE_OUTCOME_UNKNOWN',
        message: rejected ? error.message : 'Write outcome is uncertain. Retry this same key only to reconcile; no automatic append retry will occur.' };
      deps.store.updateOperation(operation);
      return { operation, replayed: false };
    }
    return { operation: await reconcile(operation), replayed: false };
  } finally { release(); }

  async function reconcile(operation: Operation): Promise<Operation> {
    let verified = false;
    let tasks = operation.created_tasks;
    try {
      const tracker = deliverablesSchema.parse(await deps.getDeliverables(operation.client_id));
      if (tracker.client_id === operation.client_id && tracker.spreadsheet_id === operation.destination.spreadsheet_id
        && tracker.range === operation.destination.range) {
        tasks = operation.created_tasks.map((planned) => {
          const actual = tracker.tasks.find((task) => task.task_id === planned.task_id);
          if (!actual || actual.title !== planned.title || actual.owner !== planned.owner
            || actual.due_date !== planned.due_date || actual.status !== planned.status) throw new Error('Read-back mismatch.');
          return { ...planned, row_number: actual.row_number };
        });
        verified = true;
      }
    } catch { /* Never retry a mutation because read-back failed. */ }
    const result: Operation = { ...operation, updated_at: now().toISOString(),
      status: verified ? 'verified' : 'unknown', created_tasks: verified ? tasks : operation.created_tasks,
      error_code: verified ? null : 'RECONCILIATION_REQUIRED',
      message: verified ? 'Approved tasks verified in Google Sheets.'
        : 'Expected rows could not all be verified. Inspect the tracker; repeated calls only reconcile and never append again.',
    };
    deps.store.updateOperation(result);
    return result;
  }
}
