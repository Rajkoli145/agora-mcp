# Agora production plan

Status: working end-to-end demo, not a production release. Real Google Sheets
and Slack operations have been demonstrated with synthetic meeting input. The
owner approved proceeding with the production plan on 2026-12-22. Implementation
is following the recommended company-managed pilot scope; customer count, hosting
and identity provider have not been specified.

## Choose the first release

| Model | Design |
| --- | --- |
| Company-managed pilot (recommended starting point) | One company owns the runtime, credentials, destinations, and state. One worker. Restricted AI host access and separately authenticated human approval are required before treating it as a secure customer release. |
| Hosted service for multiple companies | Authenticated remote MCP, tenant-aware storage, OAuth connections, separated approval identity, managed secrets, durable jobs, operational monitoring, and tenant isolation tests are prerequisites. |

The recommendation is a 1–3 company pilot with approvals for all mutations, not
a public self-service launch. No public hosted rollout is authorized by this pilot scope. No unauthenticated
HTTP endpoint is implemented.

## Phase 0: protect existing state and establish a release baseline

Implemented in this change:

- Transactional schema versions; upgrade unversioned legacy state without
  rewriting previews, approvals, or receipts. Reject databases from newer releases.
- Consistent local SQLite backup with integrity verification, restrictive file
  permissions, and no overwrite of existing files.
- Lock context includes host and, on Linux, PID namespace. Refuse to reclaim
  locks from different or unknown contexts. This is not a distributed lock.
- Tests for migration preservation, future-version rejection, cross-context
  locking, backups, and an isolated restore drill.

Release gates still pending: clean registry installation, successful Docker smoke
test, a pushed and passing CI run, dependency/support review, and versioned releases.
The current environment blocks registry/Docker verification; do not mark them done.

## Phase 1: real input and a complete user workflow

Implemented locally: operator JSON/text import, persistent immutable revisions,
client-scoped discovery, bounded transcript paging, input validation, source
change rejection, and a complete imported-input rehearsal with simulated providers.
See [customer workflow](customer-pilot.md). Remaining work includes real-data
extraction evaluation and reviewer usability.

Requirements and remaining verification:

1. Add an operator-controlled transcript import and persistent meeting registry.
   Accept speaker-labelled structured data first; preserve provider provenance,
   meeting date/timezone, stable segment IDs, and source revisions. Unknown
   metadata must remain unknown. Do not relabel uploads as synthetic or Fireflies.
2. Add `list_meetings`; remove the single hardcoded Northstar lookup. File access
   stays behind configured adapters; model-supplied arbitrary paths/URLs are not
   accepted as data sources.
3. Apply upload/size limits, strict schemas, and clear malformed-input errors.
   Preserve immutable source revisions so edits invalidate old previews.
4. Evaluate extraction using a labelled set of representative, authorized
   transcripts. Measure commitment precision/recall, owner/deadline correctness,
   evidence fidelity, uncertainty preservation, and duplicate decisions.
5. Provide an understandable task diff and human resolution of ambiguous matches.
   The existing quote check proves text exists, not that a task is semantically valid.

Pass gate: a new authorized meeting is imported, discovered, previewed, approved,
and executed without fixture edits or fabricated metadata. Critical ambiguous
and adversarial-input cases pass before customer writes are enabled.

## Phase 2: access, connections, and human authority

There are four separate decisions: who can use Agora, which customer data it may
access, who may approve actions, and what an individual approval authorizes.

For a company-managed release:

- Separate customer configurations, credentials, and databases; a deployment
  serves only its configured company initially.
- Replace the same-user terminal approval boundary with authenticated human
  approval outside the agent's privileges. Restrict the agent from reading keys,
  modifying state, or invoking privileged approval commands.
- Support an audited connection/bootstrap process, permissions checks, secret
  rotation, revocation, and explicit destination selection.

For a hosted release, additionally:

- Implement Streamable HTTP with MCP-compatible authorization and TLS. Use
  established identity libraries/providers; verify issuer, audience, expiry,
  scopes, and user/organization membership. A Google token is not an Agora token.
- Derive tenant/user context from authenticated identity, not `client_id` tool
  arguments. Enforce ownership on every query, preview, operation, and connection.
- Add per-company Google and Slack OAuth connections. Evaluate Google Picker
  and `drive.file` for selected-file access; review consent/verification obligations
  for the exact scopes. Store real Slack team/channel IDs from authorization.
- Put refresh tokens and secrets in an established managed secret store. Do not
  return them to models, browser clients, logs, or exports.
- Use a separate authenticated reviewer session with role checks, expiry,
  content/destination binding, and CSRF protection. Record the actual approver.

Pass gate: agent-originated approvals and unauthorized users are rejected; wrong
tenant access is denied; revoked provider access prevents operations; no secret
appears in tool responses or logs. A terminal prompt or supplied boolean is not
the production authorization boundary.

## Phase 3: durable tasks and controlled recovery

- Make task/commitment identity durable across meetings and revisions. Replace
  the demo's one-successful-commit-per-meeting limit with explicit versioned
  changes and provenance mappings. Require reviewed before/after diffs for edits.
- Treat Sheets as an external projection of durable task records, with a clear
  policy for human edits. A pre-write snapshot check is not atomic concurrency
  control over external spreadsheet editors.
- For hosted/multiple-worker execution, use transactional storage (for example
  PostgreSQL), a durable outbox/job queue, and ownership controls suitable for
  workers. The existing SQLite/PID lock is not suitable for shared containers.
- Preserve intent, provider references, retries, and outcomes independently for
  each integration. Do not promise exactly-once provider effects.
- Add an authenticated operator recovery workflow for unknown outcomes, with
  evidence and audit events. Do not clear reservations or state to force a retry.
- For Slack, consider a bot API connection with message identity/lookup for
  reconciliation. Webhook-only delivery remains unable to resolve timeouts by itself.
- Approval revocation is implemented locally with retained records and backup
  coverage. Full audit history and customer-defined retention/deletion remain. Add
  backup scheduling, restore procedures, and operational limits.

Pass gate: crash injection before/after every side effect, concurrent attempts,
provider limits/outages, partial results, and backup restore all preserve intent
and prevent unauthorized duplicate actions. Unknown outcomes remain visible and
blocked until resolved through the controlled workflow.

## Phase 4: pilot operation and release

- Onboarding, local redacted permission/configuration diagnostics, and a
  repeatable imported-input rehearsal, allowlisted JSON tool logs and a read-only
  operations report are implemented. External log collection, persisted metrics,
  alert delivery and support processes remain. See [operations monitoring](operations-monitoring.md).
- Choose hosting, identity provider, storage, backup location, and data region
  with the pilot companies. Agree service objectives and recovery objectives;
  do not invent them from the demo's response times.
- Document which data enters the customer's AI host/model context and require
  the company's approval of that provider's data handling.
- Run clean installs and container tests in CI; review dependencies, image
  contents, and secret exposure. Test actual target hosts/protocol versions.
- Complete a staging rehearsal with customer-approved test data. Deploy to the
  agreed pilot only after all required release gates have recorded evidence.

Public signup, billing, broad connector distribution, and automatic expansion to
more tenants come after the limited pilot demonstrates reliability and support.

## References

- [MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
- [Google Sheets scopes](https://developers.google.com/workspace/sheets/api/scopes)
- [Google OAuth consent](https://developers.google.com/workspace/guides/configure-oauth-consent)
- [State operations](state-operations.md)
- [Current observed validation](validation.md)
