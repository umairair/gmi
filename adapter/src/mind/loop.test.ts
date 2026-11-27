import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MindLoop, type MindEvent, type MindTimers, type Outcome } from './loop.ts';

/** a manual clock: `advance` fires due timers in order */
function fakeTimers() {
  let now = 0, seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const t: MindTimers = {
    now: () => now,
    setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (h) => { timers.delete(h as number); },
  };
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      for (let i = 0; i < 5; i++) await Promise.resolve();
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      timers.delete(next[0]);
      now = next[1].at;
      next[1].fn();
      for (let i = 0; i < 5; i++) await Promise.resolve();
    }
    now = end;
  };
  return { t, advance };
}

function setup(answer: (woke: readonly MindEvent[]) => Outcome = () => 'acted', o: Partial<ConstructorParameters<typeof MindLoop>[0]> = {}) {
  const { t, advance } = fakeTimers();
  const calls: Array<{ at: number; kinds: string[] }> = [];
  const loop = new MindLoop({ timers: t, debounceMs: 200, minGapMs: 1500, timerMs: 10_000, maxTimerMs: 80_000, decide: async (woke) => { calls.push({ at: t.now(), kinds: woke.map((e) => e.kind) }); return answer(woke); }, ...o });
  return { loop, calls, advance };
}

test('a burst of events is one decision, after the debounce', async () => {
  const { loop, calls, advance } = setup();
  loop.wake({ kind: 'sees', text: 'Tester in sight', urgent: true });
  await advance(50);
  loop.wake({ kind: 'hurt', text: 'hurt', urgent: true });
  await advance(500);
  assert.deepEqual(calls, [{ at: 200, kinds: ['sees', 'hurt'] }]);
});

test('decisions are at least minGap apart', async () => {
  const { loop, calls, advance } = setup();
  loop.wake({ kind: 'hurt', text: 'a', urgent: true });
  await advance(300);
  loop.wake({ kind: 'hurt', text: 'b', urgent: true });
  await advance(3000);
  assert.deepEqual(calls.map((c) => c.at), [200, 1700]);
});

test('its own timer wakes it when nothing happens', async () => {
  const { calls, advance } = setup();
  await advance(10_000);
  assert.deepEqual(calls, [{ at: 10_000, kinds: ['timer'] }]);
});

test('doing nothing repeatedly goes quiet: minor events wait, the timer backs off, urgent events still wake', async () => {
  const { loop, calls, advance } = setup(() => 'nothing');
  for (let i = 0; i < 3; i++) await advance(10_000); // three timer wake-ups, all nothing
  assert.equal(calls.length, 3);
  assert.equal(loop.quiet, true);
  assert.equal(loop.timerPeriod, 20_000);
  loop.wake({ kind: 'inventory', text: '+1 dirt' });
  await advance(5_000);
  assert.equal(calls.length, 3, 'a minor event does not wake a quiet mind');
  loop.wake({ kind: 'sees', text: 'Tester in sight', urgent: true });
  await advance(300);
  assert.deepEqual(calls[3]!.kinds, ['inventory', 'sees'], 'the minor event rides along with the next wake-up');
  assert.equal(loop.timerPeriod, 40_000, 'doubled again by the fourth do-nothing decision');
  await advance(39_000);
  assert.equal(calls.length, 4);
  await advance(2_000);
  assert.equal(calls.length, 5, 'next timer 40 s after the last decision');
});

test('acting resets the back-off', async () => {
  let answer: Outcome = 'nothing';
  const { loop, advance } = setup(() => answer);
  for (let i = 0; i < 4; i++) await advance(80_000);
  assert.ok(loop.timerPeriod > 10_000);
  answer = 'acted';
  loop.wake({ kind: 'task_done', text: 'done', urgent: true });
  await advance(300);
  assert.equal(loop.nothingStreak, 0);
  assert.equal(loop.timerPeriod, 10_000);
});

test('one call in flight; events during it are handled after it', async () => {
  let release!: () => void;
  const { t, advance } = fakeTimers();
  const calls: string[][] = [];
  const loop = new MindLoop({ timers: t, decide: async (woke) => { calls.push(woke.map((e) => e.text)); if (calls.length === 1) await new Promise<void>((r) => { release = r; }); return 'acted'; } });
  loop.wake({ kind: 'hurt', text: 'a', urgent: true });
  await advance(300);
  loop.wake({ kind: 'hurt', text: 'b', urgent: true });
  await advance(5_000);
  assert.deepEqual(calls, [['a']]);
  release();
  await advance(5_000);
  assert.deepEqual(calls, [['a'], ['b']]);
});

test('silent events are context, not wake-ups; recent keeps the last few', async () => {
  const { loop, calls, advance } = setup(() => 'acted', { recentMax: 3 });
  for (const s of ['1', '2', '3', '4']) loop.wake({ kind: 'note', text: s, silent: true });
  await advance(5_000);
  assert.equal(calls.length, 0);
  assert.deepEqual(loop.recent.map((e) => e.text), ['2', '3', '4']);
});
