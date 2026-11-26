---
name: next-mission
description: Continue the current mission. Resume from the repo's handoff, verify the actual state, then choose and execute the next highest-value bounded gameplay or product improvement for the roadmap's Active milestone. Use when asked to "continue", "continue the current mission" or "what's next".
disable-model-invocation: true
---

Follow `AGENTS.md` (the canonical project instructions). The founder's message, if any, sets priorities.

1. **Recover context.** Run `npm run resume`, act on its ACTIONS (pull, recover interrupted work per AGENTS.md "Recovering interrupted work"). Read ROADMAP (Active milestone), STATUS, TASTE, DECISIONS and the relevant VISION / EVALUATION / ARCHITECTURE sections.
2. **Verify before building on it.** `npm run doctor` and `npm run check`. If STATUS claims a behaviour your next step depends on, reproduce it with its recorded command (e.g. a `npm run movement -- --scenario <name>` run) when it is cheap. If something no longer holds, fixing that is the next step: record it in STATUS.
3. **Choose.** Pick the highest-value unmet acceptance criterion of the Active milestone (STATUS "Next action" is the previous agent's recommendation, not an order). If the milestone is Done or blocked, choose the next one by dependencies, mark it Active and say why. State which criteria the work targets.
4. **Do.** Research and implement independently; run automated checks and real-server scenarios; compare against the baseline when changing the control path; fix failures. Across Rust and TypeScript, preserve the typed boundary and one action owner, and don't move code into Rust without a measured benefit.
5. **Record.** Tick criteria only with evidence. Update ROADMAP and STATUS (handoff: what changed, verified with which commands, what is broken or half-done, exact next step), DECISIONS for material choices. Commit and push each coherent unit; `npm run handoff` must pass before you stop.
6. **Report.** End with the end-of-session summary in AGENTS.md; give a founder demo and one or two concrete experiential questions when founder judgement is needed.

If blocked by approvals or missing resources, do what is safe and possible, then explain the blocker. Never claim unrun tests, deploy or publish without approval, or change the product direction without evidence.
