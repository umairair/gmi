/**
 * Markdown comparison table from a harness summary.
 *   npx tsx scripts/movement/report.ts bench/movement/<run>.json
 * Medians over repetitions; pass = runs passed / runs.
 */
import { readFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) { console.error('usage: report.ts <summary.json>'); process.exit(2); }
const s = JSON.parse(readFileSync(file, 'utf8'));
type R = Record<string, unknown> & { scenario: string; impl: string; pass: boolean; metrics?: Record<string, number> };
const rows = s.results as R[];
const med = (v: number[]) => { const a = v.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); return a.length ? a[Math.floor((a.length - 1) / 2)]! : NaN; };
const scenarios = [...new Set(rows.map((r) => r.scenario))];
const impls = [...new Set(rows.map((r) => r.impl))];
const cols: Array<[string, (r: R) => number]> = [
  ['time s', (r) => Number(r.timeS)],
  ['progress b/s', (r) => r.metrics?.progressSpeed ?? NaN],
  ['stops', (r) => r.metrics?.stops ?? NaN],
  ['collision ticks', (r) => r.metrics?.collisionTicks ?? NaN],
  ['sprint-jump %', (r) => (r.metrics?.fracSprintJumpSpeed ?? NaN) * 100],
  ['cam yaw p95 deg/t', (r) => r.metrics?.camYawRateP95 ?? NaN],
  ['head-vs-travel p50 deg', (r) => r.metrics?.camMisalignP50 ?? NaN],
  ['tick ms p95', (r) => r.metrics?.tickMsP95 ?? NaN],
  ['hp lost', (r) => Number(r.hpLoss ?? 0)],
];
const extra: Array<[string, string]> = [['follow gap p50/p95', 'distP50'], ['lag-stop ticks', 'lagStopTicks']];
const fmt = (n: number) => (Number.isFinite(n) ? (Math.abs(n) >= 100 ? n.toFixed(0) : n.toFixed(n % 1 === 0 ? 0 : 1)) : '-');
console.log(`Run \`${s.run}\` at commit \`${s.commit}\`${s.dirty ? ' (dirty)' : ''}, ${s.platform}, Node ${s.node}, Minecraft ${s.mcVersion}. Medians over repetitions.\n`);
console.log(`| scenario | impl | pass | ${cols.map((c) => c[0]).join(' | ')} | notes |`);
console.log(`|---|---|---|${cols.map(() => '---').join('|')}|---|`);
for (const sc of scenarios) for (const im of impls) {
  const rs = rows.filter((r) => r.scenario === sc && r.impl === im);
  if (!rs.length) continue;
  const notes: string[] = [];
  if (rs.some((r) => r.distP50 !== undefined)) notes.push(`gap p50 ${fmt(med(rs.map((r) => Number(r.distP50))))} / p95 ${fmt(med(rs.map((r) => Number(r.distP95))))}, lag-stop ${fmt(med(rs.map((r) => Number(r.lagStopTicks))))} ticks`);
  const fails = rs.filter((r) => !r.pass).map((r) => String(r.reason));
  if (fails.length) notes.push(`fail: ${[...new Set(fails)].join(', ')}`);
  console.log(`| ${sc} | ${im} | ${rs.filter((r) => r.pass).length}/${rs.length} | ${cols.map(([, f]) => fmt(med(rs.map(f)))).join(' | ')} | ${notes.join('; ')} |`);
}
void extra;
