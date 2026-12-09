import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GraphStore } from './engine/graph-store.mjs';
import { formatPromptBlock, retrieveSubgraph } from './engine/retriever.mjs';
import { NativeMemorySync } from './engine/native-sync.mjs';
import { captureFromTurn } from './engine/auto-capture.mjs';
import { resolveDataDir } from './engine/schema.mjs';

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    const timer = setTimeout(() => resolve(data), 1500);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => {
      clearTimeout(timer);
      resolve(data);
    });
    process.stdin.on('error', () => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function getStateFilePath(payload) {
  if (payload?.artifactDirectoryPath) {
    return path.join(payload.artifactDirectoryPath, 'scratch', '.memgraph_hook_state.json');
  }
  return path.join(os.tmpdir(), 'memgraph_hook_state.json');
}

function loadHookState(filePath) {
  try {
    if (!fs.existsSync(filePath)) return {};
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) || {};
  } catch {
    return {};
  }
}

function saveHookState(filePath, state) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(state), 'utf8');
  } catch {
    // Non-fatal
  }
}

function writeOut(obj) {
  process.stdout.write(JSON.stringify(obj));
}

async function main() {
  const raw = await readStdin();
  let payload = {};
  try {
    payload = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    writeOut({});
    return;
  }

  const eventName = process.argv[2] || payload.hookEventName || '';
  const dataDir = resolveDataDir(process.argv);
  const store = new GraphStore(dataDir);
  const config = store.loadConfig();

  if (!config.enabled || !config.autoInject) {
    writeOut({});
    return;
  }

  if (eventName === 'Stop') {
    // Auto-capture high-signal durable memories at turn end (never blocks or loops)
    if (
      config.autoCapture !== false &&
      (!payload.terminationReason || payload.terminationReason === 'NO_TOOL_CALL')
    ) {
      try {
        const userInput = String(payload.lastUserInput || '').trim();
        if (userInput.length >= 8) {
          const workspace =
            (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) || payload.cwd || '';
          const convId = payload.conversationId || 'default';
          const statePath = getStateFilePath(payload);
          const hookState = loadHookState(statePath);
          const convRecord = hookState[convId] || { injected: {}, capturedHashes: [] };
          const key = `${userInput.length}:${userInput.slice(0, 64)}`;
          if (!Array.isArray(convRecord.capturedHashes)) convRecord.capturedHashes = [];
          if (!convRecord.capturedHashes.includes(key)) {
            const nativeSync = config.nativeSync?.enabled ? new NativeMemorySync(store) : null;
            captureFromTurn(store, nativeSync, { userInput, workspace, source: 'auto_hook' });
            convRecord.capturedHashes.push(key);
            if (convRecord.capturedHashes.length > 50) convRecord.capturedHashes.shift();
            hookState[convId] = convRecord;
            saveHookState(statePath, hookState);
          }
        }
      } catch {
        // Fail open silently
      }
    }
    writeOut({});
    return;
  }

  const workspace =
    (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) || payload.cwd || '';

  // Fast mtime-cached pull from native GEMINI.md / AGENTS.md / .agents/rules/*.md
  if (config.nativeSync?.enabled && (eventName === 'SessionStart' || Number(payload.invocationNum || 0) === 0)) {
    try {
      const nativeSync = new NativeMemorySync(store);
      nativeSync.syncFromDisk({ extraWorkspaces: workspace ? [workspace] : [] });
    } catch {
      // Never block hooks on sync failure
    }
  }

  const graph = store.loadGraph();
  if (!graph.nodes || graph.nodes.length === 0) {
    writeOut({});
    return;
  }

  const convId = payload.conversationId || 'default';
  const statePath = getStateFilePath(payload);
  const hookState = loadHookState(statePath);
  const convRecord = hookState[convId] || { injected: {} };

  if (eventName === 'SessionStart') {
    const recalled = retrieveSubgraph(graph, {
      query: '',
      workspace,
      topK: Math.min(4, config.maxInjectNodes || 6),
      maxHops: 1,
      minScore: 0.2,
    });

    if (recalled.nodes.length === 0) {
      writeOut({});
      return;
    }

    for (const n of recalled.nodes) {
      convRecord.injected[n.id] = n.updatedAt || '1';
    }
    hookState[convId] = convRecord;
    saveHookState(statePath, hookState);

    writeOut({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: recalled.promptBlock,
          },
        },
      ],
    });
    return;
  }

  if (eventName === 'PreInvocation') {
    // Only inject once per user turn (invocationNum === 0), never on follow-up tool rounds
    if (Number(payload.invocationNum || 0) !== 0) {
      writeOut({ injectSteps: [], terminationBehavior: '' });
      return;
    }

    const userInput = String(payload.lastUserInput || '').trim();
    if (!userInput || userInput.length < 2) {
      writeOut({ injectSteps: [], terminationBehavior: '' });
      return;
    }

    const recalled = retrieveSubgraph(graph, {
      query: userInput,
      workspace,
      topK: config.maxInjectNodes || 6,
      maxHops: config.maxHops ?? 2,
      minScore: config.minScore ?? 0.14,
    });

    // Debounce: only inject nodes that haven't been injected yet (or were updated since)
    const freshNodes = recalled.nodes.filter(
      (n) => convRecord.injected[n.id] !== (n.updatedAt || '1')
    );

    if (freshNodes.length === 0) {
      writeOut({ injectSteps: [], terminationBehavior: '' });
      return;
    }

    const freshIds = new Set(freshNodes.map((n) => n.id));
    const freshEdges = recalled.edges.filter((e) => freshIds.has(e.source) && freshIds.has(e.target));
    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    const block = formatPromptBlock(freshNodes, freshEdges, nodeById);

    for (const n of freshNodes) {
      convRecord.injected[n.id] = n.updatedAt || '1';
    }
    hookState[convId] = convRecord;
    saveHookState(statePath, hookState);

    writeOut({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: block,
          },
        },
      ],
      terminationBehavior: '',
    });
    return;
  }

  writeOut({});
}

main().catch(() => {
  try {
    writeOut({});
  } catch {
    // Fail open silently
  }
});
