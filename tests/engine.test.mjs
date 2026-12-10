import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { GraphStore } from '../src/engine/graph-store.mjs';
import { retrieveSubgraph } from '../src/engine/retriever.mjs';
import { parseMemoryLocally } from '../src/engine/external-ai.mjs';
import { tokenize } from '../src/engine/tokenizer.mjs';
import { detectConflicts } from '../src/engine/conflict-detector.mjs';
import { captureFromTurn } from '../src/engine/auto-capture.mjs';
import { InboxStore } from '../src/engine/inbox-store.mjs';
import { distillConversationToInbox } from '../src/engine/distiller.mjs';
import {
  NativeMemorySync,
  getGlobalManagedPath,
  getProjectManagedPath,
} from '../src/engine/native-sync.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'memgraph-test-'));
}

test('bilingual tokenizer handles Chinese phrases and code identifiers', () => {
  const tokens = tokenize('将我的职业设为前端顾问，擅长 React 和 TypeScript');
  assert.ok(tokens.includes('前端'));
  assert.ok(tokens.includes('顾问'));
  assert.ok(tokens.includes('react'));
  assert.ok(tokens.includes('typescript'));
});

test('local heuristic parser classifies 4 memory categories accurately', () => {
  const u = parseMemoryLocally('将我的职业设为前端顾问');
  assert.equal(u.category, 'user');
  assert.ok(u.entities.includes('前端顾问'));

  const c = parseMemoryLocally('记住：以后不要自动运行 git push，必须先让我确认');
  assert.equal(c.category, 'correction');
  assert.equal(c.importance, 5);

  const p = parseMemoryLocally('DemoApp 项目使用 .NET Framework 4.8 和 build.cmd 编译', {
    workspace: '/workspace/demo-app',
  });
  assert.equal(p.category, 'project');
  assert.ok(p.entities.includes('DemoApp'));

  const w = parseMemoryLocally('我的代码风格偏好：优先使用简洁函数式写法和中文注释');
  assert.equal(w.category, 'workflow');
});

