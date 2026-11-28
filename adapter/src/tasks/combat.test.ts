import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { Arbiter, PRIORITY } from './arbiter.ts';
import { chooseTarget, CombatSkill, NO_PROGRESS_IGNORE_TICKS, NO_PROGRESS_TICKS, reachTo, sweepRisk, SLOT, ThreatReflex, type Threat } from './combat.ts';
import type { WorldView } from './goals.ts';
import { PLAY_STYLES, STYLES, playStyle } from '../playstyle.ts';

const z = (id: number, dist: number, over: Partial<Threat> = {}): Threat => ({ id, name: 'zombie', dist, dy: 0, visible: true, ...over });

test('target choice: nearest visible, keeps the current one unless another is clearly closer', () => {
  assert.equal(chooseTarget([z(1, 8), z(2, 5)], null, null)?.id, 2);
  assert.equal(chooseTarget([z(1, 6), z(2, 4)], 1, null)?.id, 1, 'hysteresis: 2 blocks closer is not enough to switch');
  assert.equal(chooseTarget([z(1, 9), z(2, 4)], 1, null)?.id, 2);
  assert.equal(chooseTarget([z(1, 14)], null, null), null, 'beyond engage range');
  const cr = (id: number, dist: number): Threat => ({ id, name: 'creeper', dist, dy: 0, visible: true });
  assert.equal(chooseTarget([z(1, 2), cr(2, 5.5)], 1, 1)?.id, 2, 'a creeper closing in preempts the zombie we are fighting');
  assert.equal(chooseTarget([z(1, 2), cr(2, 7.5)], 2, 1)?.id, 2, 'backing off from a creeper we hit: stay on it (no flip-flop with the zombie hitting us)');
  assert.equal(chooseTarget([z(1, 2), cr(2, 5.5)], 2, 1)?.id, 2, 'and the next tick too');
  assert.equal(chooseTarget([z(1, 2), cr(2, 9)], 2, null)?.id, 1, 'creeper well clear: the zombie comes next');
  assert.equal(chooseTarget([z(1, 14)], 1, null)?.id, 1, 'a current target is kept out to the disengage range');
  assert.equal(chooseTarget([z(1, 8, { visible: false })], null, null), null, 'occluded and not close');
  assert.equal(chooseTarget([z(1, 8, { visible: false })], null, 1)?.id, 1, 'it hurt us');
  assert.equal(chooseTarget([z(1, 14, { name: 'skeleton' })], null, null)?.id, 1, 'ranged mobs engage further out');
  assert.equal(chooseTarget([z(1, 5), z(2, 4.5, { name: 'creeper' })], 1, null)?.id, 2, 'a close creeper comes first');
  assert.equal(chooseTarget([z(1, 3)], null, null, new Set([1])), null, 'ignored after a failed fight');
  assert.equal(chooseTarget([z(1, 3, { dy: 9 })], null, null), null, 'far above or below');
  const sp = z(1, 3, { name: 'spider', passive: true });
  assert.equal(chooseTarget([sp], null, null), null, 'a spider in daylight is left alone');
  assert.equal(chooseTarget([sp], null, 1)?.id, 1, 'unless it hurt us');
  assert.equal(chooseTarget([sp], null, null, new Set(), 1)?.id, 1, 'or the player we guard');
});

test('target choice when guarding a player: mobs near them count, and so does what hurts them', () => {
  assert.equal(chooseTarget([z(1, 16)], null, null), null, 'companion: too far from us');
  assert.equal(chooseTarget([z(1, 16, { wardDist: 5 })], null, null)?.id, 1, 'bodyguard: close to the ward');
  assert.equal(chooseTarget([z(1, 6, { wardDist: 15 }), z(2, 9, { wardDist: 2 })], null, null)?.id, 2, 'the one about to reach the ward first');
  assert.equal(chooseTarget([z(1, 16, { wardDist: 6, visible: false })], null, null), null, 'occluded from us: not perceived');
  assert.equal(chooseTarget([z(1, 16, { wardDist: 6, visible: false })], null, null, new Set(), 1)?.id, 1, 'it hurt the ward');
  assert.equal(chooseTarget([z(1, 5, { wardDist: 6 }), z(2, 7, { wardDist: 5 })], null, null, new Set(), 2)?.id, 2, 'preferred like one that hurt us');
  assert.equal(chooseTarget([z(1, 3, { wardDist: 9 }), z(2, 10, { name: 'creeper', wardDist: 4 })], 1, null)?.id, 2, 'a creeper closing on the ward comes first');
});

