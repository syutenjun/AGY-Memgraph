# MemGraph · Graph RAG Personal & Project Memory Plugin for Antigravity

<p align="center">
  <img src="assets/logo.svg" alt="MemGraph Logo" width="88" height="88" />
</p>

<p align="center">
  <a href="README.md">中文</a> · <b>English</b>
</p>

**MemGraph** (`AGY-Memgraph`) is an open-source **Graph RAG** memory system plugin built natively for **Google Antigravity**. Instead of trapping memories inside an isolated black-box database disconnected from your workspace rules, MemGraph unifies an **interactive dual-theme Knowledge Graph MCP App**, a **zero-dependency local multi-hop retrieval engine**, **lifecycle automation hooks**, and **real-time bidirectional sync with Antigravity's native Global & Project Markdown rules**.

---

## Key Features

- **Real-Time Bidirectional Sync: Global Memory × Project Memory**
  - **Global Memory (`scope: "global"`)**: Two-way synced with `~/.gemini/config/rules/memgraph-global.md`, while non-destructively indexing your existing `~/.gemini/GEMINI.md`, `~/.gemini/AGENTS.md`, and `~/.gemini/config/rules/*.md`.
  - **Project Memory (`scope: "project"`)**: Automatically discovers all registered Antigravity projects in `~/.gemini/config/projects/*.json`, syncs project-scoped memories on demand to `<project>/.agents/rules/memgraph-project.md`, and reverse-indexes existing project `GEMINI.md` / `AGENTS.md` / `MEMORY.md` / `.agents/rules/*.md` without ever overwriting hand-written files.
  - **True Master Switch**: Pausing the top-right toggle (`记忆已暂停`) stops hook recall AND cleanly retracts managed rule files while keeping all graph nodes safely preserved in `graph.json`; toggling it back ON restores everything immediately.
- **Original Neural Prism Visual Design & Dual Themes (Dark / Light)**
  - **Obsidian Dark** & **Porcelain Light**: Tracks Antigravity's host theme automatically (`auto`) with one-click manual switching persisted to `config.json`.
  - **Native Dual Entrypoints**: Registered as both a full-page **left sidebar view (`global`)** and a **side pane panel (`aux_pane`)** where any memory node can be attached directly to the next prompt (`updateModelContext`) or sent to the active chat (`sendMessage`).
  - **Anti-Overlap Layout & Calm Focus Controls**: Exact CJK/ASCII pill bounding-box sizing + 64-pass AABB collision & obstacle relaxation, leak-proof click/drag handling, hover peek tooltips, a read-first detail drawer with clickable edge navigation, 4-color category multi-select filters (double-click to solo), and a 3-state semantic edge toggle (`focus` / `all` / `hidden`, defaulting to clean `focus` mode).
- **Zero-Dependency Local Graph RAG Engine (Optional Local/Cloud LLM Upgrade)**
  - Works out of the box with **zero external API keys**: bilingual CJK + English/code BM25 scoring, 1–2 hop subgraph expansion, active workspace boost, high-priority `correction` weighting, and `overrides` conflict superseding.
  - Progressive enhancement: optionally configure **Ollama**, any **OpenAI-compatible local server** (e.g., Qwen / llama.cpp / vLLM), **OpenAI**, or **Google Gemini** right from the UI Settings modal for vector embeddings and LLM triple extraction.
- **Full Lifecycle Automation**
  - `SessionStart` & `PreInvocation` (turn-start only, per-conversation debounced): millisecond local Graph RAG recall injected quietly into context.
  - `Stop` Hook: high-precision automatic capture of explicit directives, roles, workflows, and corrections (strictly filtering casual chat, pasted docs, and secrets), **routed by default to the Pending Memory Inbox** so unreviewed candidates never pollute your active graph or native `.md` rule files.
  - **Zero-API Conflict Detection & Inbox Review**: Automatically flags tool/preference replacements (e.g., `npm -> pnpm`, `Jest -> Vitest`, dark/light switches), polarity contradictions, and near-duplicates, with one-click **Approve / Override (`overrides`) / Merge / Dismiss (with anti-recapture fingerprints)** plus bulk **Approve Safe**.
  - Built-in `memory-consolidate` skill and `memory_review` tool to audit the pending inbox, resolve conflicts, prune redundant edges, and link orphan nodes.

---

## Architecture

```mermaid
flowchart LR
    UI["Dual-Theme Graph MCP App UI<br/>(Global Sidebar / Aux Pane)"] <-->|JSON-RPC app_*| MCP["MemGraph MCP Server<br/>(dist/mcp-server.mjs)"]
    Agent["Antigravity Agent"] <-->|memory_search / upsert / sync| MCP
    Hooks["Lifecycle Hooks<br/>(SessionStart / PreInvocation / Stop)"] <--> Engine["Graph RAG Engine<br/>(graph.json + BM25 + Multi-hop)"]
    MCP <--> Engine
    Engine <-->|Bidirectional Sync| GlobalMD["Global Memory<br/>~/.gemini/config/rules/memgraph-global.md<br/>+ GEMINI.md / AGENTS.md"]
    Engine <-->|Bidirectional Sync| ProjectMD["Project Memory<br/>&lt;project&gt;/.agents/rules/memgraph-project.md<br/>+ Project GEMINI.md / AGENTS.md"]
```

---

## Quick Install

Pre-built zero-dependency runtime bundles (`dist/`) are committed in this repository, so you can install in one step with zero build toolchain required (preserves all existing chats & settings; never force-closes Antigravity):

### Windows (PowerShell)

```powershell
git clone https://github.com/syutenjun/AGY-Memgraph.git
cd AGY-Memgraph
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

### macOS / Linux

```bash
git clone https://github.com/syutenjun/AGY-Memgraph.git
cd AGY-Memgraph
chmod +x install.sh uninstall.sh
./install.sh
```

> Pass `-Rebuild` (Windows) or `--rebuild` (macOS/Linux) if you want to rebuild from `src/` before installing.

### Uninstall

```powershell
# Windows (preserves your memory graph data by default; add -PurgeData to wipe it)
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
```

```bash
# macOS / Linux (preserves your memory graph data by default; add --purge-data to wipe it)
./uninstall.sh
```

---

## Usage

1. **Open the Graph UI**: Click **MemGraph / 个人记忆** in Antigravity's left sidebar, open it from the side pane `+` menu, or simply ask your agent to *"open my memory graph"*.
2. **Switch Global vs. Project Memory**: Use the top-center switcher (`全部 / 全局 Memory / 项目 Memory`) and the auto-discovered Antigravity project selector.
3. **Audit & Consolidate**: Ask your agent to run a full memory graph audit to activate the bundled `memory-consolidate` skill.
4. **Optional Semantic & LLM Enhancement**: Click the top-left gear icon to connect Ollama, a local OpenAI-compatible model endpoint, OpenAI, or Gemini.

---

## Local Development & Testing

```bash
npm install
npm run build
npm test
npm run install:plugin
```

All persistent local state lives under `${PLUGIN_DATA}` (default `~/.gemini/antigravity/plugin_data/memgraph/`):
- `graph.json` — atomic graph store (nodes & edges)
- `config.json` — master toggle, theme preference, hook settings & optional external providers
- `sync-state.json` — `mtime + sha1` cache for fast incremental Markdown sync
- `events.jsonl` — lightweight mutation audit log

---

## License

[MIT](./LICENSE)
