# Founder taste and product feedback

## Established direction
- Real independent player, not a command-operated pet or generic chatbot.
- Movement should resemble an experienced Minecraft player. For example, sprint-jumping on appropriate terrain, rather than walking mechanically.
- Natural chat, genuine cooperation and competitive roles; an agent should have initiative and situational awareness.
- Premium, low-friction experience; the founder should spend time playing and judging rather than selecting libraries.
- Human-likeness should arise from game context, not random hesitation or cosmetic noise.

## Feedback log
For each actual founder observation, record date, build/commit or demo, verbatim or faithful feedback, interpretation, proposed improvement, and how it will be verified. Do not invent founder opinions. Distinguish a proposed taste choice from an approved one.

No playtest feedback recorded yet.

## Proposed taste choices awaiting founder review (not approved)
Engineering defaults chosen for the locomotion milestone (2026-11-26); change them on feedback.
- Travel: sprint-jump on open, safe ground whenever more than ~6 blocks remain; plain sprint near hazards, ledges and the goal; walk on 1-wide bridges and when food <= 6.
- Arrival: run right up and stop (a sprint stops in ~0.35 blocks), ending ~2.6 blocks from the player and turning to face them.
- Following: ~3 blocks behind; match the player's pace (walk with a walker, sprint/sprint-jump to catch up); stand still and face them when they stop; step back if they walk into its space. Looks at the player while walking close on open ground, looks where it goes among obstacles.
- Camera: mouse-like turns (smooth start, ease-out, up to ~38 deg/tick), looking at chest height a few blocks down the path; no idle jitter or random looks.

## Founder engineering preference
Rust-first where practical, while preserving Mineflayer and its ecosystem; prefer the best overall result to arbitrary language purity. This is not feedback from a playtest. Claude should validate choices independently and avoid asking the founder to choose routine technical details.
