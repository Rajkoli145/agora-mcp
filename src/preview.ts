import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { clientIdSchema, deliverablesSchema } from './deliverables.ts';
import type { Deliverables } from './deliverables.ts';
import { meetingIdSchema, transcriptSchema } from './transcript-adapter.ts';
import type { MeetingTranscript } from './transcript-adapter.ts';
import { PreviewError } from './errors.ts';
export { PreviewError } from './errors.ts';

const evidenceSchema = z.strictObject({
  segment_id: z.string().min(1).max(80),
  quote: z.string().trim().min(1).max(4000),
});
export const proposedTaskSchema = z.strictObject({
  title: z.string().trim().min(1).max(300),
  owner: z.string().trim().min(1).max(100).nullable(),
  due_date: z.iso.date().nullable(),
  evidence: z.array(evidenceSchema).min(1).max(10),
  existing_task_id: z.string().trim().min(1).max(100).nullable().default(null),
});

export const previewRequestSchema = z.strictObject({
  client_id: clientIdSchema,
  meeting_id: meetingIdSchema,
  source_revision: z.string().min(1).max(100),
  tracker_snapshot_version: z.string().regex(/^[0-9a-f]{64}$/),
  proposed_tasks: z.array(proposedTaskSchema).max(50),
});
export const previewIdSchema = z.string().regex(/^preview_[0-9a-f-]{36}$/);

const previewItemSchema = z.strictObject({
  proposal_id: z.string(),
  action: z.enum(['create', 'skip_existing', 'needs_review']),
  proposed: proposedTaskSchema,
  existing_matches: z.array(deliverablesSchema.shape.tasks.element),
  match_reason: z.enum(['explicit_task_id', 'similar_title', 'suggested_match']).nullable(),
  unresolved_fields: z.array(z.enum(['owner', 'due_date'])),
});

export const previewSchema = z.strictObject({
  preview_id: previewIdSchema,
  client_id: clientIdSchema,
  meeting_id: meetingIdSchema,
  source: transcriptSchema.shape.source,
  source_name: z.string().optional(),
  source_revision: z.string(),
  source_hash: z.string(),
  timezone: z.string().nullable(),
  destination: z.strictObject({ spreadsheet_id: z.string(), range: z.string() }),
  tracker_snapshot_version: z.string(),
  created_at: z.iso.datetime(),
  expires_at: z.iso.datetime(),
  approval: z.literal('not_approved'),
  items: z.array(previewItemSchema),
  summary: z.strictObject({
    create_count: z.number().int(),
    existing_count: z.number().int(),
    needs_review_count: z.number().int(),
  }),
  warnings: z.array(z.string()),
  content_hash: z.string(),
});
export const previewResultSchema = z.strictObject({
  preview: previewSchema,
  review_status: z.enum(['pending_review', 'expired']),
  approval_status: z.enum(['not_approved', 'approved']),
});
export type Preview = z.infer<typeof previewSchema>;
export type PreviewResult = z.infer<typeof previewResultSchema>;
export type PreviewRepository = {
  save(preview: Preview): void;
  get(id: string, clientId: string): Preview | undefined;
  isApproved?(id: string, clientId: string, hash: string): boolean;
};

// Canonical field ordering makes hashes independent of object insertion order.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
export function fingerprint(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}
export function verifyPreview(preview: Preview): boolean {
  const { content_hash, ...body } = preview;
  return content_hash === fingerprint(body);
}

const titleWords = (title: string) => [...new Set(title.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])]
  .filter((word) => !['a', 'an', 'the', 'to'].includes(word));
