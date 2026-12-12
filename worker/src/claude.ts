import Anthropic from '@anthropic-ai/sdk';
import { HttpError } from './errors';

export type ContentPart =
  | { type: 'text'; text: string }
  | {
      type: 'image';
      mediaType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
      data: string;
    }
  | { type: 'pdf'; data: string };

export interface ClaudeRequest {
  model: string;
  system: string;
  content: ContentPart[];
  /** JSON schema the answer must follow. */
  schema: Record<string, unknown>;
  maxTokens: number;
}

export interface ClaudeResult {
  /** The model's JSON answer as text; empty when it declined. */
  text: string;
  refused: boolean;
  inputTokens: number;
  outputTokens: number;
}

/** The only way the worker reaches Claude. Tests replace it with a fake. */
export interface ClaudeClient {
  complete(req: ClaudeRequest): Promise<ClaudeResult>;
}

export function anthropicClient(apiKey: string): ClaudeClient {
  const client = new Anthropic({ apiKey });
  return {
    async complete(req) {
      const content: Anthropic.ContentBlockParam[] = req.content.map((p) =>
        p.type === 'text'
          ? { type: 'text', text: p.text }
          : p.type === 'image'
            ? {
                type: 'image',
                source: { type: 'base64', media_type: p.mediaType, data: p.data },
              }
            : {
                type: 'document',
                source: { type: 'base64', media_type: 'application/pdf', data: p.data },
              },
      );
      try {
        const res = await client.messages.create({
          model: req.model,
          max_tokens: req.maxTokens,
          system: req.system,
          messages: [{ role: 'user', content }],
          // Low effort: these are small extraction jobs, and thinking tokens are billed as output.
          output_config: { effort: 'low', format: { type: 'json_schema', schema: req.schema } },
        });
        const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        return {
          text,
          refused: res.stop_reason === 'refusal',
          inputTokens: res.usage.input_tokens,
          outputTokens: res.usage.output_tokens,
        };
      } catch (e) {
        if (e instanceof Anthropic.RateLimitError)
          throw new HttpError(503, 'claude_busy', 'Claude is busy right now. Try again in a minute.');
        if (e instanceof Anthropic.AuthenticationError)
          throw new HttpError(
            503,
            'not_configured',
            'The Claude key is not accepted. Ask the owner to check it.',
          );
        if (e instanceof Anthropic.APIError)
          throw new HttpError(502, 'claude_error', 'Claude could not answer this time.');
        throw e;
      }
    },
  };
}
