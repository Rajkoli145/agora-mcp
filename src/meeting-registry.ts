import { acquireStateLock } from './state-lock.ts';
import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { openStateDatabase } from './state-database.ts';
import { PreviewError } from './errors.ts';
import { transcriptSchema, meetingSummarySchema } from './transcript-contracts.ts';
import type { MeetingTranscript } from './transcript-contracts.ts';

const { source_revision: _revision, source: _source, ...importFields } = transcriptSchema.shape;
export const customerImportSchema = z.strictObject({ ...importFields, source: z.literal('customer_upload').optional() });
function contentHash(transcript: MeetingTranscript): string {
  const { source_revision: _ignored, ...content } = transcript;
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}
export function meetingSummary(transcript: MeetingTranscript) {
  return meetingSummarySchema.parse({ meeting_id: transcript.meeting_id, title: transcript.title,
    started_at: transcript.started_at, timezone: transcript.timezone, source: transcript.source,
    source_revision: transcript.source_revision, ...(transcript.source_name ? { source_name: transcript.source_name } : {}),
    segment_count: transcript.segments.length });
}
export class MeetingRegistry {
  private readonly db: DatabaseSync;
  constructor(path: string) { this.db = openStateDatabase(path); }
  importTranscript(input: unknown, clientId: string) {
    const data = customerImportSchema.parse(input);
    const transcript = transcriptSchema.parse({ ...data, source: 'customer_upload', source_revision: 'pending' });
    if (transcript.client_id !== clientId) throw new PreviewError('CLIENT_MISMATCH', 'Transcript client must match the configured deployment client.');
    if (clientId === 'northstar-goods' && transcript.meeting_id === 'northstar-001') {
      throw new PreviewError('MEETING_ID_RESERVED', 'Use a new meeting ID; northstar-001 is reserved for the demo fixture.');
    }
    const hash = contentHash(transcript);
    const release = acquireStateLock(this.db);
    try {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const old = this.db.prepare('SELECT revision, content_hash FROM meeting_revisions WHERE client_id = ? AND meeting_id = ? ORDER BY revision DESC LIMIT 1')
        .get(clientId, transcript.meeting_id);
      if (old?.content_hash === hash) {
        this.db.exec('COMMIT');
        return { meeting: meetingSummary(this.get(transcript.meeting_id, clientId)!), imported: false };
      }
      const revision = Number(old?.revision ?? 0) + 1;
      const normalized = transcriptSchema.parse({ ...transcript, source_revision: String(revision) });
      this.db.prepare('INSERT INTO meeting_revisions (client_id, meeting_id, revision, content_hash, imported_at, payload) VALUES (?, ?, ?, ?, ?, ?)')
        .run(clientId, normalized.meeting_id, revision, hash, new Date().toISOString(), JSON.stringify(normalized));
      this.db.exec('COMMIT');
      return { meeting: meetingSummary(normalized), imported: true };
    } catch (error) { if (this.db.isTransaction) this.db.exec('ROLLBACK'); throw error; }
    } finally { release(); }
  }
  get(id: string, clientId: string): MeetingTranscript | undefined {
    const row = this.db.prepare('SELECT revision, content_hash, payload FROM meeting_revisions WHERE client_id = ? AND meeting_id = ? ORDER BY revision DESC LIMIT 1')
      .get(clientId, id);
    if (!row) return undefined;
    try {
      const transcript = transcriptSchema.parse(JSON.parse(String(row.payload)));
      if (transcript.client_id !== clientId || transcript.meeting_id !== id || transcript.source !== 'customer_upload'
        || transcript.source_revision !== String(row.revision) || contentHash(transcript) !== row.content_hash) throw new Error('Integrity failure.');
      return transcript;
    } catch { throw new PreviewError('TRANSCRIPT_INTEGRITY_FAILED', 'The saved transcript failed validation. Contact the operator.'); }
  }
  count(clientId: string): number {
    return Number(this.db.prepare('SELECT COUNT(DISTINCT meeting_id) AS count FROM meeting_revisions WHERE client_id = ?').get(clientId)?.count);
  }
  list(clientId: string, offset: number, limit: number) {
    const rows = this.db.prepare(`SELECT m.meeting_id FROM meeting_revisions m WHERE m.client_id = ?
      AND m.revision = (SELECT MAX(n.revision) FROM meeting_revisions n WHERE n.client_id = m.client_id AND n.meeting_id = m.meeting_id)
      ORDER BY m.meeting_id LIMIT ? OFFSET ?`).all(clientId, limit, offset);
    return rows.map((row) => meetingSummary(this.get(String(row.meeting_id), clientId)!));
  }
  close(): void { this.db.close(); }
}
