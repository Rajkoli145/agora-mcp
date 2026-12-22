import { z } from 'zod';
import { clientIdSchema } from './deliverables.ts';

export const meetingIdSchema = z.string().min(1).max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use a meeting ID such as northstar-001.');
export const timezoneSchema = z.string().max(100).refine((value) => {
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; }
}, 'Expected a valid timezone.').nullable();
export const segmentSchema = z.strictObject({
  segment_id: z.string().min(1).max(80), speaker: z.string().trim().min(1).max(100).nullable(),
  text: z.string().min(1).max(20000), source_line: z.number().int().positive().optional(),
});
export const transcriptSchema = z.strictObject({
  meeting_id: meetingIdSchema, client_id: clientIdSchema, title: z.string().trim().min(1).max(300),
  started_at: z.iso.datetime({ offset: true }).nullable(), timezone: timezoneSchema,
  source: z.enum(['synthetic_fixture', 'customer_upload']), source_revision: z.string().min(1).max(100),
  source_name: z.string().trim().min(1).max(200).optional(),
  source_reference: z.string().trim().min(1).max(2048).optional(),
  provider_revision: z.string().min(1).max(100).optional(),
  segments: z.array(segmentSchema).min(1).max(2000),
}).refine((meeting) => new Set(meeting.segments.map((s) => s.segment_id)).size === meeting.segments.length,
  'Transcript segment IDs must be unique.')
  .refine((meeting) => meeting.segments.reduce((sum, s) => sum + s.text.length, 0) <= 1000000,
    'Transcript text exceeds the supported size.');
export type MeetingTranscript = z.infer<typeof transcriptSchema>;
export const transcriptPageSchema = z.strictObject({
  ...transcriptSchema.shape, segments: z.array(segmentSchema),
  pagination: z.strictObject({ offset: z.number().int(), total_segments: z.number().int(), next_offset: z.number().int().nullable() }),
});
export const meetingSummarySchema = z.strictObject({
  meeting_id: meetingIdSchema, title: z.string(), started_at: z.string().nullable(), timezone: z.string().nullable(),
  source: transcriptSchema.shape.source, source_revision: z.string(), source_name: z.string().optional(),
  segment_count: z.number().int(),
});
export const meetingListSchema = z.strictObject({
  client_id: clientIdSchema, meetings: z.array(meetingSummarySchema), next_offset: z.number().int().nullable(),
});
