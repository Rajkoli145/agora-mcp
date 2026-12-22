# Approve and commit tracker changes

Agora appends only the exact task creates in a stored, approved preview. It
preserves existing tasks, retains null owners/deadlines, and reads back generated
task IDs to verify the result. It does not send Slack messages.

## Live demo

1. Change the service account from Viewer to **Editor** in the test sheet's Share dialog.
2. Create a fresh preview, since previews expire after 15 minutes:

   ```sh
   npm run check:preview
   ```

   This uses labelled example proposals, not automated model extraction. Note the preview ID.
3. Review and approve it yourself in your terminal:

   ```sh
   npm run approve -- <preview_id>
   ```

   Review the exact changes, evidence, destination, hash, and expiry. Type `APPROVE`
   to authorize them. Any other response cancels this approval attempt; it does
   not revoke a previous approval. Do not ask the assistant to approve on your behalf.
4. Commit through the MCP client:

   ```sh
   npm run commit -- <preview_id>
   ```

   Expect `status: verified`, two generated task IDs with row numbers, and
   `existing_task_ids: ["TASK-014"]`. Check the actual Google Sheet.
5. Repeat the identical commit command. Expect `replayed: true`, the same
   operation/task IDs, and no new rows.

For Copilot, restart Agora, open a new Agent chat, and enable the commit and
operation-status tools. After manual approval, ask it to call
`commit_deliverable_updates` with client `northstar-goods`, that preview ID, and
idempotency key `commit_<preview_id>`. Retain the key for all retries. Terminal
commits default to that same key. Use `get_operation_status` to inspect the receipt.

## Enforcement

- Commit accepts only client ID, preview ID, and idempotency key. Task content,
  destinations, and `approved` flags are rejected.
- Approval is a separate record bound to the preview hash and local OS username.
  There is no approval-granting MCP tool.
- Expiry, unresolved duplicate matches, changed destinations/transcripts, and
  changed tracker snapshots block new writes.
- Unknown owner/deadline fields remain null; humans see them during review.
- Stable task IDs and operation intent are persisted before the append.
- A SQLite lock serializes local commits using the same database. Dead process
  locks can be reclaimed; live process locks cannot.
- Append uses one request with `RAW` input and `INSERT_ROWS`. Strings are literal.
- Mutation retries are disabled. An independent read verifies task IDs and fields.
- `get_deliverable_preview` now reports current top-level `approval_status`.
  Nested `preview.approval` retains its original immutable `not_approved` value.

## Status and recovery

| Status | Meaning |
| --- | --- |
| prepared | Intent persisted; an interrupted operation is reconciled conservatively |
| applying | Append started; result still needs verification |
| verified | All expected rows read back; retries replay the stored receipt |
| failed | Definite rejection; fix the cause and review a new preview |
| unknown | Outcome uncertain; repeat the same key only to reconcile, never to append again |

After a timeout, repeated calls search for the saved task IDs. All matching rows
change the operation to verified. Missing, partial, or changed rows leave it
unknown and require operator investigation. Automatic repair or forced re-append
is not implemented. Do not delete the database to clear an unknown operation.

The status tool reads persisted records only. It does not contact Google.
An idempotency key cannot identify multiple previews; a preview retains its
original key. Definite failed attempts replay as failed; a fresh reviewed preview
is required for another write attempt.

For this MVP, only one successful operation is allowed per client and meeting ID.
New, differently worded previews cannot bypass this guard. Additional successful
commits for later revisions of the same meeting are not yet supported.

## Limits

This is a trusted local, single-client demo. A human terminal command separates
approval from model-generated task data, but cannot defend against an agent with
unrestricted shell/database access. Production approval needs an authenticated
human interface outside the agent's privileges.

Keep Agora as the exclusive writer during the demo. Snapshot checks cannot stop
human edits between a read and append. SQLite and Google Sheets do not share a
transaction; the local lock is not a distributed lock for multiple machines.
Preserve the database across restarts.

Automated tests inject Google adapters and cover approval, stale data, exact
writes/read-back, idempotency, meeting-level deduplication, concurrency, persisted
receipts, definite failures, and unknown-outcome reconciliation. Live writes are
a separate verification step on your machine.
