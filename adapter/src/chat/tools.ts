/**
 * The chat tool surface: the only things chat (from the keyword fallback or a model) can make the
 * agent do. Each tool maps to a skill or a deterministic answer; arguments are typed and checked
 * here against legitimate game state before anything runs. Model output is data, never code
 * (ARCHITECTURE "Intelligence architecture", foundation 6): unknown tools, unknown or extra
 * fields, out-of-world coordinates and players who aren't online are rejected.
 */

export const ROLES = ['companion', 'bodyguard', 'independent', 'rival'] as const;
export type Role = (typeof ROLES)[number];
export const REPORTS = ['position', 'health', 'inventory', 'task'] as const;
export type ReportKind = (typeof REPORTS)[number];

export type Action =
  | { tool: 'follow'; args: { player: string } }
  | { tool: 'come'; args: { player: string } }
  | { tool: 'stop'; args: Record<string, never> }
  | { tool: 'goto'; args: { x: number; y: number | null; z: number } }
  | { tool: 'eat'; args: Record<string, never> }
  | { tool: 'report'; args: { what: ReportKind } }
  | { tool: 'set_role'; args: { role: Role } };
export type ToolName = Action['tool'];

/** A raw call from the fallback parser or a model: untrusted until `validateCall` accepts it. */
export interface ToolCall { name: string; args?: unknown }

export interface ToolContext {
  /** this agent's username */
  self: string;
  /** who sent the chat line */
  speaker: string;
  /** players online (from the server's player list), not including this agent */
  players: readonly string[];
}

/** JSON Schema tool definitions, the form every provider's tool-calling API accepts. */
export interface ToolDef { name: ToolName; description: string; parameters: { type: 'object'; properties: Record<string, unknown>; required: string[]; additionalProperties: false } }

const player = { type: 'string', description: "a player's exact username; the speaker's own name for 'me'" };
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object' as const, properties, required, additionalProperties: false as const });

export const TOOL_DEFS: readonly ToolDef[] = [
  { name: 'follow', description: 'Keep following a player around until told otherwise.', parameters: obj({ player }, ['player']) },
  { name: 'come', description: 'Walk to a player once and stop next to them.', parameters: obj({ player }, ['player']) },
  { name: 'stop', description: 'Stop what you are doing and stay where you are.', parameters: obj({}) },
  {
    name: 'goto', description: 'Walk to block coordinates. y is null when only x and z were given.',
    parameters: obj({ x: { type: 'integer' }, y: { type: ['integer', 'null'] }, z: { type: 'integer' } }, ['x', 'y', 'z']),
  },
  { name: 'eat', description: 'Eat food from your inventory now.', parameters: obj({}) },
  { name: 'report', description: 'Tell the speaker your position, health, inventory or current task (answered from game state).', parameters: obj({ what: { type: 'string', enum: REPORTS } }, ['what']) },
  { name: 'set_role', description: 'Change how you play alongside the speaker: companion (default), bodyguard (stay close and protect), independent (do your own thing), rival (compete).', parameters: obj({ role: { type: 'string', enum: ROLES } }, ['role']) },
];

/** Most actions one chat line may turn into; more is a mistake or a flood. */
export const MAX_ACTIONS = 5;
/** Minecraft's world border limit (blocks) and build height (1.18+). */
const WORLD_LIMIT = 29_999_984, Y_MIN = -64, Y_MAX = 320;
const NAME = /^[A-Za-z0-9_]{1,16}$/;

export type Validation = { ok: true; action: Action } | { ok: false; error: string };

const fail = (error: string): Validation => ({ ok: false, error });

export function validateCall(call: ToolCall, ctx: ToolContext): Validation {
  if (!call || typeof call.name !== 'string') return fail('malformed call');
  const def = TOOL_DEFS.find((d) => d.name === call.name);
  if (!def) return fail(`unknown tool ${JSON.stringify(call.name).slice(0, 40)}`);
  const raw = call.args ?? {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) return fail('args must be an object');
  const args = raw as Record<string, unknown>;
  for (const k of Object.keys(args)) if (!Object.hasOwn(def.parameters.properties, k)) return fail(`unknown field ${JSON.stringify(k).slice(0, 40)}`);
  switch (def.name) {
    case 'follow':
    case 'come': {
      const p = resolvePlayer(args.player, ctx);
      return typeof p === 'string' ? { ok: true, action: { tool: def.name, args: { player: p } } } : p;
    }
    case 'stop':
    case 'eat':
      return { ok: true, action: { tool: def.name, args: {} } };
    case 'goto': {
      const x = coord(args.x, -WORLD_LIMIT, WORLD_LIMIT), z = coord(args.z, -WORLD_LIMIT, WORLD_LIMIT);
      const y = args.y === null || args.y === undefined ? null : coord(args.y, Y_MIN, Y_MAX);
      if (x === undefined || z === undefined || y === undefined) return fail('coordinates out of range');
      return { ok: true, action: { tool: 'goto', args: { x, y, z } } };
    }
    case 'report':
      return (REPORTS as readonly unknown[]).includes(args.what) ? { ok: true, action: { tool: 'report', args: { what: args.what as ReportKind } } } : fail('unknown report');
    case 'set_role':
      return (ROLES as readonly unknown[]).includes(args.role) ? { ok: true, action: { tool: 'set_role', args: { role: args.role as Role } } } : fail('unknown role');
  }
}

/** A finite whole number in range (block coordinates), else undefined. Strings are not numbers. */
function coord(v: unknown, lo: number, hi: number): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) return undefined;
  return Math.floor(v);
}

/** "me" / missing -> the speaker; otherwise an online player, matched case-insensitively. */
function resolvePlayer(v: unknown, ctx: ToolContext): string | Validation {
  if (v === undefined || v === null || v === '' || (typeof v === 'string' && /^(me|myself)$/i.test(v))) return ctx.speaker;
  if (typeof v !== 'string' || !NAME.test(v)) return fail('not a player name');
  if (v.toLowerCase() === ctx.self.toLowerCase()) return fail('that is me');
  const online = [ctx.speaker, ...ctx.players].find((n) => n.toLowerCase() === v.toLowerCase());
  return online ?? fail(`${v} is not online`);
}

/** Validate a list of calls: accepted actions (consecutive duplicates merged, at most MAX_ACTIONS) and rejections. */
export function validateCalls(calls: readonly ToolCall[], ctx: ToolContext): { actions: Action[]; rejected: Array<{ call: ToolCall; error: string }> } {
  const actions: Action[] = [], rejected: Array<{ call: ToolCall; error: string }> = [];
  if (!Array.isArray(calls)) return { actions, rejected: [{ call: { name: '?' }, error: 'calls must be a list' }] };
  for (const call of calls) {
    const v = validateCall(call, ctx);
    if (!v.ok) { rejected.push({ call, error: v.error }); continue; }
    const prev = actions[actions.length - 1];
    if (prev && JSON.stringify(prev) === JSON.stringify(v.action)) continue;
    if (actions.length >= MAX_ACTIONS) { rejected.push({ call, error: 'too many actions' }); continue; }
    actions.push(v.action);
  }
  return { actions, rejected };
}
