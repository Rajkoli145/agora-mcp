import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import { openStateDatabase } from './state-database.ts';
import { PreviewError, previewIdSchema, previewSchema, verifyPreview } from './preview.ts';
import type { Preview, PreviewRepository } from './preview.ts';
import { approvalSchema, operationSchema } from './commit-contracts.ts';
import type { Approval, Operation } from './commit-contracts.ts';
import { digestSchema, digestApprovalSchema, slackDeliverySchema } from './slack-contracts.ts';
import type { Digest, DigestApproval, SlackDelivery } from './slack-contracts.ts';
import { verifyDigest } from './slack.ts';
import { acquireStateLock } from './state-lock.ts';

export { stateDatabasePath as previewDatabasePath } from './config.ts';

export class PreviewStore implements PreviewRepository {
  private readonly db: DatabaseSync;
  constructor(path: string) { this.db = openStateDatabase(path); }
  save(value: Preview): void {
    const preview = previewSchema.parse(value);
    if (!verifyPreview(preview)) throw new PreviewError('PREVIEW_INTEGRITY_FAILED', 'Preview content does not match its fingerprint.');
    try {
      this.db.prepare('INSERT INTO previews (preview_id, client_id, created_at, expires_at, payload) VALUES (?, ?, ?, ?, ?)')
        .run(preview.preview_id, preview.client_id, preview.created_at, preview.expires_at, JSON.stringify(preview));
    } catch {
      throw new PreviewError('PREVIEW_STORAGE_FAILED', 'Unable to store a new immutable preview. Existing previews cannot be overwritten.');
    }
  }
  get(id: string, clientId: string): Preview | undefined {
    previewIdSchema.parse(id);
    try {
      const row = this.db.prepare('SELECT payload FROM previews WHERE preview_id = ? AND client_id = ?').get(id, clientId);
      if (!row) return undefined;
      const preview = previewSchema.parse(JSON.parse(String(row.payload)));
      if (preview.preview_id !== id || preview.client_id !== clientId || !verifyPreview(preview)) {
        throw new Error('Invalid stored preview.');
      }
      return preview;
    } catch {
      throw new PreviewError('PREVIEW_INTEGRITY_FAILED', 'The stored preview could not be validated. Create a fresh preview.');
    }
  }
  isRevoked(kind: 'preview' | 'digest', id: string, clientId: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM approval_revocations WHERE kind = ? AND entity_id = ? AND client_id = ?').get(kind, id, clientId));
  }
  revokeApproval(kind: 'preview' | 'digest', id: string, clientId: string, actor: string, reason: string) {
    z.enum(['preview', 'digest']).parse(kind);
    z.string().trim().min(1).max(100).parse(actor);
    z.string().trim().min(1).max(300).parse(reason);
    const release = this.acquireExecutionLock();
    try {
      const content = kind === 'preview' ? this.get(id, clientId) : this.getDigest(id, clientId);
      if (!content) throw new PreviewError('APPROVAL_TARGET_NOT_FOUND', 'No preview or digest exists for that client and ID.');
      const existing = this.db.prepare('SELECT kind, entity_id, client_id, content_hash, revoked_by, revoked_at, reason FROM approval_revocations WHERE kind = ? AND entity_id = ? AND client_id = ?').get(kind, id, clientId);
      if (existing) return { revocation: existing, replayed: true };
      const delivery = kind === 'digest' ? this.deliveryForDigest(id, clientId) : undefined;
      if ((kind === 'preview' && this.operationByPreview(id, clientId)) || (delivery && delivery.status !== 'failed')) {
        throw new PreviewError('ACTION_ALREADY_STARTED', 'Revocation cannot undo a started operation or uncertain delivery. Inspect its receipt; no state was removed.');
      }
      const revocation = { kind, entity_id: id, client_id: clientId, content_hash: content.content_hash,
        revoked_by: actor.trim(), revoked_at: new Date().toISOString(), reason: reason.trim() };
      this.db.prepare('INSERT INTO approval_revocations (kind, entity_id, client_id, content_hash, revoked_by, revoked_at, reason) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(kind, id, clientId, revocation.content_hash, revocation.revoked_by, revocation.revoked_at, revocation.reason);
      return { revocation, replayed: false };
    } finally { release(); }
  }
  recordApproval(value: Approval): void {
    const approval = approvalSchema.parse(value);
    if (this.isRevoked('preview', approval.preview_id, approval.client_id)) throw new PreviewError('APPROVAL_REVOKED', 'Create and review a new preview; revocations are permanent.');
    const preview = this.get(approval.preview_id, approval.client_id);
    if (!preview || preview.content_hash !== approval.content_hash) {
      throw new PreviewError('APPROVAL_MISMATCH', 'Approval must refer to the exact stored preview.');
    }
    this.db.prepare('INSERT INTO approvals (preview_id, client_id, payload) VALUES (?, ?, ?) ON CONFLICT(preview_id) DO NOTHING')
      .run(approval.preview_id, approval.client_id, JSON.stringify(approval));
  }
  getApproval(id: string, clientId: string): Approval | undefined {
    if (this.isRevoked('preview', id, clientId)) return undefined;
    const row = this.db.prepare('SELECT payload FROM approvals WHERE preview_id = ? AND client_id = ?').get(id, clientId);
    return row ? approvalSchema.parse(JSON.parse(String(row.payload))) : undefined;
  }
  isApproved(id: string, clientId: string, hash: string): boolean {
    return this.getApproval(id, clientId)?.content_hash === hash;
  }
  saveOperation(value: Operation): void {
    const op = operationSchema.parse(value);
    this.db.prepare('INSERT INTO operations (operation_id, preview_id, client_id, meeting_id, idempotency_key, status, payload) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(op.operation_id, op.preview_id, op.client_id, op.meeting_id, op.idempotency_key, op.status, JSON.stringify(op));
  }
  updateOperation(value: Operation): void {
    const op = operationSchema.parse(value);
    const old = this.operationById(op.operation_id, op.client_id);
    if (!old || old.preview_id !== op.preview_id || old.idempotency_key !== op.idempotency_key
      || old.content_hash !== op.content_hash || old.meeting_id !== op.meeting_id
      || JSON.stringify(old.destination) !== JSON.stringify(op.destination)
      || JSON.stringify(old.created_tasks.map((task) => task.task_id)) !== JSON.stringify(op.created_tasks.map((task) => task.task_id))) {
      throw new PreviewError('OPERATION_MISMATCH', 'Operation identity and planned task IDs cannot change.');
    }
    this.db.prepare('UPDATE operations SET status = ?, payload = ? WHERE operation_id = ? AND client_id = ?')
      .run(op.status, JSON.stringify(op), op.operation_id, op.client_id);
  }
  private operationWhere(sql: string, ...values: string[]): Operation | undefined {
    const row = this.db.prepare(sql).get(...values);
    return row ? operationSchema.parse(JSON.parse(String(row.payload))) : undefined;
  }
  operationById(id: string, clientId: string): Operation | undefined {
    return this.operationWhere('SELECT payload FROM operations WHERE operation_id = ? AND client_id = ?', id, clientId);
  }
  operationByKey(key: string): Operation | undefined {
    return this.operationWhere('SELECT payload FROM operations WHERE idempotency_key = ?', key);
  }
  operationByPreview(id: string, clientId: string): Operation | undefined {
    return this.operationWhere('SELECT payload FROM operations WHERE preview_id = ? AND client_id = ?', id, clientId);
  }
  meetingOperation(meetingId: string, clientId: string): Operation | undefined {
    return this.operationWhere("SELECT payload FROM operations WHERE meeting_id = ? AND client_id = ? AND status != 'failed' LIMIT 1", meetingId, clientId);
  }
  saveDigest(value: Digest): void {
    const digest = digestSchema.parse(value);
    if (!verifyDigest(digest)) throw new PreviewError('DIGEST_INTEGRITY_FAILED', 'Digest fingerprint mismatch.');
    this.db.prepare('INSERT INTO digest_previews (digest_id, client_id, payload) VALUES (?, ?, ?)')
      .run(digest.digest_id, digest.client_id, JSON.stringify(digest));
  }
  getDigest(id: string, clientId: string): Digest | undefined {
    const row = this.db.prepare('SELECT payload FROM digest_previews WHERE digest_id = ? AND client_id = ?').get(id, clientId);
    if (!row) return undefined;
    try {
      const digest = digestSchema.parse(JSON.parse(String(row.payload)));
      if (digest.digest_id !== id || digest.client_id !== clientId || !verifyDigest(digest)) throw new Error('Invalid digest.');
      return digest;
    } catch { throw new PreviewError('DIGEST_INTEGRITY_FAILED', 'The saved digest could not be validated.'); }
  }
  recordDigestApproval(value: DigestApproval): void {
    const approval = digestApprovalSchema.parse(value);
    if (this.isRevoked('digest', approval.digest_id, approval.client_id)) throw new PreviewError('APPROVAL_REVOKED', 'Create and review a new digest; revocations are permanent.');
    if (this.getDigest(approval.digest_id, approval.client_id)?.content_hash !== approval.content_hash) {
      throw new PreviewError('APPROVAL_MISMATCH', 'Approval must match the exact saved digest.');
    }
    this.db.prepare('INSERT INTO digest_approvals (digest_id, client_id, payload) VALUES (?, ?, ?) ON CONFLICT(digest_id) DO NOTHING')
      .run(approval.digest_id, approval.client_id, JSON.stringify(approval));
  }
  digestApproval(id: string, clientId: string): DigestApproval | undefined {
    if (this.isRevoked('digest', id, clientId)) return undefined;
    const row = this.db.prepare('SELECT payload FROM digest_approvals WHERE digest_id = ? AND client_id = ?').get(id, clientId);
    return row ? digestApprovalSchema.parse(JSON.parse(String(row.payload))) : undefined;
  }
  deliveryForDigest(id: string, clientId: string): SlackDelivery | undefined {
    const row = this.db.prepare('SELECT payload FROM slack_deliveries WHERE digest_id = ? AND client_id = ?').get(id, clientId);
    return row ? slackDeliverySchema.parse(JSON.parse(String(row.payload))) : undefined;
  }
  activeDelivery(operationId: string, clientId: string): SlackDelivery | undefined {
    const row = this.db.prepare("SELECT payload FROM slack_deliveries WHERE operation_id = ? AND client_id = ? AND status != 'failed' LIMIT 1").get(operationId, clientId);
    return row ? slackDeliverySchema.parse(JSON.parse(String(row.payload))) : undefined;
  }
  latestDelivery(operationId: string, clientId: string): SlackDelivery | undefined {
    return this.activeDelivery(operationId, clientId) ?? (() => {
      const row = this.db.prepare('SELECT payload FROM slack_deliveries WHERE operation_id = ? AND client_id = ? ORDER BY rowid DESC LIMIT 1').get(operationId, clientId);
      return row ? slackDeliverySchema.parse(JSON.parse(String(row.payload))) : undefined;
    })();
  }
  saveDelivery(value: SlackDelivery): void {
    const delivery = slackDeliverySchema.parse(value);
    const old = this.deliveryForDigest(delivery.digest_id, delivery.client_id);
    if (old && (old.delivery_id !== delivery.delivery_id || old.operation_id !== delivery.operation_id || old.content_hash !== delivery.content_hash)) {
      throw new PreviewError('DELIVERY_MISMATCH', 'Delivery identity cannot change.');
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`INSERT INTO slack_deliveries (delivery_id, digest_id, operation_id, client_id, status, payload) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(delivery_id) DO UPDATE SET status = excluded.status, payload = excluded.payload`)
        .run(delivery.delivery_id, delivery.digest_id, delivery.operation_id, delivery.client_id, delivery.status, JSON.stringify(delivery));
      this.db.prepare(`INSERT INTO slack_delivery_attempts (delivery_id, attempt_number, payload) VALUES (?, ?, ?)
        ON CONFLICT(delivery_id, attempt_number) DO UPDATE SET payload = excluded.payload`)
        .run(delivery.delivery_id, delivery.attempt_count, JSON.stringify(delivery));
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  acquireExecutionLock(): () => void { return acquireStateLock(this.db); }
  close(): void { this.db.close(); }
}
