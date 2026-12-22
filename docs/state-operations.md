# State backups and upgrades

The database contains commitments, transcript quotes, approvals, operation IDs,
and delivery attempts. It is part of the workflow's safety state, not a disposable
cache. Preserve it and include it in the customer's storage/retention policy.

## Backup

```sh
npm run backup
```

This opens the configured database read-only and uses SQLite's online backup API,
then checks the resulting snapshot with `PRAGMA integrity_check`. The default
destination is a uniquely named file in `data/backups/`, ignored by Git. Files
are created owner-readable/writable, and existing destinations are never overwritten.
No Google/Slack calls occur. An optional destination can be supplied after `--`.

The output includes integrity status, schema version, and table counts; it does
not dump task text or credentials. Backups are plaintext SQLite snapshots: use
customer-approved encrypted storage and access controls for real customer data.
External backup rotation/scheduling is not implemented.

## Upgrade

1. Stop all Agora worker instances, including the MCP host's child process.
2. Create and verify a backup with the old version before replacing code.
3. Start the new version. Database opens apply forward migrations transactionally.
4. Confirm schema compatibility and inspect stored operation/delivery receipts.
5. Re-enable writes only after validating operational state.

The current version adopts legacy unversioned state and upgrades it to schema 4.
Migration 1 records the existing schema; migration 2 adds the execution context
to local locks. Migration 3 adds immutable transcript revisions; migration 4 adds
retained approval revocations. Business payloads and prior IDs are preserved. Newer schemas are
rejected by this version, rather than silently downgraded. Older historical Agora
versions did not contain that check: never run old code against an upgraded database.

## Restore drills

Tests restore a backup into an isolated copy and verify that the source is
unchanged. Before using backups for a company, run a staging restore drill with
its actual schema and agreed recovery objectives.

Never restore an older database into an active worker. A restored snapshot can
predate external writes/posts; missing receipts could cause duplicates. Stop
workers and reconcile provider effects that happened after the snapshot before
enabling mutations. Production restore automation and that reconciliation gate
remain release requirements.

## Execution lock context

Locks record hostname/platform and, on Linux, PID namespace. A process may reclaim
a dead PID only when the context matches. A foreign or legacy unknown context
returns `EXECUTION_CONTEXT_MISMATCH`; an unavailable Linux PID namespace blocks
writes. The record is not removed. Investigate old workers and pending outcomes
before operator recovery; automatic cross-context unlocking is not provided.

This prevents unsafe PID-based takeover across environments. It does not supply
distributed execution, trustworthy tenant identity, or container failover.

Reference: [Node SQLite backup API](https://nodejs.org/download/release/v24.22.1/docs/api/sqlite.html#sqlitebackupsourceDb-path-options).
