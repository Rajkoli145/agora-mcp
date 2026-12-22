# Reviewed Slack follow-up

Slack delivery is independent from Sheets execution. Existing Sheet approvals do
not authorize Slack messages. A verified Sheets operation is required first.

## Setup

Create a Slack app, enable Incoming Webhooks, and authorize a webhook for the
dedicated demo channel. Put its URL only in the Git-ignored project `.env`:

```dotenv
SLACK_WEBHOOK_URL=your_private_incoming_webhook_url
SLACK_WORKSPACE_NAME=agora-team
SLACK_CHANNEL_NAME=agora-demo
```

Channel and workspace names are operator-supplied labels, not independent proof
of the webhook's destination. Verify the channel selected in Slack's installation
screen. Incoming webhooks fix the channel at installation; message arguments
cannot select another channel. Changing the URL or either label invalidates
existing draft approvals. The secret URL is never returned in MCP results;
drafts contain only its fingerprint.

## Preview, approve, and post

Use the operation ID from a successful Sheets commit:

```sh
npm run check:digest -- YOUR_OPERATION_ID
```

This saves a local immutable digest and prints its `digest_id`, text, destination,
hash, and 15-minute expiry. It does not call Slack or modify Sheets. The message
uses persisted verified task results and labels the actual source (synthetic demo or customer-supplied transcript).

Review the exact text and destination yourself in an interactive terminal:

```sh
npm run approve:digest -- YOUR_DIGEST_ID
```

Type `APPROVE` only after reviewing. This records a separate approval bound to
the digest hash and local username. It sends nothing. Then run:

```sh
npm run post:digest -- YOUR_DIGEST_ID
```

Expected status: `acknowledged`. Confirm that one message appears in the intended
Slack channel. Repeat the same post command: it should return `replayed: true`
without another request. Both the post and its retries leave Sheets untouched.

For Copilot, restart Agora and enable `preview_meeting_digest`,
`get_meeting_digest`, and `post_meeting_digest`. Ask it to prepare a digest for the
verified operation, review it through the human terminal command, then explicitly
request posting by digest ID. Do not ask an agent to run approval on your behalf.

## Delivery state

| Status | Behavior |
| --- | --- |
| sending | Attempt recorded before the network request |
| acknowledged | Slack returned HTTP 200 and `ok`; replays do not post again |
| failed | Definite rejection; an explicit retry can resend only the approved digest while valid |
| unknown | Timeout, ambiguous response, or interrupted send; further calls return state without resending |

Rate-limited requests record a retry time. Retries before that time are blocked.
The sender never automatically retries requests. Failed delivery can be retried
without repeating Sheets writes. SQLite retains each attempt's result.

Only one acknowledged or uncertain delivery is allowed for a Sheets operation,
even if another draft is created. After a process interruption, a persisted
`sending` record becomes unknown on the next post attempt, not a second post.

`get_operation_status` reports both the historical Sheets operation and latest
Slack delivery. Old operation message text describes its commit-time outcome;
the separate `slack_delivery` field is authoritative for delivery state.

## Important boundaries

Webhook acknowledgment is not message read-back. The webhook does not return a
message timestamp, and this implementation has no message lookup. It cannot
guarantee exactly-once delivery after an uncertain outcome. Inspect the channel
manually using the digest/operation IDs. Manual resolution and forced reposting
are not implemented; do not clear the database to bypass duplicate protection.

Messages use plain-text blocks with mentions, markup parsing, and link previews
disabled. Raw network errors and webhook URLs are never logged. Configuration
accepts only HTTPS `hooks.slack.com/services/...` endpoints; redirects are refused.
The local approval interface assumes a trusted machine, as with Sheet approvals.

## Verification

Automated tests inject senders and HTTP responses; no real Slack messages are
sent by `npm test`. They cover approval gates, exact content/destination binding,
stale drafts, duplicate suppression, definite failures and delivery-only retries,
rate limits, uncertain/interrupted outcomes, concurrency, persistence, sanitized
errors, and actual MCP tool calls. A live acknowledged request and visible message
must be checked separately.

Reference: [Slack incoming webhooks](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/).
