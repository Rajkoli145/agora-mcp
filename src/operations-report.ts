import { DatabaseSync } from 'node:sqlite';
import { stateDatabasePath } from './config.ts';
import { currentSchemaVersion } from './database-migrations.ts';
import { clientIdSchema } from './deliverables.ts';
import { operationSchema } from './commit-contracts.ts';
import { slackDeliverySchema } from './slack-contracts.ts';
import { PreviewError } from './errors.ts';

export function operationsReport(env: NodeJS.ProcessEnv = process.env, now = new Date()) {
  const clientId = env.AGORA_CLIENT_ID?.trim() || 'northstar-goods';
  if (!clientIdSchema.safeParse(clientId).success || !Number.isFinite(now.getTime())) {
    throw new PreviewError('OPERATIONS_CONFIG_INVALID', 'Check the configured client and clock.');
  }
  const stalledSeconds = env.AGORA_STALLED_AFTER_SECONDS === undefined ? 300 : Number(env.AGORA_STALLED_AFTER_SECONDS);
  if (!Number.isInteger(stalledSeconds) || stalledSeconds < 10 || stalledSeconds > 86400) {
    throw new PreviewError('OPERATIONS_CONFIG_INVALID', 'AGORA_STALLED_AFTER_SECONDS must be an integer between 10 and 86400.');
  }
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(stateDatabasePath(env), { readOnly: true });
    db.exec('BEGIN');
    const schema = Number(db.prepare('PRAGMA user_version').get()?.user_version);
    if (schema > currentSchemaVersion) throw new PreviewError('DATABASE_VERSION_UNSUPPORTED', 'Use the application version matching this database.');
    function counts(table: 'operations' | 'slack_deliveries', allowed: readonly string[]) {
      const result: Record<string, number> = Object.fromEntries(allowed.map(s => [s, 0]));
      const rows = db!.prepare(`SELECT status, COUNT(*) AS count FROM ${table} WHERE client_id = ? GROUP BY status`).all(clientId);
      for (const row of rows) {
        if (typeof row.status !== 'string' || !allowed.includes(row.status)) throw new PreviewError('OPERATIONS_STATE_INVALID', 'Unexpected operation state. Preserve the database and investigate.');
        result[row.status] = Number(row.count);
      }
      return result;
    }
    const operationCounts = counts('operations', ['prepared', 'applying', 'verified', 'failed', 'unknown']);
    const deliveryCounts = counts('slack_deliveries', ['sending', 'acknowledged', 'failed', 'unknown']);
    const operationRows = db.prepare("SELECT payload FROM operations WHERE client_id = ? AND status IN ('prepared', 'applying', 'unknown') ORDER BY rowid LIMIT 201").all(clientId);
    const deliveryRows = db.prepare("SELECT payload FROM slack_deliveries WHERE client_id = ? AND status IN ('sending', 'unknown') ORDER BY rowid LIMIT 201").all(clientId);
    const operations = operationRows.slice(0, 200).map(row => {
      const operation = operationSchema.parse(JSON.parse(String(row.payload)));
      if (operation.client_id !== clientId) throw new Error('Mismatched client.');
      return { operation_id: operation.operation_id, status: operation.status, updated_at: operation.updated_at,
        stalled: operation.status !== 'unknown' && now.getTime() - Date.parse(operation.updated_at) >= stalledSeconds * 1000 };
    });
    const deliveries = deliveryRows.slice(0, 200).map(row => {
      const delivery = slackDeliverySchema.parse(JSON.parse(String(row.payload)));
      if (delivery.client_id !== clientId) throw new Error('Mismatched client.');
      return { delivery_id: delivery.delivery_id, operation_id: delivery.operation_id, status: delivery.status, updated_at: delivery.updated_at,
        stalled: delivery.status === 'sending' && now.getTime() - Date.parse(delivery.updated_at) >= stalledSeconds * 1000 };
    });
    const truncated = operationRows.length > 200 || deliveryRows.length > 200;
    const alerts: string[] = [];
    if (operationCounts.unknown) alerts.push('SHEETS_OUTCOME_UNKNOWN');
    if (deliveryCounts.unknown) alerts.push('SLACK_OUTCOME_UNKNOWN');
    if (operationCounts.prepared || operationCounts.applying) alerts.push('OPERATIONS_IN_FLIGHT');
    if (deliveryCounts.sending) alerts.push('DELIVERIES_IN_FLIGHT');
    if (operations.some(o => o.stalled) || deliveries.some(d => d.stalled)) alerts.push('STALLED_EXECUTION');
    if (operationCounts.failed || deliveryCounts.failed) alerts.push('RECORDED_FAILURES');
    if (truncated) alerts.push('ATTENTION_LIST_TRUNCATED');
    db.exec('COMMIT');
    return { observed_at: now.toISOString(), client_id: clientId, schema_version: schema,
      provider_calls: 0, state_modified: false, attention_required: alerts.length > 0,
      alerts, stalled_after_seconds: stalledSeconds, counts: { operations: operationCounts, deliveries: deliveryCounts },
      attention: { operations, deliveries, truncated } };
  } catch (error) {
    if (error instanceof PreviewError) throw error;
    throw new PreviewError('OPERATIONS_REPORT_UNAVAILABLE', 'Unable to read a valid operations report. Check client configuration and state access; no migration or recovery was attempted.');
  } finally { db?.close(); }
}
