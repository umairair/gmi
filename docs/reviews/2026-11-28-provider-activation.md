# Two-provider runner: verification before activation, 2026-11-28

Branch `feat/codex-provider` (founder directive, TASTE 2026-11-28; design in DECISIONS 2026-11-28). Author: Claude (Opus 5.5, interactive session).

## Real sessions on both subscriptions
`npm run runner -- --verify-providers 54a9fcb` in the worktree `../ai-player-codex` (its own `.local/runner`, so the live runner on main was untouched):
1. **Codex** (GPT-6.2 Astra, high effort, 6 min, sandboxed, ChatGPT Plus login) independently reviewed the integration: it tightened subscription-auth checks itself (`d3c746d`) and recorded six fix-now defects with reproductions (`2026-11-28-codex-provider-review.md`): a Claude limit reading that never cleared; the check mode passing failed steps; Codex commits that could miss Claude's review; self-restart loading uncommitted runner code; a founder's Codex request losing its steering to Claude; dashboard attribution.
2. **Claude** (Opus 5.5, 5 min) cross-reviewed Codex's commits (kept, `2026-11-28-cross-review.md`), accepted all six findings and fixed them (`13dfb57`), plus two it found itself. Its handoff showed "NOT ok" only because the check's prompt forbade STATUS edits while the guard wanted one (fixed in `13dfb57`: `HANDOFF_SKIP_STATUS` for the check mode only).
- **Verified:** `npm run check` 189 TypeScript tests + Rust (at `bdde026`); `codex login status` "Logged in using ChatGPT", `claude auth status` first-party; Codex usage read from `codex app-server` (`account/rateLimits/read`: 1% of 5 h, 8% of week, plan plus); dashboard on port 4788 against the worktree showed the live Codex session, the Agents card with provider usage, and a signed settings save/reset round trip.

## Failure handling (safe simulation)
An isolated clone with a local bare `origin` and fake `claude`/`codex` CLIs (scratch only), running the real `runner.ts`:
- Codex usage limit before finishing -> Codex out until its reset, Claude takes the session (uncounted retry).
- Claude usage limit while Codex is also out -> "waiting" until the earliest reset (backoff phase), then Codex fallback missions.
- Codex crash (exit 1, no output) -> a counted failure; Claude recovers it next, with the cross-review of Codex's earlier commit.
- Claude login rejected -> alerted once, Codex-only within its 3-a-day cap, then waiting.
- A committed runner edit -> "restarting in place" with the same pid and lock, new code loaded, sessions continue.
- **Not covered:** a real usage limit on either subscription (not exhausted deliberately), parallel sessions (not built), Codex live steering (not supported by `codex exec`).
