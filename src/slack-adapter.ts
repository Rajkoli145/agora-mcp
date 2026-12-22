import { fingerprint, PreviewError } from './preview.ts';

export type SlackConfig = { webhookUrl: string; workspace: string; channel: string; webhookFingerprint: string };
export function readSlackConfig(env: NodeJS.ProcessEnv = process.env): SlackConfig {
  try {
    const webhookUrl = env.SLACK_WEBHOOK_URL?.trim() ?? '';
    const url = new URL(webhookUrl);
    const workspace = env.SLACK_WORKSPACE_NAME?.trim() ?? '';
    const channel = env.SLACK_CHANNEL_NAME?.trim().replace(/^#/, '') ?? '';
    if (url.protocol !== 'https:' || url.hostname !== 'hooks.slack.com' || url.port
      || url.username || url.password || url.search || url.hash
      || !/^\/services\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(url.pathname)
      || !/^[a-z0-9_-]{1,80}$/.test(channel) || !workspace || workspace.length > 100) throw new Error('Invalid config.');
    return { webhookUrl, workspace, channel, webhookFingerprint: fingerprint(webhookUrl) };
  } catch {
    throw new PreviewError('SLACK_NOT_CONFIGURED', 'Set a valid Slack incoming webhook URL, workspace name, and channel name in the local .env.');
  }
}

export class SlackSendError extends Error {
  constructor(readonly code: string, message: string, readonly outcome: 'rejected' | 'unknown', readonly retryAfterSeconds = 0) { super(message); }
}

export function slackPayload(text: string) {
  // Plain-text blocks prevent source text from becoming mentions, links, or markup.
  const chunks: string[] = [];
  const paragraphs = text.split(/(?<=\n\n)/);
  // Preserve exact approved text, but render paragraphs as separate Slack blocks.
  // Group long messages so the payload stays below Slack's 50-block limit.
  const groups = paragraphs.length > 30 ? [...paragraphs.slice(0, 29), paragraphs.slice(29).join('')] : paragraphs;
  for (const group of groups) {
    for (let index = 0; index < group.length;) {
      let end = Math.min(index + 2800, group.length);
      if (end < group.length && /[\uD800-\uDBFF]/.test(group[end - 1] ?? '')) end--;
      chunks.push(group.slice(index, end)); index = end;
    }
  }
  return { text, mrkdwn: false, parse: 'none', link_names: 0, unfurl_links: false, unfurl_media: false,
    blocks: chunks.map((chunk) => ({ type: 'section', text: { type: 'plain_text', text: chunk, emoji: false } })),
  };
}

export async function sendSlackDigest(config: SlackConfig, text: string, fetcher: typeof fetch = fetch): Promise<void> {
  try {
    const response = await fetcher(config.webhookUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(slackPayload(text)), redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (response.status === 200 && (await response.text()).trim() === 'ok') return;
    if (response.status >= 400 && response.status < 500 && response.status !== 408) {
      const retry = response.status === 429 ? Number(response.headers.get('Retry-After')) || 60 : 0;
      throw new SlackSendError(response.status === 429 ? 'SLACK_RATE_LIMITED' : 'SLACK_REJECTED',
        response.status === 429 ? 'Slack rejected the request due to a rate limit. Retry after the recorded time.'
          : 'Slack rejected the message. Check the app, webhook, channel, and workspace permissions.',
        'rejected', Math.max(0, Math.min(86400, retry)));
    }
    throw new SlackSendError('SLACK_OUTCOME_UNKNOWN', 'Slack did not return a recognized acknowledgment. Check the channel manually before any further action.', 'unknown');
  } catch (error) {
    if (error instanceof SlackSendError) throw error;
    // Raw fetch errors may contain the secret URL. Never return or log them.
    throw new SlackSendError('SLACK_OUTCOME_UNKNOWN', 'The Slack request did not complete. Delivery is uncertain; no automatic retry will occur.', 'unknown');
  }
}
