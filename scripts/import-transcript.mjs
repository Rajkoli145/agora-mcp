import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { loadLocalEnv } from '../dist/config.js';
import { importTranscriptFile } from '../dist/transcript-import.js';
import { PreviewError } from '../dist/errors.js';
try {
  loadLocalEnv();
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    'meeting-id': { type: 'string' }, title: { type: 'string' },
    'source-name': { type: 'string' }, 'started-at': { type: 'string' }, timezone: { type: 'string' },
  } });
  if (positionals.length !== 1) throw new PreviewError('USAGE', 'npm run import:transcript -- file.json OR file.txt --meeting-id client-001 --title "Meeting title"');
  const result = await importTranscriptFile(resolve(positionals[0]), {
    meetingId: values['meeting-id'], title: values.title, sourceName: values['source-name'],
    startedAt: values['started-at'], timezone: values.timezone,
  });
  console.log(JSON.stringify(result, null, 2));
  console.log('Transcript stored locally. No Sheets cells changed or Slack messages sent.');
} catch (error) {
  console.error(error instanceof PreviewError ? `${error.code}: ${error.message}`
    : 'IMPORT_FAILED: Check file path, file permissions, arguments, and state directory.');
  process.exitCode = 1;
}
