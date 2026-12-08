// Example 1: the Agent Console chat function. Streams Claude's reply to the browser
// as plain text with the official SDK. The API key never leaves the function.
// Sources: https://platform.claude.com/docs/en/build-with-claude/streaming
//          https://docs.netlify.com/build/functions/get-started/
import Anthropic from '@anthropic-ai/sdk';

const MAX_USER_CHARS = 8000;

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
      output_config: { effort: 'medium' },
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
          controller.enqueue(encoder.encode(err instanceof Anthropic.RateLimitError
            ? '\n[Busy, try again in a minute.]' : '\n[Error talking to Claude.]'));
        }
        controller.close();
      },
    });
    return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
  };
}

export default makeHandler();
export const config = { path: '/api/console/chat' };
