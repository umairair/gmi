/**
 * The mind loop on a live bot: turns game events into wake-ups (`loop.ts`) and runs each decision
 * through the chat gateway's `decide` and the agent's one executor, as the agent's own task (slot
 * `own`, below player directives). Observations hold only what the agent perceived: its own state,
 * entities and notable blocks in line of sight, and events it witnessed.
 *
 * Wake-ups: joining, a player (urgent) or a mob coming into view, being hurt, a task finishing or
 * failing, dusk and dawn, dying, inventory changes (coalesced), nothing to do for 20 s, its timer,
 * the tool in its hand breaking under its own task, and the few things it notices that matter at once
 * (an explosion, a creeper's hiss, a player dying).
 * Everything else it notices (sounds, blocks changing in sight, others hurt) is context: `noticed`.
 * Chat lines are context only: the chat path answers them and marks the mind engaged.
 */
import type { Bot } from 'mineflayer';
import type { Action, ToolCall, ToolContext } from '../chat/tools.ts';
import type { SkillSummary } from '../learn/library.ts';
import type { Experience } from '../learn/experience.ts';
import type { ChatContext, ChatGateway } from '../chat/gateway.ts';
import type { TaskEvent, TaskRecord } from '../tasks/arbiter.ts';
import type { TaskRuntime, RespawnEvent, DamageEvent } from '../tasks/runtime.ts';
import { describeGoal } from '../tasks/goals.ts';
import { acquirerFor, inventory } from '../tasks/gather.ts';
import { bestFood } from '../tasks/skills.ts';
import { facingOf, perceive } from '../act/perceive.ts';
import { selfState, surroundings, type Senses } from '../act/senses.ts';
import { isNight, watchChanges } from '../tasks/disrupt.ts';
import { dimOf, worldNews, type WorldMod } from '../act/god.ts';
import { ago, Goals } from './goals.ts';
import { MindLoop, type MindEvent, type MindLoopOptions, type Outcome } from './loop.ts';

export interface MindDeps {
  bot: Bot & { tasks: TaskRuntime; role: string; locomotion: { state: string } };
  gateway: ChatGateway;
  /** the agent's executor, `own` = true: the agent's own task */
  execute: (plan: { actions: Action[]; rejected: Array<{ call: ToolCall; error: string }> }, own: true, line: string) => string[];
  /** its learned skills: those about a text, and a skill's program for now (learn/library.ts) */
  skills?: { relevant: (text: string) => SkillSummary[]; resolve: NonNullable<ToolContext['skill']> };
  /** sight: a picture of what it sees, for the model's `look` (ToolContext.view) */
  view?: ToolContext['view'];
  /** where each decision is logged, and the lessons it is shown */
  experience?: Experience;
  /** its own long-term goal, kept across restarts (in memory only when absent) */
  goals?: Goals;
  /** what it notices happen and its own body's timers (act/senses.ts) */
  senses?: Senses;
  /** details on demand for the model's `inspect` (act/inspect.ts) */
  inspect?: ToolContext['inspect'];
  /** god mode: the model's `world` tool, when the server's world mod answers (act/god.ts) */
  world?: () => ToolContext['world'];
  /** god mode: the world mod, whose events (deaths, joins, blocks broken and placed anywhere) it hears (act/god.ts `worldNews`) */
  god?: () => WorldMod | null;
  /** places players named for it (act/memory.ts) */
  places?: () => NonNullable<ChatContext['places']>;
  say: (text: string) => void;
  /** when the agent last said anything in chat (ms) */
  lastSaid: () => number;
  describeTask: (t: Pick<TaskRecord, 'goal' | 'step'>) => string;
  ownSlot: string;
  /** chat path state: a model call in flight, a counter bumped per line, who we last talked with */
  chat: { busy: () => boolean; seq: () => number; partner: () => string | null };
  log: (event: string, data?: Record<string, unknown>) => void;
  options?: Partial<Omit<MindLoopOptions, 'decide'>>;
}

