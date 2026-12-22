import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { z } from 'zod';
import { PreviewError } from './errors.ts';
import { MeetingRegistry } from './meeting-registry.ts';
import { stateDatabasePath } from './config.ts';

export async function importTranscriptFile(path: string, options: {
  meetingId?: string; title?: string; sourceName?: string; startedAt?: string; timezone?: string;
} = {}, env: NodeJS.ProcessEnv = process.env) {
  const extension = extname(path).toLowerCase();
  if (!['.json', '.txt'].includes(extension)) throw new PreviewError('UNSUPPORTED_TRANSCRIPT', 'Import a UTF-8 .json or .txt transcript. Recording/audio and PDF conversion are not supported.');
  const file = await open(path, 'r');
  let text: string;
  try {
    if (!(await file.stat()).isFile()) throw new PreviewError('INVALID_TRANSCRIPT_FILE', 'The import must be a regular file.');
    const limit = 1024 * 1024;
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > limit) throw new PreviewError('TRANSCRIPT_TOO_LARGE', 'Transcript imports are limited to 1 MiB.');
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)); }
    catch { throw new PreviewError('INVALID_TRANSCRIPT_FILE', 'Transcript must use valid UTF-8 text.'); }
  } finally { await file.close(); }
  const clientId = env.AGORA_CLIENT_ID?.trim() || 'northstar-goods';
  let data: unknown;
  if (extension === '.json') {
    if (Object.values(options).some((value) => value !== undefined)) throw new PreviewError('INVALID_IMPORT_OPTIONS', 'For JSON imports, put metadata in the JSON document instead of CLI options.');
    try { data = JSON.parse(text); }
    catch { throw new PreviewError('INVALID_TRANSCRIPT_FILE', 'The JSON transcript could not be parsed.'); }
  } else {
    if (!options.meetingId || !options.title) throw new PreviewError('IMPORT_METADATA_REQUIRED', 'Text imports require --meeting-id and --title. Missing dates, timezone, and speakers remain null.');
    data = { meeting_id: options.meetingId, client_id: clientId, title: options.title,
      started_at: options.startedAt ?? null, timezone: options.timezone ?? null,
      source_name: options.sourceName || 'Customer supplied text',
      segments: text.split(/\r?\n/).flatMap((line, index) => line.trim() ? [{
        segment_id: `line-${index + 1}`, speaker: null, text: line, source_line: index + 1,
      }] : []),
    };
  }
  const registry = new MeetingRegistry(stateDatabasePath(env));
  try { return registry.importTranscript(data, clientId); }
  catch (error) {
    if (error instanceof z.ZodError) throw new PreviewError('INVALID_TRANSCRIPT', 'Check required fields, valid dates/timezones, unique segment IDs, and text/segment limits. No transcript was imported.');
    throw error;
  } finally { registry.close(); }
}
