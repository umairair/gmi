/**
 * Deterministic chat understanding: the offline fallback when no model is configured, reachable
 * or affordable, and the fast path for plain commands ("follow me", "stop") that should never
 * wait on a model. Produces raw tool calls that go through the same validator as model output.
 *
 * Handles paraphrases, common typos (one edit from a command word), coordinates (bare, comma or
 * x/y/z labelled) and multi-step lines split on "then" / "and" / commas.
 */
import { canonicalItem, type ToolCall, type ToolContext } from './tools.ts';

const TYPOS: Record<string, string> = { cmon: 'come', com: 'come', cmere: 'come here', "c'mere": 'come here', hre: 'here', herre: 'here', ur: 'you are', u: 'you', r: 'are', pls: '', plz: '', please: '', followme: 'follow me' };
/** Command words corrected when a word is one typo away. Short words like "come" aren't: "some" and "home" are one edit from it. */
const KEYWORDS = ['follow', 'following', 'stop', 'health', 'inventory', 'coords', 'bodyguard', 'protect'];
/** Real words one edit from a keyword. */
const NOT_TYPOS = new Set(['fellow', 'hollow', 'swallow', 'top', 'step', 'shop', 'stoop', 'wealth', 'protest', 'cords']);

/** One edit (insert, delete, substitute, swap of neighbours) between a and b; for 4-letter keywords only a swap. */
function nearWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (b.length < 4 || Math.abs(a.length - b.length) > 1 || NOT_TYPOS.has(a)) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const swap = a.length === b.length && a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  if (b.length < 5) return swap;
  if (a.length === b.length) return swap || a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/**
 * What players call the agent, lower-case: its full name and each part of it but the disclosure tags
 * (GMI_Alpha: gmi_alpha, gmi, alpha; Wren_AI: wren_ai, wren).
 */
export function callNames(self: string): string[] {
  const full = self.toLowerCase();
  return [...new Set([full, ...full.split('_').filter((w) => w.length >= 2 && !/^(ai|bot)$/.test(w))])];
}
/** The line names the agent (any of its call names, as a word). */
export const mentions = (text: string, self: string) =>
  new RegExp(`(^|[^a-z0-9_])(${callNames(self).join('|')})(?![a-z0-9_])`, 'i').test(text);

/** Lower-case, drop the agent's name and filler, fix typos. Digits, signs and commas stay for coordinates. */
export function normalize(text: string, self: string): string {
  const names = new Set(callNames(self));
  const words = text.toLowerCase().replace(/0/g, (m, i, s) => (/[a-z]/.test(s[i - 1] ?? '') && /[a-z]/.test(s[i + 1] ?? '') ? 'o' : m))
    .replace(/[^a-z0-9'\-,.=?\s]/g, ' ').split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (const raw of words) {
    const w = raw.replace(/[.,?]+$/, ''), tail = raw.slice(w.length);
    if (names.has(w)) { if (tail) out.push(tail); continue; }
    let fixed = TYPOS[w] ?? w;
    if (fixed === w && /^[a-z]+$/.test(w) && !KEYWORDS.includes(w)) fixed = KEYWORDS.find((k) => nearWord(w, k)) ?? w;
    if (fixed) out.push(fixed + tail);
  }
  return out.join(' ').replace(/\s+([,?])/g, '$1').replace(/^[,\s]+/, '').trim();
}

const CLAUSE_SPLIT = /\s*(?:,?\s*(?:and\s+)?then\s+|\?+\s*|,(?!\s*-?\d)\s*|\s+and\s+)\s*/;

function coords(clause: string): { x: number; y: number | null; z: number } | null {
  const lab = (k: string) => clause.match(new RegExp(`\\b${k}\\s*[=:]?\\s*(-?\\d+)\\b`));
  const lx = lab('x'), lz = lab('z');
  if (lx && lz) { const ly = lab('y'); return { x: Number(lx[1]), y: ly ? Number(ly[1]) : null, z: Number(lz[1]) }; }
  const m = clause.match(/(-?\d+)\s*[, ]\s*(-?\d+)(?:\s*[, ]\s*(-?\d+))?/);
  if (!m) return null;
  return m[3] === undefined ? { x: Number(m[1]), y: null, z: Number(m[2]) } : { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) };
}

