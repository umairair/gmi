---
name: playtest-feedback
description: Turn the founder's gameplay observations into prioritized actionable improvements and regression scenarios. Use when the founder reports how a playtest felt or what the bot did in-game.
disable-model-invocation: true
---

Input: the founder's feedback (their message). Use it with the current STATUS and the relevant implementation. Preserve the founder's actual words or faithful meaning in TASTE; distinguish interpretation from observation. Identify likely root causes using code and logs, classify each issue P0/P1/P2 by its effect on play (a founder complaint is at least P1 unless the founder calls it minor; promote a backlog item if the feedback hits it), choose a high-impact bounded improvement, specify observable behavior and regression tests, implement and verify if feasible. Ask for a clip or clarification only if indispensable. Report what actually changed and how the founder can retest. Update STATUS and DECISIONS as appropriate, and ROADMAP: tick `(founder)` criteria only when the feedback explicitly accepts them; turn rejections into concrete criteria or fixes.

Do not equate a smoother-looking route with successful human-like play. Inspect action ownership, timing, movement physics and cross-language latency when relevant. Preserve the founder's intended experience over implementation preferences.