test('GraphStore CRUD, auto-linking, conflict superseding, and multi-hop Graph RAG', () => {
  const dir = makeTempDir();
  try {
    const store = new GraphStore(dir);

    const n1 = store.upsertNode({
      category: 'project',
      title: 'DemoApp 架构',
      content: 'DemoApp 是 Windows 端零依赖桌面工具，使用 WPF 与 csc.exe 编译。',
      entities: ['DemoApp', 'WPF', 'csc.exe'],
      workspace: '/workspace/demo-app',
    });

    const n2 = store.upsertNode({
      category: 'workflow',
      title: 'WPF 动画约定',
      content: '在 WPF 中避免使用 Storyboard，统一手工积分弹簧动画以保持丝滑手感。',
      entities: ['WPF', 'Spring'],
    });

    const n3 = store.upsertNode({
      category: 'correction',
      title: '禁止复用上游图标',
      content: '不要复用上游项目的名称或图标，必须保持 DemoApp 独立视觉。',
      entities: ['DemoApp', 'Upstream'],
      workspace: '/workspace/demo-app',
    });

    // Auto-linking should connect n1 <-> n2 (shared WPF) and n1 <-> n3 (shared DemoApp)
    const state = store.getState();
    assert.equal(state.totalActive, 3);
    assert.ok(state.totalEdges >= 2, `Expected >=2 auto edges, got ${state.totalEdges}`);

    // Multi-hop query mentioning only "Storyboard 弹簧动画" should reach n2 directly (hop 0)
    // and expand via shared WPF edge to n1 (hop 1)
    const graph = store.loadGraph();
    const res = retrieveSubgraph(graph, {
      query: 'Storyboard 弹簧动画',
      topK: 5,
      maxHops: 2,
      minScore: 0.1,
    });
    const ids = res.nodes.map((n) => n.id);
    assert.ok(ids.includes(n2.node.id), 'Should retrieve direct seed node');
    assert.ok(ids.includes(n1.node.id), 'Should retrieve 1-hop connected project node via Graph RAG');
    assert.ok(res.promptBlock.includes('<memgraph_recalled_memories>'));

    // Conflict superseding test
    const oldPref = store.upsertNode({
      category: 'workflow',
      title: '包管理器偏好',
      content: '默认使用 npm 安装依赖',
      entities: ['npm'],
    });
    const correction = store.upsertNode({
      category: 'correction',
      title: '改用 pnpm',
      content: '不要再用 npm，以后统一使用 pnpm',
      entities: ['pnpm'],
      supersedesId: oldPref.node.id,
    });
    const updatedOld = store.getNode(oldPref.node.id);
    assert.equal(updatedOld.status, 'superseded');

    const activeQuery = retrieveSubgraph(store.loadGraph(), {
      query: '安装依赖 npm pnpm',
      topK: 5,
    });
    assert.ok(!activeQuery.nodes.some((n) => n.id === oldPref.node.id));
    assert.ok(activeQuery.nodes.some((n) => n.id === correction.node.id));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Lifecycle hook injects memories on PreInvocation(0), debounces repeats, and respects enabled switch', async () => {
  const dir = makeTempDir();
  const artifactDir = makeTempDir();
  const hookScript = path.join(rootDir, 'dist', 'hook.mjs');

  try {
    const store = new GraphStore(dir);
    store.upsertNode({
      category: 'user',
      title: '职业：前端顾问',
      content: '用户的职业是前端顾问，擅长 React 与性能优化。',
      entities: ['前端顾问', 'React'],
    });

    const runHook = (eventName, payload) =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [hookScript, eventName], {
          env: { ...process.env, PLUGIN_DATA: dir, MEMGRAPH_HOME_DIR: dir },
        });
        let out = '';
        child.stdout.on('data', (d) => (out += d.toString()));
        child.on('error', reject);
        child.on('close', () => {
          try {
            resolve(JSON.parse(out || '{}'));
          } catch (e) {
            reject(new Error(`Invalid hook JSON: ${out}`));
          }
        });
        child.stdin.end(JSON.stringify(payload));
      });

    // 1. PreInvocation with invocationNum === 0 should inject
    const r1 = await runHook('PreInvocation', {
      conversationId: 'conv-1',
      invocationNum: 0,
      lastUserInput: '帮我做一份 React 性能优化方案',
      artifactDirectoryPath: artifactDir,
    });
    assert.equal(r1.injectSteps?.length, 1);
    assert.ok(r1.injectSteps[0].systemMessage.systemMessage.includes('前端顾问'));

    // 2. Repeating same query in same conversation should debounce (0 new injections)
    const r2 = await runHook('PreInvocation', {
      conversationId: 'conv-1',
      invocationNum: 0,
      lastUserInput: '继续聊聊 React 优化',
      artifactDirectoryPath: artifactDir,
    });
    assert.equal(r2.injectSteps?.length || 0, 0);

    // 3. invocationNum > 0 must never inject
    const r3 = await runHook('PreInvocation', {
      conversationId: 'conv-2',
      invocationNum: 1,
      lastUserInput: 'React',
      artifactDirectoryPath: artifactDir,
    });
    assert.equal(r3.injectSteps?.length || 0, 0);

    // 4. Disabling memory globally stops hook injection immediately
    store.saveConfig({ enabled: false });
    const r4 = await runHook('PreInvocation', {
      conversationId: 'conv-3',
      invocationNum: 0,
      lastUserInput: 'React 前端顾问',
      artifactDirectoryPath: artifactDir,
    });
    assert.equal(r4.injectSteps?.length || 0, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(artifactDir, { recursive: true, force: true });
  }
});

