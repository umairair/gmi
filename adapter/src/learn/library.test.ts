import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateProgram, type Program } from '../act/program.ts';
import { canonicalItem, knownItem, validateCall } from '../chat/tools.ts';
import { DEMOTE_STREAK, instantiate, SkillLibrary } from './library.ts';

const prog = (raw: unknown): Program => { const v = validateProgram(raw, { item: canonicalItem, exact: knownItem, players: ['Ana'] }); assert.ok(v.ok, v.ok ? '' : v.error); return v.value; };
// "put the wheat in that chest": validated as the model's program would be
const wheat = prog({
  body: [{ op: 'approach', target: { pos: [10, 64, 3] }, distance: 2.5 }, { op: 'open', pos: [10, 64, 3] }, { op: 'deposit', item: 'wheat', count: 'all' }, { op: 'close' }],
  check: { test: 'not', of: { test: 'has', item: 'wheat', count: 1 } },
});
const shear = prog({ body: [{ op: 'approach', target: { entity: 41 }, distance: 2 }, { op: 'interact', target: { entity: 41 }, item: 'shears' }], check: { test: 'has', item: 'white_wool', count: 1 } });
const learnWheat = (lib: SkillLibrary) => lib.learn({ name: 'Put wheat in chest', line: 'put the wheat in that chest', program: wheat, anchorBlock: 'chest', entities: {} });

test('skill library: learns a checked program and offers it for a request about the same thing', () => {
  const lib = new SkillLibrary('Alpha');
  learnWheat(lib);
  const [s] = lib.relevant('can you stash the wheat in the chest again');
  assert.equal(s?.name, 'put wheat in chest');
  assert.equal(s?.at, '10 64 3 (chest)');
  assert.equal(s?.record, '1/1 worked');
  assert.deepEqual(lib.relevant('follow me'), []);
});

test('skill library: the same program again is counted; a different one is a new version', () => {
  const lib = new SkillLibrary('Alpha');
  learnWheat(lib);
  learnWheat(lib);
  assert.equal(lib.get('put wheat in chest')?.version, 1);
  assert.equal(lib.get('put wheat in chest')?.ok, 2);
  lib.learn({ name: 'put wheat in chest', line: 'wheat in the chest', program: prog({ body: [{ op: 'open', pos: [10, 64, 3] }, { op: 'deposit', item: 'wheat', count: 'all' }] }), anchorBlock: 'chest', entities: {} });
  assert.equal(lib.get('put wheat in chest')?.version, 2);
  assert.equal(lib.size, 1);
});

test('skill library: a skill moves with at and targets the nearest entity of the type it learned', () => {
  const lib = new SkillLibrary('Alpha');
  const s = learnWheat(lib);
  const moved = instantiate(s, [20, 65, 0], () => null);
  assert.deepEqual((moved.body[0] as { target: { pos: number[] } }).target.pos, [20, 65, 0]);
  assert.deepEqual((moved.body[1] as { pos: number[] }).pos, [20, 65, 0]);
  assert.deepEqual((wheat.body[1] as { pos: number[] }).pos, [10, 64, 3], 'the saved program is not changed');
  assert.deepEqual(instantiate(s, null, () => null), wheat);
  const sheep = lib.learn({ name: 'shear the sheep', line: 'shear that sheep', program: shear, anchorBlock: null, entities: { 41: 'sheep' } });
  const now = instantiate(sheep, null, (type) => (type === 'sheep' ? 97 : null));
  assert.deepEqual((now.body[1] as { target: unknown }).target, { entity: 97 });
  assert.throws(() => instantiate(sheep, null, () => null), /no sheep in sight/);
});

test('skill library: a skill that keeps failing is demoted and no longer offered; a new working program brings it back', () => {
  const lib = new SkillLibrary('Alpha');
  learnWheat(lib);
  lib.outcome('put wheat in chest', true);
  for (let i = 0; i < DEMOTE_STREAK; i++) lib.outcome('put wheat in chest', false, 'no_container');
  assert.equal(lib.get('put wheat in chest')?.status, 'demoted');
  assert.deepEqual(lib.relevant('put the wheat in the chest'), []);
  lib.learn({ name: 'put wheat in chest', line: 'put the wheat in that chest', program: prog({ body: [{ op: 'open', pos: [12, 64, 3] }, { op: 'deposit', item: 'wheat', count: 'all' }] }), anchorBlock: 'barrel', entities: {} });
  assert.equal(lib.get('put wheat in chest')?.status, 'active');
  assert.equal(lib.get('put wheat in chest')?.version, 2);
});

test('skill library: kept in its file across restarts, one per agent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'skills-'));
  try {
    const file = join(dir, 'Alpha', 'skills.json');
    learnWheat(new SkillLibrary('Alpha', file));
    const again = new SkillLibrary('Alpha', file);
    assert.equal(again.get('put wheat in chest')?.line, 'put the wheat in that chest');
    assert.equal(new SkillLibrary('Ash', join(dir, 'Ash', 'skills.json')).size, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('skill step: validated into a run of the learned program, moved and checked again; unknown or demoted skills refused', () => {
  const lib = new SkillLibrary('Alpha');
  learnWheat(lib);
  const ctx = {
    self: 'Alpha', speaker: 'Ana', players: [],
    skill: (name: string, at: [number, number, number] | null) => { const s = lib.get(name); return !s ? 'no skill' : s.status === 'demoted' ? 'demoted' : { name: s.name, program: instantiate(s, at, () => null) }; },
  };
  const v = validateCall({ name: 'skill', args: { name: 'put wheat in chest', at: [11, 64, 3] } }, ctx);
  assert.ok(v.ok, v.ok ? '' : v.error);
  assert.equal(v.action.tool, 'run');
  const a = v.action.args as { program: Program; skill?: string };
  assert.equal(a.skill, 'put wheat in chest');
  assert.deepEqual((a.program.body[1] as { pos: number[] }).pos, [11, 64, 3]);
  assert.deepEqual(a.program.check, wheat.check);
  assert.equal(validateCall({ name: 'skill', args: { name: 'fly to the moon', at: null } }, ctx).ok, false);
  assert.equal(validateCall({ name: 'skill', args: { name: 'put wheat in chest', at: [0, 999, 0] } }, ctx).ok, false);
  assert.equal(validateCall({ name: 'skill', args: { name: 'put wheat in chest', at: null } }, { self: 'Alpha', speaker: 'Ana', players: [] }).ok, false);
});
