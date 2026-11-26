# Founder taste and product feedback

## Established direction
- Real independent player, not a command-operated pet or generic chatbot.
- Movement should resemble an experienced Minecraft player. For example, sprint-jumping on appropriate terrain, rather than walking mechanically.
- Natural chat, genuine cooperation and competitive roles; an agent should have initiative and situational awareness.
- Premium, low-friction experience; the founder should spend time playing and judging rather than selecting libraries.
- Human-likeness should arise from game context, not random hesitation or cosmetic noise.

## Feedback log
For each actual founder observation, record date, build/commit or demo, verbatim or faithful feedback, interpretation, proposed improvement, and how it will be verified. Do not invent founder opinions. Distinguish a proposed taste choice from an approved one.

### 2026-11-26 — founder playtest of locomotion build (commits up to d2572e4)
- Feedback (verbatim): "it worked great when i tried it earlier. one issue i found was swimming. it cant swim. when its following u and u go swim underewater it stays above the surface and slowly floats to you like a player would holding space and forward. but minecraft has that newish swimming feature nowadays and it should be able to do it. now it should intelligently come back up for air and stuff of course"
- Interpretation: overall movement and following are acceptable to the founder; not yet an explicit sign-off on every A1 quality point. Swimming is a defect: an experienced player sprint-swims (1.13+ swimming pose) after a teammate who dives, rather than paddling on the surface, and manages breath by surfacing before drowning.
- Root cause: prismarine-physics 1.11.1 has no sprint-swimming, and our controller held jump whenever in water.
- Improvement: vanilla swim physics patch + 3D swim pursuit with air budgeting (surface when remaining air is barely enough to reach the nearest breathable spot, with margin; look sideways for open water under a roof).
- Verification: `follow_swim` harness scenario (pool arena, tester dives and stays under longer than one breath); founder retest by diving in the pool arena (`npm run arena -- --player <Name> --arena pool`).

### 2026-11-26 — founder playtest of swimming (commit 20c717c)
- Feedback (verbatim): "it doesnt seem to be swimming , like the swimming feature in minecraft where the player actualy appears to be like horizontal in the water and stuff , its just like walking INSIDE the water. it good tho , its an improvment. ALSO, i dove in from a cliff into the water and it was def the optimial best way to get in, but the ai player didnt know to do that, it walked down the cliff (which is smart) but i want it to calculate and know it coulda jumped safely cuz no water damage"
- Interpretation: (1) the visible swimming pose (horizontal body) is part of looking like a player; the movement improved but others still see a standing player under water. (2) A drop into deep enough water is safe in vanilla (water cancels fall damage), so an experienced player dives off a cliff into water when it's the fastest way; the bot should know and use it, while still climbing down when the water is too shallow.
- Verification: server-observed pose seen by another client during `follow_swim`; a cliff-into-water scenario where the drop is the fastest route.

## Proposed taste choices awaiting founder review (not approved)
Engineering defaults chosen for the locomotion milestone (2026-11-26); change them on feedback.
- Travel: sprint-jump on open, safe ground whenever more than ~6 blocks remain; plain sprint near hazards, ledges and the goal; walk on 1-wide bridges and when food <= 6.
- Arrival: run right up and stop (a sprint stops in ~0.35 blocks), ending ~2.6 blocks from the player and turning to face them.
- Following: ~3 blocks behind; match the player's pace (walk with a walker, sprint/sprint-jump to catch up); stand still and face them when they stop; step back if they walk into its space. Looks at the player while walking close on open ground, looks where it goes among obstacles.
- Camera: mouse-like turns (smooth start, ease-out, up to ~38 deg/tick), looking at chest height a few blocks down the path; no idle jitter or random looks.

