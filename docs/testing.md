# Test Agora

## Automated checks

```sh
npm run check
```

This builds TypeScript, runs the automated tests, exercises MCP discovery and transcript
retrieval over stdio, and runs the simulated recovery and imported-customer demos. Tests inject the
Google/Slack adapters and use temporary databases. No live cells or messages
change. The transcript smoke test does not call integration tools.

For the short, presentable failure demo alone:

```sh
npm run demo:recovery
```

| Scenario | Passing evidence |
| --- | --- |
| No approval | Zero simulated write/send attempts |
| Definite Slack rejection | Delivery retry succeeds; Sheets append count stays 1 |
| Slack timeout | Status stays unknown; repeated calls keep send count at 1 |
| Sheets accepts write but response is lost | After reopening SQLite, saved task IDs reconcile; append count stays 1 |

The demo labels itself SIMULATED, never reads `.env`, and deletes its own temporary
databases. It demonstrates state handling, not a live provider outage.

## Inspect the existing live result safely

```sh
npm run status -- YOUR_OPERATION_ID
```

Expected: `operation.status: verified`, two created task IDs with row numbers,
`existing_task_ids` containing `TASK-014`, and `slack_delivery.status: acknowledged`.
This reads stored receipts, not current Google/Slack data. Also check the real
tracker and Slack channel yourself.

In Copilot, restart Agora and open a new Agent chat. Ask:

> Use get_operation_status for client northstar-goods and operation YOUR_OPERATION_ID.
> Show Sheets verification and Slack delivery status. Do not write or post anything.

Expand the tool call to verify actual MCP usage. A model's summary alone does
not prove that a tool ran or that the Slack message is visible.

## Live acceptance checklist

| Check | Expected result |
| --- | --- |
| Transcript | Synthetic provenance and four speaker-labelled segments |
| Tracker | Correct client and existing task IDs from the real sheet |
| Extraction | Raj forecast due 2026-12-24; Sam review deadline null; s04 excluded |
| Preview | Two creates, one explicit TASK-014 match, evidence quotes and snapshot |
| Before approval | No new rows or messages |
| Human approval | Exact stored content and destination reviewed in the terminal |
| Commit | Two rows read back; TASK-014 unchanged |
| Commit replay | Same task/operation IDs, replayed true, no new rows |
| Slack approval | Exact digest and webhook destination reviewed separately |
| Slack post | Acknowledged result and one visible message in the intended channel |
| Slack replay | Replayed true, message count unchanged |
| Restart | Previews, approvals, receipts, and delivery state remain readable |

For new writes, follow [commit](commit-workflow.md) and [Slack](slack-workflow.md).
Do not delete existing runtime state to repeat the demo. One successful commit
and one acknowledged/uncertain Slack delivery are allowed per meeting/operation.
A fresh full demo needs an explicitly configured new meeting and dedicated test
data. Import a new meeting using the operator-controlled workflow in [customer onboarding](customer-pilot.md); arbitrary file paths are never accepted by MCP tools.

## Clean installation

```sh
npm run check:clean
```

This copies source, fixtures, scripts, tests, and manifests into a temporary
folder, runs `npm ci`, then runs the checks. It does not copy `.env`, credentials,
`data/`, or existing `node_modules`. The original workspace stays untouched.
It needs registry access. Use `-- --offline` only if all dependencies are cached.

## Docker smoke test

```sh
docker build -t agora-mcp:demo .
docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges agora-mcp:demo node scripts/demo.mjs
```

The build runs the same checks. The smoke test verifies MCP discovery and fixture
retrieval inside the image without network access. It does not verify live
container credentials. See [Docker setup](docker.md).

## CI and demonstration

`.github/workflows/ci.yml` checks installation, tests, recovery, and the container
smoke test without integration secrets. It does not deploy or publish an image.
Push it and inspect GitHub Actions; a workflow file alone is not a successful run.

For a short recording: show source transcript and tracker, evidence-linked
preview, human approval, verified rows, reviewed Slack digest, the visible post,
and both replay results. Then run the clearly labelled simulated failure demo.
Use recorded footage for the already completed live run or prepare a new test
meeting; do not disable duplicate protection to stage a repeat.

Record actual results in [validation](validation.md), including blocked checks.
