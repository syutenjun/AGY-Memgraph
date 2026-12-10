#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_DIR="${HOME}/.gemini/config/plugins/memgraph"
REBUILD=0

for arg in "$@"; do
  if [[ "$arg" == "--rebuild" ]]; then
    REBUILD=1
  fi
done

if [[ "$REBUILD" == "1" ]] || [[ ! -f "$REPO_ROOT/dist/mcp-server.mjs" ]] || [[ ! -f "$REPO_ROOT/dist/hook.mjs" ]] || [[ ! -f "$REPO_ROOT/dist/distill-worker.mjs" ]] || [[ ! -f "$REPO_ROOT/dist/app.html" ]]; then
  if ! command -v node >/dev/null 2>&1; then
    echo "[memgraph] Error: Node.js (>= 20) is required to build from source." >&2
    exit 1
  fi
  (
    cd "$REPO_ROOT"
    if [[ ! -d "$REPO_ROOT/node_modules" ]]; then
      echo "[memgraph] Installing build dependencies..."
      npm install --no-audit --no-fund
    fi
    echo "[memgraph] Building zero-dependency plugin bundle..."
    node scripts/build.mjs
  )
fi

FILES=(
  "plugin.json"
  "mcp_config.json"
  "hooks.json"
  "README.md"
  "LICENSE"
  "dist/mcp-server.mjs"
  "dist/hook.mjs"
  "dist/distill-worker.mjs"
  "dist/app.html"
  "rules/AGENTS.md"
  "skills/memory-consolidate/SKILL.md"
  "assets/logo.svg"
)

mkdir -p "$TARGET_DIR"
for rel in "${FILES[@]}"; do
  src="$REPO_ROOT/$rel"
  dst="$TARGET_DIR/$rel"
  if [[ ! -f "$src" ]]; then
    echo "[memgraph] Missing required file: $src" >&2
    exit 1
  fi
  mkdir -p "$(dirname "$dst")"
  cp "$src" "$dst"
done

echo "[memgraph] Installed successfully to: $TARGET_DIR"

if [[ -n "${ANTIGRAVITY_CSRF_TOKEN:-}" ]]; then
  LS_ADDR="${ANTIGRAVITY_LS_ADDRESS:-localhost:5387}"
  if curl -sf -X POST \
    -H "Content-Type: application/json" \
    -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
    -d '{"serverName":"memgraph_memgraph"}' \
    "http://${LS_ADDR}/exa.language_server_pb.LanguageServerService/RefreshMcpServers" >/dev/null; then
    echo "[memgraph] Refreshed MCP server (memgraph_memgraph) live."
  fi
else
  echo "[memgraph] Done! Open Antigravity -> left sidebar 'MemGraph / 个人记忆' or side pane '+' to start."
fi