function similarTitle(a: string, b: string): boolean {
  const left = titleWords(a);
  const right = titleWords(b);
  if (left.length === 0 || right.length === 0) return false;
  const overlap = left.filter((word) => right.includes(word)).length;
  return (overlap >= 2 && overlap / new Set([...left, ...right]).size >= 0.6)
    || left.join(' ') === right.join(' ');
}
function quoteNamesTask(quote: string, taskId: string): boolean {
  const escaped = taskId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}_-])${escaped}(?![\\p{L}\\p{N}_-])`, 'u').test(quote);
}

export function previewResult(preview: Preview, now = new Date(), approved = false): PreviewResult {
  return { preview, review_status: now.getTime() >= Date.parse(preview.expires_at) ? 'expired' : 'pending_review',
    approval_status: approved ? 'approved' : 'not_approved' };
}

export async function createPreview(input: unknown, dependencies: {
  getTranscript: (id: string) => Promise<MeetingTranscript>;
  getDeliverables: (clientId: string) => Promise<Deliverables>;
  repository: () => PreviewRepository;
  now?: () => Date;
}): Promise<PreviewResult> {
  const request = previewRequestSchema.parse(input);
  const transcript = transcriptSchema.parse(await dependencies.getTranscript(request.meeting_id));
  if (transcript.client_id !== request.client_id || transcript.meeting_id !== request.meeting_id) {
    throw new PreviewError('CLIENT_MISMATCH', 'The meeting does not belong to the requested client.');
  }
  if (request.source_revision !== transcript.source_revision) {
    throw new PreviewError('SOURCE_CHANGED', 'Retrieve the current transcript and prepare a new proposal.');
  }
  // Evidence is checked against server-fetched text, never text supplied as a replacement transcript.
  for (const task of request.proposed_tasks) {
    for (const evidence of task.evidence) {
      const segment = transcript.segments.find((item) => item.segment_id === evidence.segment_id);
      if (!segment || !segment.text.includes(evidence.quote)) {
        throw new PreviewError('INVALID_EVIDENCE', 'Each quote must occur exactly within its referenced transcript segment.');
      }
    }
  }
  const tracker = deliverablesSchema.parse(await dependencies.getDeliverables(request.client_id));
  if (tracker.client_id !== request.client_id) {
    throw new PreviewError('CLIENT_MISMATCH', 'The tracker does not belong to the requested client.');
  }
  if (tracker.snapshot_version !== request.tracker_snapshot_version) {
    throw new PreviewError('TRACKER_CHANGED', 'The tracker changed. Read it again and review a fresh proposal.');
  }

  const seenProposals = new Set<string>();
  const matchedIds = new Set<string>();
  const items = request.proposed_tasks.map((task, index): z.infer<typeof previewItemSchema> => {
    const proposalKey = fingerprint({
      title: titleWords(task.title).sort(),
      evidence: task.evidence.map((e) => `${e.segment_id}:${e.quote}`).sort(),
    });
    if (seenProposals.has(proposalKey)) {
      throw new PreviewError('DUPLICATE_PROPOSAL', 'The proposal contains the same task and evidence more than once.');
    }
    seenProposals.add(proposalKey);
    const suggested = task.existing_task_id
      ? tracker.tasks.find((existing) => existing.task_id === task.existing_task_id) : undefined;
    if (task.existing_task_id && !suggested) {
      throw new PreviewError('TASK_NOT_FOUND', 'The proposed existing task ID was not found in this client tracker.');
    }
    const explicit = tracker.tasks.filter((existing) => task.evidence.some((e) => quoteNamesTask(e.quote, existing.task_id)));
    if (explicit.length > 1 || (suggested && explicit.length && explicit[0]!.task_id !== suggested.task_id)) {
      throw new PreviewError('AMBIGUOUS_MATCH', 'Evidence names conflicting existing tasks. Split or clarify the proposal.');
    }
    const candidates = explicit.length ? explicit : suggested ? [suggested]
      : tracker.tasks.filter((existing) => similarTitle(task.title, existing.title));
    const action = explicit.length ? 'skip_existing' : candidates.length ? 'needs_review' : 'create';
    if (action === 'skip_existing') {
      const id = candidates[0]!.task_id;
      if (matchedIds.has(id)) throw new PreviewError('DUPLICATE_PROPOSAL', 'An existing task is proposed more than once.');
      matchedIds.add(id);
    }
    const unresolved: ('owner' | 'due_date')[] = [];
    if (action !== 'skip_existing') {
      if (task.owner === null) unresolved.push('owner');
      if (task.due_date === null) unresolved.push('due_date');
    }
    return {
      proposal_id: `proposal-${index + 1}`, action, proposed: task, existing_matches: candidates,
      match_reason: explicit.length ? 'explicit_task_id' : suggested ? 'suggested_match'
        : candidates.length ? 'similar_title' : null,
      unresolved_fields: unresolved,
    };
  });
  const now = dependencies.now?.() ?? new Date();
  const body = {
    preview_id: `preview_${randomUUID()}`, client_id: request.client_id, meeting_id: request.meeting_id,
    source: transcript.source, source_revision: transcript.source_revision, source_hash: fingerprint(transcript),
    ...(transcript.source_name ? { source_name: transcript.source_name } : {}),
    timezone: transcript.timezone,
    destination: { spreadsheet_id: tracker.spreadsheet_id, range: tracker.range },
    tracker_snapshot_version: tracker.snapshot_version,
    created_at: now.toISOString(), expires_at: new Date(now.getTime() + 15 * 60 * 1000).toISOString(),
    approval: 'not_approved' as const, items,
    summary: {
      create_count: items.filter((item) => item.action === 'create').length,
      existing_count: items.filter((item) => item.action === 'skip_existing').length,
      needs_review_count: items.filter((item) => item.action === 'needs_review').length,
    },
    warnings: [
      'Preview only: no Google Sheets changes or Slack posts have occurred.',
      'Quotes are source-verified; whether a quote supports a task, owner, or deadline requires human review.',
      'Similar-title checks are heuristic and do not detect every duplicate.',
      ...(!transcript.started_at || !transcript.timezone ? ['Meeting date or timezone is unknown. Do not infer relative deadlines without clarification.'] : []),
      ...(items.some((item) => item.action === 'needs_review') ? ['Resolve potential duplicates before approval.'] : []),
      ...(items.some((item) => item.unresolved_fields.length) ? ['Unknown fields remain unset; no values were inferred by the server.'] : []),
    ],
  };
  const preview = previewSchema.parse({ ...body, content_hash: fingerprint(body) });
  dependencies.repository().save(preview);
  return previewResult(preview, now);
}
