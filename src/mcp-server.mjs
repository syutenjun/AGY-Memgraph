import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import { GraphStore } from './engine/graph-store.mjs';
import { InboxStore } from './engine/inbox-store.mjs';
import { retrieveSubgraph } from './engine/retriever.mjs';
import { computeExternalEmbedding, extractMemorySmart } from './engine/external-ai.mjs';
import { NativeMemorySync } from './engine/native-sync.mjs';
import { bootstrapFromHistory } from './engine/auto-capture.mjs';
import { distillRecentSessionsToInbox } from './engine/distiller.mjs';
import { CATEGORIES, RELATION_TYPES, resolveDataDir } from './engine/schema.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_URI = 'ui://memgraph/app.html';

const dataDir = resolveDataDir(process.argv);
const store = new GraphStore(dataDir);
const inboxStore = new InboxStore(dataDir);
const nativeSync = new NativeMemorySync(store);

function buildFullState({ extraWorkspaces = [], syncFromDisk = true, forceSync = false, includeArchived = false } = {}) {
  let pullSummary = null;
  if (syncFromDisk) {
    pullSummary = nativeSync.syncFromDisk({ extraWorkspaces, force: forceSync });
  }
  const state = store.getState({ includeArchived });
  const sync = nativeSync.getSyncSummary(extraWorkspaces);
  const hookStatus = inboxStore.loadHookStatus();
  return {
    ...state,
    sync,
    hookStatus,
    lastPull: pullSummary,
  };
}

function loadAppHtml() {
  const candidates = [
    process.env.MEMGRAPH_APP_HTML,
    path.join(__dirname, 'app.html'),
    path.join(__dirname, '..', 'dist', 'app.html'),
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return fs.readFileSync(p, 'utf8');
    }
  }
  return '<!doctype html><html><body style="background:#0d0d0f;color:#e4e4e7;font-family:sans-serif;padding:24px">MemGraph UI bundle not found. Run npm run build.</body></html>';
}

const server = new McpServer({
  name: 'memgraph',
  version: '1.1.0',
});

// 1. Register MCP App UI HTML resource
registerAppResource(
  server,
  'MemGraph 个人记忆图谱 UI',
  APP_URI,
  {
    description: 'MemGraph 交互式个人与项目记忆知识图谱界面（支持暗夜/白日双主题）',
    mimeType: RESOURCE_MIME_TYPE,
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: RESOURCE_MIME_TYPE,
        text: loadAppHtml(),
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  })
);

// 2. Entrypoint UI Tool: opens in aux_pane, global sidebar, or inline
registerAppTool(
  server,
  'open_memory_graph',
  {
    title: '个人记忆',
    description:
      '打开 MemGraph 个人与项目记忆知识图谱界面（支持暗夜/白日双主题、全局与项目记忆切换、Graph RAG 多跳检索与原生规则双向同步）。',
    inputSchema: {
      focusCategory: z
        .enum(['workflow', 'user', 'project', 'correction'])
        .optional()
        .describe('可选：默认聚焦的分类枢纽'),
      scope: z.enum(['all', 'global', 'project']).optional().describe('可选：初始作用域视图（全部 / 全局 / 项目）'),
      highlightNodeId: z.string().optional().describe('可选：高亮并打开详情的记忆节点 ID'),
      query: z.string().optional().describe('可选：打开时预填的检索关键词'),
      viewMode: z.enum(['graph', 'list']).optional().describe('可选：初始视图模式'),
      workspace: z.string().optional().describe('可选：当前工作区路径'),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: '个人记忆' },
          { type: 'global', title: '个人记忆' },
        ],
      },
    },
  },
  async (args = {}) => {
    const extraWorkspaces = args.workspace ? [args.workspace] : [];
    const state = buildFullState({ extraWorkspaces, syncFromDisk: true });
    const inboxNote =
      state.pendingCount > 0
        ? `；待审收件箱 ${state.pendingCount} 条${
            state.conflictPendingCount > 0 ? `（含 ${state.conflictPendingCount} 条疑似冲突）` : ''
          }`
        : '';
    const summary = `个人记忆图谱（${state.config.enabled ? '记忆已开启' : '记忆已暂停'}）：共 ${
      state.totalActive
    } 条活跃记忆（全局 ${state.scopeCounts.global} / 项目 ${state.scopeCounts.project}；工作流 ${
      state.counts.workflow
    } / 用户 ${state.counts.user} / 项目 ${state.counts.project} / 纠正 ${state.counts.correction}），${
      state.totalEdges
    } 条关系边，已关联 ${state.sync.projects.length} 个 Antigravity 项目${inboxNote}。`;
    return {
      content: [{ type: 'text', text: summary }],
      structuredContent: {
        state,
        initialFocus: {
          focusCategory: args.focusCategory || null,
          scope: args.scope || 'all',
          highlightNodeId: args.highlightNodeId || null,
          query: args.query || '',
          viewMode: args.viewMode || 'graph',
          workspace: args.workspace || '',
        },
      },
    };
  }
);

