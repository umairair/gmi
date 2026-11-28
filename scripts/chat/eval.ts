/**
 * Intent accuracy on the held-out chat set (`scripts/chat/intents.jsonl`, written by an agent that
 * never saw the parser) or the dev set (`intents.dev.jsonl`, which the fallback was written
 * against, so its score there says nothing about generalization): each line goes through
 * the full chat gateway and the validated actions must equal the expected tool calls exactly
 * (same tools, same arguments, same order). No model grading.
 *
 *   npm run chat:eval                 # deterministic fallback (no model)
 *   npm run chat:eval -- --save       # also write bench/chat/<run>-<label>.json
 *   npm run chat:eval -- --set dev    # the dev set instead
 *   npm run chat:eval -- --set holdout2   # second held-out set (110 lines, written 2026-11-27 by an agent
 *                                          # that saw only tools.ts, after the prompt was tuned on the first)
 *   npm run chat:eval -- --label x    # label for the saved file
 *   npm run chat:eval -- --tag comine # only the lines with these tags (comma-separated)
 *   npm run chat:eval -- --provider anthropic   # the configured model (GMI_ANTHROPIC_API_KEY,
 *                                                 # GMI_CHAT_MODEL/_EFFORT); records latency too
 * Costs real money with a provider: the held-out set is ~120 calls (about $0.01 on Haiku 5.5).
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { ChatGateway, type ChatContext, type ModelProvider } from '../../adapter/src/chat/gateway.ts';
import { chatProviderFromEnv } from '../../adapter/src/chat/anthropic.ts';

interface Row { text: string; expect: Array<{ tool: string; args: Record<string, unknown> }>; tag: string }

const argv = process.argv.slice(2);
const flag = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const providerName = flag('--provider') ?? 'fallback';
let provider: ModelProvider | null = null, secrets: string[] = [];
if (providerName === 'anthropic') {
  const c = chatProviderFromEnv();
  if (!c) { console.error('no GMI_ANTHROPIC_API_KEY in the environment or .env.local'); process.exit(2); }
  provider = c.provider; secrets = c.secrets;
} else if (providerName !== 'fallback') { console.error(`unknown provider ${providerName} (fallback | anthropic)`); process.exit(2); }

const setName = { dev: 'intents.dev.jsonl', holdout2: 'intents.holdout2.jsonl' }[flag('--set') ?? ''] ?? 'intents.jsonl';
const tags = flag('--tag')?.split(',');
const rows: Row[] = readFileSync(new URL(`./${setName}`, import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Row).filter((r) => !tags || tags.includes(r.tag));
const ctx: ChatContext = {
  self: 'GMI_Alpha', speaker: 'Ana', players: ['Ana', 'Ben'], pos: [10, 64, 10], health: 20, food: 20,
  inventory: { bread: 3 }, task: null, role: 'companion', inConversation: true,
};

const results = [];
for (const row of rows) {
  // fresh gateway per line: no history carried between unrelated test lines; a model error shows as a fallback answer
  // the budget bounds one line's worst case (max output tokens priced in): $0.05 was under Opus 5.5's, so every line fell back unseen
  const gw = new ChatGateway({ provider, secrets, budgetUsd: 0.5 });
  const plan = await gw.interpret(row.text, ctx);
  const got = plan.actions.map((a) => ({ tool: a.tool, args: a.args }));
  const pass = JSON.stringify(got) === JSON.stringify(row.expect);
  results.push({ text: row.text, tag: row.tag, pass, got, expect: row.expect, source: plan.source, ms: plan.ms });
}

const byTag: Record<string, { pass: number; n: number }> = {};
for (const r of results) { const t = (byTag[r.tag] ??= { pass: 0, n: 0 }); t.n++; if (r.pass) t.pass++; }
const passed = results.filter((r) => r.pass).length;
for (const r of results.filter((x) => !x.pass)) console.log(`MISS [${r.tag}] ${JSON.stringify(r.text)}\n     got ${JSON.stringify(r.got)}\n  expect ${JSON.stringify(r.expect)}`);
for (const [t, v] of Object.entries(byTag)) console.log(`${t.padEnd(8)} ${v.pass}/${v.n}`);
const accuracy = passed / results.length;
const label = provider?.name ?? providerName;
console.log(`intent accuracy (${label}, ${setName}): ${passed}/${results.length} = ${(accuracy * 100).toFixed(1)}%`);
// model latency: line in -> validated plan out (the first visible action follows within a tick)
const modelMs = results.filter((r) => r.source === 'model').map((r) => r.ms).sort((a, b) => a - b);
const pct = (q: number) => modelMs[Math.min(modelMs.length - 1, Math.floor(q * modelMs.length))] ?? null;
const latency = modelMs.length ? { n: modelMs.length, p50: pct(0.5), p95: pct(0.95), max: modelMs.at(-1) } : null;
const sources: Record<string, number> = {};
for (const r of results) sources[r.source] = (sources[r.source] ?? 0) + 1;
if (provider && sources.fallback) console.log(`WARNING: ${sources.fallback} line(s) fell back to the keyword parser: the model did not answer them (budget, timeout or an error)`);
console.log(`sources ${JSON.stringify(sources)}${latency ? `; model plan ms p50 ${latency.p50}, p95 ${latency.p95}, max ${latency.max} (n=${latency.n})` : ''}`);

if (argv.includes('--save')) {
  const run = new Date().toISOString().replace(/[:.]/g, '-');
  const commit = execSync('git rev-parse --short HEAD').toString().trim();
  mkdirSync('bench/chat', { recursive: true });
  const file = `bench/chat/${run}-${flag('--label') ?? providerName}-${setName.replace('.jsonl', '')}.json`;
  writeFileSync(file, JSON.stringify({ run, commit, provider: label, set: `scripts/chat/${setName}`, n: results.length, passed, accuracy, byTag, sources, latency, results }, null, 1));
  console.log(`saved ${file}`);
}
