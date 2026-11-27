# Runtime model provider for S2 (research, 2026-11-26)

Time-boxed desk research for the A5 model gateway (TASTE "runtime model choice": cheapest model that is still really good; independent evidence only, no agent-graded eval; the founder's playtest feel decides). Done by a research subagent; numbers are **source claims** from the pages listed (fetched 2026-11-26), everything under "Inferences" is ours. Not reproduced in-game yet. Conflict of interest: the researcher is a Claude model and the top picks are Claude models; the ranking rests only on the third-party figures below, and the gateway stays provider-agnostic so swapping is cheap.

## Comparison (source claims)
Prices per 1M tokens, input / cached input / output, from provider pricing pages. IntIdx = Artificial Analysis Intelligence Index (by effort). tau2-Air = OpenRouter's continuous tau2-bench Airline (last run 2026-11-20). Speed/TTFT = Artificial Analysis 5-day average; TTFT includes thinking time.

| Model | $ in / cached / out | IntIdx | tau2-Air | tok/s, TTFT | Weights |
|---|---|---|---|---|---|
| Claude Haiku 5.5 | 0.10 / 0.01 / 0.50 | 37 max, 19 low | 72.8% | 222, 6.9 s (low effort, thinking on) | closed |
| GPT-6 Luna | 0.10 / 0.01 / 0.50 | 28 max, 9 non-reasoning | 67.3% | 101, 1.31 s (non-reasoning) | closed |
| DeepSeek V4.1 Flash | 0.30 / 0.006 / 1.20 peak (half off-peak) | 32 max, 19 non-reasoning | 75.1% | 171, 1.09 s (non-reasoning) | MIT, 23 hosts |
| Gemini 3.5 Flash-Lite | 0.30 / 0.03 / 2.50 | 12 (minimal) | 78.3% | 307, 4.79 s | closed |
| GLM 5.3 Flash | 0.15 / ? / 0.50 (Z.ai via OpenRouter) | 28 max | 75.6% | not found | many hosts |
| Claude Sonnet 5.5 | 2 / 0.10 / 10 | 55 max, 41 high, 31 medium | 78.8% | 140, 5.0 s (medium) | closed |
| GPT-6.1 Terra | 1 / 0.05 / 5 | 51 max | 68.4% | not found | closed |
| GPT-6.2 Sol | 2 / 0.10 / 10 | 57 max | not listed | not found | closed |
| Gemini 4 Hydrogen | 1.50 / 0.075 / 7.50 | 54 xhigh | not listed | not found | closed |
| Claude Opus 5.5 | 4 / 0.20 / 20 | 59 max | 75.3% | not found | closed |
| Kimi K3.1 Pro | not found | 47 | 75.6% | not found | open |

Not found: Qwen3.8 Flash, MiniMax M3.1 Flash and Kimi prices; current BFCL scores (board last updated 2026-04-12, before all current models).

## Inferences
- tau2 Airline scores bunch at 67-80% and don't rank well (a frontier model scores below Flash-Lite); use it as a "tool calling works" check. IntIdx is the best independent general signal but rewards long thinking we won't use for chat.
- **Chat + intent -> tool call:** Claude Haiku 5.5 (cheapest list price, tied with GPT-6 Luna, better on both boards). Gap: its only independent TTFT (6.9 s) is with thinking on; thinking-off TTFT is **Untested**. Measure it in our gateway (an objective latency measurement, not a quality eval); if not ~1-2 s, use DeepSeek V4.1 Flash non-reasoning on a non-PRC host, or GPT-6 Luna non-reasoning.
- **Planning:** Claude Sonnet 5.5 (effort medium/high; best tau2 among paid candidates). Alternatives: GPT-6.1 Terra (half price), Gemini 4 Hydrogen.
- **Cost per play-hour** (list prices; 120 chat calls x 3k in (2.5k cached) / 150 out, 10 planning calls x 8k in / 1k out): Haiku chat $0.018 + Sonnet planning $0.26 = **~$0.28/h** (+~$0.30/h if planning thinks ~3k tokens per call); Haiku for everything ~$0.03/h; Luna + Terra ~$0.15/h.

## Data handling (source claims)
- Anthropic: API data not used for training unless opted in; deleted within 30 days (90 if flagged); zero retention available.
- OpenAI: API data not used for training since 2023-03-01; abuse logs up to 30 days.
- Google: paid tier not used to improve products (free tier is: use paid); some Gemini prices double on 2026-12-01 / 2027-01-01.
- DeepSeek first-party: privacy policy (2026-02-10) stores data in China and lists training as a purpose: avoid for a consumer product; use the MIT weights via a US/EU host. Kimi, Qwen, MiniMax API terms not checked.

## Sources
https://artificialanalysis.ai/leaderboards/models (and model pages for claude-haiku-5-5, gpt-6-luna, deepseek-v4-1-flash-1017, gemini-3-5-flash-lite, claude-sonnet-5-5); https://openrouter.ai/benchmarks/tau2-bench-airline; https://taubench.com; https://gorilla.cs.berkeley.edu/leaderboard.html; https://platform.claude.com/docs/en/about-claude/pricing; https://developers.openai.com/api/docs/pricing; https://developers.openai.com/api/docs/guides/your-data; https://aistudio.google.com/docs/pricing; https://api-docs.deepseek.com/quick_start/pricing; https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html; https://openrouter.ai/z-ai/glm-5.3-flash
