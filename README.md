# Agora

**From meetings to action.**

Current release status: an end-to-end demo being prepared for a controlled pilot,
not a production service. Follow the [production plan](docs/production-readiness.md)
for customer onboarding, identity, approval, and operational release gates.
See the [implementation checkpoint](docs/release-status.md) for completed work and remaining gates.

Agora imports customer-supplied JSON/text transcripts and reads existing tasks from a
configured Google Sheets tracker through local MCP tools.
It can also validate and save evidence-linked task previews in SQLite for review.
Human-approved previews can be committed to Sheets with persistent operation
records, read-back verification, and duplicate protection.
An approved Slack digest can then be sent to the configured demo channel, with
separate persisted delivery state and duplicate suppression.

```text
Operator → JSON/text import → versioned transcript registry
AI model → list_meetings / get_meeting_transcript → MCP server → transcript adapter → registry
AI model → list_client_deliverables → MCP server → Sheets adapter → Google Sheets
```

The model interprets the transcript. The server validates evidence and executes
only explicitly approved stored actions.
The built-in fixture is synthetic: all people, commitments, and client details are invented.
Agora consumes existing transcripts; it does not record or transcribe meetings.

Start with [customer onboarding and the complete rehearsal](docs/customer-pilot.md):
`npm run demo:customer`, `npm run doctor`, and `npm run import:transcript -- FILE`.
New pilot configurations disable external writes until readiness review.

Runtime tool logs use redacted JSON on stderr. `npm run ops:report` inspects
client-scoped pending/unknown operations without changing state or contacting providers.
See [monitoring and incident triage](docs/operations-monitoring.md).

## Run

Requires Node.js 24 or later and npm.

```sh
git clone https://github.com/Rajkoli145/agora-mcp.git
cd agora-mcp
npm ci
npm test
npm run demo
```

`npm run demo` launches the built server using an SDK MCP client, discovers its tool,
calls it, and prints the transcript. It needs no credentials or model API key.
It verifies the tool connection; it does not call an AI model or extract tasks.
The demo does not call Google Sheets. For the live tracker, follow
[Google Sheets setup](docs/google-sheets-setup.md).

Run `npm run check` for tests, MCP smoke testing, and the offline recovery demo.
Use `npm run demo:recovery` for the short failure demonstration alone. Read the
[test guide](docs/testing.md), [validation record](docs/validation.md), and
[Docker instructions](docs/docker.md). CI is configured in `.github/workflows/ci.yml`.

## Tool

Name: `get_meeting_transcript`

Arguments:

```json
{ "meeting_id": "northstar-001" }
```

Returns meeting identity, nullable date/timezone, source provenance, source revision,
and a bounded page of transcript segments. Each segment has an ID that can
later be cited as evidence. The same data appears in `structuredContent` and a
JSON text block. Unknown meetings and invalid inputs return tool errors.

Use `list_meetings` with the configured `client_id` to discover imported meetings.
Follow `pagination.next_offset` until null. A meeting ID is not a file path.

Second tool: `list_client_deliverables`

```json
{ "client_id": "northstar-goods" }
```

Reads the configured Google Sheet and returns task IDs, titles, nullable owners
and deadlines, statuses, row numbers, and a snapshot fingerprint. It is read-only
and returns a setup error until Google credentials and a tracker are configured.
See [setup and customer access](docs/google-sheets-setup.md).

Preview tools: `preview_deliverable_updates` validates proposed tasks against the
transcript and current tracker, then saves an immutable local preview.
`get_deliverable_preview` retrieves it by ID and reports whether it has expired.
Neither tool writes Sheets or grants approval. Follow the
[preview workflow](docs/preview-workflow.md), or run `npm run check:preview` after
configuring Google access.

Commit tools: `commit_deliverable_updates` applies a human-approved preview;
`get_operation_status` reads the durable result. Approval must be recorded by
the user in their terminal using `npm run approve -- <preview_id>`.
See the [commit workflow](docs/commit-workflow.md) and [remaining roadmap](docs/roadmap.md).

Slack tools: `preview_meeting_digest` saves the exact follow-up for a verified
operation; `get_meeting_digest` reopens it; `post_meeting_digest` sends only that
approved digest. Use `npm run approve:digest -- <digest_id>` in your own terminal
before posting. Follow the [Slack workflow](docs/slack-workflow.md).

## Connect an AI host

Build first:

```sh
npm run build
```

