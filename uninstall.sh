#!/usr/bin/env bash
set -euo pipefail

PLUGIN_DIR="${HOME}/.gemini/config/plugins/memgraph"
DATA_DIR="${HOME}/.gemini/antigravity/plugin_data/memgraph"
GLOBAL_RULE="${HOME}/.gemini/config/rules/memgraph-global.md"
PURGE=0

for arg in "$@"; do
  if [[ "$arg" == "--purge-data" ]]; then
    PURGE=1
  fi
done

if [[ -d "$PLUGIN_DIR" ]]; then
  rm -rf "$PLUGIN_DIR"
  echo "[memgraph] Removed plugin directory: $PLUGIN_DIR"
else
  echo "[memgraph] Plugin directory not found (already removed)."
fi

if [[ "$PURGE" == "1" ]]; then
  [[ -d "$DATA_DIR" ]] && rm -rf "$DATA_DIR" && echo "[memgraph] Purged memory data: $DATA_DIR"
  [[ -f "$GLOBAL_RULE" ]] && rm -f "$GLOBAL_RULE" && echo "[memgraph] Removed global rule: $GLOBAL_RULE"
else
  echo "[memgraph] Your memory data is preserved at: $DATA_DIR (pass --purge-data to delete it)."
fi