// 3. Model + App Tools (Graph RAG core operations)
server.registerTool(
  'memory_search',
  {
    title: '检索个人记忆图谱 (Graph RAG)',
    description:
      '使用本地 Graph RAG（中英文分词 BM25 + 可选语义向量 + 1~2 跳图谱关系扩展 + 当前项目与纠正加权）检索相关个人记忆与子图关系链。',
    inputSchema: {
      query: z.string().default('').describe('检索关键词或当前用户问题'),
      workspace: z.string().optional().describe('当前工作区路径或项目名，用于项目维度加权'),
      scope: z.enum(['all', 'global', 'project']).optional().describe('限定作用域：all / global / project'),
      categories: z
        .array(z.enum(['workflow', 'user', 'project', 'correction']))
        .optional()
        .describe('可选：限定分类'),
      topK: z.number().int().min(1).max(30).optional().describe('最多返回节点数，默认 8'),
      hops: z.number().int().min(0).max(3).optional().describe('图谱多跳扩展跳数，默认 2'),
      includeSuperseded: z.boolean().optional().describe('是否包含已被纠正覆盖的旧记忆'),
    },
  },
  async (args) => {
    nativeSync.syncFromDisk({ extraWorkspaces: args.workspace ? [args.workspace] : [] });
    const config = store.loadConfig();
    const graph = store.loadGraph();
    const queryEmbedding = config.embedding?.enabled
      ? await computeExternalEmbedding(args.query || '', config.embedding)
      : null;

    const result = retrieveSubgraph(graph, {
      query: args.query || '',
      queryEmbedding,
      workspace: args.workspace || '',
      scope: args.scope || 'all',
      categories: args.categories,
      topK: args.topK ?? 8,
      maxHops: args.hops ?? config.maxHops ?? 2,
      minScore: args.query ? 0.08 : 0.1,
      includeSuperseded: Boolean(args.includeSuperseded),
    });

    if (result.nodes.length > 0) {
      store.touchNodes(result.nodes.map((n) => n.id));
    }

    const text =
      result.nodes.length > 0
        ? result.promptBlock
        : '未检索到匹配的个人记忆节点。';

    return {
      content: [{ type: 'text', text }],
      structuredContent: result,
    };
  }
);

server.registerTool(
  'memory_upsert',
  {
    title: '新增或更新个人记忆节点',
    description:
      '将用户的偏好、身份、工作流规范、项目约定或明确纠正写入个人记忆图谱。会自动去重、按共享实体与项目自动建边，并支持指定显式关系边或覆盖旧记忆。',
    inputSchema: {
      category: z
        .enum(['workflow', 'user', 'project', 'correction'])
        .describe('分类：workflow(工作流) / user(用户) / project(项目) / correction(纠正)'),
      scope: z
        .enum(['global', 'project'])
        .optional()
        .describe('作用域：global(全局 Memory，同步至 ~/.gemini/config/rules/memgraph-global.md) 或 project(项目 Memory，同步至 <workspace>/.agents/rules/memgraph-project.md)'),
      title: z.string().min(1).max(60).describe('简洁的节点标题（建议 4~20 字）'),
      content: z.string().min(1).describe('完整清晰的记忆陈述或规则'),
      entities: z.array(z.string()).optional().describe('关键实体标签（如技术栈、工具名、项目名），用于自动构图'),
      workspace: z.string().optional().describe('项目 Memory 对应的工作区绝对路径（全局记忆留空）'),
      importance: z.number().int().min(1).max(5).optional().describe('重要度 1~5（纠正类默认 5）'),
      supersedesId: z.string().optional().describe('若本条是对某条旧记忆的纠正/更新，传入旧节点 ID'),
      links: z
        .array(
          z.object({
            targetId: z.string().optional(),
            targetTitle: z.string().optional(),
            relation: z.enum(RELATION_TYPES).optional(),
            label: z.string().optional(),
            weight: z.number().min(0.1).max(1).optional(),
          })
        )
        .optional()
        .describe('显式建立的图谱关系边'),
      id: z.string().optional().describe('若更新已有节点，可传节点 ID'),
      forceNew: z.boolean().optional().describe('跳过近似去重，强制新建节点'),
    },
  },
  async (args) => {
    const config = store.loadConfig();
    const embedding = config.embedding?.enabled
      ? await computeExternalEmbedding(`${args.title}\n${args.content}`, config.embedding)
      : undefined;

    const result = store.upsertNode({
      ...args,
      source: 'agent',
      embedding,
      detectConflicts: Boolean(config.inbox?.detectConflictsOnWrite),
    });
    const syncRes = nativeSync.syncToDisk({
      extraWorkspaces: result.node.workspace ? [result.node.workspace] : [],
    });

    const catLabel = CATEGORIES[result.node.category]?.label || result.node.category;
    const scopeLabel = result.node.scope === 'project' ? `项目Memory` : '全局Memory';
    const syncNote =
      syncRes.writtenFiles.length > 0 ? `，已同步到原生规则文件 ${syncRes.writtenFiles[0]}` : '';
    const conflictNote =
      result.conflicts?.length > 0
        ? `\n⚠️ 冲突提示：检测到 ${result.conflicts.length} 条疑似冲突/重复旧记忆（最相关：「${
            result.conflicts[0].targetTitle
          }」[${result.conflicts[0].targetId}]，原因：${result.conflicts[0].reasons.join('、')}）。如确需覆盖旧规则，可调用 memory_upsert 传入 supersedesId 或用 memory_link 建立 overrides 边。`
        : '';
    const msg = `已${result.action === 'created' ? '新增' : '更新'}[${scopeLabel}·${catLabel}]记忆「${
      result.node.title
    }」(id: ${result.node.id})，新建关系边 ${result.createdEdges.length} 条${syncNote}。${conflictNote}`;

    return {
      content: [{ type: 'text', text: msg }],
      structuredContent: { ...result, syncRes },
    };
  }
);

