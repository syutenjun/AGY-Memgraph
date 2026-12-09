# Contributing to MemGraph

Thank you for your interest in contributing to **MemGraph**!

## Repository Layout

```text
memgraph/
├── src/
│   ├── engine/
│   │   ├── schema.mjs          # Category/relation schema, scope & config defaults
│   │   ├── tokenizer.mjs       # Bilingual CJK + English/code tokenizer & BM25/cosine
│   │   ├── graph-store.mjs     # Atomic JSON graph persistence, CRUD & auto-linking
│   │   ├── retriever.mjs       # Multi-hop Graph RAG hybrid retriever & prompt formatter
│   │   ├── external-ai.mjs     # Local heuristic parser + optional Ollama/OpenAI/Gemini
│   │   ├── native-sync.mjs     # Bidirectional Global & Project Markdown rules sync
│   │   └── auto-capture.mjs    # High-precision Stop-hook capture & history bootstrap
│   ├── mcp-server.mjs          # MCP Server + MCP App UI resource & tools
│   ├── hook.mjs                # SessionStart / PreInvocation / Stop lifecycle hooks
│   └── ui/                     # Self-contained dual-theme interactive graph MCP App
├── dist/                       # Zero-dependency esbuild runtime bundle (committed for 1-click install)
├── rules/AGENTS.md             # Always-on plugin rule for Antigravity
├── skills/memory-consolidate/  # Graph audit, dedup & conflict-resolution skill
├── assets/logo.svg             # Original MemGraph Neural Prism logo
├── scripts/                    # build.mjs & install.mjs
├── tests/                      # Automated unit & MCP/Hook integration tests (node:test)
├── install.ps1 / install.sh    # Cross-platform 1-click installers
└── uninstall.ps1 / uninstall.sh
```

## Development Workflow

```bash
# 1. Install dev dependencies (esbuild + MCP SDKs)
npm install

# 2. Rebuild zero-dependency dist/ bundle
npm run build

# 3. Run full automated test suite (isolated temp directories; never touches real ~/.gemini)
npm test

# 4. Sync to local Antigravity plugin folder & live-refresh MCP server
npm run install:plugin
```

## UI Fast Iteration Tip

Set `MEMGRAPH_APP_HTML=/path/to/memgraph/dist/app.html` while developing UI changes so reopening the Antigravity sidebar immediately picks up fresh builds.

## Pull Request Guidelines

- Keep runtime `dist/` zero-dependency (no native C++ addons) so Windows/macOS/Linux users can install in one step.
- Always run `npm run build && npm test` before submitting a PR.
- Keep `MEMGRAPH_HOME_DIR` isolated in all tests so tests never read or write real `~/.gemini/` data.
