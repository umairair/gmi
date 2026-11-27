/**
 * What changes under a running request that a player would stop and think about (ROADMAP A11
 * "Adapts mid-plan"): a hostile comes into sight, night falls, it gets badly hurt, the tool in its
 * hand breaks. The agent's own tasks hear these through the mind's wake-ups (mind/wire.ts); this
 * watches while a player's request runs, so the model can keep, change or drop it (agent.ts
 * `adapt`). A target that disappears fails the program's step instead, which the one replan covers.
 */
import type { Bot } from 'mineflayer';
import type { Item } from 'prismarine-item';
import { perceive } from '../act/perceive.ts';
import { direction, usesLeft } from '../act/senses.ts';

export type ChangeKind = 'hostile' | 'night' | 'hurt' | 'tool';

const HOSTILE = new Set(['hostile']);
const HOSTILE_RANGE = 16, HURT_AT = 10;

/** night by the sky (sunset to sunrise), from the world time the server sends everyone */
export const isNight = (bot: Bot) => { const t = bot.time?.timeOfDay ?? 6000; return t >= 12_542 && t < 23_460; };

/**
 * Calls `onChange` while `active()` (a player's request is running) when one of the changes happens;
 * the caller decides which are new for that request. Returns a function that stops watching.
 */
export function watchChanges(bot: Bot, active: () => boolean, onChange: (kind: ChangeKind, what: string) => void): () => void {
  let night = isNight(bot);
  const tick = () => {
    if (!bot.entity) return;
    const n = isNight(bot), fell = n && !night;
    night = n;
    if (!active()) return;
    if (fell) onChange('night', 'the sun set: night is falling and hostile mobs will spawn');
    const h = perceive(bot, { blocks: false, kinds: HOSTILE, range: HOSTILE_RANGE, max: 3 }).entities[0];
    const e = h && bot.entities[h.id];
    if (h && e) onChange('hostile', `a hostile ${h.type.replace(/_/g, ' ')} came into sight, ${direction(bot.entity.position, e.position)}`);
  };
  const timer = setInterval(tick, 1000);
  // the health update, not the hurt animation: that arrives first, while health still reads as before
  let health = bot.health ?? 20;
  const onHealth = () => {
    const was = health;
    health = bot.health;
    if (health < was && health <= HURT_AT && health > 0 && active()) onChange('hurt', `you got hurt: health ${Math.round(health)}/20, food ${bot.food}/20`);
  };
  const onSlot = (slot: number, old: Item | null, now: Item | null) => {
    if (!old || (now && now.name === old.name) || slot !== bot.quickBarSlot + 36 || !active()) return;
    const left = usesLeft(old);
    if (left && left.n <= 2) onChange('tool', `the ${old.name.replace(/_/g, ' ')} in your hand broke`);
  };
  bot.on('health', onHealth);
  bot.inventory.on('updateSlot', onSlot as never);
  return () => { clearInterval(timer); bot.removeListener('health', onHealth); bot.inventory.removeListener('updateSlot', onSlot as never); };
}
