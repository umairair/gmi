/**
 * Errands written as programs over the primitives (no new skill code): handing items to a player
 * and putting items into or taking them out of a container. The same programs a model could write.
 */
import type { Count, Program, Vec } from './program.ts';

const program = (body: Program['body'], maxTicks = 1200): Program => ({ body, maxTicks, check: null });

/**
 * Walk up to the player, look at them, throw the items at their feet and step back, so that when
 * the 2 s pickup delay ends they are nearer the items than we are (standing close, we took our own
 * throw back about half the time: smoke chat_give, 2026-11-27).
 */
export function giveProgram(player: string, item: string, count: Count): Program {
  return program([
    { op: 'approach', target: { player }, distance: 2.5 },
    { op: 'look', at: { player } },
    { op: 'drop', item, count, to: { player } },
    { op: 'keys', keys: ['back'], ticks: 8 },
    { op: 'look', at: { player } },
    { op: 'wait', ticks: 30 },
  ]);
}

/** Walk to the container, open it, move the items, close it. */
/** `fuel`: a furnace loaded with something to cook gets fuel too, if its fuel slot is empty (a player loading a smoker fuels it) */
export function chestProgram(dir: 'deposit' | 'withdraw', pos: Vec, item: string, count: Count, fuel = false): Program {
  return program([
    { op: 'approach', target: { pos }, distance: 2.5 },
    { op: 'open', pos },
    { op: dir, item, count },
    ...(fuel ? [{ op: 'fuel' as const }] : []),
    { op: 'close', pos: null },
  ]);
}
