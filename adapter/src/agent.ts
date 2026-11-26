/**
 * The agent: joins, answers chat, comes to / follows the speaker, goes to coordinates.
 * One action owner: all movement goes through the locomotion controller, which owns the movement
 * keys and camera; a new intent replaces the old one, so stale goals cannot fight new ones.
 *
 * LOCO=baseline selects the stock mineflayer-pathfinder executor for side-by-side comparison.
 */
import mineflayer, { type Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { parseIntent, type Intent } from './commands.ts';
import { Locomotion } from './locomotion/controller.ts';
import { BaselineLocomotion } from './locomotion/baseline.ts';

export interface AgentOptions {
  host: string;
  port: number;
  username: string;
  version: string;
  locomotion?: 'ours' | 'baseline';
  log?: (event: string, data?: Record<string, unknown>) => void;
}

export type Mover = Locomotion | BaselineLocomotion;
export type AgentBot = Bot & { locomotion: Mover };

const FAIL_LINES: Record<string, string> = {
  no_path: "I can't find a way there",
  unreachable: "I can't get any closer to that",
  blocked: "something's blocking the way",
  stuck: "I'm stuck, give me a hand?",
  target_lost: 'I lost sight of you',
  died: 'ugh, I died',
  internal_error: 'something went wrong with my movement, stopping',
};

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
    bot.locomotion.on('failed', (reason: string) => {
      log('move_failed', { reason });
      say(FAIL_LINES[reason] ?? `I can't make it (${reason})`);
    });
    log('spawn', { pos: bot.entity.position.toArray().map(Math.round), locomotion: kind });
  });

  const say = (msg: string) => { bot.chat(msg); log('say', { message: msg }); };
  const lastGreet = new Map<string, number>();

  function handle(username: string, intent: Intent) {
    const speaker = bot.players[username]?.entity;
    const loco = bot.locomotion;
    if (!loco) return;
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
        loco.stop();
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
        if (intent.kind === 'come') {
          loco.approach(speaker, { distance: 2.6 });
          say('on my way');
        } else {
          loco.follow(speaker, { distance: 3 });
          say('right behind you');
        }
        log('goal', { kind: intent.kind, target: username });
        return;
      case 'goto':
        if (intent.y === null) {
          loco.goTo(new Vec3(intent.x + 0.5, bot.entity.position.y, intent.z + 0.5), { range: 1.2, xz: true });
        } else {
          loco.goTo(new Vec3(intent.x + 0.5, intent.y, intent.z + 0.5), { range: 1 });
        }
        say(`heading to ${intent.x}${intent.y === null ? '' : ' ' + intent.y} ${intent.z}`);
        log('goal', { ...intent });
        return;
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
