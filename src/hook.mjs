import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GraphStore } from './engine/graph-store.mjs';
import { InboxStore } from './engine/inbox-store.mjs';
import { formatPromptBlock, retrieveSubgraph } from './engine/retriever.mjs';
import { NativeMemorySync } from './engine/native-sync.mjs';
import { captureFromTurn } from './engine/auto-capture.mjs';
import { resolveDataDir } from './engine/schema.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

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

function spawnAsyncDistillWorker({ dataDir, transcriptPath, conversationId, workspace, userInput }) {
  const workerPath = path.join(__dirname, 'distill-worker.mjs');
  if (!fs.existsSync(workerPath)) return false;

  const args = [
    workerPath,
    `--data-dir=${dataDir}`,
    `--transcript=${transcriptPath || ''}`,
    `--conversation-id=${conversationId || ''}`,
    `--workspace=${workspace || ''}`,
  ];

  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      MEMGRAPH_LAST_INPUT: String(userInput || '').slice(0, 1500),
    },
  });
  child.unref();
  return true;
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
  const inboxStore = new InboxStore(dataDir);
  const config = store.loadConfig();

  if (!config.enabled) {
    writeOut({});
    return;
  }

  const workspace =
    (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) || payload.cwd || '';
  const convId = payload.conversationId || 'default';
  const nowIso = new Date().toISOString();

  if (eventName === 'Stop') {
    inboxStore.recordHookEvent({ lastStopAt: nowIso, lastEvent: 'Stop' });

    if (!payload.terminationReason || payload.terminationReason === 'NO_TOOL_CALL') {
      const userInput = String(payload.lastUserInput || '').trim();
      const transcriptPath = String(payload.transcriptPath || '').trim();

      // 1. Fast synchronous capture for explicit directives (routes to Pending Inbox by default, or active graph if inbox disabled)
      const routeToInbox = config.inbox?.enabled !== false && config.inbox?.routeAutoCapture !== false;
      let syncCapturedCount = 0;
      if (config.autoCapture !== false && userInput.length >= 8) {
        try {
          const statePath = getStateFilePath(payload);
          const hookState = loadHookState(statePath);
          const convRecord = hookState[convId] || { injected: {}, capturedHashes: [] };
          const key = `${userInput.length}:${userInput.slice(0, 64)}`;
          if (!Array.isArray(convRecord.capturedHashes)) convRecord.capturedHashes = [];
          if (!convRecord.capturedHashes.includes(key)) {
            const nativeSync = config.nativeSync?.enabled ? new NativeMemorySync(store) : null;
            const capRes = captureFromTurn(store, nativeSync, {
              userInput,
              workspace,
              source: 'auto_hook',
              routeToInbox,
            });
            syncCapturedCount = (capRes.captured?.length || 0) + (capRes.pending?.length || 0);
            convRecord.capturedHashes.push(key);
            if (convRecord.capturedHashes.length > 50) convRecord.capturedHashes.shift();
            hookState[convId] = convRecord;
            saveHookState(statePath, hookState);
          }
        } catch {
          // Fail open
        }
      }

      // 2. Non-blocking background distillation for full transcript & implicit preferences into Pending Inbox
      if (
        config.asyncDistill !== false &&
        config.inbox?.enabled !== false &&
        (transcriptPath || (userInput.length >= 6 && syncCapturedCount === 0))
      ) {
        try {
          spawnAsyncDistillWorker({
            dataDir,
            transcriptPath,
            conversationId: convId,
            workspace,
            userInput,
          });
        } catch {
          // Never block agent stop
        }
      }
    }

    writeOut({});
    return;
  }

  if (!config.autoInject) {
    writeOut({});
    return;
  }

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
    if (eventName === 'SessionStart') {
      inboxStore.recordHookEvent({ lastSessionStartAt: nowIso, lastEvent: 'SessionStart' });
    } else if (eventName === 'PreInvocation' && Number(payload.invocationNum || 0) === 0) {
      inboxStore.recordHookEvent({ lastPreInvocationAt: nowIso, lastEvent: 'PreInvocation' });
    }
    writeOut({});
    return;
  }

  const statePath = getStateFilePath(payload);
  const hookState = loadHookState(statePath);
  const convRecord = hookState[convId] || { injected: {} };

  if (eventName === 'SessionStart') {
    inboxStore.recordHookEvent({ lastSessionStartAt: nowIso, lastEvent: 'SessionStart' });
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
    inboxStore.recordHookEvent({
      totalInjections: (inboxStore.loadHookStatus().totalInjections || 0) + recalled.nodes.length,
    });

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

    inboxStore.recordHookEvent({ lastPreInvocationAt: nowIso, lastEvent: 'PreInvocation' });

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
    inboxStore.recordHookEvent({
      totalInjections: (inboxStore.loadHookStatus().totalInjections || 0) + freshNodes.length,
    });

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
