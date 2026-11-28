import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendSteer, cancelSteer, DEFAULT_CONFIG, effectiveConfig, flagsSet, hasFlag, markSteerDelivered, pendingSteers, runnerPaths,
  setFlag, steerPromptBlock, steerViews, takeFlag, validateConfig, type SteerMessage,
} from './runner-control.ts';

const withRoot = (fn: (root: string) => void) => {
  const root = mkdtempSync(join(tmpdir(), 'runner-control-'));
  try { fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
};

test('config: valid overrides kept, bad values and unknown keys rejected', () => {
  assert.deepEqual(validateConfig({ model: 'claude-sonnet-5-5', effort: 'medium', reviewEvery: 0, maxFailures: 5 }),
    { overrides: { model: 'claude-sonnet-5-5', effort: 'medium', reviewEvery: 0, maxFailures: 5 }, rejected: [] });
  const r = validateConfig({ model: 'gpt-9', effort: 'huge', sessionTimeoutMin: 5, idleTimeoutMin: 7.5, stuckThreshold: '3', colour: 'red' });
  assert.deepEqual(r.overrides, {});
  assert.equal(r.rejected.length, 6);
  assert.deepEqual(validateConfig(undefined), { overrides: {}, rejected: [] });
  assert.deepEqual(validateConfig('x').rejected, ['not an object']);
});

test('effective config: defaults <- env <- config.json, a broken file ignored', () => withRoot((root) => {
  const p = runnerPaths(root);
  assert.deepEqual(effectiveConfig(p, {}), DEFAULT_CONFIG);
  setFlag(p, 'stop', false); // creates the dir
  writeFileSync(p.config, JSON.stringify({ effort: 'max', reviewEvery: 2, bogus: 1 }));
  const c = effectiveConfig(p, { RUNNER_REVIEW_EVERY: '7', RUNNER_IDLE_TIMEOUT_MIN: '0.5' });
  assert.deepEqual([c.effort, c.reviewEvery, c.idleTimeoutMin, c.model], ['max', 2, 0.5, DEFAULT_CONFIG.model]);
  writeFileSync(p.config, '{not json');
  assert.deepEqual(effectiveConfig(p, {}), DEFAULT_CONFIG);
}));

test('flags: persistent ones stay, one-shots are taken once', () => withRoot((root) => {
  const p = runnerPaths(root);
  assert.equal(takeFlag(p, 'abort'), false);
  setFlag(p, 'pause'); setFlag(p, 'abort');
  assert.deepEqual(Object.entries(flagsSet(p)).filter(([, v]) => v).map(([k]) => k), ['pause', 'abort']);
  assert.equal(takeFlag(p, 'abort'), true);
  assert.equal(takeFlag(p, 'abort'), false);
  assert.equal(hasFlag(p, 'pause'), true);
  setFlag(p, 'pause', false); setFlag(p, 'pause', false);
  assert.equal(hasFlag(p, 'pause'), false);
}));

test('steering: pending, cancelled and delivered views; delivery beats a late cancel', () => {
  const m = (id: string, target: SteerMessage['target'] = 'next'): SteerMessage => ({ id, at: '2026-11-27T10:00:00.000Z', text: `t${id}`, target, source: 'dashboard' });
  const v = steerViews([m('a'), m('b', 'now'), m('c'), { id: 'b', at: 'x', cancelled: true }, { id: 'c', at: 'x', cancelled: true }],
    [{ id: 'c', at: 'y', how: 'live', session: 's1' }, { id: 'a', at: 'y', how: 'prompt', session: 's1' }]);
  assert.deepEqual(v.map((x) => [x.id, x.status, x.delivery?.how]), [['a', 'delivered', 'prompt'], ['b', 'cancelled', undefined], ['c', 'delivered', 'live']]);
  assert.equal(steerPromptBlock([]), null);
  assert.match(steerPromptBlock([m('a')]) ?? '', /Founder steering[\s\S]*\(2026-11-27 10:00 UTC\) ta/);
});

test('steering files: append, cancel, deliver, pending by target', () => withRoot((root) => {
  const p = runnerPaths(root);
  assert.throws(() => appendSteer(p, '  \n ', 'next'), /empty/);
  const a = appendSteer(p, ' go left\r\n', 'now', 'cli'), b = appendSteer(p, 'go right', 'next'), c = appendSteer(p, 'never mind', 'next');
  assert.equal(a.text, 'go left');
  cancelSteer(p, c.id);
  assert.deepEqual(pendingSteers(p).map((x) => x.id), [a.id, b.id]);
  assert.deepEqual(pendingSteers(p, 'now').map((x) => x.id), [a.id]);
  markSteerDelivered(p, { id: a.id, at: new Date().toISOString(), how: 'live', session: 's' });
  assert.deepEqual(pendingSteers(p).map((x) => x.id), [b.id]);
}));
