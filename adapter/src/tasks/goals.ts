/**
 * Goals: what the agent wants to be true, as plain data (persistable), separate from who does it
 * and how. A goal is complete when its predicate holds on the perceived world, never because a
 * skill "ran" (ARCHITECTURE "Intelligence architecture", foundation 1; "Multi-agent coordination"
 * rules 1-3).
 *
 * Kinds today are the ones slices S1-S2 need. A goal without a completion predicate (`follow`) is a
 * maintained goal: it runs until cancelled, superseded or failed. A `sequence` is decomposed by the
 * arbiter into one subgoal task per step, run in order; it is complete when each step's own
 * predicate has held in turn (the step index is part of the task record, so it persists).
 */

import { countOf } from './acquire.ts';
import type { Program } from '../act/program.ts';

export type AgentId = string;

export type GoalSpec =
  /** stay close to a player until told otherwise (maintained, never "complete") */
  | { kind: 'follow'; player: string; distance: number }
  /** mine alongside a player ("let's mine"): our own tunnel beside theirs, at their pace (maintained, never "complete") */
  | { kind: 'mine_with'; player: string }
  /** be within `distance` of a player (come here) */
  | { kind: 'near_player'; player: string; distance: number }
  /** be within `range` of a point (`xz`: only horizontal distance counts) */
  | { kind: 'at'; pos: [number, number, number]; range: number; xz?: boolean }
  /** food level at least this (0-20) */
  | { kind: 'fed'; atLeast: number }
  /** hold at least `count` of an item or of a family (`log`, `planks`: acquire.ts); a container or a region would make it a shared goal later */
  | { kind: 'have'; item: string; count: number }
  /** this mob is no longer a threat to us: dead or gone from what we perceive (`mob` is for logs and replies) */
  | { kind: 'defeat'; entityId: number; mob: string }
  /** at least `distance` from this entity (or it is gone): getting clear of a creeper, or of a fight at low health */
  | { kind: 'away_from'; entityId: number; mob: string; distance: number }
  /** run a validated behaviour program (act/program.ts); `label` says what it is for. Done when it ends with its own check met */
  /** `learn`: a model's program (or a learned skill's, `skill`), whose outcome the skill library keeps: the request it answers and the entity types it targets */
  | { kind: 'program'; program: Program; label: string; learn?: { line: string; skill: string | null; entities: Record<string, string> } }
  /** do these in order ("come here, then go to 10 64 20"); only the last step may be maintained */
  | { kind: 'sequence'; steps: StepGoal[] };

/** A goal that can be one step of a sequence (no nesting). */
export type StepGoal = Exclude<GoalSpec, { kind: 'sequence' }>;

/** Maintained goals never complete on their own, so nothing can come after one in a sequence. */
export function isMaintained(g: GoalSpec): boolean { return g.kind === 'follow' || g.kind === 'mine_with'; }

/** The goal a task is working on now: a sequence's current step, else the goal itself. */
export function currentStep(g: GoalSpec, step = 0): StepGoal | null {
  return g.kind === 'sequence' ? g.steps[step] ?? null : g;
}

/** What a goal predicate may read: only what this agent legitimately perceives. */
export interface WorldView {
  agentId: AgentId;
  pos: [number, number, number];
  food: number;
  health: number;
  /** item name -> count in this agent's inventory */
  inventory: Record<string, number>;
  /** a player's position if visible to us (an entity the server sent), else null */
  playerPos(name: string): [number, number, number] | null;
  /** a living entity's position if we perceive it, else null (dead, despawned or out of range) */
  entityPos(id: number): [number, number, number] | null;
}

/** true / false, or null when the goal has no completion predicate (maintained goals). */
export function isComplete(goal: GoalSpec, w: WorldView): boolean | null {
  switch (goal.kind) {
    case 'follow':
    case 'mine_with':
    case 'sequence': // completed by the arbiter, step by step
    case 'program': // the interpreter checks the program's own `check` when it ends
      return null;
    case 'near_player': {
      const p = w.playerPos(goal.player);
      return p !== null && dist(p, w.pos, false) <= goal.distance;
    }
    case 'at':
      return dist(goal.pos, w.pos, Boolean(goal.xz)) <= goal.range;
    case 'fed':
      return w.food >= goal.atLeast;
    case 'have':
      return countOf(w.inventory, goal.item) >= goal.count;
    case 'defeat':
      return w.entityPos(goal.entityId) === null;
    case 'away_from': {
      const p = w.entityPos(goal.entityId);
      return p === null || dist(p, w.pos, false) >= goal.distance;
    }
  }
}

/** Split a countable goal into independently completable parts ("64 logs" = 2 x 32): multi-agent rule 3. */
export function splitGoal(goal: GoalSpec, parts: number): GoalSpec[] {
  if (goal.kind !== 'have' || parts <= 1) return [goal];
  const base = Math.floor(goal.count / parts), rest = goal.count % parts;
  return Array.from({ length: parts }, (_, i) => ({ ...goal, count: base + (i < rest ? 1 : 0) })).filter((g) => g.count > 0);
}

export function describeGoal(g: GoalSpec): string {
  switch (g.kind) {
    case 'follow': return `follow ${g.player}`;
    case 'mine_with': return `mine with ${g.player}`;
    case 'near_player': return `go to ${g.player}`;
    case 'at': return `go to ${g.pos.map(Math.floor).join(' ')}`;
    case 'fed': return `eat (food >= ${g.atLeast})`;
    case 'have': return `have ${g.count} ${g.item}`;
    case 'defeat': return `fight the ${g.mob}`;
    case 'away_from': return `get away from the ${g.mob}`;
    case 'program': return g.label;
    case 'sequence': return g.steps.map(describeGoal).join(', then ');
  }
}

function dist(a: [number, number, number], b: [number, number, number], xz: boolean): number {
  return Math.hypot(a[0] - b[0], xz ? 0 : a[1] - b[1], a[2] - b[2]);
}
