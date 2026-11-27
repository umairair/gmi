# Skill libraries and autonomous loops: Voyager and Mindcraft (2026-11-27)

Time-boxed review for A11 (programs, mind loop, skill learning). Accessed 2026-11-27 from the
default branches. Nothing copied; both are MIT, so ideas and, if ever needed, code are
licence-compatible with notice.

## Voyager (MineDojo), MIT ([LICENSE](https://github.com/MineDojo/Voyager/blob/main/LICENSE))
- **Skill store** (source claim, `voyager/agents/skill.py`): one skill per generated JavaScript
  function, keyed by function name; an LLM writes a description (<= 6 sentences) from the code,
  and only that description is embedded (Chroma). Re-learning a name overwrites the vector and
  saves the file as `NameV2`.
- **Retrieval** (source claim, `skill.py`, `voyager.py`): top-5 by embedding; the query is the
  curriculum's task context, on retries plus a summary of the last run's chat log.
- **Success check** (source claim, `agents/critic.py`): an LLM critic (GPT-4, temperature 0) reads
  inventory, nearby blocks, health and the task and returns `{success, critique}`.
- **Retries** (source claim, `voyager.py`): up to 4; the next attempt gets the previous code,
  execution errors and the critique; then the task is marked failed and the curriculum moves on.
- **Not survival-legitimate** (source claim, `voyager.py` `reset`): sends `/time set` and
  `/difficulty` (peaceful for the first 15 tasks), so its numbers don't transfer to our rules.
- **Reported** (source claim, [arXiv 2305.16291](https://arxiv.org/abs/2305.16291)): 3.3x more
  unique items, tech-tree milestones 6-15x faster; ablations: no self-verification -73% items
  ("most important feedback"), random curriculum -93%; without the skill library it "tends to
  plateau" (no number given).

## Mindcraft (mindcraft-bots), MIT ([LICENSE](https://github.com/mindcraft-bots/mindcraft/blob/main/LICENSE))
- **Commands** (source claim, `src/agent/commands/actions.js`, `queries.js`): ~40 typed `!commands`
  (goToPlayer, collectBlocks, craftRecipe, smeltItem, putInChest, takeFromChest, givePlayer,
  attack, goToBed, useOn, tradeWithVillager, digDown, ...) and queries (stats, inventory,
  nearbyBlocks, entities, craftable). A useful checklist for our coverage table.
- **Modes** (source claim, `src/agent/modes.js`): reflexes (self_preservation, unstuck, cowardice,
  self_defense) interrupt any action; idle behaviours (hunting, item_collecting, torch_placing)
  only interrupt following; each has a priority and an `interrupts` list. Same shape as our
  arbiter priorities.
- **Self-prompting** (source claim, `src/agent/self_prompter.js`): a `!goal` loop re-prompts the
  model every ~2 s after a command, stops after 3 replies without one, restarts after 2 s idle;
  no event wake-ups.
- **Code generation** (source claim, `library/lockdown.js`, README): `!newAction` runs
  model-written JavaScript in an SES compartment with unsafe tamings; its README says it is still
  vulnerable to injection and ships it off by default.
- **Memory** (source claim, `history.js`): last 15 messages; older turns summarized into one
  string capped at 500 characters. Its "skill library" (`library/skill_library.js`) retrieves
  hand-written skill docs by embedding; nothing learned is saved.

## What we take (our decisions, not source facts)
1. Typed programs, not model-written code: Mindcraft's own warning confirms the risk we avoid.
2. Completion checked deterministically from world state, not by an LLM critic; keep Voyager's
   attempt -> check -> critique -> retry (<= 3-4) -> give up loop around it.
3. Key learned skills by the goal and check they met plus a short description, with run count,
   success rate and version; never overwrite silently.
4. Wake the mind loop on events (chat, damage, task done/failed, new entity, time of day) plus a
   slow timer, not fixed 2 s polling; keep a "no action N times in a row -> back off" guard.
5. Every program has explicit tick limits (no `-1` = forever defaults).
6. Structured memory (events, lessons with agent ids), not one summary string.
