#!/usr/bin/env node
// Validates docs/ROADMAP.md and prints the readiness snapshot computed from it.
// Usage: node scripts/roadmap.mjs [--check]   (--check: validate only, exit 1 on problems)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const path = fileURLToPath(new URL('../docs/ROADMAP.md', import.meta.url));
const text = readFileSync(path, 'utf8');
const checkOnly = process.argv.includes('--check');

const STATUSES = ['Not started', 'In progress', 'Blocked', 'Verified', 'Done'];
const FIELDS = ['Status', 'Objective', 'Acceptance criteria', 'Verification', 'Quality bar (subjective)', 'Dependencies', 'Evidence', 'Known limitations'];
const problems = [];

const body = text.split('<!-- roadmap:milestones -->')[1]?.split('<!-- roadmap:end -->')[0];
if (!body) problems.push('missing <!-- roadmap:milestones --> / <!-- roadmap:end --> markers');
const active = text.match(/^Active milestone: (\S+)/m)?.[1];

const gates = [];
let gate = null;
let ms = null;
let section = null; // 'exit' | 'criteria' | null
for (const line of (body ?? '').split('\n')) {
  let m;
  if ((m = line.match(/^## Gate (\w) — (.+)/))) {
    gate = { id: m[1], name: m[2].trim(), exit: [], milestones: [] };
    gates.push(gate);
    ms = null;
    section = null;
  } else if (/^\*\*Gate \w exit criteria\*\*/.test(line)) {
    section = 'exit';
  } else if ((m = line.match(/^### (\w+) — (.+)/))) {
    ms = { id: m[1], title: m[2].trim(), fields: {}, criteria: [] };
    gate?.milestones.push(ms);
    section = null;
  } else if ((m = line.match(/^- \*\*(.+?):\*\*\s*(.*)/)) && ms) {
    ms.fields[m[1]] = m[2].trim();
    section = m[1] === 'Acceptance criteria' ? 'criteria' : null;
  } else if ((m = line.match(/^\s*- \[([ x])\] (.+)/))) {
    const c = { met: m[1] === 'x', text: m[2] };
    if (section === 'exit') gate?.exit.push(c);
    else if (section === 'criteria' && ms) ms.criteria.push(c);
  }
}

for (const g of gates) {
  if (!g.exit.length) problems.push(`Gate ${g.id}: no exit criteria`);
  for (const m of g.milestones) {
    for (const f of FIELDS) if (!(f in m.fields)) problems.push(`${m.id}: missing field "${f}"`);
    const s = m.fields.Status;
    if (s && !STATUSES.includes(s)) problems.push(`${m.id}: unknown status "${s}"`);
    if (!m.criteria.length) problems.push(`${m.id}: no acceptance criteria`);
    for (const c of m.criteria) if (!/\((auto|founder|testers|review)/.test(c.text)) problems.push(`${m.id}: untagged criterion "${c.text.slice(0, 50)}"`);
    const open = m.criteria.filter((c) => !c.met);
    if (s === 'Done' && open.length) problems.push(`${m.id}: Done with ${open.length} unmet criteria`);
    const openAuto = open.filter((c) => !/\((founder|testers)\)/.test(c.text));
    if (s === 'Verified' && openAuto.length) problems.push(`${m.id}: Verified with ${openAuto.length} unmet objective criteria`);
    if (s === 'Not started' && m.criteria.some((c) => c.met)) problems.push(`${m.id}: Not started but has met criteria`);
  }
}
const all = gates.flatMap((g) => g.milestones);
if (!active || !all.some((m) => m.id === active)) problems.push(`Active milestone "${active}" not found`);

if (problems.length) {
  console.error('ROADMAP.md problems:\n' + problems.map((p) => '  - ' + p).join('\n'));
  process.exit(1);
}
if (checkOnly) {
  console.log(`ROADMAP.md ok: ${gates.length} gates, ${all.length} milestones`);
  process.exit(0);
}

console.log('## Release readiness (computed from docs/ROADMAP.md)');
for (const g of gates) {
  const done = g.milestones.filter((m) => m.fields.Status === 'Done').length;
  const crit = g.milestones.flatMap((m) => m.criteria);
  const exitMet = g.exit.filter((c) => c.met).length;
  const passed = done === g.milestones.length && exitMet === g.exit.length;
  console.log(`Gate ${g.id} — ${g.name}: ${passed ? 'PASSED' : 'not passed'}; milestones done ${done}/${g.milestones.length}; criteria met ${crit.filter((c) => c.met).length}/${crit.length}; exit criteria ${exitMet}/${g.exit.length}`);
  for (const m of g.milestones) {
    const met = m.criteria.filter((c) => c.met).length;
    console.log(`  ${m.id === active ? '>' : ' '} ${m.id} ${m.title} — ${m.fields.Status} (${met}/${m.criteria.length})${m.id === active ? '  [Active]' : ''}`);
  }
}
const a = all.find((m) => m.id === active);
const next = a.criteria.filter((c) => !c.met).map((c) => '    - ' + c.text);
console.log(`Active milestone ${a.id} open criteria:\n${next.join('\n')}`);
