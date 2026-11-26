/**
 * Mineflayer baseline agent: joins, answers chat, comes to / follows the speaker.
 * One action owner: every movement goes through setMovement(), which replaces the
 * pathfinder goal, so stale goals cannot fight new ones.
 */
import mineflayer, { type Bot } from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import { parseIntent, type Intent } from './commands.ts';

const { pathfinder, Movements, goals } = pathfinderPkg;

export interface AgentOptions {
  host: string;
  port: number;
  username: string;
  version: string;
  log?: (event: string, data?: Record<string, unknown>) => void;
}

export function createAgent(opts: AgentOptions): Bot {
  const log = opts.log ?? ((event, data) => console.log(JSON.stringify({ t: Date.now(), event, ...data })));
  const bot = mineflayer.createBot({
    host: opts.host,
    port: opts.port,
    username: opts.username,
    version: opts.version,
    auth: 'offline',
  });
  bot.loadPlugin(pathfinder);

  bot.once('spawn', () => {
    const movements = new Movements(bot);
    movements.allowSprinting = true;
    movements.canDig = false; // don't grief the world while following
    bot.pathfinder.setMovements(movements);
    log('spawn', { pos: bot.entity.position.toArray().map(Math.round) });
  });

  const say = (msg: string) => bot.chat(msg);

  function handle(username: string, intent: Intent) {
    const speaker = bot.players[username]?.entity;
    switch (intent.kind) {
      case 'greet':
        say(`hey ${username}`);
        return;
      case 'stop':
        bot.pathfinder.setGoal(null);
        bot.clearControlStates();
        say('ok, stopping');
        return;
      case 'come':
      case 'follow':
        if (!speaker) {
          say(`I can't see you from here, ${username}. Send me coords?`);
          return;
        }
        if (intent.kind === 'come') {
          const p = speaker.position;
          bot.pathfinder.setGoal(new goals.GoalNear(p.x, p.y, p.z, 2));
          say('on my way');
        } else {
          bot.pathfinder.setGoal(new goals.GoalFollow(speaker, 3), true);
          say('right behind you');
        }
        log('goal', { kind: intent.kind, target: username });
        return;
      case 'goto':
        bot.pathfinder.setGoal(
          intent.y === null ? new goals.GoalXZ(intent.x, intent.z) : new goals.GoalNear(intent.x, intent.y, intent.z, 1),
        );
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

  bot.on('goal_reached', () => {
    log('goal_reached', { pos: bot.entity.position.toArray().map(Math.round) });
    const nearest = bot.nearestEntity((e) => e.type === 'player');
    if (nearest) void bot.lookAt(nearest.position.offset(0, nearest.height, 0));
  });
  bot.on('path_update', (r) => {
    if (r.status === 'noPath') log('no_path', {});
  });
  bot.on('kicked', (reason) => log('kicked', { reason: String(reason) }));
  bot.on('error', (err) => log('error', { message: err.message }));
  bot.on('end', (reason) => log('end', { reason }));
  return bot;
}
