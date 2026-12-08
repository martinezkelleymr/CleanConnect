// Example 1: the Agent Console chat function. Streams Claude's reply to the browser
// as plain text with the official SDK. The API key never leaves the function.
// Sources: https://platform.claude.com/docs/en/build-with-claude/streaming
//          https://docs.netlify.com/build/functions/get-started/
//          https://platform.claude.com/docs/en/api/rate-limits (spend limits: what the API returns)
//          https://platform.claude.com/docs/en/api/errors (error codes, retries)
import Anthropic from '@anthropic-ai/sdk';

const MAX_USER_CHARS = 8000;

// A budget error means "stop and do not retry until access resumes". Two shapes for our own limit and the tier cap:
//  - a spend limit WE set in the Anthropic Console (the $50 a month): HTTP 400, error.type "invalid_request_error", message starts
//    "You have reached your specified API usage limits" (or "...specified workspace API usage limits"). There is no error code,
//    so the start of the message is the only marker.
//  - the tier's own monthly cap: HTTP 429, type "rate_limit_error", error.details.error_code "enforced_spend_limit_reached"
//    (SDK class Anthropic.EnforcedSpendLimitReachedError), no retry-after header. The SDK also defines
//    contract_spend_limit_reached (429) and linked_organization_spend_limit_reached (402); treat them the same way.
// Every other error stays a plain agent error. A real rate limit (429 without these codes) is "busy, try again".
const BUDGET_CODES = new Set(['enforced_spend_limit_reached', 'contract_spend_limit_reached', 'linked_organization_spend_limit_reached']);
export function isBudgetError(err) {
  if (!(err instanceof Anthropic.APIError)) return false;
  const body = err.error?.error ?? err.error;                       // the SDK keeps the parsed JSON body in err.error
  if (err.status === 400)
    return body?.type === 'invalid_request_error' && typeof body.message === 'string'
      && /^You have reached your specified (workspace )?API usage limits/.test(body.message);
  if (err.status === 429 || err.status === 402) return BUDGET_CODES.has(body?.details?.error_code);
  return false;
}

export function makeHandler(client = new Anthropic()) {
  return async (req) => {
    if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    const { agentPrompt, messages } = await req.json();
    if (!Array.isArray(messages) || messages.length === 0 || messages[0].role !== 'user'
        || messages.some((m) => !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string'
                                || m.content.length > MAX_USER_CHARS))
      return Response.json({ error: 'bad messages' }, { status: 400 });

    const stream = client.messages.stream({
      model: 'claude-opus-5-5',
      max_tokens: 64000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'low' },            // chat is latency-sensitive: low (docs/04 section 4); code proposals use high
      system: [{ type: 'text', text: agentPrompt, cache_control: { type: 'ephemeral' } }],
      messages,
    });

    const encoder = new TextEncoder();
    const body = new ReadableStream({
      async start(controller) {
        stream.on('text', (delta) => controller.enqueue(encoder.encode(delta)));
        try {
          const final = await stream.finalMessage();
          if (final.stop_reason === 'refusal') controller.enqueue(encoder.encode('\n[The agent declined this request.]'));
          if (final.stop_reason === 'max_tokens') controller.enqueue(encoder.encode('\n[Reply cut off.]'));
        } catch (err) {
          // A budget error is reported as such and never retried (the real function also sets the Blobs flag and audits it).
          controller.enqueue(encoder.encode(isBudgetError(err) ? '\n[budget_reached]'
            : err instanceof Anthropic.RateLimitError ? '\n[Busy, try again in a minute.]' : '\n[Error talking to Claude.]'));
        }
        controller.close();
      },
    });
    return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
  };
}

export default makeHandler();
export const config = { path: '/api/console/chat' };
