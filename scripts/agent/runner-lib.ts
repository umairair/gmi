/** Pure parsing used by the session runner (unit-tested in runner-lib.test.ts). */

export interface FounderItem { kind: string; text: string }

/** Founder-facing lines in STATUS "## Founder input wanted": `- [playtest] ...`, `- [decision] ...`, `- [blocked] ...`. */
export function parseFounderItems(status: string): FounderItem[] {
  const sec = status.split(/^## Founder input wanted\s*$/m)[1]?.split(/^## /m)[0] ?? '';
  return [...sec.matchAll(/^\s*-\s*\[(playtest|decision|blocked)\]\s*(.+)$/gim)].map((m) => ({ kind: m[1]!.toLowerCase(), text: m[2]!.trim() }));
}

/** If the output says we hit a usage limit, how long to wait (ms); otherwise null. */
export function limitWait(text: string, backoffStep: number, now = new Date()): number | null {
  if (!/usage limit|rate limit|limit reached|hit your limit|limit will reset|resets? (at )?\d/i.test(text)) return null;
  const epoch = text.match(/\|(\d{10})\b/);
  if (epoch) return Math.max(60_000, Number(epoch[1]) * 1000 - now.getTime() + 120_000);
  const t = text.match(/resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (t) {
    let h = Number(t[1]) % 12; const m = Number(t[2] ?? 0);
    if ((t[3] ?? '').toLowerCase() === 'pm') h += 12;
    if (!t[3] && Number(t[1]) >= 12) h = Number(t[1]);
    const at = new Date(now); at.setHours(h, m, 0, 0);
    if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
    return at.getTime() - now.getTime() + 120_000;
  }
  return Math.min(3 * 3600_000, 30 * 60_000 * 2 ** backoffStep);
}

