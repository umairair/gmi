/**
 * Experience and lessons (ROADMAP A11 "Experience"; ARCHITECTURE "Full control", learning).
 *
 * Experience: every decision the agent's model makes (the mind loop's, and chat's) is appended as
 * one JSON line, (observation, decision, outcome), to a dataset kept outside the prompt; when the
 * task a decision started ends, an outcome line joins it by decision id (done, or failed and why).
 * For later evaluation and, if the founder decides, fine-tuning; nothing here reads it back.
 *
 * Lessons: a task that failed becomes a short lesson (in what situation, what was tried, why it
 * failed); the same failure again is counted, not repeated. Lessons that share words with a later
 * request or decision are shown to the model with it, so it doesn't make the same mistake twice.
 * Kept per agent (`.local/agents/<id>/` for a live bot), or only in memory.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { words } from './library.ts';

export interface Lesson { situation: string; tried: string; failed: string; at: string; count: number }
export interface DecisionRecord {
  source: 'mind' | 'chat';
  /** what woke it, or the chat line */
  trigger: string[];
  observation: unknown;
  decision: { actions: unknown[]; reply: string | null; goal?: string | null; rejected?: number };
  /** what the decision did at once: acted, said, nothing */
  outcome: string;
}

const MAX_LESSONS = 200, MAX_TEXT = 140;
/** how long ago, in words a player would use (a lesson from last week may no longer hold) */
const ago = (iso: string) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60_000); return m < 1 ? 'just now' : m < 90 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
const clip = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);

export class Experience {
  private seq = 0;
  private byTask = new Map<string, number>();
  private lessons: Lesson[] = [];

  /** dir: where experience.jsonl and lessons.json are kept, or null for memory only */
  constructor(readonly agent: string, private dir: string | null = null, private log: (event: string, data?: Record<string, unknown>) => void = () => {}) {
    if (dir && existsSync(join(dir, 'lessons.json'))) {
      try { this.lessons = (JSON.parse(readFileSync(join(dir, 'lessons.json'), 'utf8')) as { lessons?: Lesson[] }).lessons ?? []; }
      catch (err) { log('lessons_unreadable', { message: (err as Error).message.slice(0, 120) }); }
    }
  }

  /** Log one decision; `taskId`: the task it started, whose end is joined to it later. Returns its id. */
  decision(r: DecisionRecord, taskId?: string): number {
    const id = ++this.seq;
    if (taskId) this.byTask.set(taskId, id);
    this.append({ type: 'decision', id, agent: this.agent, at: new Date().toISOString(), ...r, ...(taskId ? { task: taskId } : {}) });
    return id;
  }

  /** The task a decision started ended. */
  taskEnded(taskId: string, result: 'done' | 'failed' | 'cancelled', reason: string | null): void {
    const id = this.byTask.get(taskId);
    if (id === undefined) return;
    this.byTask.delete(taskId);
    this.append({ type: 'outcome', decision: id, agent: this.agent, at: new Date().toISOString(), task: taskId, result, reason });
  }

  /** A failure to remember: counted when it is the same as one already kept. */
  learnFailure(situation: string, tried: string, failed: string): Lesson {
    const l = { situation: clip(situation), tried: clip(tried), failed: clip(failed) };
    const old = this.lessons.find((x) => x.tried === l.tried && x.failed === l.failed && x.situation === l.situation);
    if (old) { old.count++; old.at = new Date().toISOString(); this.save(); return old; }
    const lesson: Lesson = { ...l, at: new Date().toISOString(), count: 1 };
    this.lessons.push(lesson);
    if (this.lessons.length > MAX_LESSONS) this.lessons.splice(0, this.lessons.length - MAX_LESSONS);
    this.log('lesson_learned', { agent: this.agent, ...l });
    this.save();
    return lesson;
  }

  get size(): number { return this.lessons.length; }

  /** Lessons about the same thing as `text`, most shared words first, as lines for the model. */
  relevant(text: string, k = 3): string[] {
    const q = words(text);
    if (!q.size) return [];
    return this.lessons
      .map((l, i) => { const w = words(`${l.situation} ${l.tried}`); let n = 0; for (const x of q) if (w.has(x)) n++; return { l, i, n: n / Math.sqrt(w.size || 1) }; })
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n || b.i - a.i)
      .slice(0, k)
      .map(({ l }) => `${l.situation ? `asked "${l.situation}": ` : ''}${l.tried} failed: ${l.failed}${l.count > 1 ? ` (${l.count} times)` : ''}, ${ago(l.at)}`);
  }

  /** forget the lessons (a benchmark's fresh start); the experience log is append-only */
  clear(): void { this.lessons = []; this.save(); }

  private append(rec: Record<string, unknown>): void {
    if (!this.dir) return;
    try {
      mkdirSync(this.dir, { recursive: true });
      appendFileSync(join(this.dir, 'experience.jsonl'), JSON.stringify(rec) + '\n');
    } catch (err) { this.log('experience_write_failed', { message: (err as Error).message.slice(0, 120) }); }
  }

  private save(): void {
    if (!this.dir) return;
    mkdirSync(this.dir, { recursive: true });
    const f = join(this.dir, 'lessons.json');
    writeFileSync(`${f}.tmp`, JSON.stringify({ agent: this.agent, lessons: this.lessons }, null, 1));
    renameSync(`${f}.tmp`, f);
  }
}
