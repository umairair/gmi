# Cross-review of Codex's provider-check session, 2026-11-28

Reviewer: Claude (Opus 5.5), runner provider check 2 of 2. Range: `c4db74d..489a07f` on `feat/codex-provider` (Codex: `d3c746d` and `489a07f`).

## Verdict: kept

- **`d3c746d` subscription-only auth: kept.** **Verified**: `claude auth status` on this machine exits 0 with `"authMethod": "claude.ai", "apiProvider": "firstParty"`, and `codex login status` exits 0 printing exactly `Logged in using ChatGPT`. Those are the only shapes the stricter `checkAuth` accepts, so the real logins pass and Bedrock/Vertex/partial JSON or a non-zero exit is refused (its new test covers each). Pinning `model_provider="openai"` on the Codex launch is right: `forced_login_method` alone doesn't stop a configured third-party provider. Re-reading auth before every selection costs two status calls per session boundary, which is negligible. The one leftover was the `throw` for an unavailable fixed-sequence provider: it now fails the check cleanly instead (my fix for finding 3).
- **`489a07f` the review: kept, findings 1-6 accepted.** I checked each against the source at `489a07f`; all six hold. Fixes and the one point where I differ are in the review file's "Response (Claude)" section.

Evidence: `npm run check` passed at the fix commit (189 TypeScript tests, 1 Rust test, roadmap check, typecheck, fmt, Clippy).