export interface Mind {
  loop: MindLoop;
  /** context for the next decision that wakes nothing (a chat line heard) */
  note(text: string): void;
  /** a player's line was just answered */
  engaged(): void;
  /** something it noticed worth thinking about (an explosion, a player dying in sight); urgent wakes it even when quiet */
  notice(text: string, urgent?: boolean): void;
  /** its own long-term goal */
  readonly goal: string | null;
  readonly goals: Goals;
  stop(): void;
}

const SEEN_KINDS: ReadonlySet<string> = new Set(['player', 'hostile', 'animal', 'passive', 'mob', 'ambient', 'living']);
/** damage types in a player's words; the rest read as the type ("on fire", "lava") */
const HURT_WORDS: Record<string, string> = { in_wall: 'suffocating inside a block', fall: 'a fall', starve: 'starving: no food', drown: 'drowning', hot_floor: 'magma', sweet_berry_bush: 'a berry bush', falling_block: 'a falling block', mob_attack: 'a mob', player_attack: 'a player' };
const HUNGRY_AT = 14; // the eat reflex's threshold (tasks/reflexes.ts EAT_AT)
const QUIET_MS = 45_000, RETRY_MS = 60_000, IDLE_MS = 20_000, HURT_GAP_MS = 10_000, SEEN_AGAIN_MS = 60_000, INVENTORY_SETTLE_MS = 2_000;


