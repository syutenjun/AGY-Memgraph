# Changelog

## v1.0.0 — 2026-12-09

### Highlights
- **Original MemGraph Visual Identity**: Debuted the bespoke **Neural Prism** centerpiece emblem & matching `assets/logo.svg`.
- **Dual-Theme Support (Obsidian Dark & Porcelain Light)**: Full CSS-variable dual theme with automatic host-theme tracking (`auto`) plus one-click manual toggle (`dark` / `light`) persisted in config.
- **Global Memory & Project Memory Bidirectional Sync**: Real-time two-way sync with Antigravity native `~/.gemini/config/rules/memgraph-global.md` and `<project>/.agents/rules/memgraph-project.md`, plus non-destructive reverse import of hand-written `GEMINI.md` / `AGENTS.md` / `MEMORY.md` / `.agents/rules/*.md` across all registered Antigravity projects.
- **Zero-Dependency Local Graph RAG Engine**: Bilingual CJK + English/Code BM25 scoring, 1–2 hop subgraph expansion, active workspace boost, `correction` priority weighting, conflict superseding (`overrides`), and optional Ollama / OpenAI-compatible / Gemini embedding & LLM triple extraction.
- **Anti-Overlap Graph Layout & Clean Controls**: Exact CJK/ASCII bounding-box calculation + 64-pass AABB collision & obstacle relaxation, leak-proof click/drag interaction, hover peek tooltip, read-first detail drawer, 4-color category multi-select filter, and 3-state semantic edge display (`focus` / `all` / `hidden`, defaulting to clean `focus` mode).
- **Lifecycle Hooks & History Bootstrap**: Debounced `SessionStart` + `PreInvocation` recall, high-precision `Stop` auto-capture (filtering casual chat, pasted docs, and credentials), and `memory_bootstrap` history scanner.
- **Open-Source Packaging**: MIT License, `.gitignore`, `CONTRIBUTING.md`, and cross-platform one-click `install.ps1` / `install.sh` / `uninstall.ps1` / `uninstall.sh`.
