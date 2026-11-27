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
 *   npm run chat:eval -- --label x    # label for the saved file
 * A live provider is selected with --provider once one is wired in (S2 T2).
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { ChatGateway, type ChatContext } from '../../adapter/src/chat/gateway.ts';

interface Row { text: string; expect: Array<{ tool: string; args: Record<string, unknown> }>; tag: string }

const argv = process.argv.slice(2);
const flag = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const providerName = flag('--provider') ?? 'fallback';
if (providerName !== 'fallback') { console.error(`unknown provider ${providerName} (only "fallback" until S2 T2)`); process.exit(2); }

const setName = flag('--set') === 'dev' ? 'intents.dev.jsonl' : 'intents.jsonl';
const rows: Row[] = readFileSync(new URL(`./${setName}`, import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const ctx: ChatContext = {
  self: 'Sol_AI', speaker: 'Ana', players: ['Ana', 'Ben'], pos: [10, 64, 10], health: 20, food: 20,
  inventory: { bread: 3 }, task: null, role: 'companion', inConversation: true,
};

const results = [];
for (const row of rows) {
  const gw = new ChatGateway({ provider: null });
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
console.log(`intent accuracy (${providerName}, ${setName}): ${passed}/${results.length} = ${(accuracy * 100).toFixed(1)}%`);

if (argv.includes('--save')) {
  const run = new Date().toISOString().replace(/[:.]/g, '-');
  const commit = execSync('git rev-parse --short HEAD').toString().trim();
  mkdirSync('bench/chat', { recursive: true });
  const file = `bench/chat/${run}-${flag('--label') ?? providerName}-${setName.replace('.jsonl', '')}.json`;
  writeFileSync(file, JSON.stringify({ run, commit, provider: providerName, set: `scripts/chat/${setName}`, n: results.length, passed, accuracy, byTag, results }, null, 1));
  console.log(`saved ${file}`);
}
