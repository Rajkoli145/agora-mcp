# Stored deliverable previews

Agora now turns model proposals into an immutable, locally stored preview. This
milestone does not approve or execute changes. The only external operation is a
read of the configured Google Sheets tracker.

## Try the complete preview path

With Google access configured, run:

```sh
npm run check:preview
```

This uses actual MCP calls to read the transcript and live tracker, submit the
labelled example proposals in `fixtures/preview-proposed-tasks.json`, save them,
and retrieve the saved preview. It does not call a model or claim to extract tasks.
With the original tracker, expect two creates, one existing match, and Sam's due
date left null. The output includes the preview ID and expiry. No cells change.

For Copilot, restart the MCP server and open a new Agent chat. Ensure both
`preview_deliverable_updates` and `get_deliverable_preview` are enabled. Ask:

> Retrieve meeting northstar-001 and the northstar-goods tracker. Call
> preview_deliverable_updates with the current source revision and tracker
> snapshot. Include the two new commitments and the existing TASK-014 reference.
> Use exact source quotes with segment IDs. Leave unknown fields null. Show the
> saved preview ID, proposed changes, matches, and unresolved fields. Do not approve
> or execute anything.

Then ask:

> Use get_deliverable_preview to reopen that preview for northstar-goods.

Inspect the actual tool calls and results. Reopening the preview should return
the same content hash and stored proposals, including after a server restart.

## Tool contracts

`preview_deliverable_updates` accepts:

```json
{
  "client_id": "northstar-goods",
  "meeting_id": "northstar-001",
  "source_revision": "1",
  "tracker_snapshot_version": "<snapshot_version from list_client_deliverables>",
  "proposed_tasks": [
    {
      "title": "Send the revised forecast",
      "owner": "Raj",
      "due_date": "2026-12-24",
      "evidence": [
        {
          "segment_id": "s01",
          "quote": "I will send the revised forecast by 24 December."
        }
      ],
      "existing_task_id": null
    }
  ]
}
```

Use the real snapshot value, not the placeholder. Up to 50 proposals and 10
evidence references per proposal are accepted. An empty proposal list is valid.
Unknown fields, such as a caller-supplied destination or `approved`, are rejected.

`get_deliverable_preview` accepts the configured `client_id` and returned
`preview_id`. It reads the saved preview; it does not refresh Google data.

## Checks and decisions

- Fetch the transcript from its configured source; verify the client and revision.
- Require each quote to be an exact substring of its referenced segment.
- Read the configured tracker again. Reject a changed snapshot.
- Verify any suggested existing ID belongs to the client's tracker.
- An exact task ID mentioned in evidence produces `skip_existing`.
- A model-suggested match without an evidence-linked ID, or a similar title,
  produces `needs_review`. These are potential duplicates, not verified matches.
- Other proposals produce `create`. These remain proposals, not saved Sheet rows.
- Preserve nullable owner/deadline fields and report them as unresolved.
- Save all items, source provenance and fingerprint, destination, snapshot,
  timestamp, 15-minute expiry, and content fingerprint in SQLite.

Evidence existence is not semantic proof. A real quote can be irrelevant to a
proposed title, owner, or deadline. Human review must assess that interpretation.
Title similarity is a simple word-overlap heuristic; it cannot find every
duplicate, and repeated proposals with different wording are not reliably
deduplicated. No write-idempotency guarantee is claimed at this stage.

## Persistence and review

The default database is `data/agora.sqlite`, relative to the project. To relocate
it, set `AGORA_DATA_DIR` to an absolute directory in `.env`. Preserve this directory
across restarts. It contains transcript quotes and tracker details; it is ignored
by Git. The data directory is created with restricted permissions and the
database file is owner-readable/writable. It is not encrypted at rest.

Previews cannot be updated through the application, and SQLite rejects updates
to their rows. Revising a proposal creates a new preview ID and hash. Previews
retain their original `preview.approval` value. Top-level `approval_status` reflects
the separate current approval record. `pending_review` does not grant execution permission.
After 15 minutes the read tool reports `expired`, without changing stored content.
Expired records remain stored; automatic retention cleanup is not implemented.

The fingerprint detects accidental changes; it is not authentication or a
defense against a local administrator who controls the database. This remains a
single-client, trusted-local deployment.

Approval and commit now bind approval to the exact preview and revalidate expiry,
source, tracker, and destination at execution time. See the [commit workflow](commit-workflow.md).
A current preview is a snapshot, not a lock on Google Sheets. Slack digest
approval is separate: its exact content and configured destination must be
reviewed before posting. See the [Slack workflow](slack-workflow.md).

## Validation

`npm test` covers the known fixture, invalid evidence, changed revisions and
snapshots, client mismatches, missing task IDs, repeated proposals, potential
duplicates, SQLite reopen and immutability, expiry, and MCP preview/retrieval
calls. Tests inject tracker values and do not call Google. Run `check:preview`
separately to verify the live read-and-preview workflow on your machine.
