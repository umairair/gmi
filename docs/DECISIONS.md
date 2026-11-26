# Engineering decision log

Only record material decisions; avoid bureaucratic overhead. These are bootstrap choices, not immutable architecture.

- Product scope: Minecraft Java first; independent disclosed AI player; local Mac development. First implementation uses an authorized disposable world.
- Technical direction (founder preference, not yet validated): Rust-first original gameplay/intelligence core, with Mineflayer/Pathfinder as likely TypeScript adapter. Evaluate NAPI-RS vs local IPC against an all-TypeScript baseline; compare Azalea and Fabric/Baritone. Keep existing physics/skills where they are reliable. Final architecture, versions and migration triggers pending source inspection and spike; see ARCHITECTURE.
- Runtime reasoning: provider-agnostic goal/skill interface; mock or deterministic provider initially if API access is unavailable. Cloud GPU not required for the initial target.
- Distribution/license: undecided. Do not copy competitor code without checking compatibility. Keep repository private until founder approves release.

- 2026-11-26 / Pin Minecraft Java 1.21.11 for the first slice / Mineflayer 4.39.0 lists it as tested, it runs on the installed Java 21, and the founder can select it in the launcher / alternatives: 26.1 (newest tested by Mineflayer, but needs Java 25 and is newly supported) / evidence: mineflayer `lib/version.js` at 4.39.0, Mojang version metadata / revisit when Pathfinder or our skills need 26.x content.
- 2026-11-26 / Vanilla server with RCON, not Paper / closest to the vanilla target and needs no plugins; RCON on loopback is enough for scenario setup (teleport, list) / revisit if we need plugin-based telemetry or tick control.
- 2026-11-26 / Single Node package at the repo root plus one Rust crate in `core/` / smallest layout that runs both toolchains; no workspace until the boundary spike picks NAPI-RS or IPC.

## Record format
Date / decision / why / alternatives / evidence / risks / when to revisit.
