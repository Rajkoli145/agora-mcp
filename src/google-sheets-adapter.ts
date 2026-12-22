import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { GoogleAuth } from 'google-auth-library';
import { SheetsError, trackerRange } from './deliverables.ts';
import type { SheetValuesReader } from './deliverables.ts';
import type { SheetsConfig } from './deliverables.ts';
import type { PlannedTask } from './commit-contracts.ts';
import { SheetsWriteError } from './commit.ts';

const scope = 'https://www.googleapis.com/auth/spreadsheets.readonly';

export function googleFailure(error: unknown): SheetsError {
  const failure = error as { response?: { status?: number }; code?: string } | null;
  switch (failure?.response?.status) {
    case 401: return new SheetsError('GOOGLE_AUTH_FAILED', 'Google authentication failed. Check the service account credentials.');
    case 403: return new SheetsError('SHEETS_ACCESS_DENIED', 'Enable the Sheets API and share the spreadsheet with the service account as Viewer. Workspace policies may restrict access.');
    case 404: return new SheetsError('SHEET_NOT_FOUND', 'The configured spreadsheet was not found or is not accessible.');
    case 429: return new SheetsError('SHEETS_RATE_LIMITED', 'Google Sheets rate limit reached. Try again later.');
    case 400: return new SheetsError('INVALID_SHEET_RANGE', 'Check the configured tab name and tracker layout.');
  }
  if (failure?.code === 'ETIMEDOUT' || failure?.code === 'ECONNABORTED') {
    return new SheetsError('SHEETS_TIMEOUT', 'The Google request timed out. Try this read-only operation again.');
  }
  return new SheetsError('SHEETS_UNAVAILABLE', 'Google Sheets could not be read. Check credentials, network access, and Google service availability.');
}

async function googleAuth(config: SheetsConfig, requestedScope: string): Promise<GoogleAuth> {
  if (!isAbsolute(config.credentialsPath)) {
    throw new SheetsError('GOOGLE_AUTH_FAILED', 'GOOGLE_APPLICATION_CREDENTIALS must be an absolute path to your service account JSON file.');
  }
  let credentials;
  try {
    credentials = JSON.parse(await readFile(config.credentialsPath, 'utf8'));
    if (credentials.type !== 'service_account' || typeof credentials.client_email !== 'string'
      || typeof credentials.private_key !== 'string') throw new Error('Invalid service account file.');
  } catch {
    throw new SheetsError('GOOGLE_AUTH_FAILED', 'Unable to read a valid service account JSON file. Keep the credentials local; do not paste them into chat.');
  }
  // Fixed Google endpoint and audience; no URLs or credentials accepted from tool arguments.
  return new GoogleAuth({
    credentials: { client_email: credentials.client_email, private_key: credentials.private_key },
    scopes: [requestedScope],
    clientOptions: { transporterOptions: { timeout: 10000 } },
  });
}

export const readGoogleSheetValues: SheetValuesReader = async (config) => {
  try {
    const auth = await googleAuth(config, scope);
    const client = await auth.getClient();
    const response = await client.request({
      method: 'GET',
      url: `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(config.spreadsheetId)}/values/${encodeURIComponent(trackerRange(config))}`,
      params: { majorDimension: 'ROWS', valueRenderOption: 'FORMATTED_VALUE' },
      timeout: 10000,
      maxContentLength: 2 * 1024 * 1024,
      retryConfig: { retry: 2, httpMethodsToRetry: ['GET'], statusCodesToRetry: [[429, 429], [500, 599]] },
    });
    return response.data;
  } catch (error) {
    // Never expose raw Google errors: they can contain authorization headers or credentials.
    throw error instanceof SheetsError ? error : googleFailure(error);
  }
};

export function sheetTaskRows(tasks: PlannedTask[]): string[][] {
  return tasks.map((task) => [task.task_id, task.client_id, task.title, task.owner ?? '', task.due_date ?? '', task.status]);
}

export async function appendGoogleTasks(config: SheetsConfig, tasks: PlannedTask[]): Promise<void> {
  if (!tasks.length) return;
  if (tasks.some((task) => task.client_id !== config.clientId)) {
    throw new SheetsWriteError('CLIENT_MISMATCH', 'Task client does not match the configured tracker.', 'rejected');
  }
  let client;
  try {
    const auth = await googleAuth(config, 'https://www.googleapis.com/auth/spreadsheets');
    client = await auth.getClient();
    // Finish authentication before starting any mutation.
    await client.getAccessToken();
  } catch {
    throw new SheetsWriteError('GOOGLE_AUTH_FAILED', 'Google authentication failed before any Sheets write. Check credentials and network access.', 'rejected');
  }
  try {
    await client.request({
      method: 'POST',
      url: `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(config.spreadsheetId)}/values/${encodeURIComponent(trackerRange(config))}:append`,
      params: { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' },
      data: { majorDimension: 'ROWS', values: sheetTaskRows(tasks) },
      timeout: 10000,
      retry: false,
      retryConfig: { retry: 0 },
    });
  } catch (error) {
    const status = (error as { response?: { status?: number } } | null)?.response?.status;
    const definiteRejection = [400, 401, 403, 404, 429].includes(status ?? 0);
    const failure = googleFailure(error);
    throw new SheetsWriteError(failure.code,
      status === 403 ? 'Google rejected the write. Share the configured tracker with the service account as Editor.' : failure.message,
      definiteRejection ? 'rejected' : 'unknown');
  }
}
