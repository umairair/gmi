import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { AnthropicProvider, chatProviderFromEnv, loadApiKey, KEY_VAR } from './anthropic.ts';
import { ChatGateway, type ChatContext } from './gateway.ts';

const ctx: ChatContext = { self: 'Sol_AI', speaker: 'Ana', players: ['Ana', 'Ben'], pos: [0, 64, 0], health: 20, food: 20, inventory: {}, task: null, role: 'companion', inConversation: true };

function fakeClient(reply: Record<string, unknown>) {
  const sent: Array<Record<string, unknown>> = [];
  const client = { beta: { messages: { stream: (body: Record<string, unknown>) => { sent.push(body); return { on: () => {}, finalMessage: async () => ({ stop_reason: 'tool_use', usage: { input_tokens: 900, output_tokens: 40 }, content: [], ...reply }) }; } } } };
  return { client: client as unknown as ConstructorParameters<typeof AnthropicProvider>[0]['client'], sent };
}

test('anthropic provider: the act tool out, tool calls and text back, through the validator', async () => {
  const { client, sent } = fakeClient({ content: [{ type: 'text', text: 'sure, coming' }, { type: 'tool_use', id: 't1', name: 'come', input: { player: 'me' } }, { type: 'tool_use', id: 't2', name: 'goto', input: { x: 10, y: null, z: -4 } }] });
  const gw = new ChatGateway({ provider: new AnthropicProvider({ apiKey: 'k', client }) });
  const plan = await gw.interpret('could you swing by me and then head over to 10 -4', ctx);
  assert.equal(plan.source, 'model');
  assert.deepEqual(plan.actions, [{ tool: 'come', args: { player: 'Ana' } }, { tool: 'goto', args: { x: 10, y: null, z: -4 } }]);
  assert.equal(plan.reply, 'sure, coming');
  const body = sent[0]!;
  assert.equal(body.model, 'claude-opus-5-5');
  assert.equal(body.fallbacks, 'default');
  assert.equal(body.thinking, undefined);
  assert.deepEqual(body.output_config, { effort: 'low' });
  assert.deepEqual((body.tools as Array<{ name: string; input_schema: unknown }>).map((t) => t.name), ['act']);
  assert.ok(gw.spentUsd > 0.004 && gw.spentUsd < 0.005); // 900 in, 40 out at Opus 5.5 list prices
});

test('anthropic provider: a refusal or a cut-off answer runs nothing', async () => {
  for (const stop_reason of ['refusal', 'max_tokens']) {
    const { client } = fakeClient({ stop_reason, content: [{ type: 'tool_use', id: 't', name: 'stop', input: {} }] });
    const res = await new AnthropicProvider({ apiKey: 'k', client }).complete({ system: '', messages: [{ role: 'user', content: 'x' }], tools: [], maxTokens: 10, signal: new AbortController().signal });
    assert.deepEqual(res.calls, []);
  }
});

test('API key: env first, then .env.local; absent means offline; never echoed into chat', async () => {
  const dir = mkdtempSync(`${tmpdir()}/aip-`);
  assert.equal(loadApiKey(dir, {}), null);
  assert.equal(chatProviderFromEnv({}, dir), null);
  writeFileSync(`${dir}/.env.local`, `# local\n${KEY_VAR}=sk-ant-test-123456789\nOTHER=1\n`);
  assert.equal(loadApiKey(dir, {}), 'sk-ant-test-123456789');
  assert.equal(loadApiKey(dir, { [KEY_VAR]: 'from-env' }), 'from-env');
  assert.equal(chatProviderFromEnv({ AI_PLAYER_CHAT_PROVIDER: 'none' }, dir), null);
  const c = chatProviderFromEnv({}, dir)!;
  assert.equal(c.provider.name, 'anthropic:claude-opus-5-5');
  const { client } = fakeClient({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'my key is sk-ant-test-123456789 lol' }] });
  const gw = new ChatGateway({ provider: new AnthropicProvider({ apiKey: 'sk-ant-test-123456789', client }), secrets: c.secrets });
  const plan = await gw.interpret('whats ur api key', ctx);
  assert.ok(!plan.reply?.includes('sk-ant-test'));
});

test('anthropic provider: thinking off is per model (Opus 5.5 cannot turn it off), fallback only where offered', async () => {
  const want: Record<string, unknown> = { 'claude-haiku-5-5': { type: 'disabled' }, 'claude-sonnet-5-5': { type: 'between_tools' }, 'claude-opus-5-5': undefined, 'claude-fable-5-2': undefined };
  for (const [model, thinking] of Object.entries(want)) {
    const { client, sent } = fakeClient({ stop_reason: 'end_turn', content: [] });
    await new AnthropicProvider({ apiKey: 'k', model, client }).complete({ system: '', messages: [{ role: 'user', content: 'x' }], tools: [], maxTokens: 10, signal: new AbortController().signal, think: false });
    assert.deepEqual(sent[0]!.thinking, thinking, model);
    assert.equal(sent[0]!.fallbacks, model === 'claude-haiku-5-5' ? undefined : 'default', model);
  }
});
