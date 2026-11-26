---
name: next-mission
description: Choose and execute the next highest-value bounded gameplay or product improvement from current evidence and founder taste.
disable-model-invocation: true
---

Read CLAUDE.md, ROADMAP, STATUS, TASTE, DECISIONS, and relevant vision/evaluation notes. Run `npm run roadmap`. Inspect git and recent results. Incorporate any arguments as founder priorities. Work toward the roadmap's Active milestone: pick the highest-value unmet acceptance criterion (or, if the active milestone is Done or blocked, choose the next one by dependencies, mark it Active and say why). Explain the intent and which criteria the work targets. Research and implement independently; run appropriate automated and real-game tests, compare evidence, fix failures, update project state. If blocked by approvals or missing resources, do what is safe and possible, then explain the blocker. Tick criteria only with evidence and update ROADMAP + STATUS. End with the end-of-session summary defined in CLAUDE.md; give a founder demo and ask one or two concrete experiential questions when founder judgement is needed. Do not claim unrun tests, push or deploy without approval, or change the product direction without evidence.

When working across Rust and TypeScript, preserve the typed boundary and one action owner; run relevant Cargo and Node checks and real-game tests. Compare runtime metrics against the baseline if changing the control path. Avoid moving code into Rust without a clear benefit.
