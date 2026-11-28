/**
 * Anthropic Messages API provider for the chat gateway. Default model Claude Opus 5.5 (founder,
 * TASTE 2026-11-27: "make it use stronger models"); Haiku 5.5 / Sonnet 5.5 / Fable 5.2 via
 * `AI_PLAYER_CHAT_MODEL`. Holds its own key; the gateway never sees it. No SDK retries: the gateway owns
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

export const DEFAULT_MODEL = 'claude-opus-5-5';

/** List prices, USD per million tokens (Anthropic pricing, cached 2026-11-03), for the budget cap. */
export const PRICES: Record<string, { inputPerMTok: number; outputPerMTok: number }> = {
  'claude-haiku-5-5': { inputPerMTok: 0.1, outputPerMTok: 0.5 },
  'claude-sonnet-5-5': { inputPerMTok: 2, outputPerMTok: 10 },
  'claude-opus-5-5': { inputPerMTok: 4, outputPerMTok: 20 },
  'claude-fable-5-2': { inputPerMTok: 8, outputPerMTok: 40 },
};

/**
 * How each model turns its thinking pass off (the mind loop's `think: false`): Haiku 5.5 takes
 * `disabled`; Sonnet 5.5 rejects that and takes `between_tools`; Opus 5.5 and Fable 5.2 always think,
 * so low effort is the only lever (absent: thinking stays on).
 */
const THINK_OFF: Record<string, 'disabled' | 'between_tools'> = { 'claude-haiku-5-5': 'disabled', 'claude-sonnet-5-5': 'between_tools' };
/** Models with a server-side refusal fallback ("default" routes by refusal category); Haiku 5.5 has none. */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const HAS_FALLBACK = new Set(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2']);

export type Effort = 'low' | 'medium' | 'high';

export interface AnthropicOptions {
  apiKey: string;
  model?: string;
  effort?: Effort;
  /** test seam: a client with the SDK's `beta.messages.stream` shape */
  client?: Pick<Anthropic, 'beta'>;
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
  private client: Pick<Anthropic, 'beta'>;
  private model: string;
  private effort: Effort;

  constructor(o: AnthropicOptions) {
    this.model = o.model ?? DEFAULT_MODEL;
    const price = PRICES[this.model];
    if (!price) throw new Error(`no price for ${this.model}; add it to PRICES so the budget cap can work`);
    this.price = price;
    this.name = `anthropic:${this.model}`;
    this.effort = o.effort ?? 'low';
    this.client = o.client ?? new Anthropic({ apiKey: o.apiKey, maxRetries: 0 });
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    const off = req.think === false ? THINK_OFF[this.model] : undefined;
    const fallback = HAS_FALLBACK.has(this.model);
    // streamed so the gateway can tell a dead connection (no event at all) from a long answer still being written
    const stream = this.client.beta.messages.stream({
      model: this.model,
      // a refusal on the big models is retried server-side on the model its category routes to
      ...(fallback ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const } : {}),
      max_tokens: req.maxTokens,
      // tools then system are the same on every call: one cache breakpoint after them
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      messages: req.messages.map((m) => ({
        role: m.role,
        content: m.images?.length
          ? [{ type: 'text' as const, text: m.content }, ...m.images.map((data) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png' as const, data } }))]
          : m.content,
      })),
      // forced tool_choice is a 400 on Sonnet/Opus 5.5 and Fable 5.2; auto plus the prompt does it.
      // not strict: strict (constrained) decoding cost ~500 ms a call on Haiku 5.5 (median 1355 vs 846 ms,
      // 2026-11-27) and buys nothing here, since every step goes through the validator anyway
      tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters as Anthropic.Beta.BetaTool.InputSchema })),
      tool_choice: { type: 'auto' },
      output_config: { effort: this.effort },
      // every current model thinks adaptively by default; turning it off is per model (THINK_OFF)
      ...(off ? { thinking: { type: off } } : {}),
    }, { signal: req.signal });
    stream.on('streamEvent', (e) => req.onEvent?.(e.type === 'message_start' ? 'start' : 'delta'));
    const res = await stream.finalMessage();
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
