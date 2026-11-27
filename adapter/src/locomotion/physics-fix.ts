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

/**
 * Swimming (1.13+), which prismarine-physics 1.11.1 does not model: it only has surface
 * paddling, so a simulated (and live) player can never sprint-swim or dive. Vanilla rules,
 * applied around each simulatePlayer call on one Physics instance:
 * - sprinting in water: horizontal water inertia 0.9 instead of 0.8 and no gravity/16 sink
 *   (LivingEntity.travelInFluid / getFluidFallingAdjustedMovement; matches azalea-physics
 *   0.16.0 travel.rs, MIT). Vertical inertia stays 0.8, so we rescale the 0.9 stock applies.
 * - swimming (sprinting with the swim-pose eye, 0.4 above the feet, under water): vertical
 *   velocity eases towards the look direction's y, 0.085/tick when diving steeper than
 *   sin(pitch) < -0.2, otherwise 0.06, rising only with water above the head or jump held
 *   (Player.travel). Upstream azalea leaves this as a TODO; source is the vanilla method.
 * - sneaking in water sinks (LocalPlayer.aiStep -> goDownInWater: y -= 0.04) and does not slow
 *   swimming input; stock applies the land sneak slowdown instead.
 * Known gap: the swim-pose 0.6-tall hitbox is not modelled (collisions use 1.8, conservative).
 */
interface SwimBody {
  pos: { x: number; y: number; z: number; offset(x: number, y: number, z: number): unknown };
  vel: { x: number; y: number; z: number };
  pitch: number; isInWater: boolean;
  control: { sprint: boolean; jump: boolean; sneak: boolean };
  swimming?: boolean;
}
interface PhysicsLike { simulatePlayer(e: SwimBody, w: BlockWorld): SwimBody; waterInertia: number; waterGravity: number; __swim?: boolean }
interface BlockWorld { getBlock(p: unknown): { name?: string; isWaterlogged?: boolean } | null }

const WATERY = new Set(['water', 'flowing_water', 'kelp', 'kelp_plant', 'seagrass', 'tall_seagrass', 'bubble_column']);
export function isWaterAt(world: BlockWorld, pos: { offset(x: number, y: number, z: number): unknown }, dy: number): boolean {
  const b = world.getBlock(pos.offset(0, dy, 0));
  return !!b && (WATERY.has(b.name ?? '') || !!b.isWaterlogged);
}
export const SWIM_EYE = 0.4;

export function patchSwimming(physics: PhysicsLike): void {
  if (physics.__swim) return;
  physics.__swim = true;
  const orig = physics.simulatePlayer.bind(physics);
  const inertia0 = physics.waterInertia, gravity0 = physics.waterGravity;
  physics.simulatePlayer = (e, world) => {
    const sprint = !!e.control.sprint;
    const swimming = sprint && e.isInWater && isWaterAt(world, e.pos, SWIM_EYE);
    if (swimming) {
      const lookY = Math.sin(e.pitch);
      const k = lookY < -0.2 ? 0.085 : 0.06;
      if (lookY <= 0 || e.control.jump || isWaterAt(world, e.pos, 0.9)) e.vel.y += (lookY - e.vel.y) * k;
    }
    const sinking = e.isInWater && e.control.sneak;
    if (sinking) { e.vel.y -= 0.04; e.control.sneak = false; }
    if (sprint) { physics.waterInertia = 0.9; physics.waterGravity = 0; }
    try { orig(e, world); } finally { physics.waterInertia = inertia0; physics.waterGravity = gravity0; if (sinking) e.control.sneak = true; }
    // stock applied the 0.9 to y as well; vanilla keeps 0.8 (skip the jump-out-of-water impulse)
    if (sprint && e.isInWater && e.vel.y !== 0.3) e.vel.y *= 0.8 / 0.9;
    e.swimming = swimming;
    return e;
  };
}

/**
 * mineflayer 4.39.0 sends sprint start/stop as `entity_action` with numeric ids 3/4 unless
 * `supportFeature('entityActionUsesStringMapper')` is true, but no minecraft-data version defines
 * that feature. In 1.21.11 the action enum is mapped by name and 3/4 mean start/stop *riding
 * jump*, so the server never learns we sprint: no sprint flag for other players, no swimming
 * pose under water, and less hunger than a sprinting player pays. Answer the feature check from
 * the protocol itself.
 */
export function fixSprintPacket(bot: { supportFeature(f: string): unknown; registry: { protocol?: unknown }; __sprintFix?: boolean }): void {
  if (bot.__sprintFix) return;
  bot.__sprintFix = true;
  const proto = bot.registry.protocol as { play?: { toServer?: { types?: Record<string, unknown> } } } | undefined;
  const def = JSON.stringify(proto?.play?.toServer?.types?.packet_entity_action ?? '');
  const mapped = /"start_sprinting"/.test(def);
  const orig = bot.supportFeature.bind(bot);
  bot.supportFeature = (f: string) => (f === 'entityActionUsesStringMapper' ? mapped : orig(f));
}

/**
 * mineflayer 4.39 clears `bot.vehicle` only when a `set_passengers` packet names no vehicle
 * (-1). Getting out of a boat (or the boat breaking under us) arrives as the vehicle's passenger
 * list without us, so the bot thought it still rode: no `dismount` event, and physics stayed off
 * until the next teleport. Treat being left out of our vehicle's passengers as getting off.
 */
export function fixDismount(bot: { _client: { on(e: string, f: (p: { entityId: number; passengers: number[] }) => void): void }; entity: { id: number }; vehicle?: unknown; emit(e: string, ...a: unknown[]): boolean; __dismountFix?: boolean }): void {
  if (bot.__dismountFix) return;
  bot.__dismountFix = true;
  bot._client.on('set_passengers', ({ entityId, passengers }) => {
    const v = bot.vehicle as { id: number } | null | undefined;
    if (v && v.id === entityId && !passengers.includes(bot.entity.id)) { bot.vehicle = null; bot.emit('dismount', v); }
  });
}

/**
 * mineflayer 4.39 sets `bot.oxygenLevel` from the `air_supply` metadata of any entity
 * (lib/plugins/entities.js, no check that it is ours), so a fish, squid or zombie in the water
 * near us overwrites our air (an axolotl's 6000 read as 400). The breath reflex then went for air
 * too late in an aquifer full of fish (A8 Dragon Run seed 1 drowned so). This listener is added
 * after mineflayer's and puts our own last value back on every metadata packet.
 */
export function fixOwnAir(bot: { _client: { on(e: string, f: (p: { entityId: number; metadata: Array<{ key: number; value: unknown }> }) => void): void }; entity?: { id: number }; registry: unknown; oxygenLevel?: number; __airFix?: boolean }): void {
  if (bot.__airFix) return;
  bot.__airFix = true;
  const keys = (bot.registry as { entitiesByName?: Record<string, { metadataKeys?: string[] }> }).entitiesByName?.player?.metadataKeys;
  const key = keys ? keys.indexOf('air_supply') : 1;
  let own: number | undefined;
  bot._client.on('entity_metadata', ({ entityId, metadata }) => {
    if (bot.entity && entityId === bot.entity.id) {
      const m = metadata.find((x) => x.key === key);
      if (m && typeof m.value === 'number') own = Math.round(m.value / 15);
    }
    if (own !== undefined) bot.oxygenLevel = own;
  });
}
