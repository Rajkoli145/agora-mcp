import { readFile } from 'node:fs/promises';
import { transcriptSchema, meetingIdSchema } from './transcript-contracts.ts';
import type { MeetingTranscript } from './transcript-contracts.ts';
import { MeetingRegistry, meetingSummary } from './meeting-registry.ts';
import { stateDatabasePath } from './config.ts';
import { PreviewError } from './errors.ts';
export { transcriptSchema, meetingIdSchema } from './transcript-contracts.ts';
export type { MeetingTranscript } from './transcript-contracts.ts';

export class TranscriptError extends Error {
  constructor(public readonly code: 'MEETING_NOT_FOUND' | 'TRANSCRIPT_UNAVAILABLE', message: string) { super(message); }
}
function fixtureEnabled(env: NodeJS.ProcessEnv): boolean {
  return (env.AGORA_CLIENT_ID?.trim() || 'northstar-goods') === 'northstar-goods' && env.AGORA_INCLUDE_DEMO_FIXTURES !== 'false';
}
async function fixture(): Promise<MeetingTranscript> {
  try { return transcriptSchema.parse(JSON.parse(await readFile(new URL('../fixtures/meetings/northstar-001.json', import.meta.url), 'utf8'))); }
  catch { throw new TranscriptError('TRANSCRIPT_UNAVAILABLE', 'The configured sample transcript could not be read or validated.'); }
}
export async function getMeetingTranscript(meetingId: string, env: NodeJS.ProcessEnv = process.env): Promise<MeetingTranscript> {
  const id = meetingIdSchema.parse(meetingId);
  if (id === 'northstar-001' && fixtureEnabled(env)) return fixture();
  const registry = new MeetingRegistry(stateDatabasePath(env));
  try {
    const meeting = registry.get(id, env.AGORA_CLIENT_ID?.trim() || 'northstar-goods');
    if (!meeting) throw new TranscriptError('MEETING_NOT_FOUND', 'Meeting was not found for the configured client. Use list_meetings.');
    return meeting;
  } finally { registry.close(); }
}
export async function listMeetings(clientId: string, offset: number, limit: number, env: NodeJS.ProcessEnv = process.env) {
  if (clientId !== (env.AGORA_CLIENT_ID?.trim() || 'northstar-goods')) throw new PreviewError('CLIENT_NOT_CONFIGURED', 'The requested client is not configured.');
  const demo = fixtureEnabled(env) ? [meetingSummary(await fixture())] : [];
  const registry = new MeetingRegistry(stateDatabasePath(env));
  try {
    const prefix = offset === 0 ? demo : [];
    const meetings = [...prefix, ...registry.list(clientId, Math.max(0, offset - demo.length), Math.max(0, limit - prefix.length))];
    const total = registry.count(clientId) + demo.length;
    return { client_id: clientId, meetings, next_offset: offset + meetings.length < total ? offset + meetings.length : null };
  } finally { registry.close(); }
}
export function transcriptPage(transcript: MeetingTranscript, offset: number, limit: number) {
  const segments = [];
  let characters = 0;
  for (const segment of transcript.segments.slice(offset, offset + limit)) {
    if (characters + segment.text.length > 50000 && segments.length) break;
    segments.push(segment); characters += segment.text.length;
  }
  return { ...transcript, segments, pagination: { offset, total_segments: transcript.segments.length,
    next_offset: offset + segments.length < transcript.segments.length ? offset + segments.length : null } };
}
