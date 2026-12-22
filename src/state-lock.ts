import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { executionScope } from './execution-scope.ts';
import { PreviewError } from './errors.ts';

export function acquireStateLock(db: DatabaseSync): () => void {
    const owner = randomUUID();
    const scope = executionScope();
    db.exec('BEGIN IMMEDIATE');
    try {
      const lock = db.prepare('SELECT process_id, process_scope FROM execution_lock WHERE id = 1').get();
      if (lock) {
        if (lock.process_scope !== scope) {
          throw new PreviewError('EXECUTION_CONTEXT_MISMATCH', 'An existing lock belongs to an unknown host or container context. Confirm the old worker is stopped and investigate before recovery; the lock was not reclaimed.');
        }
        let alive = true;
        try { process.kill(Number(lock.process_id), 0); }
        catch (error) { alive = (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
        if (alive) throw new PreviewError('EXECUTION_BUSY', 'Another commit is running. Wait for its result before retrying.');
        // A dead process cannot still append. Any persisted applying operation is reconciled, never re-appended.
        db.prepare('DELETE FROM execution_lock WHERE id = 1').run();
      }
      db.prepare('INSERT INTO execution_lock (id, owner, process_id, process_scope) VALUES (1, ?, ?, ?)').run(owner, process.pid, scope);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return () => { db.prepare('DELETE FROM execution_lock WHERE id = 1 AND owner = ?').run(owner); };
}
