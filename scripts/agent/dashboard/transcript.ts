/**
 * Session transcripts for the dashboard: the runner's stream-json files (sessions/*.jsonl, one JSON
 * object per line, optionally stamped with `_at`) and the old one-object result files (sessions/*.json)
 * turned into display items (api.ts TranscriptItem) plus a running summary. Files can be many MB and
 * the live one grows while we read it, so TranscriptFile reads incrementally from a byte offset.
 */
import { open, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import type { TranscriptChunk, TranscriptItem } from './api.ts';
import type { SessionRecord } from '../runner-control.ts';

type Kind = TranscriptItem['kind'];
type Obj = Record<string, unknown>;
const LIMIT: Partial<Record<Kind, number>> = { text: 4000, 'tool-result': 1200 };
const STEER_PREFIX = /^(Founder steering|Founder request from the runner dashboard)/;
const NOISE = new Set(['rate_limit_event', 'stream_event']);

export const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
export const oneLine = (s: string, n = 200) => cut(s.replace(/\s+/g, ' ').trim(), n);
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** What a session's final `result` line says. */
export interface ResultInfo { text: string; isError: boolean; subtype?: string; costUsd?: number; turns?: number; durationMs?: number; usage?: SessionRecord['usage'] }
export interface TranscriptSummary { turns: number; tools: Record<string, number>; outputTokens: number; costUsd?: number }

export function resultInfo(j: Obj): ResultInfo {
  const u = isObj(j.usage) ? j.usage : {};
  return {
    text: str(j.result) ?? '', isError: j.is_error === true, subtype: str(j.subtype),
    costUsd: num(j.total_cost_usd) === undefined ? undefined : Math.round(num(j.total_cost_usd)! * 1e4) / 1e4, turns: num(j.num_turns), durationMs: num(j.duration_ms),
    usage: { input: num(u.input_tokens), output: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheCreate: num(u.cache_creation_input_tokens) },
  };
}

/** One-line summary of a tool call's input: the Bash command, the file, the pattern, the URL ... */
export function toolDetail(name: string, input: unknown, root = ''): string {
  const o = isObj(input) ? input : {};
  const rel = (p: string) => (root && isAbsolute(p) && p.startsWith(root.endsWith('/') ? root : `${root}/`) ? relative(root, p) : p);
  let d: string | undefined;
  switch (name) {
    case 'Bash': d = str(o.command)?.split('\n').find((l) => l.trim()); break;
    case 'Read': case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit': { const p = str(o.file_path) ?? str(o.notebook_path); d = p && rel(p); break; }
    case 'Grep': case 'Glob': d = str(o.pattern); break;
    case 'Agent': case 'Task': d = str(o.description); break;
    case 'WebFetch': d = str(o.url); break;
    case 'WebSearch': d = str(o.query); break;
    case 'Skill': d = str(o.skill); break;
  }
  d ??= Object.values(o).find((v): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= 200);
  return oneLine(d ?? '', 200);
}

const resultText = (c: unknown): string =>
  typeof c === 'string' ? c
    : Array.isArray(c) ? c.map((b) => (isObj(b) ? (b.type === 'text' ? str(b.text) ?? '' : `[${str(b.type) ?? 'block'}]`) : '')).filter(Boolean).join('\n')
      : '';

function runnerText(j: Obj): string {
  const extra = str(j.text) ?? str(j.message) ?? '';
  switch (j.type) {
    case 'runner_exit': return `Session process exited (code ${String(j.code ?? '?')})${j.timedOut ? ', timed out' : ''}${j.idle ? `, stopped as hung: ${String(j.idle)}` : ''}${j.aborted ? ', aborted' : ''}`;
    case 'runner_stderr': return `stderr: ${extra}`;
    case 'runner_start': {
      const bits = [Array.isArray(j.kind) && j.kind.join(', '), str(j.model), str(j.effort) && `${String(j.effort)} effort`].filter(Boolean);
      return `Session started${bits.length ? ` (${bits.join(', ')})` : ''}${str(j.head) ? ` at ${String(j.head)}` : ''}`;
    }
    default: return extra || String(j.type).replace(/^runner_/, '');
  }
}

/** Stateful line parser: items per line, plus tool counts, turns and output tokens across the file. */
export class TranscriptParser {
  lines = 0;
  tools: Record<string, number> = {};
  result?: ResultInfo;
  private msgTokens = new Map<string, number>();
  private outputTokens = 0;
  private turns = 0;
  private prompted = false;

  constructor(private root = '') {}

  line(text: string): TranscriptItem[] {
    const i = this.lines++;
    if (!text.trim()) return [];
    let j: unknown;
    try { j = JSON.parse(text); } catch { return []; }
    return isObj(j) ? this.object(j, i) : [];
  }

  object(j: Obj, i: number): TranscriptItem[] {
    const at = str(j._at);
    const items: TranscriptItem[] = [];
    const add = (kind: Kind, text: string, extra: Partial<TranscriptItem> = {}) =>
      items.push({ i, j: items.length, ...(at ? { at } : {}), kind, text: cut(text, LIMIT[kind] ?? 600), ...extra });
    const type = str(j.type) ?? '';
    const sub = j.parent_tool_use_id !== undefined && j.parent_tool_use_id !== null;
    const msg = isObj(j.message) ? j.message : {};
    const blocks: unknown[] = Array.isArray(msg.content) ? msg.content : typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : [];

    if (NOISE.has(type)) return items;
    if (type === 'assistant') {
      let tokens: number | undefined;
      const id = str(msg.id), out = num(isObj(msg.usage) ? msg.usage.output_tokens : undefined);
      const prev = id ? this.msgTokens.get(id) : undefined;
      if (id && prev === undefined && !sub) this.turns++;
      if (out !== undefined) {
        if (prev === undefined) tokens = out;
        if (out > (prev ?? 0)) { this.outputTokens += out - (prev ?? 0); if (id) this.msgTokens.set(id, out); }
      } else if (id && prev === undefined) this.msgTokens.set(id, 0);
      for (const b of blocks) {
        if (!isObj(b)) continue;
        const t = tokens; tokens = undefined; // only the first item of a message carries its tokens
        if (b.type === 'tool_use') {
          const name = str(b.name) ?? '?';
          this.tools[name] = (this.tools[name] ?? 0) + 1;
          const input = isObj(b.input) ? b.input : {};
          const detail = toolDetail(name, b.input, this.root);
          if (sub) add('subagent', `${name}${detail ? `: ${detail}` : ''}`, { tool: name, detail });
          else add('tool', name === 'Bash' && str(input.command) ? str(input.command)! : JSON.stringify(input), { tool: name, detail, ...(t !== undefined ? { tokens: t } : {}) });
        } else if (b.type === 'text' && str(b.text)?.trim()) {
          add(sub ? 'subagent' : 'text', str(b.text)!, !sub && t !== undefined ? { tokens: t } : {});
        } else if ((b.type === 'thinking' || b.type === 'redacted_thinking') && !sub) {
          add('thinking', str(b.thinking)?.trim() || 'Thinking...', t !== undefined ? { tokens: t } : {});
        } else tokens = t;
      }
    } else if (type === 'user') {
      if (sub) return items; // a subagent's tool results and prompts: noise at this level
      if (typeof msg.content === 'string') {
        // The CLI's replay echo of a message the runner sent: the prompt (first), or live steering, which the
        // runner_steer line written right after it already shows with its delivery.
        if (STEER_PREFIX.test(msg.content)) return items;
        if (msg.content.trim()) add('user', msg.content, this.prompted ? {} : { detail: 'prompt' });
        this.prompted = true;
        return items;
      }
      for (const b of blocks) {
        if (!isObj(b)) continue;
        if (b.type === 'tool_result') add('tool-result', resultText(b.content) || '(no output)', b.is_error === true ? { isError: true } : {});
        else if (b.type === 'text' && str(b.text)?.trim()) add(STEER_PREFIX.test(str(b.text)!) ? 'steer' : 'user', str(b.text)!);
      }
    } else if (type === 'result') {
      this.result = resultInfo(j);
      const r = this.result;
      add('result', r.text || r.subtype || 'result', { ...(r.isError ? { isError: true } : {}), ...(r.costUsd !== undefined ? { costUsd: r.costUsd } : {}), ...(r.turns !== undefined ? { turns: r.turns } : {}) });
    } else if (type === 'system') {
      const s = str(j.subtype);
      if (s === 'init') add('system', `Session initialised: ${[str(j.model), str(j.permissionMode) && `${String(j.permissionMode)} permissions`, Array.isArray(j.tools) && `${j.tools.length} tools`].filter(Boolean).join(', ')}`);
      else if (s === 'task_started') add('system', `Task started: ${str(j.description) ?? str(j.task_type) ?? str(j.task_id) ?? ''}`);
      else if (s === 'task_notification') add('system', `Task ${str(j.status) ?? 'update'}${str(j.summary) ?? str(j.description) ? `: ${str(j.summary) ?? str(j.description)}` : ''}`);
      else if (s === 'compact_boundary') add('system', 'Context compacted');
      else if (s === 'api_retry') add('system', `API retry ${String(j.attempt ?? '')}${j.error ? `: ${String(j.error)}` : ''}`);
    } else if (type === 'runner_steer') {
      add('steer', str(j.text) || str(j.message) || '(steering message)', str(j.how) ? { detail: j.how === 'prompt' ? 'delivered in the prompt' : `delivered ${String(j.how)}` } : {});
    } else if (type.startsWith('runner_')) {
      add('runner', runnerText(j), type === 'runner_stderr' || (type === 'runner_exit' && j.code !== 0) ? { isError: true } : {});
    }
    return items;
  }

  summary(): TranscriptSummary {
    return {
      turns: this.result?.turns ?? this.turns, tools: { ...this.tools },
      outputTokens: this.result?.usage?.output ?? this.outputTokens,
      ...(this.result?.costUsd !== undefined ? { costUsd: this.result.costUsd } : {}),
    };
  }
}

/** An old-format result file (`--output-format json`): one object, or empty when the session errored. */
export function parseResultFile(text: string, root = ''): { items: TranscriptItem[]; parser: TranscriptParser } {
  const parser = new TranscriptParser(root);
  let j: unknown;
  try { j = JSON.parse(text); } catch { /* empty or torn */ }
  parser.lines = 1;
  const items = isObj(j) ? parser.object(j, 0) : [{ i: 0, kind: 'runner' as const, text: 'Empty result file: the session ended without a result.', isError: true }];
  return { items, parser };
}

export function readResultFile(path: string): ResultInfo | null {
  try { return parseResultFile(readFileSync(path, 'utf8')).parser.result ?? null; } catch { return null; }
}

/**
 * One transcript file read incrementally: each update() parses only what was appended since the last
 * one (a rewritten or shorter file starts over and bumps `gen`). Keeps the last `keep` items; `total`
 * counts every item ever produced, so a follower can ask for what came after the ones it has.
 */
export class TranscriptFile {
  parser: TranscriptParser;
  items: TranscriptItem[] = [];
  total = 0;
  gen = 0;
  scanned = false;
  private offset = 0;
  private partial: Buffer = Buffer.alloc(0);
  private sig = '';
  private chain: Promise<unknown> = Promise.resolve();

  constructor(readonly path: string, private root = '', private keep = 2000) { this.parser = new TranscriptParser(root); }

  /** New items since the last update, at most the last `keep` of them (serialised: concurrent callers never read the same bytes twice). */
  update(): Promise<TranscriptItem[]> {
    const run = this.chain.then(() => this.read());
    this.chain = run.catch(() => undefined);
    return run;
  }

  chunk(file: string, tail: number, live: boolean, reset = true): TranscriptChunk {
    return { file, items: this.items.slice(-tail), totalLines: this.parser.lines, live, summary: this.parser.summary(), reset };
  }

  private restart() {
    this.parser = new TranscriptParser(this.root);
    this.items = []; this.total = 0; this.offset = 0; this.partial = Buffer.alloc(0); this.gen++;
  }

  private push(items: TranscriptItem[], out: TranscriptItem[]) {
    this.total += items.length;
    if (!this.keep || !items.length) return;
    // Both trimmed to `keep`: a first read of a big file would otherwise hold every item it ever parsed.
    for (const list of [out, this.items]) {
      list.push(...items);
      if (list.length > this.keep * 1.5) list.splice(0, list.length - this.keep);
    }
  }

  private async read(): Promise<TranscriptItem[]> {
    let st;
    try { st = await stat(this.path); } catch { return []; }
    const sig = `${st.ino}:${st.size}:${st.mtimeMs}`;
    if (sig === this.sig) return [];
    const out: TranscriptItem[] = [];
    if (this.path.endsWith('.json')) { // small, written once: parse whole
      this.restart();
      const { items, parser } = parseResultFile(readFileSync(this.path, 'utf8'), this.root);
      this.parser = parser; this.push(items, out);
    } else {
      if (st.size < this.offset || (this.sig && !this.sig.startsWith(`${st.ino}:`))) this.restart();
      const fh = await open(this.path, 'r');
      try {
        while (this.offset < st.size) {
          const len = Math.min(4 << 20, st.size - this.offset);
          const buf = Buffer.alloc(len);
          const { bytesRead } = await fh.read(buf, 0, len, this.offset);
          if (!bytesRead) break;
          this.offset += bytesRead;
          const data = this.partial.length ? Buffer.concat([this.partial, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
          let start = 0;
          for (let nl = data.indexOf(10, start); nl !== -1; nl = data.indexOf(10, start)) {
            this.push(this.parser.line(data.toString('utf8', start, nl)), out);
            start = nl + 1;
          }
          this.partial = Buffer.from(data.subarray(start));
        }
      } finally { await fh.close(); }
    }
    this.sig = sig;
    this.scanned = true;
    return out;
  }
}