server.registerTool(
  'memory_link',
  {
    title: '管理记忆图谱关系边',
    description: '在两个记忆节点之间建立或删除语义关系边（如 uses / prefers / depends_on / overrides / fixes）。',
    inputSchema: {
      action: z.enum(['create', 'delete']).default('create'),
      source: z.string().optional().describe('源节点 ID（create 时必填）'),
      target: z.string().optional().describe('目标节点 ID（create 时必填）'),
      relation: z.enum(RELATION_TYPES).optional().describe('关系类型'),
      label: z.string().optional().describe('可选自定义边标签'),
      weight: z.number().min(0.1).max(1).optional().describe('关系权重 0.1~1.0'),
      edgeId: z.string().optional().describe('边 ID（delete 时必填）'),
    },
  },
  async (args) => {
    if (args.action === 'delete') {
      if (!args.edgeId) throw new Error('edgeId is required when action is delete');
      const res = store.deleteEdge(args.edgeId);
      return {
        content: [{ type: 'text', text: res.deleted ? `已删除关系边 ${args.edgeId}` : '未找到该关系边' }],
        structuredContent: res,
      };
    }
    if (!args.source || !args.target) {
      throw new Error('source and target are required when action is create');
    }
    const edge = store.createEdge({
      source: args.source,
      target: args.target,
      relation: args.relation || 'relates_to',
      label: args.label || '',
      weight: args.weight ?? 0.8,
      auto: false,
    });
    return {
      content: [
        {
          type: 'text',
          text: edge
            ? `已建立关系边：${args.source} --(${edge.relation})--> ${args.target}`
            : '相同关系边已存在，已更新权重。',
        },
      ],
      structuredContent: { edge },
    };
  }
);

server.registerTool(
  'memory_delete',
  {
    title: '删除或归档记忆节点',
    description: '删除（或软归档）指定的个人记忆节点及其关联边。',
    inputSchema: {
      id: z.string().min(1).describe('记忆节点 ID'),
      hard: z.boolean().optional().default(true).describe('true 彻底删除，false 软归档'),
    },
  },
  async (args) => {
    const res = store.deleteNode(args.id, { hard: args.hard !== false });
    nativeSync.syncToDisk({ extraWorkspaces: res.node?.workspace ? [res.node.workspace] : [] });
    return {
      content: [
        {
          type: 'text',
          text: res.deleted
            ? `已${args.hard === false ? '归档' : '删除'}记忆节点「${res.node?.title || args.id}」并已同步原生规则文件`
            : `未找到节点 ${args.id}`,
        },
      ],
      structuredContent: res,
    };
  }
);

server.registerTool(
  'memory_sync',
  {
    title: '双向同步全局与项目原生记忆文件',
    description:
      '立即执行一次全量双向同步：扫描 Antigravity 全局与各项目的 GEMINI.md / AGENTS.md / .agents/rules/*.md 导入图谱，并将图谱中的全局/项目记忆同步写回原生规则文件。',
    inputSchema: {
      workspace: z.string().optional().describe('可选：附带扫描的当前工作区路径'),
    },
  },
  async (args = {}) => {
    const extraWorkspaces = args.workspace ? [args.workspace] : [];
    const pull = nativeSync.syncFromDisk({ extraWorkspaces, force: true });
    const push = nativeSync.syncToDisk({ extraWorkspaces });
    const text = `双向同步完成：从原生 Markdown 导入 ${pull.imported} 条、更新 ${pull.updated} 条、清理 ${pull.removed} 条；写入规则文件 ${push.writtenFiles.length} 个（覆盖 ${pull.projects.length} 个已注册项目）。`;
    return {
      content: [{ type: 'text', text }],
      structuredContent: { pull, push },
    };
  }
);

