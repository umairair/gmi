---
name: architecture-review
description: Evaluate a proposed Rust, TypeScript or Minecraft adapter architecture change against evidence and product goals. Use before a major boundary change or when evidence suggests the current architecture is limiting.
disable-model-invocation: true
---

Input: the proposed change or question (the founder's or agent's message). Read AGENTS.md, ARCHITECTURE, DECISIONS, STATUS and relevant source, keeping the Rust-first preference in view. Inspect actual dependencies and current runtime evidence. Identify the product problem, compare the smallest viable alternatives, and run a bounded spike or benchmark if justified. Record compatibility, latency, correctness, cancellation, packaging, maintenance and migration risks. Prefer retaining reliable Mineflayer primitives unless evidence warrants replacement. Recommend a choice and implement a reversible local improvement if appropriate; do not start broad rewrites, alter live worlds or spend money without approval. Update DECISIONS and STATUS, including unverified claims and next steps.
