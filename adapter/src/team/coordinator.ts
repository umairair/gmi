/**
 * The first team coordinator (A7 "first team task"; ARCHITECTURE "Multi-agent coordination"):
 * deterministic, in-process, no model. A project is a delivery ("64 logs and 32 cobblestone into
 * this chest"); agents claim units of it (at most `unit` of one item) with leases they renew while
 * they work; a lease that lapses (death, disconnect, stall) returns its share to the pool. What is
 * left to do is always the want minus what was delivered minus what is claimed, so a surplus, a
 * short delivery or a lost claim needs no bookkeeping of its own.
 *
 * Reservations keep agents out of each other's way: an agent reserves the block it is about to
 * mine, and nobody else targets a block in the same column neighbourhood (the same tree, the same
 * spot on a rock face) until that lapses. Time is passed in (ms), so this is pure and testable.
 */
import type { AgentId } from '../tasks/goals.ts';

export type Pos = [number, number, number];
export interface Want { item: string; count: number }
export interface Project { id: string; chest: Pos; wants: Want[] }
export interface Claim { id: string; agent: AgentId; item: string; count: number; leaseUntil: number }
export interface Delivery { agent: AgentId; item: string; count: number; at: number }

export interface CoordinatorOptions {
  /** most of one item a claim covers (finer units balance better and lose less on a lapse) */
  unit?: number;
  /** a claim not renewed for this long goes back to the pool */
  leaseMs?: number;
  /** a reservation not renewed for this long lapses */
  reserveMs?: number;
}

const XZ = 1; // a reservation covers this many blocks either side horizontally (a trunk and its neighbours)
const DY = 8; // and this far up or down (a whole tree)
const MIN_UNIT = 4; // smaller than this, the walk to the chest costs more than the split saves

export class Coordinator {
  readonly unit: number;
  readonly leaseMs: number;
  readonly reserveMs: number;
  private claims = new Map<string, Claim>();
  private seq = 0;
  readonly deliveries: Delivery[] = [];
  /** claim ids that lapsed, for logs and scenarios */
  readonly lapsed: Claim[] = [];
  private reservations = new Map<string, { agent: AgentId; pos: Pos; until: number }>();
  /** the item each agent last claimed (a tool made, a place known: keep at it) */
  private last = new Map<AgentId, string>();

  constructor(readonly project: Project, o: CoordinatorOptions = {}) {
    this.unit = o.unit ?? 16;
    this.leaseMs = o.leaseMs ?? 15_000;
    this.reserveMs = o.reserveMs ?? 20_000;
  }

  delivered(item: string): number { return this.deliveries.filter((d) => d.item === item).reduce((n, d) => n + d.count, 0); }
  claimed(item: string, now: number): number { this.expire(now); return [...this.claims.values()].filter((c) => c.item === item).reduce((n, c) => n + c.count, 0); }
  /** still to deliver and nobody working on it */
  open(item: string, now: number): number {
    const w = this.project.wants.find((x) => x.item === item);
    return w ? Math.max(0, w.count - this.delivered(item) - this.claimed(item, now)) : 0;
  }
  /** every want delivered */
  get complete(): boolean { return this.project.wants.every((w) => this.delivered(w.item) >= w.count); }
  claimsOf(agent: AgentId): Claim[] { return [...this.claims.values()].filter((c) => c.agent === agent); }
  progress(): Record<string, { want: number; delivered: number }> {
    return Object.fromEntries(this.project.wants.map((w) => [w.item, { want: w.count, delivered: this.delivered(w.item) }]));
  }

  /**
   * The next unit for this agent, or null when nothing is open. Spread the team over the items
   * first (fewest other agents on it), then keep an agent on what it did last (its tool, its
   * place), then the item with the most left. One claim per agent at a time: a new claim replaces
   * its old one (it moved on).
   */
  claim(agent: AgentId, now: number): Claim | null {
    this.expire(now);
    for (const c of this.claimsOf(agent)) this.claims.delete(c.id);
    const others = (item: string) => [...this.claims.values()].filter((c) => c.item === item && c.agent !== agent).length;
    const options = this.project.wants.map((w) => ({ item: w.item, open: this.open(w.item, now) })).filter((o) => o.open > 0);
    if (!options.length) return null;
    const last = this.last.get(agent);
    options.sort((a, b) => others(a.item) - others(b.item) || Number(b.item === last) - Number(a.item === last) || b.open - a.open);
    const pick = options[0]!;
    // near the end, split what is left between the team, so nobody waits idle while one finishes a whole unit
    const team = 1 + new Set([...this.claims.values()].map((c) => c.agent)).size; // us and whoever is working now (a lost agent's lease has lapsed)
    const count = Math.min(this.unit, pick.open, Math.max(MIN_UNIT, Math.ceil(pick.open / team)));
    const c: Claim = { id: `${this.project.id}:${++this.seq}`, agent, item: pick.item, count, leaseUntil: now + this.leaseMs };
    this.claims.set(c.id, c);
    this.last.set(agent, c.item);
    return { ...c };
  }

  /** The agent is still working on its claims: renew their leases. false: it holds none (lapsed). */
  heartbeat(agent: AgentId, now: number): boolean {
    this.expire(now);
    const mine = this.claimsOf(agent);
    for (const c of mine) c.leaseUntil = now + this.leaseMs;
    return mine.length > 0;
  }

  /** Items put in the project's chest. Counted whoever brings them, claim or not (completion is what is in the chest); closes the agent's claim on that item. */
  deliver(agent: AgentId, item: string, count: number, now: number): void {
    if (count > 0) this.deliveries.push({ agent, item, count, at: now });
    for (const c of this.claimsOf(agent)) if (c.item === item) this.claims.delete(c.id);
  }

  /** The agent gives up its claim (failed, interrupted by a player): the share goes back to the pool. */
  release(agent: AgentId): void {
    for (const c of this.claimsOf(agent)) this.claims.delete(c.id);
    for (const [k, r] of this.reservations) if (r.agent === agent) this.reservations.delete(k);
  }

  private expire(now: number): void {
    for (const [id, c] of this.claims) if (c.leaseUntil <= now) { this.claims.delete(id); this.lapsed.push(c); }
  }

  // ---- reservations -------------------------------------------------------------------------

  /** This agent is about to work on the block at `pos`. */
  reserve(agent: AgentId, pos: Pos, now: number): void {
    this.reservations.set(`${agent}|${pos.join(',')}`, { agent, pos, until: now + this.reserveMs });
  }

  /** Another agent is working at or right beside `pos` (the same tree, the same bit of rock face). */
  takenByOther(agent: AgentId, pos: Pos, now: number): boolean {
    for (const [k, r] of this.reservations) {
      if (r.until <= now) { this.reservations.delete(k); continue; }
      if (r.agent !== agent && Math.abs(r.pos[0] - pos[0]) <= XZ && Math.abs(r.pos[2] - pos[2]) <= XZ && Math.abs(r.pos[1] - pos[1]) <= DY) return true;
    }
    return false;
  }

  /** What one agent's skills see: its own view of the reservations. */
  claimsFor(agent: AgentId, clock: () => number = Date.now): BlockClaims {
    return {
      taken: (p) => this.takenByOther(agent, p, clock()),
      reserve: (p) => this.reserve(agent, p, clock()),
    };
  }
}

/** A skill's handle on the team's reservations (one agent's view). */
export interface BlockClaims {
  /** someone else is working at or beside this block: leave it to them */
  taken(p: Pos): boolean;
  /** we are about to work on this block */
  reserve(p: Pos): void;
}
