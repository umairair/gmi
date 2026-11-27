/**
 * The agent: joins, answers chat, comes to / follows the speaker, goes to coordinates, eats.
 * Chat requests become goals in the task arbiter (`tasks/`), which grants controls per tick by
 * priority (reflexes such as eating interrupt a follow, then it resumes). All movement still goes
 * through the locomotion controller, the only writer of movement keys and camera.
 *
 * LOCO=baseline selects the stock mineflayer-pathfinder executor for side-by-side comparison.
 */
import mineflayer, { type Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { parseIntent, type Intent } from './commands.ts';
import { Locomotion } from './locomotion/controller.ts';
import { BaselineLocomotion } from './locomotion/baseline.ts';
import { TaskRuntime, type RespawnEvent } from './tasks/runtime.ts';
import type { TaskEvent } from './tasks/arbiter.ts';
import { describeGoal } from './tasks/goals.ts';

export interface AgentOptions {
  host: string;
  port: number;
  username: string;
  version: string;
  locomotion?: 'ours' | 'baseline';
  log?: (event: string, data?: Record<string, unknown>) => void;
}

export type Mover = Locomotion | BaselineLocomotion;
export type AgentBot = Bot & { locomotion: Mover; tasks: TaskRuntime };

const FAIL_LINES: Record<string, string> = {
  no_path: "I can't find a way there",
  unreachable: "I can't get any closer to that",
  blocked: "something's blocking the way",
  stuck: "I'm stuck, give me a hand?",
  target_lost: 'I lost sight of you',
  died: 'ugh, I died',
  internal_error: 'something went wrong with my movement, stopping',
  goal_unmet: "I keep missing you, I'll stop here",
  no_skill: "I don't know how to do that yet",
};

const CAUSES: Record<string, string> = { lava: 'burned in lava', drowning: 'drowned' };

/** One short line after a respawn: what killed us, where our things are, and what happens now. */
export function respawnLine(e: RespawnEvent): string {
  const how = e.cause ? CAUSES[e.cause] ?? `died to a ${e.cause.replace(/_/g, ' ')}` : 'I died';
  const head = `ugh, ${how} (my stuff's at ${e.pos.join(' ')})`;
  const t = e.resumed.find((r) => r.source === 'player');
  if (t) {
    const g = t.goal;
    if (g.kind === 'follow' || g.kind === 'near_player') return `${head}. Coming back to you`;
    if (g.kind === 'at') return `${head}. Heading back to ${Math.floor(g.pos[0])} ${Math.floor(g.pos[2])}`;
    return `${head}. Picking up where I left off`;
  }
  const a = e.abandoned.find((x) => x.task.source === 'player');
  if (a?.reason === 'cant_see_player') return `${head}. I respawned somewhere I can't see you, send me coords?`;
  if (a?.reason === 'died_again') return `${head}. That's twice, I'm giving that one up`;
  return head;
}

export function createAgent(opts: AgentOptions): AgentBot {
  const log = opts.log ?? ((event, data) => console.log(JSON.stringify({ t: Date.now(), event, ...data })));
  const bot = mineflayer.createBot({
    host: opts.host,
    port: opts.port,
    username: opts.username,
    version: opts.version,
    auth: 'offline',
  }) as AgentBot;
  const kind = opts.locomotion ?? (process.env.LOCO === 'baseline' ? 'baseline' : 'ours');

  bot.once('spawn', () => {
    bot.locomotion = kind === 'baseline' ? new BaselineLocomotion(bot) : new Locomotion(bot);
    bot.locomotion.on('arrived', () => log('arrived', { pos: bot.entity.position.toArray().map(Math.round) }));
    bot.tasks = new TaskRuntime(bot, bot.locomotion);
    bot.tasks.arbiter.on('task', (e: TaskEvent) => {
      log('task', { type: e.type, id: e.task.id, goal: describeGoal(e.task.goal), reason: e.task.reason, by: e.by });
      if (e.type === 'failed' && e.task.source === 'player') {
        const reason = e.task.reason ?? 'unknown';
        say(FAIL_LINES[reason] ?? `I can't make it (${reason})`);
      }
    });
    bot.tasks.on('died', (e) => log('died', e));
    bot.tasks.on('respawned', (e: RespawnEvent) => {
      log('respawned', { cause: e.cause, pos: e.pos, resumed: e.resumed.map((t) => t.id), abandoned: e.abandoned.map((a) => `${a.task.id}:${a.reason}`) });
      say(respawnLine(e));
    });
    log('spawn', { pos: bot.entity.position.toArray().map(Math.round), locomotion: kind });
  });

  const say = (msg: string) => { bot.chat(msg); log('say', { message: msg }); };
  const lastGreet = new Map<string, number>();

  function handle(username: string, intent: Intent) {
    const speaker = bot.players[username]?.entity;
    const loco = bot.locomotion;
    const tasks = bot.tasks;
    if (!loco || !tasks) return;
    const directive = { slot: 'directive', requester: username };
    switch (intent.kind) {
      case 'greet': {
        // answer a greeting once; greeted again soon after, just look at them (no echo)
        const now = Date.now();
        if (now - (lastGreet.get(username) ?? 0) > 30_000) say(`hey ${username}`);
        lastGreet.set(username, now);
        if (speaker) loco.attend(speaker);
        return;
      }
      case 'stop':
        tasks.nextGeneration();
        tasks.stop();
        if (speaker) loco.attend(speaker);
        say('ok, stopping');
        return;
      case 'come':
      case 'follow':
        if (!speaker) {
          // only entities the server sends us are visible; no peeking at far-away positions
          say(`I can't see you from here, ${username}. Send me coords?`);
          return;
        }
        tasks.nextGeneration();
        if (intent.kind === 'come') {
          tasks.arbiter.submit({ kind: 'near_player', player: username, distance: 3.6 }, directive);
          say('on my way');
        } else {
          tasks.arbiter.submit({ kind: 'follow', player: username, distance: 3 }, directive);
          say('right behind you');
        }
        log('goal', { kind: intent.kind, target: username });
        return;
      case 'goto': {
        tasks.nextGeneration();
        const pos: [number, number, number] = [intent.x + 0.5, intent.y ?? bot.entity.position.y, intent.z + 0.5];
        tasks.arbiter.submit({ kind: 'at', pos, range: intent.y === null ? 1.6 : 1.4, xz: intent.y === null }, directive);
        say(`heading to ${intent.x}${intent.y === null ? '' : ' ' + intent.y} ${intent.z}`);
        log('goal', { ...intent });
        return;
      }
    }
  }

  bot.on('chat', (username, message) => {
    if (username === bot.username) return;
    log('chat', { from: username, message });
    const intent = parseIntent(message);
    if (intent) handle(username, intent);
  });

  bot.on('kicked', (reason) => {
    const text = typeof reason === 'string' ? reason : JSON.stringify(reason);
    log('kicked', { reason: text });
    if (text.includes('duplicate_login')) console.error(`${opts.username} was disconnected because another copy of the bot logged in with the same name (only one "npm run bot" at a time).`);
  });
  bot.on('error', (err) => log('error', { message: err.message }));
  bot.on('end', (reason) => log('end', { reason }));
  return bot;
}
