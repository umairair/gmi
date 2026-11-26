/** Chat -> intent parsing. Deterministic placeholder until a model-backed planner exists. */
export type Intent =
  | { kind: 'come' }
  | { kind: 'follow' }
  | { kind: 'stop' }
  | { kind: 'greet' }
  | { kind: 'goto'; x: number; y: number | null; z: number };

export function parseIntent(message: string): Intent | null {
  const text = message.trim().toLowerCase();
  const coords = text.match(/(-?\d+)\s*[, ]\s*(-?\d+)(?:\s*[, ]\s*(-?\d+))?/);
  if (/\b(go to|goto|head to|meet (me )?at)\b/.test(text) && coords) {
    const [a, b, c] = [coords[1], coords[2], coords[3]].map((v) => (v === undefined ? undefined : Number(v)));
    return c === undefined ? { kind: 'goto', x: a!, y: null, z: b! } : { kind: 'goto', x: a!, y: b!, z: c };
  }
  if (/\b(stop|wait|stay|hold on|cancel)\b/.test(text)) return { kind: 'stop' };
  if (/\bfollow( me)?\b/.test(text)) return { kind: 'follow' };
  if (/\b(come( here| over)?|over here|to me)\b/.test(text)) return { kind: 'come' };
  if (/^(hi|hey|hello|yo|sup)\b/.test(text)) return { kind: 'greet' };
  return null;
}
