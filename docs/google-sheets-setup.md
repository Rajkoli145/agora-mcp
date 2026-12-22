# Connect the Google Sheets tracker

This page sets up read access to a single configured spreadsheet. The meeting
transcript tool continues to work without Google configuration. For human-approved
writes and Editor permissions, see the [commit workflow](commit-workflow.md).

## 1. Create the test tracker

Create a Google Sheet named **Agora Demo Tracker** and rename its first tab to
**Deliverables**. Import `fixtures/tracker-seed.csv`, or paste these cells:

| task_id | client_id | title | owner | due_date | status |
| --- | --- | --- | --- | --- | --- |
| TASK-014 | northstar-goods | Update landing page | Alex | | open |

Keep the headers in this exact order, starting in A1. Task IDs must be unique
within a client. Unknown owners and deadlines should be empty cells. Set the
due_date column to **Plain text** and use `YYYY-MM-DD`. Allowed statuses are
`open`, `in_progress`, `blocked`, and `done`. Use a dedicated sheet containing only
demo task data. The reader retrieves columns A:F; it returns only the configured
client's tasks. It supports up to 1000 client tasks and rejects larger results.

Copy the spreadsheet ID from its URL:

```text
https://docs.google.com/spreadsheets/d/SPREADSHEET_ID/edit
```

## 2. Create the Google identity

1. Create or select a Google Cloud project.
2. Enable the **Google Sheets API**.
3. Create a dedicated service account, for example `agora-demo`.
4. For this local demo, create a JSON key if your organization's policy permits it.
   Store it outside the repository, or in the Git-ignored `credentials/` directory.
5. In Google Sheets, click **Share** and add the service account's email as
   **Viewer**. The email is the key file's `client_email` field. Do not share the
   private key or paste the JSON into chat.

No project Owner/Editor role or domain-wide delegation is needed to read an
explicitly shared sheet. Cloud IAM roles alone do not grant spreadsheet access.
Some Workspace organizations restrict external sharing or service account keys;
their administrator must approve an appropriate authentication approach.

For company hosting, prefer managed credentials or workload identity when
available. This first adapter implements a local service-account key flow only.

## 3. Configure Agora locally

Copy `.env.example` to `.env` in the project root:

```sh
cp .env.example .env
```

Edit `.env`:

```dotenv
AGORA_CLIENT_ID=northstar-goods
GOOGLE_SHEETS_SPREADSHEET_ID=your_spreadsheet_id
GOOGLE_SHEETS_TAB=Deliverables
GOOGLE_APPLICATION_CREDENTIALS=/absolute/path/to/agora-service-account.json
```

The server loads this file relative to the project, regardless of the AI host's
working directory. Explicit environment variables from the host take precedence.
Do not commit `.env` or credentials. Keep the transcript fixture client ID aligned
with `AGORA_CLIENT_ID` for this demo.

Run `npm install` to install the added Google auth dependency, then `npm test`.
Restart Agora in the AI host so it discovers `list_client_deliverables`. If the
host configuration limits tools, add that name to its `tools` array (see
`.mcp.example.json`).

To test the live connection through MCP from your terminal:

```sh
npm run check:sheets
```

This reads the configured tracker and prints the result. It does not modify cells.

Ask Copilot:

> Use list_client_deliverables for client northstar-goods. Show the task IDs,
> titles, owners, and deadlines from the real tracker.

Pass condition: an actual tool call returns `TASK-014`, owner Alex, and a null
deadline. The response source must be `google_sheets`. Look at the expanded tool
result, not only the assistant's summary.

Then ask:

> Retrieve meeting northstar-001 and the northstar-goods tracker. Propose new
> tasks with segment IDs, identify existing matches, and do not save anything.

Expected interpretation: two proposed new tasks; s03 refers to existing
TASK-014; s04 is a tentative discussion. Comparison is performed by the AI host
at this stage. A durable preview and approval tool will be implemented next.

## Errors and tests

| Error | What to check |
| --- | --- |
| SHEETS_NOT_CONFIGURED | `.env` values and spreadsheet ID (not the full URL) |
| CLIENT_NOT_CONFIGURED | Requested client matches the operator configuration |
| GOOGLE_AUTH_FAILED | Absolute credentials path and valid service account file |
| SHEETS_ACCESS_DENIED | Sheets API enabled, Viewer sharing, Workspace policy |
| SHEET_NOT_FOUND | Spreadsheet ID and access |
| INVALID_SHEET_RANGE | Exact tab name |
| INVALID_TRACKER | Header names, client labels, dates, statuses, duplicate IDs |
| SHEETS_RATE_LIMITED / SHEETS_TIMEOUT | Retry the read later |

`npm test` covers parsing, scoping, snapshot changes, invalid tracker data,
credential-path errors, sanitized Google errors, MCP discovery and tool errors.
Google values are injected in the adapter-independent tests. They do not prove
live credentials or live Google connectivity. Record the live test separately.

## Access when selling Agora

A customer must authorize access to their chosen data. For a dedicated
deployment, the company can own the Cloud project and service account, and share
only its tracker with that identity. OAuth onboarding is another option: users
connect their Google account through Google's consent screen. That flow is not
implemented here. For OAuth, evaluate `drive.file` with a file picker to constrain
access to selected files rather than requesting broad Sheets access.

This demo requests `spreadsheets.readonly`. It does not confine authorization to
one spreadsheet by itself: Google file sharing controls what the service account
can read, and Agora separately restricts the configured destination. The adapter
currently returns only the configured client, but is not a multi-tenant service.
Never select a customer's identity solely from a model-supplied client ID.

Tracker contents returned to the assistant enter the AI host/model context.
Customers must approve that data flow and their host/provider's data policies.
Future writes need Editor permission and a suitable write scope, plus explicit
application approval. Google authorization and approval of an individual action
are separate controls.

References: [Google credentials](https://developers.google.com/workspace/guides/create-credentials),
[Sheets scopes](https://developers.google.com/workspace/sheets/api/scopes),
[Google auth library](https://docs.cloud.google.com/nodejs/docs/reference/google-auth-library/latest).