server.registerTool(
  'memory_review',
  {
    title: '审核待审记忆收件箱与冲突',
    description:
      '查看或处置自动捕获/历史冷启动进入待审收件箱（pending）的候选记忆，支持列出待审与冲突对比、单条批准/覆盖旧记忆(overrides)/合并到旧记忆/丢弃，以及一键批量通过无冲突项。',
    inputSchema: {
      action: z
        .enum(['list', 'approve', 'override', 'merge', 'dismiss', 'approve_safe', 'dismiss_all'])
        .default('list')
        .describe('操作类型：list 查看收件箱，approve 批准，override 覆盖旧记忆，merge 合并到旧记忆，dismiss 丢弃，approve_safe 批量批准无冲突项，dismiss_all 清空待审'),
      id: z.string().optional().describe('待审节点 ID（单条操作时必填）'),
      targetId: z.string().optional().describe('目标活跃节点 ID（override / merge 时必填）'),
      patch: z
        .object({
          title: z.string().optional(),
          content: z.string().optional(),
          category: z.enum(['workflow', 'user', 'project', 'correction']).optional(),
          scope: z.enum(['global', 'project']).optional(),
          workspace: z.string().optional(),
          entities: z.array(z.string()).optional(),
          importance: z.number().int().min(1).max(5).optional(),
        })
        .optional()
        .describe('可选：在批准/覆盖/合并时顺手修正字段'),
    },
  },
  async (args = {}) => {
    const action = args.action || 'list';
    if (action === 'list') {
      const state = buildFullState({ syncFromDisk: false });
      if (state.pendingCount === 0) {
        return {
          content: [{ type: 'text', text: '待审记忆收件箱当前为空。' }],
          structuredContent: { pendingCount: 0, conflictPendingCount: 0, pendingNodes: [] },
        };
      }
      const lines = [
        `待审收件箱共 ${state.pendingCount} 条（其中 ${state.conflictPendingCount} 条存在疑似冲突/重复）：`,
      ];
      for (const n of state.pendingNodes) {
        const cat = CATEGORIES[n.category]?.label || n.category;
        const scopeTag = n.scope === 'project' ? `项目:${n.workspace}` : '全局';
        const conflicts = n.pendingMeta?.conflicts || [];
        const conflictHint =
          conflicts.length > 0
            ? ` ⚠️ ${conflicts[0].kindLabel} -> 「${conflicts[0].targetTitle}」(${conflicts[0].targetId}: ${conflicts[0].reasons.join('、')})`
            : ' ✅ 无冲突';
        lines.push(`- [${n.id}] (${scopeTag}·${cat}) ${n.title}: ${n.content}${conflictHint}`);
      }
      return {
        content: [{ type: 'text', text: lines.join('\n') }],
        structuredContent: {
          pendingCount: state.pendingCount,
          conflictPendingCount: state.conflictPendingCount,
          pendingNodes: state.pendingNodes,
        },
      };
    }

    if (action === 'approve_safe' || action === 'dismiss_all') {
      const res = store.bulkReviewPending({ action });
      if (res.processed > 0 && action === 'approve_safe') {
        nativeSync.syncToDisk({ extraWorkspaces: res.workspaces || [] });
      }
      const text =
        action === 'approve_safe'
          ? `已批量批准 ${res.processed} 条无冲突记忆并同步原生规则文件，剩余 ${res.remaining} 条待审（含冲突项）。`
          : `已清空并丢弃 ${res.processed} 条待审记忆。`;
      return {
        content: [{ type: 'text', text }],
        structuredContent: res,
      };
    }

    if (!args.id) {
      throw new Error(`id is required for action=${action}`);
    }
    const config = store.loadConfig();
    const pendingNode = store.getNode(args.id);
    let embedding = null;
    if (config.embedding?.enabled && action !== 'dismiss' && pendingNode) {
      const nextTitle = args.patch?.title || pendingNode.title;
      const nextContent = args.patch?.content || pendingNode.content;
      embedding = await computeExternalEmbedding(`${nextTitle}\n${nextContent}`, config.embedding);
    }

    const res = store.reviewPendingNode(args.id, {
      action,
      targetId: args.targetId || '',
      patch: args.patch || {},
      embedding,
    });
    if (action !== 'dismiss') {
      const extraWs = [res.node?.workspace, res.supersededNode?.workspace].filter(Boolean);
      nativeSync.syncToDisk({ extraWorkspaces: extraWs });
    }
    const labelMap = {
      approved: `已批准「${res.node?.title}」入库并同步原生规则文件`,
      overridden: `已批准「${res.node?.title}」并覆盖旧记忆「${res.supersededNode?.title}」(建立 overrides 边)`,
      merged: `已合并待审项到「${res.node?.title}」并同步原生规则文件`,
      dismissed: `已丢弃待审项「${res.node?.title}」（已记录指纹避免重复捕获）`,
    };
    return {
      content: [{ type: 'text', text: labelMap[res.action] || '已处理' }],
      structuredContent: res,
    };
  }
);

