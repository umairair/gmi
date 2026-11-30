# Independent A12 runner review, 2026-11-30

Reviewed `3eb329d..65dbefe` on main. The scored review covers A12's player, entity and event coverage and the world tool in chat and the autonomous mind. The other four A12 criteria from the range received representative checks. A6 natural-seed work and the founder playtest were **Not checked** in this review.

## Reproduction

- **Reproduced, recorded chat and event stages.** From a clean `65dbefe`, `npm run doctor` and `npm run check` passed (221 TypeScript tests and 1 Rust test). On an empty Fabric 1.21.11 server, `GIT_COMMIT=65dbefe caffeinate -i timeout 9m npm run god:chat -- --save` scored **7/8** on Opus 5.5 ($0.1343). All five chat questions matched the world queries in the trace, including Faraway at 425 51 83 and the buried chest with 3 golden apples and 7 diamonds. Faraway's death at 272 blocks woke the mind, which continued its task. Faraway broke four planks 79 blocks away at Tester's named base and the mind warned Tester (1.966 s from wake). **Not reproduced, original 8/8 total:** the coal errand reached known ore and logged four digs, but the inventory check found one coal at the 150 s timeout. The errand's collection or subsequent movement needs diagnosis under A6. [Run summary](../../bench/god/chat-2026-11-30T11-54-05-346Z.json).
- **Reproduced, autonomous use of an answer.** The same run's `artifacts/god-chat/events-2026-11-30T11-54-05-346Z.jsonl` recorded the hungry mind calling `world` with `{"mobs":"cow,pig,sheep,chicken"}`. The follow-up model call had purpose `world`, then the mind chose `hunt sheep for food` with `goto [49,61,160]`, `kill entity 3523` and `collect mutton`. The saved summary scores the directed chat and notice stages, so inspect the raw trace for this spontaneous decision.
- **Reproduced, loopback API, find and volumes.** At `65dbefe`, `GIT_COMMIT=65dbefe caffeinate -i timeout 2m npm run god -- --save` passed. The TCP listener was on 127.0.0.1 and an unauthenticated `GET /v1/info` returned 401. The 512-block search read 441 loaded and 634 saved chunks, with a longest measured tick of 1.30 ms and longest tick gap of 51.83 ms over five ticks. The 64³ volume contained 262,144 cells. The API also returned player and entity lists and recorded a player's chat event. The initial server status probe in this sandbox missed the already running server. The start attempt stopped at the existing world lock, and the review restored the original server's PID record and used RCON to verify zero players before the probes. [API run summary](../../bench/god/2026-11-30T11-58-28-239Z.json).
- **Reproduced, fresh Fabric server and far-stone gathering.** At `571da12`, `caffeinate -i timeout 5m npm run scenarios -- --scenario far_stone --reps 1 --save-summary` started a fresh disposable server with the cached mod jar and the alternate ports in DEVELOPMENT. The agent discovered the matching mod, walked 109 blocks to the outcrop and mined three cobblestone in 23.4 s, with zero scouts, zero exploratory digs and zero health loss. The original three reps stand as historical evidence. [Scenario summary](../../bench/scenarios/2026-11-30T12-01-51-524Z.json).

## Findings

1. **P0, fixed in `571da12`: implicit mod discovery could attach the disposable world's API to an agent on another game server.** The old spawn path used the local file independent of `AgentOptions.host` and `port`. It now checks the local game address and preserves explicit URL and token configuration. The regression covers loopback on the configured port, another port, a remote host, and explicit configuration.
2. **P1, Not reproduced, A12 “Everyone and everything.”** The demonstrated far player and events hold. `askWorld` fetches only 60 entities within 160 blocks in the current dimension, counts that capped set, and shows details for 15. Those details omit equipment entirely. The raw API serializes main hand for living entities, with armour and offhand supplied by the separate player endpoint. The player's tool result omits offhand. `worldNews` omits chat from its automatic digest, while the API probe proves chat capture only. An equipped distant entity and attributable place, join and chat events reaching the agent need a live fixture.
3. **P1, Not reproduced, A12 “The mind and chat can ask the world.”** The chat and autonomous decision paths hold for the queries above. A live query for `plains` at 124.5 65 82.5 returned `{"biome":"plains","found":null,"note":"none within range"}` through `askWorld`; calling `WorldMod.locate` directly at eye height returned `{"pos":[-228,66,-142],"biome":"plains","dist":417.23}`. The `is_forest` tag worked through the tool. The client tries `#plains` first and treats its empty answer as final. The biome API accepts nonexistent tags as predicates. Validate biome tags and IDs against the registry as the structure path does, then verify both a plain ID and a tag through the tool.
4. **P1, fixed in `571da12`: base alerts mixed unrelated block edits.** A plank broken at 101 64 100 and stone broken at 150 64 100 by the same player were reported as two blocks broken at the named base, with the second coordinates. The regression verifies a one-block urgent base alert and a separate ambient stone break.
5. **P2, harness scoring can wait until the A12 follow-up.** The question checks often test for a query field and any digits in the reply. The notice check can pair a world event with the first unrelated notice decision after the command. Assert returned coordinates and equipment against the fixture, match the wake to its event, and verify the resulting chat line or action. The review checked the matching live trace for the two notices and the autonomous query.

Reproduce the biome edge check on an empty local Fabric server with the default test seed:

```sh
timeout 75s node --import tsx --input-type=module - <<'JS'
import { askWorld, WorldMod } from './adapter/src/act/god.ts';
const mod = WorldMod.fromEnv();
if ((await mod.players()).length) throw new Error('players online');
const position = { x: 124.5, y: 65, z: 82.5 };
const bot = { entity: { position }, game: { dimension: 'overworld' } };
console.log(await mod.locate({ biome: 'plains', at: { ...position, y: position.y + 1.62 } }));
console.log(await askWorld(bot, mod, { biome: 'plains' }, () => []));
console.log(await askWorld(bot, mod, { biome: 'is_forest' }, () => []));
JS
```

`npm run check` passed for the fixes (223 TypeScript tests and 1 Rust test). A12 is 4/7, with two reopened P1s and the founder criterion still open. Continue the active A6 natural-seed iron P0, then use A12's remaining mission for the biome and coverage gaps. The criteria remain in Gate A.
