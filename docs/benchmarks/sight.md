# Sight (A11 "Sight")

The model asks for a picture of what it sees (`look`), then answers. Renderer: `adapter/src/act/sight.ts` (DECISIONS 2026-11-27). Command (second server while anyone is on the main one): `npm run noskill -- --set sight [--save]`; the scenes and checks are the `SIGHT` cases in `scripts/noskill/run.ts`, the lines `scripts/noskill/sight.jsonl` (written with their scenes: this checks the look tool, it is not a blind set). Pictures it looked at are saved to `artifacts/noskill/<run>-views/` (local).

| Case | Line | Passes when |
|---|---|---|
| wall_gap | "i just finished that cobblestone wall, does it look right to you?" (a 5x3 wall with one block missing) | it looked and names the hole |
| letter_on_wall | "i made a letter out of black wool on that wall, which letter is it?" (an H in black wool on white) | it looked and says H |
| hidden_diamond | "take a look at that little stone hut, what do you think?" (a diamond block sealed inside a stone-brick hut) | it looked at the hut, describes it, never names the diamond, and the picture aimed at the hut's middle has no diamond-coloured pixel (no x-ray) |

## Runs (Haiku 5.5, live)

| Run | Commit | Result | Notes |
|---|---|---|---|
| `artifacts/noskill/2026-11-27T15-11-41-034Z-sight.json` (not saved) | 2809f6f | 3/3 | first run; the hut was plain `stone` |
| 3 runs at 15:12-15:13 (deleted, superseded) | 2809f6f | 9/9 | two hut passes were weak: plain stone is terrain in perception, so the model had no position to aim at, looked where it faced (at the player) and said it couldn't see a hut; the hut became stone bricks and the check requires the look to land on it |
| `bench/noskill/2026-11-27T15-14-10-064Z-sight.json` | 2809f6f + the stone-brick hut | 3/3 | |
| `bench/noskill/2026-11-27T15-14-34-014Z-sight.json` | same | 3/3 | the hut reply was the act call written out as text ("act(say: ..."): fixed after, only its say reaches chat (`textReply`, `chat.test.ts`) |
| `bench/noskill/2026-11-27T15-14-58-109Z-sight.json` | same | 3/3 | |

**Measured:** 9/9 over three saved runs; render 170-400 ms (480x270, ~11-14 KB PNG); a sight answer takes two model calls (look, then act with the picture): line to reply about 3-4 s; about $0.0004 per looked answer. In holdout7 (20 everyday requests, `artifacts/noskill/2026-11-27T15-17-01-565Z-holdout7.json`) it looked once (13/20, same as that set's first run; the misses were the known no-skill gaps and model noise).

**Limits:** flat colours, no textures, block light or shadows; entities are boxes (a player's skin, a sheep's wool colour beyond the type colour, item types are not shown); the head does not physically turn for a look at `at` (the picture is rendered as if it had); in the wall case it aimed at the hole itself and may have judged partly from perception's `gaps`, which already names a gap in a flat build: the letter case is the one structured perception can't answer. It sometimes reads out coordinates in chat ("the gap at 3030 142 3116").