test('Bundled MCP server exposes MCP App entrypoints, UI resource, and memory tools over stdio', async () => {
  const dir = makeTempDir();
  const serverScript = path.join(rootDir, 'dist', 'mcp-server.mjs');

  const child = spawn(process.execPath, [serverScript, `--data-dir=${dir}`], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, MEMGRAPH_HOME_DIR: dir },
  });

  const pending = new Map();
  let buf = '';

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve } = pending.get(msg.id);
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });

  let nextId = 1;
  const rpc = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => reject(new Error(`RPC timeout: ${method}`)), 5000);
      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    const init = await rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' },
    });
    assert.equal(init.result.serverInfo.name, 'memgraph');

    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    const toolsRes = await rpc('tools/list');
    const tools = toolsRes.result.tools;
    const openTool = tools.find((t) => t.name === 'open_memory_graph');
    assert.ok(openTool, 'open_memory_graph tool must be registered');
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://memgraph/app.html');
    const entrypoints = openTool._meta?.['com.google.antigravity/ui']?.entrypoints || [];
    assert.ok(entrypoints.some((e) => e.type === 'aux_pane'));
    assert.ok(entrypoints.some((e) => e.type === 'global'));

    const appOnly = tools.find((t) => t.name === 'app_quick_add');
    assert.deepEqual(appOnly._meta?.ui?.visibility, ['app']);

    const readRes = await rpc('resources/read', { uri: 'ui://memgraph/app.html' });
    const content = readRes.result.contents[0];
    assert.equal(content.mimeType, 'text/html;profile=mcp-app');
    assert.ok(content.text.includes('个人记忆'));
    assert.ok(content.text.length < 10 * 1024 * 1024);

    // Quick add via app tool -> verify state update
    const added = await rpc('tools/call', {
      name: 'app_quick_add',
      arguments: { text: '将我的职业设为前端顾问' },
    });
    assert.equal(added.result.structuredContent.state.counts.user, 1);

    // Search via model tool
    const searched = await rpc('tools/call', {
      name: 'memory_search',
      arguments: { query: '前端顾问' },
    });
    assert.equal(searched.result.structuredContent.nodes.length, 1);
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Bidirectional NativeMemorySync bridges Global & Project Memory with Antigravity Markdown files', () => {
  const fakeHome = makeTempDir();
  const dataDir = makeTempDir();
  const projDir = path.join(fakeHome, 'demo-project');
  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(path.join(fakeHome, '.gemini', 'config', 'projects'), { recursive: true });

  // Register fake project in Antigravity projects manifest
  const folderUri = `file:///${projDir.replace(/\\/g, '/')}`;
  fs.writeFileSync(
    path.join(fakeHome, '.gemini', 'config', 'projects', 'demo.json'),
    JSON.stringify({
      id: 'demo-proj-1',
      name: 'DemoProject',
      projectResources: { resources: [{ folderUri }] },
    }),
    'utf8'
  );

  // Create a user-authored GEMINI.md inside the project
  const userGeminiMd = path.join(projDir, 'GEMINI.md');
  const origUserMd = '# DemoProject 架构约束\n\n- 所有接口返回统一使用 camelCase 字段命名\n- 数据库迁移必须先在本地跑通单测\n';
  fs.writeFileSync(userGeminiMd, origUserMd, 'utf8');

  try {
    const store = new GraphStore(dataDir);
    const sync = new NativeMemorySync(store, { homeDir: fakeHome });

    // 1. Pull user-authored GEMINI.md into project Memory graph
    const pull1 = sync.syncFromDisk({ force: true });
    assert.equal(pull1.projects.length, 1);
    assert.equal(pull1.projects[0].name, 'DemoProject');
    assert.ok(pull1.imported >= 2, `Expected >=2 imported nodes from GEMINI.md, got ${pull1.imported}`);

    const stateAfterPull = store.getState();
    assert.ok(stateAfterPull.scopeCounts.project >= 2);
    assert.ok(stateAfterPull.nodes.some((n) => n.source === 'native_md' && n.content.includes('camelCase')));

    // 2. Write 1 Global Memory + 1 Project Memory -> Push to Antigravity native rule files
    const gRes = store.upsertNode({
      scope: 'global',
      category: 'user',
      title: '职业：前端顾问',
      content: '我的职业是前端顾问，偏好简洁回复',
      entities: ['前端顾问'],
    });
    const pRes = store.upsertNode({
      scope: 'project',
      workspace: projDir,
      category: 'correction',
      title: '禁止直连生产库',
      content: '在 DemoProject 中绝对不要直接连接生产数据库',
      entities: ['DemoProject', '数据库'],
    });

    const push1 = sync.syncToDisk();
    const globalMdPath = getGlobalManagedPath(fakeHome);
    const projMdPath = getProjectManagedPath(projDir);
    assert.ok(fs.existsSync(globalMdPath), 'Global managed rule file should be written');
    assert.ok(fs.existsSync(projMdPath), 'Project managed rule file should be written');
    assert.ok(push1.writtenFiles.length >= 2);
    assert.ok(fs.readFileSync(globalMdPath, 'utf8').includes('前端顾问'));
    assert.ok(fs.readFileSync(projMdPath, 'utf8').includes('禁止直连生产库'));
    // User's hand-written GEMINI.md must remain completely untouched
    assert.equal(fs.readFileSync(userGeminiMd, 'utf8'), origUserMd);

    // 3. Simulate user manually editing memgraph-global.md (edit existing + add new bullet)
    const editedGlobalMd =
      fs.readFileSync(globalMdPath, 'utf8').replace('偏好简洁回复', '偏好结论先行的简洁回复') +
      '\n## 工作流与偏好\n- 优先使用 pnpm 而不是 npm\n';
    fs.writeFileSync(globalMdPath, editedGlobalMd, 'utf8');

    const pull2 = sync.syncFromDisk({ force: true });
    assert.equal(pull2.updated, 1);
    assert.equal(pull2.imported, 1);
    assert.ok(store.getNode(gRes.node.id).content.includes('结论先行'));
    assert.ok(store.getState().nodes.some((n) => n.scope === 'global' && n.content.includes('pnpm')));

    // 4. Pausing memory globally removes managed rule files while keeping graph.json safe
    store.saveConfig({ enabled: false });
    sync.syncToDisk();
    assert.equal(fs.existsSync(globalMdPath), false);
    assert.equal(fs.existsSync(projMdPath), false);
    assert.ok(store.getNode(pRes.node.id), 'Graph data must stay preserved when paused');

    // Re-enabling restores managed rule files immediately
    store.saveConfig({ enabled: true });
    sync.syncToDisk();
    assert.equal(fs.existsSync(globalMdPath), true);
    assert.equal(fs.existsSync(projMdPath), true);
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Stop hook auto-captures high-signal directives while ignoring casual chat and secrets', async () => {
  const dir = makeTempDir();
  const fakeHome = makeTempDir();
  const artifactDir = makeTempDir();
  const hookScript = path.join(rootDir, 'dist', 'hook.mjs');

  const runStop = (payload) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [hookScript, 'Stop'], {
        env: { ...process.env, PLUGIN_DATA: dir, MEMGRAPH_HOME_DIR: fakeHome },
      });
      let out = '';
      child.stdout.on('data', (d) => (out += d.toString()));
      child.on('error', reject);
      child.on('close', () => resolve(JSON.parse(out || '{}')));
      child.stdin.end(JSON.stringify(payload));
    });

  try {
    // 1. Casual one-off request -> must NOT pollute graph
    await runStop({
      conversationId: 'c-stop-1',
      terminationReason: 'NO_TOOL_CALL',
      lastUserInput: '帮我看一下这个文件为什么报错了？',
      artifactDirectoryPath: artifactDir,
    });
    const store = new GraphStore(dir);
    assert.equal(store.getState().totalActive, 0);

    // 2. Secret credential -> must NEVER be stored
    await runStop({
      conversationId: 'c-stop-1',
      terminationReason: 'NO_TOOL_CALL',
      lastUserInput: '记住我的 api_key=sk-1234567890abcdef1234567890',
      artifactDirectoryPath: artifactDir,
    });
    assert.equal(store.getState().totalActive, 0);

    // 3. Genuine long-term directive -> routes to Pending Inbox by default (does NOT pollute active graph or .md)
    await runStop({
      conversationId: 'c-stop-1',
      terminationReason: 'NO_TOOL_CALL',
      lastUserInput: '以后不要自动执行 git push，必须先让我确认。',
      artifactDirectoryPath: artifactDir,
    });
    const st = store.getState();
    assert.equal(st.totalActive, 0);
    assert.equal(st.pendingCount, 1);
    assert.equal(st.pendingNodes[0].category, 'correction');
    assert.equal(st.pendingNodes[0].scope, 'global');
    assert.equal(fs.existsSync(getGlobalManagedPath(fakeHome)), false);

    // Pending nodes must NEVER leak into Graph RAG retrieval
    const leaked = retrieveSubgraph(store.loadGraph(), { query: 'git push 确认' });
    assert.equal(leaked.nodes.length, 0);

    // 4. When inbox.enabled === false, falls back to v1.0 direct write & immediate .md sync
    store.saveConfig({ inbox: { enabled: false } });
    await runStop({
      conversationId: 'c-stop-2',
      terminationReason: 'NO_TOOL_CALL',
      lastUserInput: '记住回复请一律使用简体中文并且结论先行。',
      artifactDirectoryPath: artifactDir,
    });
    const st2 = store.getState();
    assert.equal(st2.totalActive, 1);
    assert.ok(fs.existsSync(getGlobalManagedPath(fakeHome)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(artifactDir, { recursive: true, force: true });
  }
});