server.registerTool(
  'memory_bootstrap',
  {
    title: '从历史对话冷启动提取个人记忆',
    description:
      '扫描本机 Antigravity 历史对话记录（~/.gemini/antigravity/brain/），高精准提炼长期偏好、身份、工作流、项目约束与纠正写入图谱，并自动双向同步至全局与项目原生规则文件。',
    inputSchema: {
      maxConversations: z.number().int().min(1).max(200).optional().default(80),
      maxNewNodes: z.number().int().min(1).max(50).optional().default(20),
    },
  },
  async (args = {}) => {
    const res = bootstrapFromHistory(store, nativeSync, {
      maxConversations: args.maxConversations ?? 80,
      maxNewNodes: args.maxNewNodes ?? 20,
    });
    const destNote = res.routedToInbox
      ? '已进入待审收件箱（可在图谱右上角「待审」或调用 memory_review 确认后生效）'
      : '已同步至全局/项目原生规则文件';
    const text = `历史冷启动完成：扫描 ${res.scannedConversations} 个会话（${res.scannedMessages} 条用户输入），新提取 ${res.created.length} 条高价值记忆（跳过重复 ${res.skippedDuplicates} 条），${destNote}。`;
    return {
      content: [{ type: 'text', text }],
      structuredContent: res,
    };
  }
);

server.registerTool(
  'memory_stats',
  {
    title: '查看个人记忆统计与状态',
    description: '返回当前个人记忆图谱的开关状态、全局/项目分布、四类节点计数、边数量与原生同步状态。',
    inputSchema: {},
  },
  async () => {
    const state = buildFullState({ syncFromDisk: true });
    const mode = state.config.embedding?.enabled
      ? `混合语义模式 (${state.config.embedding.provider}/${state.config.embedding.model})`
      : '纯本地 Graph RAG 模式 (BM25 + 多跳图谱)';
    const text = [
      `状态：${state.config.enabled ? '记忆已开启' : '记忆已暂停'}（自动注入：${
        state.config.autoInject ? '开' : '关'
      } · 原生规则双向同步：${state.config.nativeSync?.enabled ? '开' : '关'}）`,
      `模式：${mode}`,
      `作用域分布：全局 Memory ${state.scopeCounts.global} 条 · 项目 Memory ${state.scopeCounts.project} 条（已发现 ${state.sync.projects.length} 个 Antigravity 项目）`,
      `分类计数：工作流 ${state.counts.workflow} · 用户 ${state.counts.user} · 项目 ${state.counts.project} · 纠正 ${state.counts.correction} · 边 ${state.totalEdges}`,
      `待审收件箱：${state.pendingCount} 条（其中疑似冲突 ${state.conflictPendingCount} 条）`,
      `全局同步文件：${state.sync.globalManagedPath}`,
    ].join('\n');
    return {
      content: [{ type: 'text', text }],
      structuredContent: {
        enabled: state.config.enabled,
        autoInject: state.config.autoInject,
        counts: state.counts,
        scopeCounts: state.scopeCounts,
        totalActive: state.totalActive,
        totalEdges: state.totalEdges,
        pendingCount: state.pendingCount,
        conflictPendingCount: state.conflictPendingCount,
        sync: state.sync,
      },
    };
  }
);

// 4. App-only UI Tools (hidden from model, called by the MCP App frontend)
const APP_ONLY_META = { ui: { visibility: ['app'] } };

server.registerTool(
  'app_get_state',
  {
    title: 'Get Graph State',
    description: 'Fetch complete graph nodes, edges, category counts, projects, and sync state for the UI.',
    inputSchema: {
      includeArchived: z.boolean().optional(),
      workspace: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args = {}) => {
    const state = buildFullState({
      extraWorkspaces: args.workspace ? [args.workspace] : [],
      syncFromDisk: true,
      includeArchived: Boolean(args.includeArchived),
    });
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { state },
    };
  }
);

