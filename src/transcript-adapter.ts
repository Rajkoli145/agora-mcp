import { readFile } from 'node:fs/promises';
import { z } from 'zod';

export const meetingIdSchema = z.string().min(1).max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use a meeting ID such as northstar-001.');

export const transcriptSchema = z.strictObject({
  meeting_id: meetingIdSchema,
  client_id: z.string().min(1),
  title: z.string().min(1),
  started_at: z.iso.datetime({ offset: true }),
  timezone: z.string().refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, 'Expected a valid timezone.'),
  source: z.literal('synthetic_fixture'),
  source_revision: z.string().min(1),
  segments: z.array(z.strictObject({
    segment_id: z.string().min(1),
    speaker: z.string().min(1),
    text: z.string().min(1),
  })).min(1),
}).refine((meeting) => new Set(meeting.segments.map((s) => s.segment_id)).size === meeting.segments.length,
  'Transcript segment IDs must be unique.');

export type MeetingTranscript = z.infer<typeof transcriptSchema>;

// Resolve relative to this module, so host processes can start in any directory.
const meetingFiles: Record<string, URL> = {
  'northstar-001': new URL('../fixtures/meetings/northstar-001.json', import.meta.url),
};

export class TranscriptError extends Error {
  constructor(public readonly code: 'MEETING_NOT_FOUND' | 'TRANSCRIPT_UNAVAILABLE', message: string) {
    super(message);
  }
}

export async function getMeetingTranscript(meetingId: string): Promise<MeetingTranscript> {
  const id = meetingIdSchema.parse(meetingId);
  // IDs select configured sources; callers cannot submit arbitrary file paths.
  const file = Object.hasOwn(meetingFiles, id) ? meetingFiles[id] : undefined;
  if (!file) {
    throw new TranscriptError('MEETING_NOT_FOUND', `Meeting '${id}' was not found. Available meeting: northstar-001.`);
  }

  try {
    const transcript = transcriptSchema.parse(JSON.parse(await readFile(file, 'utf8')));
    if (transcript.meeting_id !== id) throw new Error('Fixture meeting ID mismatch.');
    return transcript;
  } catch {
    throw new TranscriptError('TRANSCRIPT_UNAVAILABLE', 'The configured sample transcript could not be read or validated.');
  }
}