function mentionedPlayer(clause: string, ctx: ToolContext): string | null {
  for (const p of ctx.players) if (new RegExp(`\\b${p.toLowerCase()}\\b`).test(clause)) return p;
  return null;
}

/** A clause -> at most one call. `prev` is the call before it in the same line (bare coords after a goto continue the route). */
function parseClause(c: string, ctx: ToolContext, lastPlayer: string | null, prev: ToolCall | undefined): ToolCall | null {
  if (!c) return null;
  // statements about the speaker, not requests ("i'm going to follow the river", "i'll stop by later")
  if (/^(i'm|im|i am|i'll|ill|i will|i was|the|that|this|it|it's|its)\b/.test(c)) return null;
  const pos = coords(c);
  if (pos && (/\b(go|goto|head|meet|walk|travel|move|run|at|to)\b/.test(c) || /^[-\d,\s]+$/.test(c) || prev?.name === 'goto')) return { name: 'goto', args: pos };
  const named = mentionedPlayer(c, ctx) ?? (/\b(him|her|them)\b/.test(c) ? lastPlayer : null);
  const who = named ?? ctx.speaker;

  if (/\b(don't|dont|do not|stop|quit) (follow|following|coming)\b/.test(c) || /\b(stop|wait|stay|freeze|halt|cancel|hold on|hold up|don't move|dont move|stay put)\b/.test(c)) {
    if (!/\bstay (with|close|near)\b/.test(c)) return { name: 'stop' };
  }
  if (/\b(bodyguard|protect|guard|keep me safe|defend me|cover me)\b/.test(c)) return { name: 'set_role', args: { role: 'bodyguard' } };
  if (/\b(rival|compete|competition|race me|versus)\b/.test(c)) return { name: 'set_role', args: { role: 'rival' } };
  if (/\b((do|go do) your (own )?thing|on your own|independent|go explore)\b/.test(c)) return { name: 'set_role', args: { role: 'independent' } };
  if (/\b(unrestrained|no limits|no holding back|full power|go all out|all out|superhuman|max(imum)? (skill|power)|god mode)\b/.test(c)) return { name: 'set_mode', args: { mode: 'unrestrained' } };
  if (/\b(expert|tryhard|try hard|sweaty|sweat mode|pro mode|play like a pro|go pro)\b/.test(c)) return { name: 'set_mode', args: { mode: 'expert' } };
  if (/\b(human mode|play like a (human|person|normal player)|act human)\b/.test(c)) return { name: 'set_mode', args: { mode: 'human' } };
  if (/\b(companion|buddy|keep me company|hang out|normal mode)\b/.test(c)) return { name: 'set_role', args: { role: 'companion' } };

  if (/\b(where (are|r) (you|u)|where you are|wya|coords|coordinates|location)\b/.test(c)) return { name: 'report', args: { what: 'position' } };
  if (/\b(health|hp|hurt|injured|(are )?you ok|you good)\b/.test(c)) return { name: 'report', args: { what: 'health' } };
  if (/\b(inventory|what (do )?you (have|got)|what items|on you)\b/.test(c)) return { name: 'report', args: { what: 'inventory' } };
  if (/\b(what (are )?you (doing|up to)|wyd|busy)\b/.test(c)) return { name: 'report', args: { what: 'task' } };

  // "let's mine" (mining together, no item named: "let's mine some iron" is a get)
  if ((/\b(let'?s|lets) (go )?(mine|mining)( together)?$|\b(come|help me) mine( with me| this( out)?)?$|\bmine (with me|together)\b|\bmining (with me|together)\b/.test(c) || (named !== null && /\bmine with\b/.test(c)))) return { name: 'mine_with', args: { player: who } };

  const n = (w?: string) => (w && /\d/.test(w) ? Number(w) : w === 'a' || w === 'an' ? 1 : null);
  const give = c.match(/\b(?:give|hand|pass|toss|throw)(?: (me|us|him|her|them|[a-z0-9_]{3,16}))?(?: (all|some|a|an|\d+))?(?: (?:of )?(?:your|the|my))? ([a-z_ ]+?)(?: to (me|us|[a-z0-9_]{3,16}))?(?: please| pls)?$/);
  if (give) {
    const item = (ctx.item ?? canonicalItem)(give[3]!);
    const to = give[4] ?? give[1];
    const player = !to || /^(me|us)$/.test(to) ? ctx.speaker : /^(him|her|them)$/.test(to) ? lastPlayer ?? ctx.speaker : to;
    if (item) return { name: 'give', args: { player, item, count: give[2] === 'all' ? null : n(give[2]) } };
  }
  const chest = c.match(/\b(put|store|stash|deposit|take|grab|get|withdraw)(?: (all|some|a|an|\d+))?(?: (?:of )?(?:your|the|my))? ([a-z_ ]+?) (?:in|into|from|out of) (?:the|that|this|a) (?:chest|barrel)\b/);
  if (chest) {
    const item = (ctx.item ?? canonicalItem)(chest[3]!);
    if (item) return { name: /^(put|store|stash|deposit)$/.test(chest[1]!) ? 'store' : 'take', args: { item, count: chest[2] === 'all' ? null : n(chest[2]) } };
  }
  const get = c.match(/\b(?:get|gather|grab|collect|chop|cut|mine|dig|craft|make|bring)(?: (?:me|us))?(?: (some|a|an|\d+))?(?: more)? ([a-z_ ]+?)(?: (?:for|to) (?:me|us))?(?: please| pls)?$/);
  if (get && !/\bget (over|here)\b/.test(c)) {
    const item = (ctx.item ?? canonicalItem)(get[2]!);
    if (item) return { name: 'get', args: { item, count: get[1] && /\d/.test(get[1]) ? Number(get[1]) : get[1] === 'a' || get[1] === 'an' ? 1 : null } };
  }
  if (/\b(eat|snack|food|hungry)\b/.test(c)) return { name: 'eat' };
  if (/\b(follow|following|stick with|keep up|tag along|walk with|come with|stay (with|close|near))\b/.test(c) || /^(on me|let's go|lets go)$/.test(c)) return { name: 'follow', args: { player: who } };
  if (/\bcome on\b/.test(c) && !/\bcome on (here|over)\b/.test(c)) return null; // interjection
  if (/\b(come|over here|get over|head over|to me|need you)\b/.test(c)) return { name: 'come', args: { player: who } };
  if (named && /\b(go|head|walk|run) (to|over to)\b/.test(c)) return { name: 'come', args: { player: named } };
  return null;
}

export function parseFallback(text: string, ctx: ToolContext): ToolCall[] {
  const norm = normalize(text, ctx.self);
  const calls: ToolCall[] = [];
  let lastPlayer: string | null = mentionedPlayer(norm, ctx);
  for (const clause of norm.split(CLAUSE_SPLIT)) {
    const call = parseClause(clause.replace(/[.,!?\s]+$/, ''), ctx, lastPlayer, calls[calls.length - 1]);
    if (call) calls.push(call);
    lastPlayer = mentionedPlayer(clause, ctx) ?? lastPlayer;
  }
  return calls;
}

/** Plain commands that need no interpretation; acted on at once, even when a model is available. */
const STRICT = /^(?:follow(?: me)?|come(?: here| over(?: here)?| to me)?|over here|stop(?: following(?: me)?)?|wait|stay|stay here|freeze|eat|eat something|go ?to -?\d+(?:[ ,]+-?\d+){1,2}|follow [a-z0-9_]{1,16}|where are you)$/;

export function strictCommand(text: string, ctx: ToolContext): ToolCall[] | null {
  const norm = normalize(text, ctx.self).replace(/[.!?,\s]+$/, '');
  if (!STRICT.test(norm)) return null;
  const calls = parseFallback(text, ctx);
  return calls.length === 1 ? calls : null;
}

/** "Ben, come here": a line addressed to another online player (their name, then an imperative). */
export function addressedToOther(text: string, ctx: ToolContext): boolean {
  const m = text.trim().toLowerCase().match(/^@?([a-z0-9_]{1,16})[,:]?\s+(\w+)/);
  if (!m) return false;
  const other = ctx.players.some((p) => p.toLowerCase() === m[1] && p !== ctx.speaker && p.toLowerCase() !== ctx.self.toLowerCase());
  return other && /^(come|follow|stop|go|get|wait|stay|eat|help|give|can|could|look|run|do|grab|bring)$/.test(m[2]!);
}
