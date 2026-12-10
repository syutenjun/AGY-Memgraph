import os from 'node:os';
import path from 'node:path';

export const CATEGORIES = {
  workflow: {
    id: 'workflow',
    label: '工作流',
    enLabel: 'Workflow',
    description: '编码习惯、协作流程、回答风格、工具链与常用工作流偏好',
    defaultImportance: 3,
    accent: '#38bdf8',
  },
  user: {
    id: 'user',
    label: '用户',
    enLabel: 'User',
    description: '职业身份、专业背景、语言偏好、长期目标与个人画像',
    defaultImportance: 4,
    accent: '#2dd4bf',
  },
  project: {
    id: 'project',
    label: '项目',
    enLabel: 'Project',
    description: '代码库结构、技术栈约束、部署约定与特定项目的长期背景',
    defaultImportance: 3,
    accent: '#a78bfa',
  },
  correction: {
    id: 'correction',
    label: '纠正',
    enLabel: 'Correction',
    description: '用户明确纠正过的错误行为与必须遵守的高优先级红线',
    defaultImportance: 5,
    accent: '#fb7185',
  },
};

export const CATEGORY_IDS = Object.keys(CATEGORIES);

export const NODE_STATUSES = ['active', 'pending', 'superseded', 'archived'];

export const RELATION_TYPES = [
  'relates_to',
  'uses',
  'prefers',
  'belongs_to',
  'depends_on',
  'overrides',
  'derived_from',
  'fixes',
];

export const RELATION_LABELS = {
  relates_to: '关联',
  uses: '使用',
  prefers: '偏好',
  belongs_to: '属于',
  depends_on: '依赖',
  overrides: '覆盖纠正',
  derived_from: '衍生自',
  fixes: '修正',
};

export function createDefaultConfig() {
  return {
    enabled: true,
    uiTheme: 'auto', // 'auto' | 'dark' | 'light'
    autoInject: true,
    autoCapture: true,
    asyncDistill: true,
    captureMode: 'inbox', // 'inbox' (safe review first) | 'direct'
    maxInjectNodes: 6,
    maxHops: 2,
    minScore: 0.14,
    inbox: {
      enabled: true,
      routeAutoCapture: true,
      routeBootstrap: true,
      detectConflictsOnWrite: true,
      maxPending: 30,
    },
    nativeSync: {
      enabled: true,
      syncGlobalRules: true,
      syncProjectRules: true,
      importNativeMarkdown: true,
    },
    embedding: {
      enabled: false,
      provider: 'ollama', // 'ollama' | 'openai' | 'gemini'
      baseUrl: 'http://localhost:11434',
      model: 'nomic-embed-text',
      apiKey: '',
    },
    llm: {
      enabled: false,
      provider: 'ollama', // 'ollama' | 'openai' | 'gemini'
      baseUrl: 'http://localhost:11434',
      model: 'qwen2.5:7b',
      apiKey: '',
    },
  };
}

export function createEmptyGraph() {
  const now = new Date().toISOString();
  return {
    version: 1,
    updatedAt: now,
    nodes: [],
    edges: [],
    dismissedHashes: [],
  };
}

export function normalizeCategory(cat) {
  if (!cat) return 'user';
  const raw = String(cat).trim().toLowerCase();
  if (CATEGORY_IDS.includes(raw)) return raw;
  if (raw.includes('工作') || raw.includes('流程') || raw.includes('习惯') || raw.includes('work')) {
    return 'workflow';
  }
  if (raw.includes('项目') || raw.includes('工程') || raw.includes('仓库') || raw.includes('proj')) {
    return 'project';
  }
  if (raw.includes('纠') || raw.includes('修正') || raw.includes('禁止') || raw.includes('corr')) {
    return 'correction';
  }
  return 'user';
}

export function normalizeRelation(rel) {
  if (!rel) return 'relates_to';
  const raw = String(rel).trim().toLowerCase().replace(/\s+/g, '_');
  if (RELATION_TYPES.includes(raw)) return raw;
  return 'relates_to';
}

export function normalizeWorkspace(ws) {
  if (!ws || typeof ws !== 'string') return '';
  let s = ws.trim();
  if (!s) return '';
  if (s.startsWith('file:///')) {
    try {
      s = decodeURIComponent(s.slice(8));
    } catch {
      s = s.slice(8);
    }
  }
  s = s.replace(/\\/g, '/').replace(/\/+$/, '');
  return s;
}

export function normalizeScope(scope, workspace = '') {
  if (scope === 'project') return 'project';
  if (scope === 'global') return 'global';
  return normalizeWorkspace(workspace) ? 'project' : 'global';
}

export function workspaceSlug(ws) {
  const norm = normalizeWorkspace(ws);
  if (!norm) return '';
  const parts = norm.split('/').filter(Boolean);
  return (parts[parts.length - 1] || '').toLowerCase();
}

export function resolveDataDir(argv = process.argv) {
  for (const arg of argv) {
    if (arg.startsWith('--data-dir=')) {
      const val = arg.slice('--data-dir='.length).trim();
      if (val) return path.resolve(val);
    }
  }
  if (process.env.PLUGIN_DATA && process.env.PLUGIN_DATA.trim()) {
    return path.resolve(process.env.PLUGIN_DATA.trim());
  }
  if (process.env.MEMGRAPH_DATA_DIR && process.env.MEMGRAPH_DATA_DIR.trim()) {
    return path.resolve(process.env.MEMGRAPH_DATA_DIR.trim());
  }
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'memgraph');
}
