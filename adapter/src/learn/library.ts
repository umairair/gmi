/**
 * The agent's learned-skill library (ROADMAP A11 "Skill learning"; research
 * `docs/research/skill-libraries.md`): a model-written program that ended with its own completion
 * check met is saved under its label, with the request it answered, and offered back to the model
 * when a later request or goal is about the same thing. Using one is a `skill` step (a name and,
 * optionally, a new anchor position) instead of writing the whole program again: fewer output
 * tokens, so a faster and cheaper answer. A skill that keeps failing is demoted (no longer offered);
 * a new program that works under the same name replaces it as a new version, never silently.
 *
 * Skills are data (validated programs), never code. One library per agent id; kept in a JSON file
 * outside the prompt (`.local/agents/<id>/skills.json` for a live bot), or only in memory.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Program, Vec } from '../act/program.ts';

export interface LearnedSkill {
  name: string;
  /** the request (or own goal) it was learned from */
  line: string;
  program: Program;
  /** the first block position in the program: a `skill` step's `at` moves the whole program by at - anchor */
  anchor: Vec | null;
  /** what was at the anchor when it was learned (for the model: "at a chest") */
  anchorBlock: string | null;
  /** entity ids in the program -> their type when it was learned (ids don't survive; reused as the nearest of that type in sight) */
  entities: Record<string, string>;
  version: number;
  learnedAt: string;
  uses: number;
  ok: number;
  failed: number;
  /** failures in a row */
  streak: number;
  status: 'active' | 'demoted';
  lastFailure: string | null;
}

/** What the model is shown of a skill. */
export interface SkillSummary { name: string; learned_from: string; at: string | null; record: string }

export interface LearnInput { name: string; line: string; program: Program; anchorBlock: string | null; entities: Record<string, string> }

/** Demoted after this many failures in a row, or when fewer than half of at least DEMOTE_MIN uses worked. */
export const DEMOTE_STREAK = 2, DEMOTE_MIN = 4;
const STOP = new Set('a an the to of in on at and or for me my your you it its this that those these there here with from please can could would will just some get put make go do be is are i u ur can pls'.split(' '));

export const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w)).map((w) => w.replace(/(ies|es|s)$/, (m) => (m === 'ies' ? 'y' : ''))));

export const skillName = (label: string) => label.toLowerCase().replace(/[^a-z0-9 ,'-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

/** every block position in a program, in order (fields named `pos` holding [x, y, z]) */
function positions(v: unknown, out: Vec[] = []): Vec[] {
  if (Array.isArray(v)) { for (const x of v) positions(x, out); return out; }
  if (!v || typeof v !== 'object') return out;
  for (const [k, x] of Object.entries(v)) {
    if (k === 'pos' && Array.isArray(x) && x.length === 3 && x.every((n) => typeof n === 'number')) out.push(x as Vec);
    else positions(x, out);
  }
  return out;
}
/** the first block position in a program (a skill's anchor) */
export const firstPos = (p: Program): Vec | null => positions(p)[0] ?? null;

export function entityIds(v: unknown, out: number[] = []): number[] {
  if (Array.isArray(v)) { for (const x of v) entityIds(x, out); return out; }
  if (!v || typeof v !== 'object') return out;
  for (const [k, x] of Object.entries(v)) {
    if (k === 'entity' && typeof x === 'number') out.push(x);
    else entityIds(x, out);
  }
  return out;
}

/**
 * A copy of a skill's program for now: every position moved by `at` - anchor (when `at` is given),
 * every entity id replaced by the nearest entity of the same type in sight (`nearest`). Throws
 * Error(reason) when an entity it needs isn't in sight. The caller validates the result again.
 */
export function instantiate(s: LearnedSkill, at: Vec | null, nearest: (type: string) => number | null): Program {
  const d: Vec = at && s.anchor ? [at[0] - s.anchor[0], at[1] - s.anchor[1], at[2] - s.anchor[2]] : [0, 0, 0];
  const ids = new Map<number, number>();
  for (const id of new Set(entityIds(s.program))) {
    const type = s.entities[String(id)];
    const now = type ? nearest(type) : null;
    if (now === null) throw new Error(`no ${type?.replace(/_/g, ' ') ?? 'such entity'} in sight`);
    ids.set(id, now);
  }
  const copy = (v: unknown, key?: string): unknown => {
    if (Array.isArray(v)) {
      if (key === 'pos' && v.length === 3 && v.every((n) => typeof n === 'number')) return v.map((n, i) => n + d[i]!);
      return v.map((x) => copy(x));
    }
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'entity' && typeof x === 'number' ? ids.get(x) ?? x : copy(x, k)]));
    return v;
  };
  return copy(s.program) as Program;
}