Configure the host to launch `node` with the **absolute path** to `dist/server.js`.
For GitHub Copilot, copy `.mcp.example.json` to `.mcp.json` and replace the server
path with the absolute path on your machine. If `node` is not available to the
editor, replace the command with the path returned by `command -v node`.
Your machine-specific `.mcp.json` is ignored by Git.

For Codex, the equivalent MCP server entry is:

```toml
[mcp_servers.agora]
command = "node"
args = ["/absolute/path/to/agora-mcp/dist/server.js"]
```

Replace the path if you move the project. If the host cannot find Node, use the
absolute Node executable path returned by `command -v node`.
This repository does not modify your host configuration automatically.

After the host loads the server, try:

> Use get_meeting_transcript for meeting northstar-001. Identify commitments and
> cite their segment IDs. Keep unknown deadlines unset. Show proposals only.

Expected model interpretation (not a deterministic output of this server):

- `s01`: Raj sends the revised forecast by 2026-12-24.
- `s02`: Sam reviews the campaign budget; deadline unknown.
- `s03`: Reference to existing task TASK-014. Verify it with the Sheets tool;
  the transcript alone does not establish that it exists in the tracker.
- `s04`: Possible discussion, not an agreed deliverable.

Running `npm start` alone waits for MCP messages on stdin. It does not open a web
page or print a transcript. The AI host or demo client starts and communicates
with the server. Protocol messages use stdout; diagnostics must use stderr.

## Files

| File | Responsibility |
| --- | --- |
| `src/server.ts` | Registers the MCP tool and starts the stdio transport |
| `src/transcript-adapter.ts` | Reads and validates the configured JSON fixture |
| `src/google-sheets-adapter.ts` | Authenticates with Google and reads the configured tracker |
| `src/deliverables.ts` | Validates and scopes tasks; creates tracker fingerprints |
| `src/preview.ts` | Validates proposals, evidence, snapshots, and duplicate candidates |
| `src/preview-store.ts` | Persists immutable previews in local SQLite |
| `src/preview-tools.ts` | Registers preview creation and retrieval tools |
| `src/commit.ts` | Enforces approval, execution checks, idempotency, and reconciliation |
| `src/commit-tools.ts` | Exposes approved commits and operation status through MCP |
| `src/slack.ts` | Creates digest previews and enforces approval and delivery state |
| `src/slack-adapter.ts` | Sends a single request to the configured incoming webhook |
| `src/database-migrations.ts` | Versions and safely upgrades local state |
| `src/state-backup.ts` | Creates a consistent, verified SQLite snapshot |
| `fixtures/meetings/northstar-001.json` | Synthetic Northstar Goods meeting |
| `scripts/demo.mjs` | Calls the tool through an MCP client |
| `tests/mcp.test.mjs` | Tests discovery, retrieval, provenance, and invalid requests |

## Verification and boundaries

The integration test spawns the compiled server from a different working
directory and checks discovery, structured results, matching text content,
missing meetings, missing arguments, wrong input types, and path-like IDs.

Sheets reads have been verified on the user's machine through MCP, returning
TASK-014 from the live test tracker. A manual GitHub Copilot run retrieved the
transcript and tracker and produced the expected two new commitments and one
existing match. This is a demonstration with one fixture, not an accuracy benchmark.

Preview creation and SQLite retrieval have also been verified through the live
tracker and Copilot. Human-approved Sheets writes and duplicate-free replay have
been verified on the user's machine. The Slack follow-up is visible in the test
channel and the user confirmed duplicate-free replay. Automated tests and the
failure demo use simulated adapters. Clean installation, container execution, and
CI still need the separate checks recorded in [validation](docs/validation.md).
Live transcription is outside Agora’s scope. The AI host extracts task proposals;
the server validates and executes reviewed actions. Customer JSON/text imports
are available through the operator command.
The model performs interpretation; code checks evidence existence
and structure, not semantic truth. See the [preview limitations](docs/preview-workflow.md).

Dependencies use the official MCP SDK v1 compatibility API. The lockfile currently
resolves SDK 1.32.3 and Zod 4.6.7. This is a compatibility starting point, not a claim to
implement the newest protocol revision. See the [SDK documentation](https://ts.sdk.modelcontextprotocol.io/).

Run `npm test` to verify the installed dependencies. Fresh installation requires
access to the npm registry; a clean registry installation has not been verified
in the current network-restricted session.
The Google auth dependency was taken from the locally installed official Google
library (9.15.1) for offline development. Mocked tests do not verify a live API call.
