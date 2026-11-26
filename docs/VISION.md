# Product vision

## Experience
Invite an artificial player into your existing Minecraft Java world as naturally as inviting a friend. The player has its own identity, skin, inventory, equipment, position, health, history, priorities and playstyle. It understands ordinary chat, plays without waiting for commands, and can be a companion, teammate, bodyguard, rival or independent resident. It is clearly identified as AI, but its gameplay should feel human. The goal is enjoyable multiplayer, not anthropomorphic claims or a chatbot wrapped around commands.

The founder cares deeply about taste: the exact moment-to-moment feel, movement, responsiveness, atmosphere and UI. Prefer polish on important moments to a sprawling feature checklist. The comparison target is Sei's Minecraft experience, not its multi-game breadth. Do not assert superiority until measured.

## Representative moments
- “Come here” while exploring: finds the speaker using legitimately available position information or asks for coordinates if needed. Travels naturally, sprint-jumps where appropriate, slows on arrival, looks at the speaker.
- “Let's mine”: brings the necessary tools if available, chooses complementary work, doesn't block the human, reacts to threats and returns to the shared task. Shares items when asked.
- “Protect me until we get back”: matches pace, positions intelligently, prioritizes nearby threats, responds without a cloud round trip, doesn't recklessly attack a teammate, resumes the trip.
- “Let's race to get diamonds”: both players operate under agreed rules; no privileged ore knowledge, creative items or teleportation.
- No request: the agent maintains food and gear, observes surroundings, does something useful aligned with its current commitments, and does not endlessly narrate its life.
- A week later: remembers a known base, shared project and relevant history without inventing events.

## Human-like is contextual, not randomized
Sprint-jump in clear safe terrain when energy and hunger allow; walk or sneak on edges, conserve food when necessary. Smooth camera motion should reflect attention, not arbitrary jitter. Match a teammate's speed and spacing. Stop and orient naturally; respect obstacles and danger. Physically look toward people and interesting events when useful. Competent play can be imperfect without being frustrating. Prefer learned policies only if they offer evidence of improvement over a solid deterministic baseline.

## Target product experience
Eventually: polished Mac-first onboarding; create a player, connect to a supported world/server, choose model and basic identity, then play. In-game chat is enough for normal use. Optional live view, debugging and configuration are secondary. Support legitimate online-mode accounts when feasible; local private worlds first. Multiple agents, server hosting, voice, persistent worlds and other advanced features are future opportunities, not launch requirements.

## Initial scope
A single independent agent in an authorized disposable Java survival test world. One supported game version. Chat, natural movement, following, basic survival/reflexes, and an observable first cooperative interaction. Build the first vertical slice before broad crafting, complex PvP, voice, desktop packaging, model training or multi-game support.

## Constraints
Develop on Apple Silicon (M4 Pro, 24 GB RAM). Local runtime and test server; hosted model API only when needed. The coding-agent subscription (currently Claude Code on Claude Max; the repo is agent-independent) is for development; runtime inference requires separately supported authentication and budget. Avoid unnecessary paid services and large model training. All network/server/account access must be authorized. A real LAN or online-mode world is never the automated test target by default.

## Architectural preference (not a product requirement)
Use Rust for original gameplay and intelligence systems when it provides a useful ownership, correctness, performance or packaging advantage. Keep Mineflayer and existing TypeScript libraries for Minecraft integration where they save work. Model backends and future gameplay adapters should be replaceable at sensible boundaries. The user experience takes priority over language choice; no requirement to maximize Rust line count or use GPU inference.
