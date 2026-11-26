/**
 * prismarine-physics 1.11.1 collision fix (applied at import, process-wide).
 *
 * AABB.computeOffset{X,Y,Z} test "already past this face" with exact comparisons. A player
 * resting against a face often has an edge like 2.3 - 0.3 = 1.9999999999999998, which counts as
 * overlapping, so the block is skipped and the next move slips inside it. 1.21 servers reject
 * moves that collide with blocks, which turned this into endless rubber-banding (found in the
 * `natural` scenario). Vanilla's VoxelShape collision tolerates 1e-7; we do the same.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const AABB = require('prismarine-physics/lib/aabb.js') as { prototype: Record<string, unknown> };
const EPS = 1e-7;

interface Box { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }

let applied = false;
export function applyPhysicsFix(): void {
  if (applied) return;
  applied = true;
  AABB.prototype.computeOffsetX = function (this: Box, o: Box, d: number) {
    if (o.maxY > this.minY + EPS && o.minY < this.maxY - EPS && o.maxZ > this.minZ + EPS && o.minZ < this.maxZ - EPS) {
      if (d > 0 && o.maxX <= this.minX + EPS) d = Math.min(this.minX - o.maxX, d);
      else if (d < 0 && o.minX >= this.maxX - EPS) d = Math.max(this.maxX - o.minX, d);
    }
    return d;
  };
  AABB.prototype.computeOffsetY = function (this: Box, o: Box, d: number) {
    if (o.maxX > this.minX + EPS && o.minX < this.maxX - EPS && o.maxZ > this.minZ + EPS && o.minZ < this.maxZ - EPS) {
      if (d > 0 && o.maxY <= this.minY + EPS) d = Math.min(this.minY - o.maxY, d);
      else if (d < 0 && o.minY >= this.maxY - EPS) d = Math.max(this.maxY - o.minY, d);
    }
    return d;
  };
  AABB.prototype.computeOffsetZ = function (this: Box, o: Box, d: number) {
    if (o.maxX > this.minX + EPS && o.minX < this.maxX - EPS && o.maxY > this.minY + EPS && o.minY < this.maxY - EPS) {
      if (d > 0 && o.maxZ <= this.minZ + EPS) d = Math.min(this.minZ - o.maxZ, d);
      else if (d < 0 && o.minZ >= this.maxZ - EPS) d = Math.max(this.maxZ - o.minZ, d);
    }
    return d;
  };
}
applyPhysicsFix();

/**
 * minecraft-data's main export re-runs toMajor() (a scan over every known version that builds a
 * Version object) before its own cache lookup. prismarine-physics calls it inside every
 * PlayerState constructor, i.e. every physics tick and every simulation; profiling showed ~0.7 ms
 * per call. Memoising by the input string is exact (the underlying data is already cached).
 */
let mcDataMemo = false;
export function memoizeMinecraftData(): void {
  if (mcDataMemo) return;
  mcDataMemo = true;
  const path = require.resolve('minecraft-data');
  require(path);
  const mod = require.cache[path]!;
  const orig = mod.exports as ((v: string, pre?: boolean) => unknown) & Record<string, unknown>;
  const memo = new Map<string, unknown>();
  const wrapped = Object.assign(function (v: string, pre?: boolean) {
    const k = `${v}|${pre ? 1 : 0}`;
    if (!memo.has(k)) memo.set(k, orig(v, pre));
    return memo.get(k);
  }, orig);
  mod.exports = wrapped;
}
memoizeMinecraftData();
