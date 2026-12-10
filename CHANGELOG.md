# Changelog

## v1.1.0 — 2026-12-10

### Highlights
- **Windows Zero-Fail Hook Launcher & Telemetry**: Added `scripts/run-hook.cmd` with automatic `scripts/node-path.txt` recording in `install.ps1` / `scripts/install.mjs` and Antigravity runtime fallback, fixing silent `Stop` / `PreInvocation` hook failures on Windows when global `node` is not on `PATH`. Added live Hook health & distillation telemetry (`hook-status.json`) surfaced directly in UI Settings.
- **Eager Core Memory Tools & Proactive Capture Rules**: Marked `memory_search` and `memory_upsert` as `eager: true` in `mcp_config.json` and strengthened `rules/AGENTS.md` triggers so agents proactively persist durable user profile, style, architecture, and correction signals across sessions.
- **Non-Blocking Async Background Distiller**: Added detached `dist/distill-worker.mjs` & `src/engine/distiller.mjs` triggered on `Stop` Hook (never blocking responses), folding multi-step tool-loop transcripts cleanly and supporting both zero-API implicit preference extraction and optional external/local LLMs (with one-click Local OpenAI-compatible `:8080` and Ollama `:11434` presets in Settings + on-demand "Distill Now" button).
- **Pending Memory Inbox (待审收件箱)**: Auto-captured directives, async distilled candidates, and history bootstrap candidates route to a unified `pending` inbox by default (`config.inbox`), completely isolated from Graph RAG retrieval and native `.md` rule files until approved.
- **Zero-API Conflict & Near-Duplicate Detection**: New `conflict-detector.mjs` engine detects tool/preference replacements (e.g., `npm` -> `pnpm`, `Jest` -> `Vitest`, dark/light theme switches), polarity contradictions, and near-duplicates across compatible scopes (with optional embedding cosine boost).
- **One-Click Review & Dismiss Fingerprints**: Review drawer supports **Approve**, **Override** (supersedes old memory + creates `overrides` edge), **Merge**, **Dismiss** (with LRU fingerprint tracking so dismissed items are never re-captured), plus bulk **Approve Safe** for conflict-free items.
- **Agent & Manual Write Integration**: Added `memory_review` MCP tool, `app_distill_recent`, conflict hints on `memory_upsert`, and instant conflict alert banners with one-click override after quick-adding in the UI.

## v1.0.0 — 2026-12-09

### Highlights
- **Original MemGraph Visual Identity**: Debuted the bespoke **Neural Prism** centerpiece emblem & matching `assets/logo.svg`.
- **Dual-Theme Support (Obsidian Dark & Porcelain Light)**: Full CSS-variable dual theme with automatic host-theme tracking (`auto`) plus one-click manual toggle (`dark` / `light`) persisted in config.
- **Global Memory & Project Memory Bidirectional Sync**: Real-time two-way sync with Antigravity native `~/.gemini/config/rules/memgraph-global.md` and `<project>/.agents/rules/memgraph-project.md`, plus non-destructive reverse import of hand-written `GEMINI.md` / `AGENTS.md` / `MEMORY.md` / `.agents/rules/*.md` across all registered Antigravity projects.
- **Zero-Dependency Local Graph RAG Engine**: Bilingual CJK + English/Code BM25 scoring, 1–2 hop subgraph expansion, active workspace boost, `correction` priority weighting, conflict superseding (`overrides`), and optional Ollama / OpenAI-compatible / Gemini embedding & LLM triple extraction.
- **Anti-Overlap Graph Layout & Clean Controls**: Exact CJK/ASCII bounding-box calculation + 64-pass AABB collision & obstacle relaxation, leak-proof click/drag interaction, hover peek tooltip, read-first detail drawer, 4-color category multi-select filter, and 3-state semantic edge display (`focus` / `all` / `hidden`, defaulting to clean `focus` mode).
- **Lifecycle Hooks & History Bootstrap**: Debounced `SessionStart` + `PreInvocation` recall, high-precision `Stop` auto-capture (filtering casual chat, pasted docs, and credentials), and `memory_bootstrap` history scanner.
- **Open-Source Packaging**: MIT License, `.gitignore`, `CONTRIBUTING.md`, and cross-platform one-click `install.ps1` / `install.sh` / `uninstall.ps1` / `uninstall.sh`.
