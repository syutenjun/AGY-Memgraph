import fs from 'node:fs';
import path from 'node:path';

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function safeReadJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/**
 * Lightweight telemetry & turn-dedup tracker for lifecycle hooks and async distillation.
 * Pending memory items themselves are stored uniformly in GraphStore (status: 'pending').
 */
export class InboxStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.hookStatusPath = path.join(dataDir, 'hook-status.json');
    this.distillStatePath = path.join(dataDir, 'distill-state.json');
    fs.mkdirSync(dataDir, { recursive: true });
  }

  loadDistillState() {
    const data = safeReadJson(this.distillStatePath, null);
    return {
      distilledTurns: data?.distilledTurns && typeof data.distilledTurns === 'object' ? data.distilledTurns : {},
    };
  }

  hasDistilledTurn(turnKey) {
    if (!turnKey) return false;
    return Boolean(this.loadDistillState().distilledTurns[turnKey]);
  }

  markTurnDistilled(turnKey) {
    if (!turnKey) return;
    const state = this.loadDistillState();
    state.distilledTurns[turnKey] = new Date().toISOString();
    const keys = Object.keys(state.distilledTurns);
    if (keys.length > 400) {
      for (const oldKey of keys.slice(0, keys.length - 400)) {
        delete state.distilledTurns[oldKey];
      }
    }
    atomicWriteJson(this.distillStatePath, state);
  }

  loadHookStatus() {
    return safeReadJson(this.hookStatusPath, {
      lastSessionStartAt: null,
      lastPreInvocationAt: null,
      lastStopAt: null,
      lastDistillAt: null,
      totalInjections: 0,
      totalDistilled: 0,
      lastEvent: null,
    });
  }

  recordHookEvent(patch) {
    try {
      const curr = this.loadHookStatus();
      atomicWriteJson(this.hookStatusPath, { ...curr, ...patch });
    } catch {
      // Telemetry is best-effort
    }
  }
}