function rig() {
  const w: WorldView = { agentId: 'a', pos: [0, 0, 0], food: 20, health: 20, inventory: {}, playerPos: () => null, entityPos: (id) => (alive.has(id) ? [3, 0, 0] : null) };
  const alive = new Set<number>([1, 2]);
  const arb = new Arbiter('a', () => w, () => ({ channels: ['move', 'look', 'hands'], start() {}, suspend() {}, cancel() {} }));
  const reflex = new ThreatReflex(arb);
  reflex.style = { ...playStyle('human'), reactionTicks: 0 }; // the logic under test, without the reaction delay
  return { arb, alive, reflex };
}

test('reaction time: a newly perceived mob is engaged reactionTicks later, per play style; one seen during a stop hold is already noticed', () => {
  const quiet = { health: 20, hurtBy: null, hurtRecently: false };
  const engagedAfter = (name: (typeof STYLES)[number]) => {
    const { arb, reflex } = rig();
    reflex.style = playStyle(name);
    for (let t = 1; t <= 20; t++) { reflex.tick({ ...quiet, threats: [z(1, 6)] }); if (arb.find((x) => x.slot === SLOT)) return t; }
    return null;
  };
  assert.deepEqual(STYLES.map(engagedAfter), STYLES.map((n) => PLAY_STYLES[n].reactionTicks + 1));
  assert.ok(PLAY_STYLES.human.reactionTicks > PLAY_STYLES.expert.reactionTicks && PLAY_STYLES.expert.reactionTicks > PLAY_STYLES.unrestrained.reactionTicks);
  // seen during a hold: when the hold ends it is fought at once, not after a fresh reaction
  const { arb, reflex } = rig();
  reflex.style = playStyle('human');
  reflex.hold(10);
  for (let t = 1; t < 10; t++) reflex.tick({ ...quiet, threats: [z(1, 6)] }); // hold(10) covers 9 ticks
  assert.equal(arb.find((x) => x.slot === SLOT), undefined);
  reflex.tick({ ...quiet, threats: [z(1, 6)] });
  assert.ok(arb.find((x) => x.slot === SLOT), 'engaged on the first tick after the hold');
  // a mob that leaves perception and comes back is noticed afresh
  arb.stop();
  reflex.tick({ ...quiet, threats: [] });
  reflex.tick({ ...quiet, threats: [z(1, 6)] });
  assert.equal(arb.find((x) => x.slot === SLOT), undefined);
});

test('play styles are parameter sets of one shape, and the camera only gets faster from Human to Unrestrained', () => {
  const keys = (o: object) => JSON.stringify(Object.keys(o).sort());
  for (const n of STYLES) assert.equal(keys(PLAY_STYLES[n]), keys(PLAY_STYLES.human), n);
  for (const k of ['normal', 'alert'] as const) {
    const [h, e, u] = STYLES.map((n) => PLAY_STYLES[n].camera[k]);
    assert.ok(h!.maxRate < e!.maxRate && e!.maxRate < u!.maxRate, k);
  }
});

test('threat reflex: one fight at a time, flees at low health, holds after stop except self-defence', () => {
  const { arb, alive, reflex } = rig();
  const quiet = { health: 20, hurtBy: null, hurtRecently: false };
  reflex.tick({ ...quiet, threats: [z(1, 6)] });
  reflex.tick({ ...quiet, threats: [z(1, 6)] });
  let t = arb.tasks().filter((x) => x.slot === SLOT);
  assert.equal(t.length, 1);
  assert.deepEqual(t[0]!.goal, { kind: 'defeat', entityId: 1, mob: 'zombie' });
  assert.equal(t[0]!.priority, PRIORITY.reflex + 5);
  // low health: the same mob becomes something to get away from, at safety priority
  reflex.tick({ ...quiet, health: 5, threats: [z(1, 3)] });
  t = arb.tasks().filter((x) => x.slot === SLOT);
  assert.equal(t.length, 1);
  assert.equal(t[0]!.goal.kind, 'away_from');
  assert.equal(t[0]!.priority, PRIORITY.safety);
  // health 8 is not yet recovered (hysteresis): still fleeing
  reflex.tick({ ...quiet, health: 8, threats: [z(1, 3)] });
  assert.equal(arb.find((x) => x.slot === SLOT)!.goal.kind, 'away_from');
  reflex.tick({ ...quiet, health: 12, threats: [z(1, 3)] });
  assert.equal(arb.find((x) => x.slot === SLOT)!.goal.kind, 'defeat');
  // the mob walks off: the fight is dropped
  reflex.tick({ ...quiet, threats: [z(1, 25)] });
  assert.equal(arb.find((x) => x.slot === SLOT), undefined);
  // stop: no new fight for the hold, unless it hurts us after the first second
  arb.stop(); reflex.hold(100);
  for (let i = 0; i < 25; i++) reflex.tick({ ...quiet, threats: [z(2, 4)] });
  assert.equal(arb.find((x) => x.slot === SLOT), undefined, 'held after stop');
  reflex.tick({ health: 20, hurtBy: 2, hurtRecently: true, threats: [z(2, 2)] });
  assert.equal(arb.find((x) => x.slot === SLOT)?.goal.kind, 'defeat', 'self-defence after 1 s');
  alive.delete(1);
});

