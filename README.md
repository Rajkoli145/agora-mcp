# Agora

**From meetings to action.**

First milestone: retrieve a fictional meeting transcript through a local MCP tool.

```text
AI model → get_meeting_transcript → MCP server → transcript adapter → JSON file
AI model ← transcript with source details ← MCP server ← transcript adapter
```

The model interprets the returned transcript. The server only retrieves and validates it.
The fixture is synthetic: all people, commitments, and client details are invented.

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

## Tool

Name: `get_meeting_transcript`

Arguments:

```json
{ "meeting_id": "northstar-001" }
```

Returns meeting identity, date, timezone, synthetic source label, source revision,
and four speaker-labelled transcript segments. Each segment has an ID that can
later be cited as evidence. The same data appears in `structuredContent` and a
JSON text block. Unknown meetings and invalid inputs return tool errors.

Only the configured fixture can be retrieved. A meeting ID is not a file path.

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
- `s03`: Reference to existing task TASK-014. The tracker is not connected yet,
  so its existence cannot be verified in this milestone.
- `s04`: Possible discussion, not an agreed deliverable.

Running `npm start` alone waits for MCP messages on stdin. It does not open a web
page or print a transcript. The AI host or demo client starts and communicates
with the server. Protocol messages use stdout; diagnostics must use stderr.

## Files

| File | Responsibility |
| --- | --- |
| `src/server.ts` | Registers the MCP tool and starts the stdio transport |
| `src/transcript-adapter.ts` | Reads and validates the configured JSON fixture |
| `fixtures/meetings/northstar-001.json` | Synthetic Northstar Goods meeting |
| `scripts/demo.mjs` | Calls the tool through an MCP client |
| `tests/mcp.test.mjs` | Tests discovery, retrieval, provenance, and invalid requests |

## Verification and boundaries

The integration test spawns the compiled server from a different working
directory and checks discovery, structured results, matching text content,
missing meetings, missing arguments, wrong input types, and path-like IDs.

Sheets, Slack, approval, SQLite, live transcription, and task extraction code are
not implemented in this milestone. A manual GitHub Copilot run has verified the
actual MCP tool call for `northstar-001` and the two expected commitments. This
is a demonstration with one fixture, not an extraction accuracy benchmark.

Dependencies use the official MCP SDK v1 compatibility API. The lockfile currently
resolves SDK 1.32.3 and Zod 4.6.7. This is a compatibility starting point, not a claim to
implement the newest protocol revision. See the [SDK documentation](https://ts.sdk.modelcontextprotocol.io/).

Run `npm test` to verify the installed dependencies. Fresh installation requires
access to the npm registry; a clean registry installation has not been verified
in the current network-restricted session.
