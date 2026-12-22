# Pilot monitoring and incident triage

These tools provide local diagnostics for the single-company pilot. They do not
provide hosted monitoring, alert delivery, a service-level objective, or an
authenticated recovery console.

## MCP runtime logs

Agora emits newline-delimited JSON to **stderr**, preserving stdout for MCP.
Every executed tool callback has `tool.started` and `tool.completed` events with
a generated `request_id`, fixed tool name, elapsed milliseconds and outcome:

- `ok`: the tool returned without an error or failed/unknown integration state.
- `error`: the tool returned `isError` or its handler threw.
- `attention`: a returned integration receipt reports `failed` or `unknown`.

Allowed operation/preview/digest/delivery IDs connect tool logs with durable
receipts. Known error codes and replay flags are included where available. Tool
arguments/results, transcript text, titles, owners, provider configuration,
webhooks, credentials and exception messages are never serialized into logs.
Unknown tool names and error codes are replaced with fixed generic labels.

An `ok` status read may report `prepared`, `applying` or `sending`: these are not
completion claims. Inspect the status fields and the operator report below.
MCP schema errors rejected before callback execution are handled by the SDK and
are not counted by this callback observer. Local approval/import CLI commands
are not traced by this runtime observer.

Logging is best effort: a sink failure must not change an already completed
provider action into an apparent tool failure. Process-local counters track
calls, errors, attention outcomes and aggregate duration for tests/integration;
there is no public metrics endpoint, persisted metric history or alert service.
Use a customer-approved process supervisor/log collector to retain stderr and
apply its retention/access policy. Opaque receipt IDs can still be sensitive
business metadata. Do not publish customer logs in public CI.

## Read-only operations report

```sh
npm run ops:report
```

This opens the configured SQLite database read-only, takes a consistent read
transaction, and returns client-scoped status counts plus up to 200 pending/
unknown operations and 200 sending/unknown deliveries. It does not create a
missing database, migrate schema, invoke providers, retry a side effect or unlock
a worker. The report excludes task text, destinations, approval identities and
raw exceptions. It reports a truncated attention list explicitly; counts still
include all records.

Exit codes from the report script:

| Code | Meaning |
| --- | --- |
| 0 | No recorded failures, pending effects or unknown effects |
| 1 | Invalid configuration, unreadable/invalid state, or unsupported schema |
| 2 | Operator attention required |

The npm wrapper builds first; supervisors can instead call
`node scripts/operations-report.mjs` against an already built installation.

Pending execution is flagged as stalled after 300 seconds by default. This is a
configurable diagnostic threshold, **not** an agreed service objective. Set
`AGORA_STALLED_AFTER_SECONDS` to an integer between 10 and 86400 if the pilot
operator chooses another threshold. A recent pending action can be normal.
A report with no alerts does not establish provider availability, backup health,
correct extraction or production readiness. `npm run doctor` covers separate
local configuration/integrity checks.

## Respond to alerts

| Alert | First action |
| --- | --- |
| SHEETS_OUTCOME_UNKNOWN | Preserve operation/task IDs; inspect the exact tracker. An authorized repeat of the original key reconciles saved IDs and never appends again. |
| SLACK_OUTCOME_UNKNOWN | Inspect the intended channel manually. Webhook-only delivery cannot prove message identity after a timeout; do not resend or clear state. |
| OPERATIONS_IN_FLIGHT / DELIVERIES_IN_FLIGHT | Check the active worker and elapsed time. Avoid starting another writer. |
| STALLED_EXECUTION | Investigate worker liveness and provider outcome before recovery. A process restart alone does not establish whether an effect happened. |
| RECORDED_FAILURES | Inspect receipts and permissions. Historical definite failures remain counted; this alert is not an automatic retry instruction. |
| ATTENTION_LIST_TRUNCATED | Preserve full state and use an operator-controlled investigation; the summary is not a complete incident list. |

Use `npm run status -- OPERATION_ID` to inspect a particular stored receipt.
Before an upgrade or recovery, stop old workers and create a verified backup.
If writes must stop, set `AGORA_EXTERNAL_WRITES=disabled` and restart the MCP
worker. This also blocks mutation-tool reconciliation; status/report reads remain
available. Approval revocation cannot undo an action already started.

Authenticated reviewer identity, a controlled resolution workflow, external log
retention/alert routing, backup scheduling and agreed response/recovery objectives
are still release work. Do not delete state or clear locks to silence an alert.