test('a failed fight is not retried against the same mob straight away', () => {
  const { arb, reflex } = rig();
  const quiet = { health: 20, hurtBy: null, hurtRecently: false };
  reflex.tick({ ...quiet, threats: [z(1, 6)] });
  arb.tick();
  const t = arb.find((x) => x.slot === SLOT)!;
  arb.emit('task', { type: 'failed', task: { ...t, state: 'failed', reason: 'unreachable' } });
  arb.cancel(t.id);
  reflex.tick({ ...quiet, threats: [z(1, 6)] });
  assert.equal(arb.find((x) => x.slot === SLOT), undefined);
});

test('reach is measured eye to hitbox; sweep risk when a player stands by the target', () => {
  const ent = (x: number, y: number, z: number) => ({ position: new Vec3(x, y, z), width: 0.6, height: 1.95 }) as never;
  assert.ok(Math.abs(reachTo(new Vec3(0, 0, 0), ent(3.2, 0, 0)) - 2.9) < 1e-9);
  assert.ok(reachTo(new Vec3(0, 0, 0), ent(3.5, 0, 0)) > 2.95);
  assert.equal(sweepRisk({ x: 0, z: 0, width: 0.6 }, [{ x: 1.8, z: 0 }]), true);
  assert.equal(sweepRisk({ x: 0, z: 0, width: 0.6 }, [{ x: 1.6, z: 1.6 }]), true, 'the sweep zone is a box, corners included');
  assert.equal(sweepRisk({ x: 0, z: 0, width: 0.6 }, [{ x: 2.5, z: 0 }]), false);
});

test('a fight that gets no closer and lands no hit gives the body back, and that mob is left alone for a minute', () => {
  // a witch out of reach (on its hut, across water): locomotion neither arrives nor fails
  const witch = { id: 7, name: 'witch', type: 'hostile', position: new Vec3(6, 3, 0), width: 0.6, height: 1.95, metadata: [] };
  const bot = { entity: { position: new Vec3(0, 0, 0), yaw: 0 }, entities: { 7: witch }, heldItem: null, players: {}, inventory: { items: () => [] } } as never;
  const loco = { follow() {}, goTo() {}, stop() {}, on() {}, removeListener() {}, state: 'moving' };
  let failed = '';
  const skill = new CombatSkill(bot, loco as never, 7, 'fight', () => false);
  skill.start({ token: {} as never, done() {}, fail(r: string) { failed = r; } });
  for (let i = 0; i < NO_PROGRESS_TICKS; i++) skill.tick();
  assert.equal(failed, '', 'not yet');
  skill.tick(); skill.tick();
  assert.equal(failed, 'no_progress');

  const { arb, reflex } = rig();
  const quiet = { health: 20, hurtBy: null, hurtRecently: false };
  reflex.tick({ ...quiet, threats: [z(7, 6, { name: 'witch' })] });
  const t = arb.find((x) => x.slot === SLOT)!;
  arb.emit('task', { type: 'failed', task: { ...t, state: 'failed', reason: 'no_progress' } });
  arb.cancel(t.id);
  for (let i = 0; i < 300; i++) reflex.tick({ ...quiet, hurtBy: 7, hurtRecently: true, threats: [z(7, 6, { name: 'witch' })] });
  assert.equal(arb.find((x) => x.slot === SLOT), undefined, 'still left alone after 15 s, though it hurts us');
  for (let i = 0; i < NO_PROGRESS_IGNORE_TICKS; i++) reflex.tick({ ...quiet, threats: [z(7, 6, { name: 'witch' })] });
  assert.equal(arb.find((x) => x.slot === SLOT)?.goal.kind, 'defeat', 'engaged again after the minute');
});
