# Observed validation

Recorded: 2026-12-22. Results are from local tool output or user-provided terminal
output and screenshots. Simulated and live evidence are distinguished below.

| Check | Observed result |
| --- | --- |
| TypeScript build and automated tests | PASS: 72 tests, zero failures |
| Customer-input rehearsal | PASS: imported fictional export, MCP preview/commit/digest, separate simulated approvals, verified fake rows and delivery, replay suppression |
| Customer input tests | PASS: revisions, limits, UTF-8/schema rejection, client checks, paging, source changes and import/execution locking |
| Local diagnostics on existing configuration | PASS: configuration_ok true, no provider calls; legacy mode and migration warnings correctly reported |
| Runtime observability | PASS: allowlisted tool logs, unchanged MCP responses, error/unknown distinctions, safe sink failure |
| Existing live state report | PASS read-only: legacy schema 0 preserved, one verified operation and one acknowledged delivery, no alerts/provider calls/migrations |
| Operations report | PASS: read-only state preservation, client scoping, redaction, stalled detection, invalid/future-state rejection |
| Operational safety | PASS: write-disable switch, retained approval revocation, redacted local diagnostics |
| State backup | PASS: verified read-only snapshot of current local state; integrity ok |
| Legacy snapshot upgrade | PASS on an isolated copy: schema 4; Sheets receipt and Slack acknowledgment preserved; live schema left unchanged |
| State safety tests | PASS: migrations, future-version rejection, context-bound locks, consistent backup, and isolated restore drill |
| Recovery demonstration | PASS offline: approval gates, delivery-only retry, unknown Slack outcome, Sheets timeout/restart reconciliation |
| MCP transcript retrieval | PASS locally and through Copilot; input is synthetic |
| Live Sheets read | PASS on user's machine: TASK-014 returned |
| Stored preview | PASS through MCP and Copilot: two creates, one match, unknown deadline preserved |
| Approved Sheets write | PASS on user's machine: tasks verified at rows 3 and 4 |
| Sheets retry | PASS: same operation/task IDs, replayed true |
| Slack post | PASS: user confirmed posting; screenshot shows follow-up in agora-demo |
| Slack retry | PASS: user reported replayed true |
| Offline clean-install attempt | BLOCKED: required npm metadata not cached |
| Online clean install | PENDING: run npm run check:clean in a network-enabled terminal |
| Docker build and smoke | BLOCKED: this session cannot access the Docker socket |
| GitHub Actions run | PENDING: workflow added locally, not yet pushed and run |

The Slack screenshot showed a dense paragraph. Future digests now use separate
plain-text blocks and omit long per-task UUIDs in the message body; receipts
retain task IDs. The existing post was not edited or resent. Payload tests cover
the new layout, but live appearance needs a future approved message.

These results do not establish production security, accuracy across real meeting
transcripts, multi-client isolation, distributed coordination, or exactly-once
Slack delivery after unknown outcomes.
