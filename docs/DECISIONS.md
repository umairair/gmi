# Engineering decision log

Only record material decisions; avoid bureaucratic overhead. These are bootstrap choices, not immutable architecture.

- Product scope: Minecraft Java first; independent disclosed AI player; local Mac development. First implementation uses an authorized disposable world.
- Technical direction (founder preference, not yet validated): Rust-first original gameplay/intelligence core, with Mineflayer/Pathfinder as likely TypeScript adapter. Evaluate NAPI-RS vs local IPC against an all-TypeScript baseline; compare Azalea and Fabric/Baritone. Keep existing physics/skills where they are reliable. Final architecture, versions and migration triggers pending source inspection and spike; see ARCHITECTURE.
- Runtime reasoning: provider-agnostic goal/skill interface; mock or deterministic provider initially if API access is unavailable. Cloud GPU not required for the initial target.
- Distribution/license: undecided. Do not copy competitor code without checking compatibility. Keep repository private until founder approves release.

## Record format
Date / decision / why / alternatives / evidence / risks / when to revisit.
