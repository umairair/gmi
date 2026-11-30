import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorldMod, worldNews, type WorldEvent } from './god.ts';

test('world mod discovery matches the local game server, with an explicit override for other servers', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gmi-world-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'gmi-world.json'), JSON.stringify({ port: 25591, token: 'test-token' }));
  writeFileSync(join(dir, 'server.properties'), 'server-port=25566\n');
  const env = { MC_SERVER_DIR: dir };
  assert.equal(WorldMod.fromEnv(env, { host: '127.0.0.1', port: 25566 })?.url, 'http://127.0.0.1:25591');
  assert.equal(WorldMod.fromEnv(env, { host: 'localhost', port: 25566 })?.url, 'http://127.0.0.1:25591');
  assert.equal(WorldMod.fromEnv(env, { host: '127.0.0.1', port: 25565 }), null);
  const remote = { host: 'game.example.invalid', port: 25566 };
  assert.equal(WorldMod.fromEnv(env, remote), null);
  const explicit = { ...env, GMI_WORLD_URL: 'https://world.example.invalid/', GMI_WORLD_TOKEN: 'test-token' };
  assert.equal(WorldMod.fromEnv(explicit, remote)?.url, 'https://world.example.invalid');
  assert.equal(WorldMod.fromEnv({ ...explicit, GMI_GOD: '0' }, remote), null);
});

const ev = (type: WorldEvent['type'], rest: Record<string, unknown>, seq = 1): WorldEvent => ({ seq, type, dim: 'overworld', tick: 0, ms: 0, ...rest });

test('worldNews: a player dying wakes it, breaking at its base wakes it, elsewhere is context, its own doings and chat are left out', () => {
  const news = worldNews([
    ev('chat', { player: 'Tester', text: 'hi' }),
    ev('block_break', { player: 'GMI_Alpha', block: 'stone', pos: [0, 60, 0] }),
    ev('death', { entity: { id: 9, type: 'zombie' }, pos: [5, 64, 5], cause: 'player' }),
    ev('death', { entity: { id: 3, type: 'player', name: 'Faraway' }, pos: [300, 64, 0], cause: 'lava' }),
    ev('block_break', { player: 'Tester', block: 'oak_planks', pos: [101, 64, 100] }),
    ev('block_break', { player: 'Tester', block: 'oak_planks', pos: [102, 64, 100] }),
    ev('block_break', { player: 'Tester', block: 'glass', pos: [103, 65, 100] }),
    ev('block_place', { player: 'Other', block: 'dirt', pos: [-500, 70, 0] }),
    ev('join', { player: 'Newbie', pos: [0, 64, 0] }),
  ], { self: 'GMI_Alpha', me: { x: 0, y: 64, z: 0 }, dim: 'overworld', places: [{ name: 'base', pos: [100, 64, 100], whose: 'Owner' }] });
  assert.deepEqual(news.map((n) => [n.urgent, n.silent]), [[true, false], [false, false], [true, false], [false, true]]);
  assert.match(news[0]!.text, /^Faraway died \(lava\) at 300 64 0, 300 m from you$/);
  assert.equal(news[1]!.text, 'Newbie joined the game');
  assert.match(news[2]!.text, /^Tester broke 3 blocks \(oak_planks x2, glass\) at Owner's "base" at 103 65 100/);
  assert.match(news[3]!.text, /^Other placed 1 block \(dirt\)/);
});

test('worldNews keeps base damage apart from the same player breaking blocks elsewhere', () => {
  const news = worldNews([
    ev('block_break', { player: 'Faraway', block: 'oak_planks', pos: [101, 64, 100] }),
    ev('block_break', { player: 'Faraway', block: 'stone', pos: [150, 64, 100] }),
  ], {
    self: 'GMI_God', me: { x: 0, y: 64, z: 0 }, dim: 'overworld',
    places: [{ name: 'base', pos: [100, 64, 100], whose: 'Tester' }],
  });
  assert.deepEqual(news, [
    { text: 'Faraway broke 1 block (oak_planks) at Tester\'s "base" at 101 64 100, 142 m from you', urgent: true, silent: false },
    { text: 'Faraway broke 1 block (stone) at 150 64 100, 180 m from you', urgent: false, silent: true },
  ]);
});
