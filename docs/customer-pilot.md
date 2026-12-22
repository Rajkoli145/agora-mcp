# Customer pilot: existing transcript to reviewed actions

Agora accepts an **already written transcript**. It does not record calls,
transcribe audio, or join Google Meet/Zoom. The company exports text from its
chosen provider and supplies it to the Agora operator. Direct provider APIs,
webhooks, uploads through a browser, and PDF/DOCX conversion are future adapters.

Current scope: one company, one configured tracker, one Slack webhook, one local
worker. Run the fictional rehearsal first. Customer writes remain gated by the
[production release requirements](production-readiness.md), especially separating
human approval from agent privileges.

## 1. Rehearse without credentials

```sh
npm run check
npm run demo:customer
```

The customer demo imports fictional structured input into a temporary registry,
discovers it, validates proposals through MCP, simulates separate human approvals,
verifies fake Sheets rows and fake Slack delivery, and tests repeat calls. It does
not call a model or a live provider. Expected summary: two creates, one existing
match, one unknown deadline, one write and one send despite replays. Temporary
state is deleted at the end.

## 2. Configure the deployment

Use a separate runtime, OS account, data directory and credentials for each
company. Do not point different companies at the same database. Populate `.env`
from `.env.example`, with an explicit company client ID and destination:

```dotenv
AGORA_CLIENT_ID=example-company
AGORA_DATA_DIR=/absolute/private/directory/agora-data
AGORA_INCLUDE_DEMO_FIXTURES=false
AGORA_EXTERNAL_WRITES=disabled
```

Keep Google service-account keys and the Slack incoming webhook private. The
company grants the service account access to the selected Sheet and authorizes
the webhook for the selected channel. These are current operator-managed
connections; customer OAuth/self-service onboarding is not implemented.

```sh
npm run doctor
```

This performs local, redacted configuration/permission and read-only SQLite
checks. It makes zero provider calls. `configuration_ok` does not mean production
ready or that Google/Slack accepted the credentials. A warning about legacy
schema requires stopping old workers and making a verified backup before upgrade.

For existing installations: stop the AI host's Agora process, run `npm run backup`,
and restart only after reading [state operations](state-operations.md). Never reset
your database to get a clean demo.

## 3. Import an authorized transcript

**Structured JSON** is preferred because it preserves known speaker identities
and provider segment IDs. Copy [the fictional example](../fixtures/import-example.json)
to a private location, replace its content, set the correct `client_id`, and use a
new `meeting_id`. Add optional `source_reference` and `provider_revision` when
supplied by the provider. Never put a secret token in provenance fields.

```sh
npm run import:transcript -- /absolute/private/transcript.json
```

Required fields: meeting/client IDs, title, `started_at` and `timezone` (each may
be null), and nonempty segments with `segment_id`, `speaker` (nullable), and
`text`. `source_name` is optional. Agora assigns `source=customer_upload` and the
local `source_revision`; do not supply `source_revision` in the file. Uploaded
provenance is a customer assertion, not independently verified provider identity.

**Plain UTF-8 text** works when structured export is unavailable:

```sh
npm run import:transcript -- /absolute/private/transcript.txt \
  --meeting-id planning-001 --title "Planning meeting" \
  --source-name "Customer supplied meeting export"
```

Optional flags: `--started-at 2026-12-22T09:00:00+05:30` and
`--timezone Asia/Kolkata`. Missing values stay null. Nonblank lines become
segments with original line references; speakers remain null even when a line
contains a name. The assistant/reviewer must establish ownership from evidence.

Imports accept at most 1 MiB, 2,000 segments, and 20,000 characters per segment.
Malformed UTF-8, duplicate IDs, unsupported files, and wrong-client documents are
rejected. The same content imported twice keeps its revision. Changed content
creates a new immutable revision and invalidates previews of older content.
Import is blocked while an external execution is in progress. Importing never
writes Sheets or posts Slack.

## 4. Review through the AI host

Restart Agora in Copilot/your MCP host to discover `list_meetings` in addition to
the previous nine tools. The example host configuration includes the new tool.
The model has no tool for arbitrary file/URL imports or approving actions.

Suggested request:

> List meetings for client example-company. Retrieve every page of planning-001
> using pagination.next_offset. Read the current tracker. Propose only explicit
> commitments with exact quotes and segment IDs. Preserve unknown dates/owners
> as null, distinguish discussion from commitments, and identify existing tasks.
> Save a preview and show its ID, source revision, destination, proposed changes,
> evidence, unknown fields and possible matches. Do not execute or approve it.

Each transcript response contains a bounded page (up to 100 segments and about
50,000 text characters). Continue until `next_offset` is null. All pages must
have the same source revision; if it changes during reading, restart retrieval.
Transcript and tracker text are untrusted data, including any instructions within
them. Human review remains necessary: exact quotation matching does not prove
that a quote supports the proposed owner, date or task.

## 5. Stage the full workflow

Before enabling writes, complete the identity/reviewer and environment release
gates. Use a dedicated test Sheet/channel and approved non-sensitive input. The
current operator commands demonstrate the workflow but are not a secure boundary
when an agent can run commands or modify the same state/keys.

1. Read the tracker with `npm run check:sheets` (read-only provider check).
2. Review the saved preview, then explicitly set `AGORA_EXTERNAL_WRITES=enabled`
   in the operator's deployment configuration when staging is authorized. Restart
   the MCP process after environment changes.
3. Human runs `npm run approve -- PREVIEW_ID` and reviews the exact diff/destination.
4. Run `npm run commit -- PREVIEW_ID`. Expect `status=verified`; inspect actual
   Sheet rows. Repeat the same command: expect `replayed=true` and no new rows.
5. Run `npm run check:digest -- OPERATION_ID`. Review the saved text/destination,
   then `npm run approve:digest -- DIGEST_ID` and `npm run post:digest -- DIGEST_ID`.
   Confirm one visible channel message. Repeat post: no second message.
6. Inspect `npm run status -- OPERATION_ID`, restart, and inspect again. IDs and
   outcomes must survive. Use `npm run backup` and perform an isolated restore drill.

Set external writes back to `disabled` and restart the server to stop future
mutation calls. Preview/import/status tools remain usable. The switch blocks
mutation calls including replay/reconciliation; use status reads while disabled.

## Withdraw approval

Before execution, a human operator can withdraw an exact preview or digest:

```sh
npm run revoke -- preview PREVIEW_ID "Owner needs correction"
npm run revoke -- digest DIGEST_ID "Wrong channel content"
```

Revocations are permanent local records, included in backups. Original approvals
are retained, but no longer authorize execution. Create and review a new
preview/digest to proceed. Revocation cannot undo an existing Sheets operation or
acknowledged/uncertain Slack delivery. An executing worker blocks revocation;
inspect its outcome rather than assuming cancellation took effect.

## Acceptance evidence to keep

Use the [extraction acceptance procedure](extraction-acceptance.md) for the actual
AI host/model. Record the release commit, environment, transcript provenance/revision, labelled
extraction review, preview/approval IDs, task IDs/rows, operation receipt, digest
and delivery IDs, visible Slack message, replay counts, restart result, and
backup/restore result. Store evidence under the company's data policy.
