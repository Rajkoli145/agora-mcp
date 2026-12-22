See [the production implementation checkpoint](release-status.md) and [customer pilot workflow](customer-pilot.md) for the latest scope and remaining release gates.

# Agora MVP roadmap

| Stage | Status | Completion check |
| --- | --- | --- |
| Transcript retrieval | Verified through Copilot | Source-labelled speaker segments returned by MCP |
| Google Sheets reads | Verified live through MCP and Copilot | TASK-014 returned from the configured test tracker |
| Stored previews | Verified live through MCP and Copilot | Two creates, one match, unknown deadline preserved; saved preview reopens |
| Human approval and Sheets commit | Verified live | Human approved exact preview; two verified rows; repeat returned the same IDs without appending |
| Slack digest | Verified live by user output and screenshot | Reviewed message appears in channel; retry replays without a second request |
| Failure demonstration | Offline demo passes | Delivery-only retry, unknown handling, and Sheets timeout/restart reconciliation |
| Packaging and handoff | Implemented; external checks pending | Clean install, Docker and CI need a network-enabled terminal/runner; recording remains |

Next: run `npm run check:clean`, verify Docker, push the workflow and source,
inspect CI, then record the demo using [testing](testing.md).

Later expansion: direct provider ingestion, richer duplicate review,
multiple clients, authenticated remote hosting, scheduled reminders, and CRM sync.
These are not required for the first demo.