test('Conflict detector identifies replacement, polarity contradiction, near-duplicate, and respects project scope', () => {
  const dir = makeTempDir();
  try {
    const store = new GraphStore(dir);
    const npmNode = store.upsertNode({
      category: 'workflow',
      scope: 'global',
      title: '包管理器规范',
      content: '项目统一使用 npm 安装依赖',
      entities: ['npm', '包管理器'],
    }).node;

    const langNode = store.upsertNode({
      category: 'workflow',
      scope: 'global',
      title: '回复语言习惯',
      content: '回答一律使用简体中文输出',
      entities: ['中文', '回复风格'],
    }).node;

    const projANode = store.upsertNode({
      category: 'project',
      scope: 'project',
      workspace: 'C:/code/repo-a',
      title: 'Repo A 构建器',
      content: '本项目统一使用 webpack 打包',
      entities: ['webpack'],
    }).node;

    const graph = store.loadGraph();

    // 1. Replacement (mutually exclusive tool switch: npm -> pnpm)
    const cReplace = detectConflicts(graph, {
      category: 'correction',
      scope: 'global',
      title: '改用 pnpm',
      content: '以后不要用 npm，统一改用 pnpm 安装依赖',
      entities: ['npm', 'pnpm'],
    });
    assert.ok(cReplace.length > 0);
    assert.equal(cReplace[0].targetId, npmNode.id);
    assert.equal(cReplace[0].kind, 'replacement');
    assert.equal(cReplace[0].recommendedAction, 'override');

    // 2. Polarity contradiction
    const cContra = detectConflicts(graph, {
      category: 'correction',
      scope: 'global',
      title: '禁用中文回复',
      content: '不要使用中文回复，改为英文',
      entities: ['中文', '回复风格'],
    });
    assert.ok(cContra.length > 0);
    assert.equal(cContra[0].targetId, langNode.id);
    assert.ok(['replacement', 'contradiction'].includes(cContra[0].kind));

    // 3. Near duplicate
    const cDup = detectConflicts(graph, {
      category: 'workflow',
      scope: 'global',
      title: '包管理依赖习惯',
      content: '项目统一使用 npm 来安装管理前端依赖',
      entities: ['npm'],
    });
    assert.ok(cDup.length > 0);
    assert.equal(cDup[0].targetId, npmNode.id);
    assert.equal(cDup[0].kind, 'near_duplicate');
    assert.equal(cDup[0].recommendedAction, 'merge');

    // 4. Cross-project isolation: Repo B using vite should NOT conflict with Repo A using webpack
    const cCrossProj = detectConflicts(graph, {
      category: 'project',
      scope: 'project',
      workspace: 'C:/code/repo-b',
      title: 'Repo B 构建器',
      content: '本项目使用 vite 构建',
      entities: ['vite'],
    });
    assert.equal(cCrossProj.some((c) => c.targetId === projANode.id), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Inbox review lifecycle: approve, override, merge, dismiss fingerprint, and bulk approve_safe', () => {
  const dir = makeTempDir();
  const fakeHome = makeTempDir();
  try {
    const store = new GraphStore(dir);
    const sync = new NativeMemorySync(store, { homeDir: fakeHome });

    const existing = store.upsertNode({
      category: 'workflow',
      scope: 'global',
      title: '包管理器规范',
      content: '统一使用 npm 管理依赖',
      entities: ['npm'],
    }).node;
    sync.syncToDisk();

    // Enqueue 1 safe item + 1 conflicting item + 1 dismissable item
    const safePend = store.enqueuePendingNode({
      category: 'user',
      scope: 'global',
      title: '技术架构师',
      content: '我是一名全栈技术架构师，专注 AI 基础设施',
      entities: ['架构师', 'AI'],
    });
    assert.equal(safePend.action, 'pending');
    assert.equal(safePend.conflicts.length, 0);

    const conflictPend = store.enqueuePendingNode({
      category: 'correction',
      scope: 'global',
      title: '改用 pnpm',
      content: '以后不要再用 npm，全部改用 pnpm 管理依赖',
      entities: ['npm', 'pnpm'],
    });
    assert.equal(conflictPend.action, 'pending');
    assert.ok(conflictPend.conflicts.length > 0);
    assert.equal(conflictPend.conflicts[0].targetId, existing.id);

    const mergePend = store.enqueuePendingNode({
      category: 'workflow',
      scope: 'global',
      title: '补充依赖规范',
      content: '统一使用 npm 管理依赖并锁定 package-lock',
      entities: ['npm', 'package-lock'],
    });
    assert.equal(mergePend.action, 'pending');

    const dismissPend = store.enqueuePendingNode({
      category: 'workflow',
      scope: 'global',
      title: '临时测试偏好',
      content: '以后每次调试都打印完整堆栈',
      entities: ['调试'],
    });
    assert.equal(dismissPend.action, 'pending');

    // 1. Dismiss writes fingerprint so captureFromTurn will NOT re-capture it
    store.reviewPendingNode(dismissPend.node.id, { action: 'dismiss' });
    const reCapture = captureFromTurn(store, sync, {
      userInput: '以后每次调试都打印完整堆栈',
    });
    assert.equal(reCapture.pending.length, 0);
    assert.equal(reCapture.captured.length, 0);

    // 2. Bulk approve_safe only approves conflict-free items, keeping conflict items pending
    const bulk = store.bulkReviewPending({ action: 'approve_safe' });
    assert.equal(bulk.processed, 1);
    assert.equal(bulk.remaining, 2);
    assert.equal(store.getNode(safePend.node.id).status, 'active');
    assert.equal(store.getNode(conflictPend.node.id).status, 'pending');

    // 3. Merge into existing active node
    const merged = store.reviewPendingNode(mergePend.node.id, {
      action: 'merge',
      targetId: existing.id,
    });
    assert.equal(merged.action, 'merged');
    assert.ok(store.getNode(existing.id).content.includes('package-lock'));
    assert.ok(store.getNode(existing.id).entities.includes('package-lock'));
    assert.equal(store.getNode(mergePend.node.id), null);

    // 4. Override supersedes old active node and creates overrides edge
    const overridden = store.reviewPendingNode(conflictPend.node.id, {
      action: 'override',
      targetId: existing.id,
    });
    assert.equal(overridden.action, 'overridden');
    assert.equal(store.getNode(conflictPend.node.id).status, 'active');
    assert.equal(store.getNode(existing.id).status, 'superseded');
    const stAfter = store.getState();
    assert.equal(stAfter.pendingCount, 0);
    assert.ok(
      stAfter.edges.some(
        (e) =>
          e.source === conflictPend.node.id &&
          e.target === existing.id &&
          e.relation === 'overrides'
      )
    );

    sync.syncToDisk();
    const globalMd = fs.readFileSync(getGlobalManagedPath(fakeHome), 'utf8');
    assert.ok(globalMd.includes('pnpm'));
    assert.ok(!globalMd.includes('统一使用 npm 管理依赖'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('MCP server exposes memory_review tool and emits conflict warning on memory_upsert', async () => {
  const dir = makeTempDir();
  const fakeHome = makeTempDir();
  const serverScript = path.join(rootDir, 'dist', 'mcp-server.mjs');
  const child = spawn(process.execPath, [serverScript], {
    env: { ...process.env, PLUGIN_DATA: dir, MEMGRAPH_HOME_DIR: fakeHome },
  });

  let buffer = '';
  const pendingReq = new Map();
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id && pendingReq.has(msg.id)) {
          pendingReq.get(msg.id)(msg);
          pendingReq.delete(msg.id);
        }
      } catch {
        // Ignore non-JSON lines
      }
    }
  });

  let reqId = 1;
  const rpc = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = reqId++;
      const timer = setTimeout(() => reject(new Error(`RPC timeout: ${method}`)), 5000);
      pendingReq.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    await rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.1.0' },
    });

    const toolsRes = await rpc('tools/list');
    const toolNames = (toolsRes.result?.tools || []).map((t) => t.name);
    assert.ok(toolNames.includes('memory_review'));
    assert.ok(toolNames.includes('app_review_pending'));
    assert.ok(toolNames.includes('app_override_existing'));

    // Write initial rule
    await rpc('tools/call', {
      name: 'memory_upsert',
      arguments: {
        category: 'workflow',
        scope: 'global',
        title: '测试框架规范',
        content: '单元测试统一使用 Jest',
        entities: ['Jest', '单元测试'],
      },
    });

    // Write conflicting rule without supersedesId -> should return conflict hint
    const conflictWrite = await rpc('tools/call', {
      name: 'memory_upsert',
      arguments: {
        category: 'correction',
        scope: 'global',
        title: '改用 Vitest',
        content: '以后不要用 Jest，改用 Vitest 跑单元测试',
        entities: ['Jest', 'Vitest'],
      },
    });
    assert.ok(conflictWrite.result?.content?.[0]?.text.includes('冲突提示'));
    assert.ok((conflictWrite.result?.structuredContent?.conflicts || []).length > 0);

    // Seed a pending node and approve via memory_review
    const store = new GraphStore(dir);
    const p = store.enqueuePendingNode({
      category: 'user',
      scope: 'global',
      title: '前端专家',
      content: '我是资深前端架构师',
      entities: ['前端'],
    });
    const listRes = await rpc('tools/call', {
      name: 'memory_review',
      arguments: { action: 'list' },
    });
    assert.equal(listRes.result?.structuredContent?.pendingCount, 1);

    const approveRes = await rpc('tools/call', {
      name: 'memory_review',
      arguments: { action: 'approve', id: p.node.id },
    });
    assert.equal(approveRes.result?.structuredContent?.action, 'approved');
    assert.equal(store.getState().pendingCount, 0);
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('Async distiller extracts implicit personal and workflow preferences into Pending Inbox with dedup', async () => {
  const dir = makeTempDir();
  const transcriptDir = makeTempDir();
  try {
    const transcriptPath = path.join(transcriptDir, 'transcript.jsonl');
    const lines = [
      JSON.stringify({
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        step_index: 1,
        content: '<USER_REQUEST>先和我说明一下这次分析会用到哪些分析法，并 ELI5 跟我解释原理</USER_REQUEST>',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        step_index: 2,
        content: '好的，我会先用通俗方式介绍分析方法论。',
      }),
      JSON.stringify({
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        step_index: 3,
        content: '<USER_REQUEST>叫我 Kevin，可以加上 MBTI 和领导力短板；输出一份客观中立，一份不留情面的犀利点评</USER_REQUEST>',
      }),
      // Simulate 10 multi-step tool-loop PLANNER_RESPONSE lines that must NOT evict USER_INPUT
      ...Array.from({ length: 10 }, (_, idx) =>
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          step_index: 4 + idx,
          content: `中间分析步骤 ${idx + 1}`,
        })
      ),
    ];
    fs.writeFileSync(transcriptPath, `${lines.join('\n')}\n`, 'utf8');

    const store = new GraphStore(dir);
    const inboxStore = new InboxStore(dir);
    const res1 = await distillConversationToInbox(store, inboxStore, {
      transcriptPath,
      conversationId: 'conv-distill-1',
    });

    assert.ok(Array.isArray(res1.added) && res1.added.length >= 2, `Expected >=2 distilled pending items, got ${res1.added?.length}`);
    const st = store.getState();
    assert.equal(st.totalActive, 0);
    assert.ok(st.pendingCount >= 2);
    const joined = st.pendingNodes.map((n) => `${n.title} ${n.content}`).join('\n');
    assert.match(joined, /Kevin/i);
    assert.match(joined, /ELI5|客观中立|不留情面/i);

    // Repeat run on unchanged transcript must deduplicate (0 new items)
    const res2 = await distillConversationToInbox(store, inboxStore, {
      transcriptPath,
      conversationId: 'conv-distill-1',
    });
    assert.equal(res2.added.length, 0);
    assert.equal(res2.skipped, 'already_distilled');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(transcriptDir, { recursive: true, force: true });
  }
});