## Founder direction: runtime model choice (2026-11-26)
- Words: "we'll do api maybe we could look else where as well in our considerations for model, find the cheapest one that is sitll really raally good for us. if its claudes model then so be it but check othres too like openai and google and the chinese etc etc"
- Founder follow-up: "dont make it judge its own test" - no self-made eval graded by the agent.
- Applied as (for slice S2, A5 model gateway): runtime uses a paid API, not the Claude subscription (Anthropic doesn't allow claude.ai login in third-party products). Choose from independent evidence: public, third-party benchmarks and leaderboards for tool calling/function calling, agentic tasks and instruction following, with dates and links; providers' published prices; independently measured latency/throughput. Compare Anthropic, OpenAI, Google and Chinese providers (e.g. DeepSeek, Qwen, Kimi, GLM) and others worth a look; shortlist the cheapest that are really good. The final call is the founder's feel in playtests (try the top 1-2 in-game), not an agent-graded test. A cheap model for routine chat plus a stronger one for planning is allowed. Flag data handling and availability differences in the `[decision]`. Keep the gateway provider-agnostic. Time-box it.

## Founder feedback: don't get caught up (2026-11-26)
- Words: "if its not the bot swimming badly then we good, must u waste tokens and time on this" / "make sure to not do stuff like this where u get caught up in bullshit and take soooo long".
- Context: a ladder fix took ~8 iterations in one session, and test-harness glitches were about to get their own investigation.
- Applied as: AGENTS.md "Bounded attempts" tightened: harness or tooling glitches that don't reflect the bot's behaviour are logged and skipped; at most 2-3 attempts on any one problem in a session, then backlog it with what was learned.

## Founder standing instruction: autonomous session turnover (2026-11-26)
- Words (excerpt): "set up automatic session turnover for AI Player on this Mac. Use my existing Claude Code login in Auto mode ... launches one fresh session per bounded mission ... Keep one writer per checkout ... back off on usage limits, and pause after repeated failures with a specific blocker. Keep a single readable status log and alert me for ready-to-join playtests and decisions requiring me."
- Applied as: `scripts/agent/runner.ts` (`npm run runner`), AGENTS.md "Autonomous runner", DEVELOPMENT "Session runner".

## Founder mandate: expanded vision (2026-11-26)
- Words (verbatim excerpts): "If an expert human Minecraft player can accomplish something, AI Player should eventually be capable of accomplishing it independently, and ideally doing it better." "Human-like behaviour should be a deliberate expression of the underlying intelligence, not a limitation of its capabilities." "Build broadly. Integrate early. Test intelligently. Establish finite completion criteria. Deliver playable improvements. Refine selectively."
- Scope: three modes (Human, Expert, Unrestrained; legitimate mechanics only), autonomous game completion and speedrunning (the Dragon Run), goal-driven resource acquisition, original architecture with an end-to-end construction pipeline, elite PvP and parkour, comprehensive mastery, one unified intelligence, model-provider independence; plus breadth before depth (levels L1-L5), finite missions with exit criteria, proportionate testing and token efficiency.
- Applied as: VISION (ambition, modes, flagship capabilities), ARCHITECTURE "Intelligence architecture" and "Reuse, build, research", EVALUATION (levels, status vocabulary, benchmark set, Dragon Run, proportionate testing), ROADMAP (B9-B12, Gate D, A4/A6/A8 raises, slices S5-S8), AGENTS.md (mission, mission charter, bounded attempts, testing, token rules).
- Naming of modes and their exact configuration: open for founder refinement.

## Founder standing instruction: sequencing (2026-11-26)
- Words (verbatim excerpts): "pursue exceptional overall product quality without getting trapped in indefinite optimization of individual subsystems." "Our objective is to ship the world's best Minecraft AI player, not spend months building the world's best isolated Minecraft pathfinding engine." "conclude the initial locomotion milestone within a maximum of two further focused development missions, followed by reassessment." "Prefer vertical slices that deliver complete, observable gameplay experiences over indefinitely expanding isolated technical systems." "Never silently discard existing acceptance criteria or misrepresent incomplete functionality as verified." "We are changing the sequencing of development, not lowering the ultimate quality bar." Applies to every subsystem.
- Applied as: AGENTS.md "Product sequencing"; ROADMAP rules 8-10 (P0/P1/P2, mission budgets, deferral backlog), "Sequencing" (slices S1-S4), A1 budget of 2 missions. P2 deferrals are the agent's call and logged (founder can veto); P1, founder-criterion and past-gate deferrals need founder approval here.
- First application (2026-11-26): A1 criteria R1 head-vs-travel on `natural`, R2 planning p95, R3 human reference runs deferred as P2 to the backlog, still required by Gate A. Founder approved in chat 2026-11-26: "Approve deferrals".

## Founder engineering preference
Rust-first where practical, while preserving Mineflayer and its ecosystem; prefer the best overall result to arbitrary language purity. This is not feedback from a playtest. The coding agent should validate choices independently and avoid asking the founder to choose routine technical details.