export class SkillLibrary {
  private skills = new Map<string, LearnedSkill>();

  /** file: where it is kept (created on the first save), or null for memory only */
  constructor(readonly agent: string, private file: string | null = null, private log: (event: string, data?: Record<string, unknown>) => void = () => {}) {
    if (file && existsSync(file)) {
      try {
        const raw = JSON.parse(readFileSync(file, 'utf8')) as { agent?: string; skills?: LearnedSkill[] };
        for (const s of raw.skills ?? []) if (s && typeof s.name === 'string' && s.program) this.skills.set(s.name, s);
      } catch (err) { log('skills_unreadable', { file, message: (err as Error).message.slice(0, 120) }); }
    }
  }

  get size(): number { return this.skills.size; }
  /** forget everything (a benchmark's fresh start) */
  clear(): void { this.skills.clear(); this.save(); }
  all(): LearnedSkill[] { return [...this.skills.values()]; }
  get(name: string): LearnedSkill | undefined { return this.skills.get(skillName(name)); }

  /** A program that met its check: saved (new), counted (the same program again) or a new version (a different one under that name). */
  learn(i: LearnInput): LearnedSkill {
    const name = skillName(i.name);
    const old = this.skills.get(name);
    if (old && JSON.stringify(old.program) === JSON.stringify(i.program)) {
      this.count(old, true);
      return old;
    }
    const s: LearnedSkill = {
      name, line: i.line.slice(0, 160), program: i.program, anchor: positions(i.program)[0] ?? null, anchorBlock: i.anchorBlock, entities: i.entities,
      version: (old?.version ?? 0) + 1, learnedAt: new Date().toISOString(), uses: 1, ok: 1, failed: 0, streak: 0, status: 'active', lastFailure: null,
    };
    this.skills.set(name, s);
    this.log('skill_learned', { agent: this.agent, name, version: s.version, replaced: old ? old.status : null });
    this.save();
    return s;
  }

  /** A use of a saved skill ended: counted, and demoted when it keeps failing. */
  outcome(name: string, ok: boolean, reason?: string): void {
    const s = this.get(name);
    if (!s) return;
    this.count(s, ok, reason);
  }

  private count(s: LearnedSkill, ok: boolean, reason?: string): void {
    s.uses++;
    if (ok) { s.ok++; s.streak = 0; } else { s.failed++; s.streak++; s.lastFailure = reason ?? 'unknown'; }
    this.log('skill_outcome', { agent: this.agent, name: s.name, ok, reason: ok ? null : s.lastFailure, uses: s.uses });
    if (!ok && s.status === 'active' && (s.streak >= DEMOTE_STREAK || (s.uses >= DEMOTE_MIN && s.ok / s.uses < 0.5))) {
      s.status = 'demoted';
      this.log('skill_demoted', { agent: this.agent, name: s.name, uses: s.uses, ok: s.ok, reason: s.lastFailure });
    }
    this.save();
  }

  /** Active skills about the same thing as `text` (shared words with its name and request), best first. */
  relevant(text: string, k = 5): SkillSummary[] {
    const q = words(text);
    if (!q.size) return [];
    return this.all()
      .filter((s) => s.status === 'active')
      .map((s) => { const w = words(`${s.name} ${s.line}`); let n = 0; for (const x of q) if (w.has(x)) n++; return { s, n: n / Math.sqrt(w.size || 1) }; })
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n || b.s.ok - a.s.ok)
      .slice(0, k)
      .map(({ s }) => summary(s));
  }

  private save(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ agent: this.agent, skills: this.all() }, null, 1));
    renameSync(tmp, this.file);
  }
}

export function summary(s: LearnedSkill): SkillSummary {
  return {
    name: s.name, learned_from: s.line,
    at: s.anchor ? `${s.anchor.join(' ')}${s.anchorBlock ? ` (${s.anchorBlock.replace(/_/g, ' ')})` : ''}` : null,
    record: `${s.ok}/${s.uses} worked`,
  };
}
