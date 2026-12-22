import { createHash } from 'node:crypto';
import { z } from 'zod';

export const clientIdSchema = z.string().min(1).max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use a client ID such as northstar-goods.');

const taskSchema = z.strictObject({
  task_id: z.string().trim().min(1),
  client_id: clientIdSchema,
  title: z.string().trim().min(1),
  owner: z.string().trim().min(1).nullable(),
  due_date: z.iso.date().nullable(),
  status: z.enum(['open', 'in_progress', 'blocked', 'done']),
  row_number: z.number().int().min(2),
});

export const deliverablesSchema = z.strictObject({
  client_id: clientIdSchema,
  source: z.literal('google_sheets'),
  spreadsheet_id: z.string(),
  range: z.string(),
  snapshot_version: z.string(),
  tasks: z.array(taskSchema),
});

export type Deliverables = z.infer<typeof deliverablesSchema>;
export type SheetsConfig = {
  clientId: string;
  spreadsheetId: string;
  tab: string;
  credentialsPath: string;
};

export class SheetsError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
  }
}

export function readSheetsConfig(env: NodeJS.ProcessEnv = process.env): SheetsConfig {
  const spreadsheetId = env.GOOGLE_SHEETS_SPREADSHEET_ID?.trim();
  const credentialsPath = env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  const clientId = env.AGORA_CLIENT_ID?.trim() || 'northstar-goods';
  const tab = env.GOOGLE_SHEETS_TAB?.trim() || 'Deliverables';
  if (!spreadsheetId || !credentialsPath) {
    throw new SheetsError('SHEETS_NOT_CONFIGURED',
      'Set GOOGLE_SHEETS_SPREADSHEET_ID and GOOGLE_APPLICATION_CREDENTIALS. See docs/google-sheets-setup.md.');
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(spreadsheetId) || !clientIdSchema.safeParse(clientId).success
    || tab.length > 100 || /[\[\]:*?/\\]/.test(tab)) {
    throw new SheetsError('SHEETS_NOT_CONFIGURED', 'Check the configured spreadsheet ID, client ID, and tab name.');
  }
  return { clientId, spreadsheetId, tab, credentialsPath };
}

export function trackerRange(config: SheetsConfig): string {
  return `'${config.tab.replaceAll("'", "''")}'!A:F`;
}

const valuesSchema = z.object({
  values: z.array(z.array(z.union([z.string(), z.number(), z.boolean()]))).optional(),
});
const headers = ['task_id', 'client_id', 'title', 'owner', 'due_date', 'status'];

// No fake task fallback: an empty real tracker returns [], an invalid tracker fails.
export function parseDeliverables(data: unknown, config: SheetsConfig): Deliverables {
  const parsed = valuesSchema.safeParse(data);
  if (!parsed.success) throw new SheetsError('INVALID_TRACKER', 'Google Sheets returned an invalid values response.');
  const rows = parsed.data.values ?? [];
  if (!rows[0] || headers.some((header, i) => rows[0]?.[i] !== header)) {
    throw new SheetsError('INVALID_TRACKER', 'Expected header row: task_id, client_id, title, owner, due_date, status.');
  }
  const tasks: Deliverables['tasks'] = [];
  const seen = new Set<string>();
  for (let index = 1; index < rows.length; index++) {
    const row = rows[index]!;
    if (row.every((value) => String(value).trim() === '')) continue;
    // The dedicated tracker must label each populated row with a client.
    if (typeof row[1] !== 'string' || !clientIdSchema.safeParse(row[1]).success) {
      throw new SheetsError('INVALID_TRACKER', `Row ${index + 1} needs a valid client_id.`);
    }
    if (row[1] !== config.clientId) continue;
    const nullable = (value: unknown) => value === undefined || value === '' ? null : value;
    const task = taskSchema.safeParse({
      task_id: row[0], client_id: row[1], title: row[2],
      owner: nullable(row[3]), due_date: nullable(row[4]), status: row[5], row_number: index + 1,
    });
    if (!task.success) {
      throw new SheetsError('INVALID_TRACKER', `Row ${index + 1} has invalid task fields. Use YYYY-MM-DD dates and open, in_progress, blocked, or done status.`);
    }
    if (seen.has(task.data.task_id)) {
      throw new SheetsError('INVALID_TRACKER', `Duplicate task ID in row ${index + 1}.`);
    }
    seen.add(task.data.task_id);
    tasks.push(task.data);
    if (tasks.length > 1000) {
      throw new SheetsError('TRACKER_TOO_LARGE', 'This demo supports at most 1000 tasks per client. No partial result was returned.');
    }
  }
  const snapshot_version = createHash('sha256').update(JSON.stringify({
    spreadsheet: config.spreadsheetId, tab: config.tab, client: config.clientId,
    tasks: [...tasks].sort((a, b) => a.task_id.localeCompare(b.task_id)),
  })).digest('hex');
  return deliverablesSchema.parse({
    client_id: config.clientId, source: 'google_sheets', spreadsheet_id: config.spreadsheetId,
    range: trackerRange(config), snapshot_version, tasks,
  });
}

export type SheetValuesReader = (config: SheetsConfig) => Promise<unknown>;

export async function listClientDeliverables(
  clientId: string, readValues: SheetValuesReader, env: NodeJS.ProcessEnv = process.env,
): Promise<Deliverables> {
  const id = clientIdSchema.parse(clientId);
  const config = readSheetsConfig(env);
  if (id !== config.clientId) {
    throw new SheetsError('CLIENT_NOT_CONFIGURED', 'The requested client is not configured for this server.');
  }
  return parseDeliverables(await readValues(config), config);
}
