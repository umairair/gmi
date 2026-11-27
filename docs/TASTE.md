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

## Founder decision: runtime model provider and budget (2026-11-26)
Asked "Approve Haiku 5.5 + Sonnet 5.5 with a $20/month dev cap?" (the S2 `[decision]`, research `docs/research/model-provider.md`), the founder answered: "Approve".
- Approved: Claude Haiku 5.5 for chat and intent -> tool calls, Claude Sonnet 5.5 for multi-step planning, behind the provider-agnostic gateway; switch chat to a listed fallback if measured request -> first-action latency isn't ~1-2 s. Development budget: $20/month hard cap. The final model is still the founder's pick after playing with the top 1-2.
- The key: the founder creates it and sets the cap in the Anthropic Console; agents never create, read aloud, log or commit it. It goes in the gitignored `.env.local` at the repo root as `AI_PLAYER_ANTHROPIC_API_KEY=...`, which the adapter loads. Not `ANTHROPIC_API_KEY`: that name would switch Claude Code (and the runner's sessions) to API billing, and the runner strips it from sessions anyway. Until the file exists, use the mock/keyword fallback and don't block on it.
- Next session: remove the answered `[decision]` line in STATUS and do S2 T2 with this.

## Founder instruction: stronger runtime models (2026-11-27)
"make it use stronger models now from the claude api": the bot's chat and mind loop default to Claude Opus 5.5 (`claude-opus-5-5`, low effort), replacing the Haiku 5.5 default approved 2026-11-26. Haiku 5.5, Sonnet 5.5 and Fable 5.2 stay selectable with `AI_PLAYER_CHAT_MODEL`. Asked "Raise the per-session cap to $5 so Opus can play a full session?", the founder answered: "Yes, raise to $5". The per-bot-session cap (`AI_PLAYER_CHAT_BUDGET_USD`) defaults to $5, so is `mind:session`'s; the monthly cap stays whatever the founder sets in the Anthropic Console.

## Founder instruction: runner model (2026-11-26)
"change it to use opus 5.5 high every time": runner sessions are pinned to `--model claude-opus-5-5 --effort high` (`scripts/agent/runner.ts`), not the CLI default. Change only on founder say-so.

## Founder feedback: no hour-long tests (2026-11-26)
While runner session 3 sat in a 5-rep full movement suite after the S1 go-ahead: "man can we just stop that shit and make sure we dont do these hour long tests anymore :(".
- Applied: the session was stopped; AGENTS.md and EVALUATION "Proportionate testing" now cap any single test run at ~10 minutes (targeted scenarios, a few reps; the full suite at most once at 1 rep when closing a milestone; multi-rep full suites only on request). A1's verification line was changed to match.

## Founder decision: A1 residue reclassified, start S1 (2026-11-26)
Asked "Reclassify the rare tunnel trailing as P1 and start S1 now?" (the `[decision]` in STATUS after L3: 163/165, follow-gap overshoots to 9-10 blocks in 1-wide tunnels and stairs, about 1 rep in 25 per lane, never stuck or hurt), the founder answered: "Yes, start S1".
- Approved: the 1-wide-lane follow-gap residue moves from P0 to P1 (ROADMAP "Criteria changes" plus a backlog entry; revisit trigger: the founder's playtest or S1's mining and shelters show the agent trailing underground). A1 stays open only on its founder criteria (the swim/cliff playtest).
- Next runner session: don't continue L4; do STATUS Next action 1 (log the criteria change, A4 Active, start S1 with its charter) and remove the answered `[decision]` line. The L4 sprint change (4785c48) keeps whatever its saved suite shows; if that suite regressed, fix or revert it first.

## Founder direction: runtime model choice (2026-11-26)
- Words: "we'll do api maybe we could look else where as well in our considerations for model, find the cheapest one that is sitll really raally good for us. if its claudes model then so be it but check othres too like openai and google and the chinese etc etc"
- Founder follow-up: "dont make it judge its own test" - no self-made eval graded by the agent.
- Applied as (for slice S2, A5 model gateway): runtime uses a paid API, not the Claude subscription (Anthropic doesn't allow claude.ai login in third-party products). Choose from independent evidence: public, third-party benchmarks and leaderboards for tool calling/function calling, agentic tasks and instruction following, with dates and links; providers' published prices; independently measured latency/throughput. Compare Anthropic, OpenAI, Google and Chinese providers (e.g. DeepSeek, Qwen, Kimi, GLM) and others worth a look; shortlist the cheapest that are really good. The final call is the founder's feel in playtests (try the top 1-2 in-game), not an agent-graded test. A cheap model for routine chat plus a stronger one for planning is allowed. Flag data handling and availability differences in the `[decision]`. Keep the gateway provider-agnostic. Time-box it.

## Founder direction: multi-agent swarms as a flagship (2026-11-26)
- Words (excerpts): "Imagine spawning 2, 5, 20 or eventually 100 independent AI Minecraft players, giving them a single ambitious objective, and watching them intelligently organize themselves and accomplish it together." / "This must be genuine multi-agent cooperation, not simply multiple bots independently executing commands." / "Do not assume a centralized, decentralized or hierarchical architecture is automatically superior" / "ensure the upcoming task lifecycle, goal representation, memory, resource acquisition and construction systems are compatible with future multi-agent execution" / "Do not derail current development or prematurely build an elaborate distributed framework." / "Treat this as an expansion of the ultimate product vision, not a reason to restart or delay the current mission."
- Asked for: shared objectives and hierarchical decomposition; dynamic delegation and specialization; shared knowledge, project state, inventories and logistics; dependency-aware parallel work without duplication or conflicts; independent identities, personalities and reflexes; autonomous recovery; coordinated acquisition, transport, crafting and construction; persistent projects; individual and collective instructions; efficient model use (shared planning, deterministic execution, no needless inter-agent LLM talk); productivity gains measured against one agent; eventually a beautiful live visualization.
- Applied as: VISION flagship "Teams and swarms of AI players"; ARCHITECTURE "Multi-agent coordination" (shared plan, local autonomy, deterministic coordination; rules for the single-agent foundations); DECISIONS entry with evidence (`docs/research/multi-agent.md`); EVALUATION "Team scaling"; ROADMAP: A4 multi-agent-ready [P1], A6/A9 compatibility wording, A7 first two-agent team task (basic swarm brought into Gate A, slice S4), new B13 team projects (2-5 agents, slice S7), D5 city build, D6 10-20 agent logistics and collective progression, new D7 civilization scale (100) and live visualization; AGENTS.md "Multi-agent readiness". The current A1 mission and the S1-S3 order are unchanged.
- Proposed, not approved: the numeric targets (A7 >= 1.5x at N=2; B13 >= 1.7x at 2 and >= 2.8x at 4; D7 >= 25x throughput at 100; token ratio <= 1.5x at N=4) are agent-set starting points, to be re-set with evidence after S7's first measurements.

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

## Founder direction: complete control, its own will, continuous learning (2026-11-27)
- Words (verbatim): "we wanna get to a point where whicher ever model we are using has basically COMPLETE control over the minecraft controls. it is one with the minecraft, and can do anything that is possible for a mc player to do, whenevrer IT wants." Asked five questions (whose goals when idle; what it may do unasked; self-taught skills; data or sight; when), the founder answered: "1. ITS OWN 2. ANYTHING IT WANTS 3. YES , THIS IS IMPORTANT, CONTINUOUS LEARNING, LETS \"FINE-TUNE\" THE MODEL IN A WAY 4. BOTH 5. this would be awesome man".
- Interpretation: (1) when nobody is asking, it pursues goals it chose itself, not the player's; requests still interrupt it. (2) No permission gate on what it may do in the world: it may break, take, build and fight as any player could, including others' builds, when it decides to. The product non-negotiables still hold (legitimate mechanics only, disclosed AI, no anti-cheat evasion, server rules on servers we don't own, no runtime code execution from model output, reflexes never wait on a model). Competence is separate from permission: it should not wreck builds by accident while doing something else. (3) Continuous learning is a core requirement: what works is kept (a skill library of validated programs), what fails becomes a lesson, and every decision is logged as experience. Kept model-agnostic ("whichever model we are using"), so it works through context and retrieval first; weight fine-tuning on that experience is a later `[decision]` (cost, provider, open-weight models). (4) Perception is both structured world state and rendered first-person views. (5) Starts right after S3 mission 2.
- Applied as: ROADMAP A11 "Full control and learning" (Active, slice S4 redefined "Its own player"), A8 own-goals criterion, A6 protected-block criteria reworded (deliberate, logged choice instead of never), criteria changes entry; ARCHITECTURE "Full control"; DECISIONS 2026-11-27 control surface.

## Founder engineering preference
Rust-first where practical, while preserving Mineflayer and its ecosystem; prefer the best overall result to arbitrary language purity. This is not feedback from a playtest. The coding agent should validate choices independently and avoid asking the founder to choose routine technical details.
