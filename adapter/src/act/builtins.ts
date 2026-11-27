/**
 * Errands written as programs over the primitives (no new skill code): handing items to a player
 * and putting items into or taking them out of a container. The same programs a model could write.
 */
import type { Count, Program, Vec } from './program.ts';

const program = (body: Program['body'], maxTicks = 1200): Program => ({ body, maxTicks, check: null });

/** Walk up to the player, look at them and throw the items at their feet. */
export function giveProgram(player: string, item: string, count: Count): Program {
  return program([
    { op: 'approach', target: { player }, distance: 2.5 },
    { op: 'look', at: { player } },
    { op: 'drop', item, count, to: { player } },
    { op: 'wait', ticks: 10 },
  ]);
}

/** Walk to the container, open it, move the items, close it. */
export function chestProgram(dir: 'deposit' | 'withdraw', pos: Vec, item: string, count: Count): Program {
  return program([
    { op: 'approach', target: { pos }, distance: 2.5 },
    { op: 'open', pos },
    { op: dir, item, count },
    { op: 'close' },
  ]);
}
