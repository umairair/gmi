/**
 * Founder feedback from the dashboard's Feedback tab. It travels as a signed steering message (the runner
 * delivers it to the next session's prompt, or live), so the runner needs no change: the framing that tells the
 * session how to handle it is part of the text, and the dashboard recognises feedback by parsing that text.
 */
export const FEEDBACK_KINDS = ['playtest', 'bug', 'idea', 'feel', 'other'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export interface FeedbackInfo { kind: FeedbackKind; context: string | null; text: string }

const HOW = '— How to handle it: this is founder feedback; follow .agents/skills/playtest-feedback/SKILL.md. Record the founder\'s words verbatim in docs/TASTE.md, find what it implies in the code and logs, classify it (P0/P1/P2; a founder complaint is at least P1 unless they call it minor), then act on it in this session if it is the highest-value work, or put it in ROADMAP/STATUS so a later mission does. Say in STATUS what you did with it.';

/** The steering text for a piece of feedback; context is e.g. "after the playtest of 360fe29 at 23:40". */
export function feedbackText(kind: FeedbackKind, text: string, context: string | null): string {
  const ctx = context ? ` · ${context.replace(/[\]\n]/g, ' ').trim()}` : '';
  return `Founder feedback [${kind}${ctx}]:\n${text.replace(/\r\n/g, '\n').trim()}\n\n${HOW}`;
}

/** The feedback inside a steering message's text, or null if it is ordinary steering. */
export function parseFeedback(text: string): FeedbackInfo | null {
  const m = /^Founder feedback \[([a-z]+)(?: · ([^\]\n]*))?\]:\n([\s\S]*?)\n\n— How to handle it:/.exec(text);
  if (!m || !(FEEDBACK_KINDS as readonly string[]).includes(m[1]!)) return null;
  return { kind: m[1] as FeedbackKind, context: m[2] ?? null, text: m[3]! };
}