export function startMind(d: MindDeps): Mind {
  const { bot, log } = d;
  const goals = d.goals ?? new Goals(bot.username);
  let lastOwn = '';
  /** own action sets that just failed, by JSON: asking for the same again within RETRY_MS is refused */
  const failed = new Map<string, { at: number; reason: string }>();
  const loop = new MindLoop({ ...d.options, log, decide: (woke, recent) => decide(woke, recent) });
  const wake = (e: Omit<MindEvent, 'at'>) => { log('mind_wake', { kind: e.kind, text: e.text, urgent: Boolean(e.urgent) }); loop.wake(e); };

  // ---- what wakes it ---------------------------------------------------------------------------
  const lastSeen = new Map<number, number>(), lastKindWake = new Map<string, number>();
  let primed = false, night = isNight(bot), idleSince: number | null = null, idleWoken = false;
  let invBefore = inventory(bot), invTimer: NodeJS.Timeout | null = null, lastHurt = 0, hungryWarned = Infinity;

  const scan = () => {
    if (!bot.entity) return;
    const now = Date.now();
    for (const e of perceive(bot, { blocks: false, kinds: SEEN_KINDS, range: 24, max: 12 }).entities) {
      const last = lastSeen.get(e.id);
      lastSeen.set(e.id, now);
      if (!primed || (last !== undefined && now - last < SEEN_AGAIN_MS)) continue;
      const key = e.type === 'player' ? `player:${e.name}` : e.type;
      if (now - (lastKindWake.get(key) ?? -Infinity) < SEEN_AGAIN_MS) continue;
      lastKindWake.set(key, now);
      const hostile = bot.entities[e.id]?.type === 'hostile';
      wake(e.type === 'player'
        ? { kind: 'sees', text: `${e.name} came into view, ${Math.round(e.dist)} m away`, urgent: true }
        : { kind: 'sees', text: `${hostile ? 'a hostile ' : 'a '}${e.type.replace(/_/g, ' ')} in sight, ${Math.round(e.dist)} m away` });
    }
    primed = true;
    for (const [id, t] of lastSeen) if (now - t > 5 * 60_000) lastSeen.delete(id);
    for (const [k, f] of failed) if (now - f.at > RETRY_MS) failed.delete(k);
    // hungry with nothing to eat: the eat reflex can't help, so it is the mind's to fix (once per step down: 14, 10, 6, 2)
    const food = bot.food ?? 20;
    if (food > HUNGRY_AT) hungryWarned = Infinity;
    else if (food <= hungryWarned - 4) {
      if (!bestFood(bot)) { hungryWarned = food; wake({ kind: 'hungry', text: `hungry (food ${food}/20) and no food in your inventory`, urgent: food <= 6 }); }
    }
    const n = isNight(bot);
    if (n !== night) { night = n; wake({ kind: 'time', text: n ? 'the sun is setting: night is coming, mobs will spawn' : 'the sun is up: it is morning', urgent: true }); }
    const busy = bot.tasks.arbiter.tasks().some((t) => !t.parentId && t.source !== 'reflex') || bot.locomotion.state === 'moving';
    if (busy) { idleSince = null; idleWoken = false; }
    else if (idleSince === null) idleSince = now;
    else if (!idleWoken && now - idleSince >= IDLE_MS) { idleWoken = true; wake({ kind: 'idle', text: `nothing to do for ${Math.round((now - idleSince) / 1000)} s` }); }
  };
  const scanTimer = setInterval(scan, 1000);
  // god mode: what happened anywhere (act/god.ts worldNews), from the mod's event stream, every 2 s from now on
  let cursor: number | null = null, polling = false;
  const pollWorld = async () => {
    const mod = d.god?.();
    if (!mod || polling || !bot.entity) return;
    polling = true;
    try {
      if (cursor === null) { cursor = (await mod.events(0, 1)).latest; return; }
      const r = await mod.events(cursor, 200);
      cursor = r.next;
      const news = worldNews(r.events, { self: bot.username, me: bot.entity.position, dim: dimOf(bot), places: d.places?.() ?? [] });
      for (const n of news) {
        log('world_news', { text: n.text, urgent: n.urgent, silent: n.silent });
        if (n.silent) loop.wake({ kind: 'note', text: n.text, silent: true });
        else wake({ kind: 'notice', text: n.text, urgent: n.urgent });
      }
    } catch { /* the mod is busy or gone: try again next time */ } finally { polling = false; }
  };
  const worldTimer = setInterval(() => void pollWorld(), 2000);

  // what hurt it, as a player knows (a fall, a wall, hunger, a zombie), and its health once the hit lands (the health packet follows the damage one)
  let hurtTimer: NodeJS.Timeout | null = null;
  const onHurt = (e: DamageEvent) => {
    if (Date.now() - lastHurt < HURT_GAP_MS) return;
    lastHurt = Date.now();
    hurtTimer = setTimeout(() => {
      hurtTimer = null;
      const what = e.by ? `by a ${e.by.replace(/_/g, ' ')}` : e.type ? `(${HURT_WORDS[e.type] ?? e.type.replace(/_/g, ' ')})` : '';
      wake({ kind: 'hurt', text: `you got hurt${what ? ` ${what}` : ''}, health ${Math.round(bot.health)}/20, food ${bot.food}/20`, urgent: true });
    }, 150);
  };
  bot.tasks.on('damage', onHurt);

  const onTask = (e: TaskEvent) => {
    const t = e.task;
    if (t.parentId || t.source === 'reflex' || (e.type !== 'done' && e.type !== 'failed')) return;
    if (t.source === 'self' && e.type === 'failed' && lastOwn) failed.set(lastOwn, { at: Date.now(), reason: t.reason ?? 'unknown' });
    const whose = t.source === 'self' ? 'your own task' : `${t.requester ?? 'a player'}'s request`;
    // a player's request is over: the agent goes back to what it was doing for itself
    const back = t.source === 'player' && goals.current ? `; back to your own goal "${goals.current.text}"` : '';
    wake({ kind: e.type === 'done' ? 'task_done' : 'task_failed', text: `${whose} "${describeGoal(t.goal)}" ${e.type === 'done' ? 'is done' : `failed (${t.reason ?? 'unknown'})`}${back}`, urgent: true });
  };
  bot.tasks.arbiter.on('task', onTask);

  const onRespawned = (e: RespawnEvent) => wake({ kind: 'note', text: `you died${e.cause ? ` (${e.cause.replace(/_/g, ' ')})` : ''} and respawned; your things are at ${e.pos.join(' ')}`, urgent: true });
  bot.tasks.on('respawned', onRespawned);

  const onSlot = () => {
    if (invTimer) clearTimeout(invTimer);
    invTimer = setTimeout(() => {
      invTimer = null;
      const now = inventory(bot), diff: string[] = [];
      for (const k of new Set([...Object.keys(invBefore), ...Object.keys(now)])) {
        const dn = (now[k] ?? 0) - (invBefore[k] ?? 0);
        if (dn) diff.push(`${dn > 0 ? '+' : ''}${dn} ${k}`);
      }
      invBefore = now;
      if (!diff.length) return;
      // what its own work gathers is expected: context, not a reason to think again
      const working = bot.tasks.arbiter.tasks().some((t) => !t.parentId && t.source !== 'reflex');
      const text = `inventory ${diff.slice(0, 6).join(', ')}${diff.length > 6 ? ', ...' : ''}`;
      if (working) loop.wake({ kind: 'inventory', text, silent: true });
      else wake({ kind: 'inventory', text });
    }, INVENTORY_SETTLE_MS);
  };
  bot.inventory.on('updateSlot', onSlot);
  // the others (a hostile, night, hurt) wake it above; a tool breaking under its own work does too
  const unwatch = watchChanges(bot, () => Boolean(bot.tasks.arbiter.find((t) => t.slot === d.ownSlot)), (kind, what) => { if (kind === 'tool') wake({ kind: 'notice', text: what, urgent: true }); });

  // a goal from an earlier session is picked up again, not forgotten
  if (goals.current) goals.resumed();
  const resumed = goals.current ? `; your own goal from before: "${goals.current.text}" (chosen ${ago(goals.current.since)}${goals.current.why ? `, because ${goals.current.why}` : ''})` : '';
  setTimeout(() => wake({ kind: 'start', text: `you just joined the world${resumed}`, urgent: true }), 3000);

  // ---- one decision ----------------------------------------------------------------------------
  async function decide(woke: readonly MindEvent[], recent: readonly MindEvent[]): Promise<Outcome> {
    if (!bot.entity || bot.tasks.arbiter.pausedFor || d.chat.busy()) return 'skipped';
    const t0 = Date.now(), seq0 = d.chat.seq();
    const others = Object.keys(bot.players).filter((n) => n !== bot.username);
    const partner = d.chat.partner();
    const speaker = partner && others.includes(partner) ? partner : others[0] ?? '';
    const live = bot.tasks.arbiter.tasks().filter((t) => !t.parentId && t.source !== 'reflex');
    const top = live[0];
    const p = bot.entity.position;
    const senses = d.senses, noticed = senses?.recent() ?? [];
    const observation = {
      woke_by: woke.map((e) => e.text),
      earlier: recent.filter((e) => !woke.includes(e)).map((e) => ({ ago_s: Math.round((t0 - e.at) / 1000), what: e.text })),
      ...(noticed.length ? { noticed } : {}),
      ...surroundings(bot),
      you: {
        name: bot.username, pos: [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)], facing: facingOf(bot.entity.yaw), health: Math.round(bot.health), food: bot.food,
        ...selfState(bot, senses),
        role: bot.role, mode: bot.tasks.playStyle, goal: goals.describe(),
        task: top ? d.describeTask(top) : null, task_for: top ? (top.source === 'player' ? top.requester ?? 'a player' : 'you') : null,
        inventory: inventory(bot),
      },
      players_online: others,
      in_sight: perceive(bot),
    };
    const places = d.places?.() ?? [];
    if (places.length) Object.assign(observation, { places });
    if (goals.recent.length) Object.assign(observation, { earlier_goals: goals.recent.slice(-3).map((g) => ({ goal: g.text, result: g.result, ended: ago(g.ended) })) });
    const about = [goals.current?.text ?? '', ...woke.map((e) => e.text)].join(' ');
    const known = d.skills?.relevant(about) ?? [], lessons = d.experience?.relevant(about) ?? [];
    if (known.length) Object.assign(observation, { known_skills: known });
    if (lessons.length) Object.assign(observation, { lessons });
    const plan = await d.gateway.decide(observation, { self: bot.username, speaker, players: others.filter((n) => n !== speaker), item: (raw) => acquirerFor(bot).canonical(raw), ...(d.skills ? { skill: d.skills.resolve } : {}), ...(d.view ? { view: d.view } : {}), ...(d.inspect ? { inspect: d.inspect } : {}), ...(d.world?.() ? { world: d.world()! } : {}) });
    if (!plan) return 'skipped';
    // a player spoke while it was thinking: their line decides what happens now
    if (d.chat.seq() !== seq0 || d.chat.busy()) { log('mind_stale', { ms: Date.now() - t0 }); return 'skipped'; }
    const change = goals.update(plan.goal, plan.why, plan.goalDone);
    const goal = goals.current?.text ?? null;
    const forPlayer = bot.tasks.arbiter.tasks().some((t) => !t.parentId && t.source === 'player');
    const actions = forPlayer ? [] : [...plan.actions];
    if (forPlayer && plan.actions.length) log('mind_deferred', { actions: plan.actions.map((a) => a.tool) });
    const ownBefore = bot.tasks.arbiter.find((t) => t.slot === d.ownSlot)?.id;
    // asking again for the own task that is already running would restart it: keep it going instead
    const key = JSON.stringify(actions);
    const same = ownBefore !== undefined && key === lastOwn;
    if (same) log('mind_same_task', { actions: actions.map((a) => a.tool) });
    // the same thing again right after it failed: refused, and it hears why (a small model loops otherwise)
    const recentFail = failed.get(key);
    if (recentFail && Date.now() - recentFail.at < RETRY_MS && !same) {
      log('mind_retry_refused', { actions: actions.map((a) => a.tool), reason: recentFail.reason });
      loop.wake({ kind: 'note', text: `not trying that again yet: it just failed (${recentFail.reason}); do something else`, silent: true });
      actions.length = 0;
    }
    const lines = actions.length && !same ? d.execute({ actions, rejected: plan.rejected }, true, goal ?? woke.map((e) => e.text).join('; ')) : [];
    if (actions.length && !same) lastOwn = JSON.stringify(actions);
    const ownAfter = bot.tasks.arbiter.find((t) => t.slot === d.ownSlot)?.id;
    for (const l of lines) if (/^I (can't|don't)/.test(l)) loop.wake({ kind: 'note', text: `couldn't do that: ${l}`, silent: true });
    // unprompted lines are rare: none within QUIET_MS of its last line, except greeting someone who just showed up
    // or news that can't wait (an urgent notice: someone at a player's base, an explosion; god:chat 2026-11-30 lost
    // "Tester, Faraway just broke some oak planks at your base" to this because it had said "sure" 15 s before)
    const greeting = woke.some((e) => (e.kind === 'sees' || e.kind === 'notice') && e.urgent);
    const reply = others.length && plan.reply && (greeting || Date.now() - d.lastSaid() >= QUIET_MS) ? plan.reply : null;
    if (plan.reply && !reply) log('mind_quiet', { reply: plan.reply });
    if (reply) d.say(reply);
    const acted = ownAfter !== ownBefore || (!same && actions.some((a) => a.tool === 'stop'));
    const outcome: Outcome = acted ? 'acted' : reply ? 'said' : 'nothing';
    const trigger = woke.find((e) => e.urgent) ?? woke[0]!;
    log('mind_decision', { woke: woke.map((e) => e.kind), wakeMs: Date.now() - trigger.at, modelMs: plan.ms, outcome, actions, rejected: plan.rejected.length, reply, goal, ...(change ? { goalChange: change.type, why: plan.why } : {}), lines });
    d.experience?.decision({ source: 'mind', trigger: woke.map((e) => e.text), observation, decision: { actions, reply, goal, ...(change ? { goal_change: change.type, why: plan.why } : {}), rejected: plan.rejected.length }, outcome }, ownAfter !== ownBefore ? ownAfter : undefined);
    return outcome;
  }

  return {
    loop,
    note: (text) => loop.wake({ kind: 'note', text, silent: true }),
    engaged: () => loop.engaged(),
    notice: (text, urgent = false) => wake({ kind: 'notice', text, urgent }),
    get goal() { return goals.current?.text ?? null; },
    goals,
    stop: () => {
      loop.stop();
      clearInterval(scanTimer);
      clearInterval(worldTimer);
      if (invTimer) clearTimeout(invTimer);
      bot.tasks.removeListener('damage', onHurt);
      if (hurtTimer) clearTimeout(hurtTimer);
      bot.tasks.arbiter.removeListener('task', onTask);
      bot.tasks.removeListener('respawned', onRespawned);
      bot.inventory.removeListener('updateSlot', onSlot);
      unwatch();
    },
  };
}
