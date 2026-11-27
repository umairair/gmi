/**
 * Anthropic Messages API provider for the chat gateway (founder-approved: Claude Haiku 5.5 for chat,
 * TASTE 2026-11-26). Holds its own key; the gateway never sees it. No SDK retries: the gateway owns
 * timeouts, outage backoff and the fallback, so a failed call returns control to it at once.
 *
 * Key: `AI_PLAYER_ANTHROPIC_API_KEY`, from the environment or the gitignored `.env.local` at the
 * repo root. Deliberately not `ANTHROPIC_API_KEY`, which would switch Claude Code to API billing.
 */
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import type { ModelProvider, ModelRequest, ModelResponse } from './gateway.ts';

export const KEY_VAR = 'AI_PLAYER_ANTHROPIC_API_KEY';

/** List prices, USD per million tokens (Anthropic pricing, cached 2026-11-03), for the budget cap. */
export const PRICES: Record<string, { inputPerMTok: number; outputPerMTok: number }> = {
  'claude-haiku-5-5': { inputPerMTok: 0.1, outputPerMTok: 0.5 },
  'claude-sonnet-5-5': { inputPerMTok: 2, outputPerMTok: 10 },
};

export type Effort = 'low' | 'medium' | 'high';

export interface AnthropicOptions {
  apiKey: string;
  model?: string;
  effort?: Effort;
  /** test seam: a client with the SDK's `messages.create` shape */
  client?: Pick<Anthropic, 'messages'>;
}

/** The key from the environment, else from `<root>/.env.local`; null when neither has it. Never logs it. */
export function loadApiKey(root = process.cwd(), env: NodeJS.ProcessEnv = process.env): string | null {
  const direct = env[KEY_VAR]?.trim();
  if (direct) return direct;
  let text: string;
  try { text = readFileSync(`${root}/.env.local`, 'utf8'); } catch { return null; }
  return parseEnv(text)[KEY_VAR]?.trim() || null;
}

export class AnthropicProvider implements ModelProvider {
  readonly name: string;
  readonly price: { inputPerMTok: number; outputPerMTok: number };
  private client: Pick<Anthropic, 'messages'>;
  private model: string;
  private effort: Effort;

  constructor(o: AnthropicOptions) {
    this.model = o.model ?? 'claude-haiku-5-5';
    const price = PRICES[this.model];
    if (!price) throw new Error(`no price for ${this.model}; add it to PRICES so the budget cap can work`);
    this.price = price;
    this.name = `anthropic:${this.model}`;
    this.effort = o.effort ?? 'low';
    this.client = o.client ?? new Anthropic({ apiKey: o.apiKey, maxRetries: 0 });
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    const res = await this.client.messages.create({
      model: this.model,
      max_tokens: req.maxTokens,
      // tools then system are the same on every call: one cache breakpoint after them (Haiku 5.5 caches >= 512 tokens)
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      messages: req.messages.map((m) => ({
        role: m.role,
        content: m.images?.length
          ? [{ type: 'text' as const, text: m.content }, ...m.images.map((data) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png' as const, data } }))]
          : m.content,
      })),
      // not strict: strict (constrained) decoding cost ~500 ms a call on Haiku 5.5 (median 1355 vs 846 ms,
      // 2026-11-27) and buys nothing here, since every step goes through the validator anyway
      tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters as Anthropic.Tool.InputSchema })),
      tool_choice: { type: 'auto' },
      output_config: { effort: this.effort },
      // Haiku 5.5 thinks adaptively by default; disabled is allowed at effort high or below
      ...(req.think === false ? { thinking: { type: 'disabled' as const } } : {}),
    }, { signal: req.signal });
    const cached = res.usage.cache_read_input_tokens ?? 0;
    const usage = { inputTokens: res.usage.input_tokens + cached + (res.usage.cache_creation_input_tokens ?? 0), cachedInputTokens: cached, outputTokens: res.usage.output_tokens };
    // a refusal or a cut-off answer carries nothing we should act on
    if (res.stop_reason === 'refusal' || res.stop_reason === 'max_tokens') return { text: '', calls: [], usage };
    const text = res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(' ').trim();
    const calls = res.content.flatMap((b) => (b.type === 'tool_use' ? [{ name: b.name, args: b.input }] : []));
    return { text, calls, usage };
  }
}

/** The chat provider configured for this machine, or null (offline: keyword fallback only). */
export function chatProviderFromEnv(env: NodeJS.ProcessEnv = process.env, root = process.cwd()): { provider: AnthropicProvider; secrets: string[] } | null {
  if (env.AI_PLAYER_CHAT_PROVIDER === 'none') return null;
  const apiKey = loadApiKey(root, env);
  if (!apiKey) return null;
  const effort = (['low', 'medium', 'high'] as const).find((e) => e === env.AI_PLAYER_CHAT_EFFORT);
  return { provider: new AnthropicProvider({ apiKey, model: env.AI_PLAYER_CHAT_MODEL || undefined, effort }), secrets: [apiKey] };
}