server.registerTool(
  'app_sync_native',
  {
    title: 'Force Bidirectional Sync with Native Memory Files',
    description: 'Pull from GEMINI.md / AGENTS.md / .agents/rules and push managed global/project rule files.',
    inputSchema: {
      workspace: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args = {}) => {
    const extraWorkspaces = args.workspace ? [args.workspace] : [];
    const pull = nativeSync.syncFromDisk({ extraWorkspaces, force: true });
    const push = nativeSync.syncToDisk({ extraWorkspaces });
    const state = buildFullState({ extraWorkspaces, syncFromDisk: false });
    return {
      content: [{ type: 'text', text: 'synced' }],
      structuredContent: { pull, push, state },
    };
  }
);

server.registerTool(
  'app_distill_recent',
  {
    title: 'Distill Recent Conversations into Inbox',
    description: 'Run background distiller over recent Antigravity conversations to populate pending Inbox candidates.',
    inputSchema: {
      maxConversations: z.number().int().min(1).max(30).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args = {}) => {
    const summary = await distillRecentSessionsToInbox(store, inboxStore, nativeSync, {
      maxConversations: args.maxConversations ?? 12,
    });
    const state = buildFullState({ syncFromDisk: false });
    return {
      content: [{ type: 'text', text: `已提炼 ${summary.added.length} 条待审记忆` }],
      structuredContent: { summary, state },
    };
  }
);

server.registerTool(
  'app_bootstrap_history',
  {
    title: 'Bootstrap Memories from History',
    description: 'Scan local Antigravity conversation transcripts to seed initial global & project memories.',
    inputSchema: {
      maxConversations: z.number().int().min(1).max(200).optional(),
      maxNewNodes: z.number().int().min(1).max(50).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args = {}) => {
    const summary = bootstrapFromHistory(store, nativeSync, {
      maxConversations: args.maxConversations ?? 80,
      maxNewNodes: args.maxNewNodes ?? 20,
    });
    const state = buildFullState({ syncFromDisk: false });
    return {
      content: [{ type: 'text', text: `已提取 ${summary.created.length} 条记忆` }],
      structuredContent: { summary, state },
    };
  }
);

server.registerTool(
  'app_toggle_enabled',
  {
    title: 'Toggle Memory System Enabled',
    description: 'Enable or pause the personal memory system globally (also toggles managed rule files).',
    inputSchema: {
      enabled: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args = {}) => {
    const current = store.loadConfig();
    const nextEnabled = typeof args.enabled === 'boolean' ? args.enabled : !current.enabled;
    store.saveConfig({ enabled: nextEnabled });
    nativeSync.syncToDisk({});
    const state = buildFullState({ syncFromDisk: false });
    return {
      content: [{ type: 'text', text: nextEnabled ? '记忆已开启' : '记忆已暂停' }],
      structuredContent: { enabled: nextEnabled, state },
    };
  }
);

server.registerTool(
  'app_quick_add',
  {
    title: 'Quick Add Personal Memory',
    description: 'Parse a natural-language sentence into a categorized global or project memory node and sync.',
    inputSchema: {
      text: z.string().min(1),
      category: z.enum(['auto', 'workflow', 'user', 'project', 'correction']).optional(),
      scope: z.enum(['global', 'project']).optional(),
      workspace: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const config = store.loadConfig();
    const effectiveScope = args.scope || (args.workspace ? 'project' : 'global');
    const effectiveWs = effectiveScope === 'project' ? args.workspace || '' : '';
    const parsed = await extractMemorySmart(args.text, config, {
      defaultCategory: args.category || 'auto',
      workspace: effectiveWs,
    });

    const embedding = config.embedding?.enabled
      ? await computeExternalEmbedding(`${parsed.title}\n${parsed.content}`, config.embedding)
      : undefined;

    const created = store.upsertNode({
      category: parsed.category,
      scope: effectiveScope,
      title: parsed.title,
      content: parsed.content,
      entities: parsed.entities,
      workspace: effectiveWs,
      importance: parsed.importance,
      links: parsed.relations,
      source: 'user_input',
      embedding,
      detectConflicts: Boolean(config.inbox?.detectConflictsOnWrite),
    });

    const syncRes = nativeSync.syncToDisk({
      extraWorkspaces: effectiveWs ? [effectiveWs] : [],
    });
    const state = buildFullState({
      extraWorkspaces: effectiveWs ? [effectiveWs] : [],
      syncFromDisk: false,
    });
    return {
      content: [{ type: 'text', text: `已记录：${created.node.title}` }],
      structuredContent: { created, conflicts: created.conflicts || [], syncRes, state },
    };
  }
);

server.registerTool(
  'app_update_node',
  {
    title: 'Update Memory Node',
    description: 'Edit a memory node (including global/project scope) from the UI detail drawer and sync.',
    inputSchema: {
      id: z.string().min(1),
      title: z.string().optional(),
      content: z.string().optional(),
      category: z.enum(['workflow', 'user', 'project', 'correction']).optional(),
      scope: z.enum(['global', 'project']).optional(),
      entities: z.array(z.string()).optional(),
      workspace: z.string().optional(),
      importance: z.number().int().min(1).max(5).optional(),
      status: z.enum(['active', 'superseded', 'archived']).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const config = store.loadConfig();
    const prev = store.getNode(args.id);
    const patch = { ...args };
    delete patch.id;

    if (config.embedding?.enabled && (patch.title || patch.content)) {
      const nextText = `${patch.title || prev?.title || ''}\n${patch.content || prev?.content || ''}`;
      const emb = await computeExternalEmbedding(nextText, config.embedding);
      if (emb) patch.embedding = emb;
    }

    const node = store.updateNode(args.id, patch);
    const extraWorkspaces = [prev?.workspace, node.workspace].filter(Boolean);
    nativeSync.syncToDisk({ extraWorkspaces });
    const state = buildFullState({ extraWorkspaces, syncFromDisk: false });
    return {
      content: [{ type: 'text', text: `已更新：${node.title}` }],
      structuredContent: { node, state },
    };
  }
);

server.registerTool(
  'app_delete_node',
  {
    title: 'Delete Memory Node',
    description: 'Delete a memory node from the UI and update native rule files.',
    inputSchema: {
      id: z.string().min(1),
      hard: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const result = store.deleteNode(args.id, { hard: args.hard !== false });
    const extraWorkspaces = result.node?.workspace ? [result.node.workspace] : [];
    nativeSync.syncToDisk({ extraWorkspaces });
    const state = buildFullState({ extraWorkspaces, syncFromDisk: false });
    return {
      content: [{ type: 'text', text: result.deleted ? '已删除' : '未找到' }],
      structuredContent: { result, state },
    };
  }
);

server.registerTool(
  'app_manage_edge',
  {
    title: 'Manage Graph Edge',
    description: 'Create or delete an edge between two nodes from the UI.',
    inputSchema: {
      action: z.enum(['create', 'delete']),
      source: z.string().optional(),
      target: z.string().optional(),
      relation: z.enum(RELATION_TYPES).optional(),
      label: z.string().optional(),
      edgeId: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    if (args.action === 'delete') {
      store.deleteEdge(args.edgeId);
    } else {
      store.createEdge({
        source: args.source,
        target: args.target,
        relation: args.relation || 'relates_to',
        label: args.label || '',
        auto: false,
      });
    }
    const state = buildFullState({ syncFromDisk: false });
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { state },
    };
  }
);

server.registerTool(
  'app_search_graph',
  {
    title: 'Search Graph for UI Highlighting',
    description: 'Run Graph RAG search and return matched node IDs and connecting edges.',
    inputSchema: {
      query: z.string().default(''),
      workspace: z.string().optional(),
      scope: z.enum(['all', 'global', 'project']).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const config = store.loadConfig();
    const graph = store.loadGraph();
    const queryEmbedding = config.embedding?.enabled
      ? await computeExternalEmbedding(args.query || '', config.embedding)
      : null;

    const result = retrieveSubgraph(graph, {
      query: args.query || '',
      queryEmbedding,
      workspace: args.workspace || '',
      scope: args.scope || 'all',
      topK: 15,
      maxHops: config.maxHops ?? 2,
      minScore: 0.06,
    });
    return {
      content: [{ type: 'text', text: `matched ${result.nodes.length}` }],
      structuredContent: {
        matchedIds: result.nodes.map((n) => n.id),
        scores: Object.fromEntries(result.nodes.map((n) => [n.id, { score: n._score, hop: n._hop }])),
        edgeIds: result.edges.map((e) => e.id),
        paths: result.paths,
      },
    };
  }
);

server.registerTool(
  'app_review_pending',
  {
    title: 'Review Pending Inbox Memories',
    description: 'Approve, override, merge, dismiss, or bulk-process pending memory candidates from the UI.',
    inputSchema: {
      action: z.enum(['approve', 'override', 'merge', 'dismiss', 'approve_safe', 'dismiss_all']),
      id: z.string().optional(),
      targetId: z.string().optional(),
      patch: z
        .object({
          title: z.string().optional(),
          content: z.string().optional(),
          category: z.enum(['workflow', 'user', 'project', 'correction']).optional(),
          scope: z.enum(['global', 'project']).optional(),
          workspace: z.string().optional(),
          entities: z.array(z.string()).optional(),
          importance: z.number().int().min(1).max(5).optional(),
        })
        .optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const action = args.action;
    let result;
    if (action === 'approve_safe' || action === 'dismiss_all') {
      result = store.bulkReviewPending({ action });
      if (action === 'approve_safe' && result.processed > 0) {
        nativeSync.syncToDisk({ extraWorkspaces: result.workspaces || [] });
      }
    } else {
      if (!args.id) throw new Error('id is required');
      const config = store.loadConfig();
      const pendingNode = store.getNode(args.id);
      let embedding = null;
      if (config.embedding?.enabled && action !== 'dismiss' && pendingNode) {
        const nextTitle = args.patch?.title || pendingNode.title;
        const nextContent = args.patch?.content || pendingNode.content;
        embedding = await computeExternalEmbedding(`${nextTitle}\n${nextContent}`, config.embedding);
      }
      result = store.reviewPendingNode(args.id, {
        action,
        targetId: args.targetId || '',
        patch: args.patch || {},
        embedding,
      });
      if (action !== 'dismiss') {
        const extraWs = [result.node?.workspace, result.supersededNode?.workspace].filter(Boolean);
        nativeSync.syncToDisk({ extraWorkspaces: extraWs });
      }
    }
    const state = buildFullState({ syncFromDisk: false });
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { result, state },
    };
  }
);

server.registerTool(
  'app_override_existing',
  {
    title: 'Mark Active Node As Overriding Another',
    description: 'Supersede an older active memory node with a newer active node and create an overrides edge.',
    inputSchema: {
      sourceId: z.string().min(1),
      targetId: z.string().min(1),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const src = store.getNode(args.sourceId);
    const tgt = store.getNode(args.targetId);
    if (!src || !tgt) throw new Error('Source or target node not found');
    store.updateNode(args.targetId, { status: 'superseded' });
    store.createEdge({
      source: args.sourceId,
      target: args.targetId,
      relation: 'overrides',
      label: '覆盖纠正',
      weight: 0.95,
      auto: false,
    });
    const extraWs = [src.workspace, tgt.workspace].filter(Boolean);
    nativeSync.syncToDisk({ extraWorkspaces: extraWs });
    const state = buildFullState({ extraWorkspaces: extraWs, syncFromDisk: false });
    return {
      content: [{ type: 'text', text: `已用「${src.title}」覆盖「${tgt.title}」` }],
      structuredContent: { state },
    };
  }
);

server.registerTool(
  'app_update_config',
  {
    title: 'Update MemGraph Settings',
    description: 'Update retrieval tuning, inbox review settings, native rule sync, and optional external embedding/LLM provider settings.',
    inputSchema: {
      enabled: z.boolean().optional(),
      uiTheme: z.enum(['auto', 'dark', 'light']).optional(),
      autoInject: z.boolean().optional(),
      autoCapture: z.boolean().optional(),
      asyncDistill: z.boolean().optional(),
      captureMode: z.enum(['inbox', 'direct']).optional(),
      maxInjectNodes: z.number().int().min(1).max(15).optional(),
      maxHops: z.number().int().min(0).max(3).optional(),
      minScore: z.number().min(0.02).max(0.8).optional(),
      inbox: z
        .object({
          enabled: z.boolean().optional(),
          routeAutoCapture: z.boolean().optional(),
          routeBootstrap: z.boolean().optional(),
          detectConflictsOnWrite: z.boolean().optional(),
          maxPending: z.number().int().min(5).max(100).optional(),
        })
        .optional(),
      nativeSync: z
        .object({
          enabled: z.boolean().optional(),
          syncGlobalRules: z.boolean().optional(),
          syncProjectRules: z.boolean().optional(),
          importNativeMarkdown: z.boolean().optional(),
        })
        .optional(),
      embedding: z
        .object({
          enabled: z.boolean().optional(),
          provider: z.enum(['ollama', 'openai', 'gemini']).optional(),
          baseUrl: z.string().optional(),
          model: z.string().optional(),
          apiKey: z.string().optional(),
        })
        .optional(),
      llm: z
        .object({
          enabled: z.boolean().optional(),
          provider: z.enum(['ollama', 'openai', 'gemini']).optional(),
          baseUrl: z.string().optional(),
          model: z.string().optional(),
          apiKey: z.string().optional(),
        })
        .optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const config = store.saveConfig(args);
    if (config.nativeSync?.enabled) {
      nativeSync.syncFromDisk({});
      nativeSync.syncToDisk({});
    }
    const state = buildFullState({ syncFromDisk: false });
    return {
      content: [{ type: 'text', text: '设置已保存' }],
      structuredContent: { config, state },
    };
  }
);

server.registerTool(
  'app_export_import',
  {
    title: 'Export or Import Memory Graph',
    description: 'Backup graph JSON or import existing memories.',
    inputSchema: {
      action: z.enum(['export', 'import']),
      mode: z.enum(['merge', 'replace']).optional(),
      jsonText: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    if (args.action === 'export') {
      const exported = store.exportData();
      return {
        content: [{ type: 'text', text: 'exported' }],
        structuredContent: { exportedJson: JSON.stringify(exported, null, 2) },
      };
    }
    const parsed = JSON.parse(args.jsonText || '{}');
    const summary = store.importData(parsed, { mode: args.mode || 'merge' });
    nativeSync.syncToDisk({});
    const state = buildFullState({ syncFromDisk: false });
    return {
      content: [{ type: 'text', text: `已导入 ${summary.importedNodes} 条记忆` }],
      structuredContent: { summary, state },
    };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
