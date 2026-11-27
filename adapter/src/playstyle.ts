/**
 * Play-style profiles (A4, VISION "Gameplay modes"): Human, Expert and Unrestrained are parameter
 * sets read by the one execution path (camera, threat reaction, melee timing and aim, planning
 * budget, retreat threshold). Modes never fork the code: every consumer reads a field here, and a
 * profile is only data. One per agent (no process-wide current profile).
 *
 * Human is the default and keeps the tuned camera ("a hand on a mouse"), plus a human reaction
 * delay to a newly seen mob and a small lateness on full-charge swings. Expert is a strong player
 * within believable limits. Unrestrained drops the artificial limits that remain legitimate: an
 * instant camera, no reaction delay, exact timing and more planning time per tick. Legitimacy holds
 * in every mode: no profile touches packets, reach, commands or hidden information.
 */
export const STYLES = ['human', 'expert', 'unrestrained'] as const;
export type StyleName = (typeof STYLES)[number];

/** Spring constants for the yaw camera (motion.springStep): omega per tick, rad/tick limits. */
export interface CameraGains { omega: number; maxRate: number; maxAcc: number }

export interface PlayStyle {
  name: StyleName;
  /** camera while relaxed (travel, looking at people) and while alert (threats, someone just spoke) */
  camera: { normal: CameraGains; alert: CameraGains };
  /** ticks from a hostile mob first being perceived to it being a candidate target (reaction time) */
  reactionTicks: number;
  /** ticks after full attack charge before swinging (timing precision; 0 = on the tick) */
  swingLateTicks: number;
  /** largest yaw error (rad) at which a melee swing is taken (aim precision) */
  aimTolerance: number;
  /** planner search time per tick in ms, while moving and while standing (deliberation) */
  planBudgetMs: { moving: number; idle: number };
  /** retreat below this health, re-engage at `recoverHp` (risk) */
  retreatHp: number;
  recoverHp: number;
}

const DEG = Math.PI / 180;

export const PLAY_STYLES: Readonly<Record<StyleName, Readonly<PlayStyle>>> = {
  human: {
    name: 'human',
    // a 180-degree turn is within 20 degrees in 11 ticks relaxed, 8 alert (tuned in A1/A2)
    camera: { normal: { omega: 0.42, maxRate: 38 * DEG, maxAcc: 10 * DEG }, alert: { omega: 0.6, maxRate: 45 * DEG, maxAcc: 16 * DEG } },
    reactionTicks: 5, // ~250 ms, a typical visual reaction
    swingLateTicks: 2,
    aimTolerance: 40 * DEG,
    planBudgetMs: { moving: 6, idle: 18 },
    retreatHp: 6, recoverHp: 10,
  },
  expert: {
    name: 'expert',
    camera: { normal: { omega: 0.55, maxRate: 55 * DEG, maxAcc: 18 * DEG }, alert: { omega: 0.8, maxRate: 90 * DEG, maxAcc: 35 * DEG } },
    reactionTicks: 3, // ~150 ms, fast for a person
    swingLateTicks: 0,
    aimTolerance: 30 * DEG,
    planBudgetMs: { moving: 6, idle: 18 },
    retreatHp: 5, recoverHp: 9,
  },
  unrestrained: {
    name: 'unrestrained',
    // the spring settles any turn in one tick: an instant, exact camera (legitimate: clients send any yaw)
    camera: { normal: { omega: 1, maxRate: 180 * DEG, maxAcc: 180 * DEG }, alert: { omega: 1, maxRate: 180 * DEG, maxAcc: 180 * DEG } },
    reactionTicks: 0,
    swingLateTicks: 0,
    aimTolerance: 15 * DEG, // the camera is already on target; swing only when it is
    planBudgetMs: { moving: 10, idle: 25 },
    retreatHp: 4, recoverHp: 8,
  },
};

export const DEFAULT_STYLE: StyleName = 'human';

export function playStyle(name: StyleName = DEFAULT_STYLE): PlayStyle { return PLAY_STYLES[name]; }