test('Windows run-hook.cmd executes hook with stripped PATH using node-path.txt and writes hook-status.json', { skip: process.platform !== 'win32' }, async () => {
  const pluginDir = makeTempDir();
  const dataDir = makeTempDir();
  const fakeHome = makeTempDir();
  const artifactDir = makeTempDir();

  try {
    fs.mkdirSync(path.join(pluginDir, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(pluginDir, 'dist'), { recursive: true });
    fs.copyFileSync(
      path.join(rootDir, 'scripts', 'run-hook.cmd'),
      path.join(pluginDir, 'scripts', 'run-hook.cmd')
    );
    fs.copyFileSync(path.join(rootDir, 'dist', 'hook.mjs'), path.join(pluginDir, 'dist', 'hook.mjs'));
    fs.writeFileSync(path.join(pluginDir, 'scripts', 'node-path.txt'), `${process.execPath}\r\n`, 'utf8');

    // Seed one memory so PreInvocation injects and records telemetry
    const store = new GraphStore(dataDir);
    store.upsertNode({
      category: 'workflow',
      scope: 'global',
      title: '简洁中文输出',
      content: '回答一律简洁并用简体中文输出',
      entities: ['中文', '输出'],
      importance: 5,
    });

    const cmdPath = path.join(pluginDir, 'scripts', 'run-hook.cmd');
    const sysRoot = process.env.SystemRoot || 'C:\\Windows';
    const result = await new Promise((resolve, reject) => {
      const child = spawn('cmd.exe', ['/d', '/c', `"${cmdPath}" PreInvocation`], {
        windowsVerbatimArguments: true,
        env: {
          SystemRoot: sysRoot,
          ComSpec: path.join(sysRoot, 'System32', 'cmd.exe'),
          PATH: `${path.join(sysRoot, 'System32')};${sysRoot}`,
          USERPROFILE: fakeHome,
          TEMP: os.tmpdir(),
          TMP: os.tmpdir(),
          PLUGIN_DATA: dataDir,
          MEMGRAPH_HOME_DIR: fakeHome,
        },
      });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => (out += d.toString()));
      child.stderr.on('data', (d) => (err += d.toString()));
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, out, err }));
      child.stdin.end(
        JSON.stringify({
          conversationId: 'c-win-hook-1',
          invocationNum: 0,
          lastUserInput: '请用中文输出一份总结',
          artifactDirectoryPath: artifactDir,
        })
      );
    });

    assert.equal(result.code, 0, `run-hook.cmd exited with ${result.code}: ${result.err}`);
    const parsed = JSON.parse(result.out || '{}');
    assert.ok(Array.isArray(parsed.injectSteps) && parsed.injectSteps.length === 1);

    const inboxStore = new InboxStore(dataDir);
    const status = inboxStore.loadHookStatus();
    assert.ok(status.lastPreInvocationAt);
    assert.ok(status.totalInjections >= 1);
  } finally {
    fs.rmSync(pluginDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(artifactDir, { recursive: true, force: true });
  }
});
