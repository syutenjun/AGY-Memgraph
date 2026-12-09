import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CATEGORIES,
  normalizeCategory,
  normalizeWorkspace,
  workspaceSlug,
} from './schema.mjs';
import { parseMemoryLocally } from './external-ai.mjs';

const MANAGED_GLOBAL_FILENAME = 'memgraph-global.md';
const MANAGED_PROJECT_FILENAME = 'memgraph-project.md';
const MAX_RULE_BYTES = 21000; // Keep safely below Antigravity's 24 KB per-file rule cap

const SECTION_ORDER = [
  { id: 'correction', heading: '纠正（高优先级红线）' },
  { id: 'user', heading: '用户画像与身份' },
  { id: 'workflow', heading: '工作流与偏好' },
  { id: 'project', heading: '项目约定与背景' },
];

function sha1(text) {
  return crypto.createHash('sha1').update(String(text || ''), 'utf8').digest('hex');
}

function safeReadText(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function safeStatMtime(filePath) {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function atomicWriteText(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function toFsPath(normPath) {
  if (!normPath) return '';
  return path.resolve(normPath);
}

/**
 * Discovers all user projects registered in Antigravity (~/.gemini/config/projects/*.json).
 */
export function discoverAntigravityProjects({ homeDir = os.homedir(), extraWorkspaces = [] } = {}) {
  const projectsDir = path.join(homeDir, '.gemini', 'config', 'projects');
  const seen = new Map();

  if (fs.existsSync(projectsDir)) {
    let entries = [];
    try {
      entries = fs.readdirSync(projectsDir);
    } catch {
      entries = [];
    }
    for (const file of entries) {
      if (!file.endsWith('.json')) continue;
      try {
        const raw = fs.readFileSync(path.join(projectsDir, file), 'utf8');
        const data = JSON.parse(raw);
        if (data.sidecar) continue; // Skip internal sidecar pseudo-projects
        const resources = data.projectResources?.resources || [];
        for (const r of resources) {
          if (!r?.folderUri) continue;
          const norm = normalizeWorkspace(r.folderUri);
          if (!norm) continue;
          const key = norm.toLowerCase();
          const fsPath = toFsPath(norm);
          if (!fs.existsSync(fsPath)) continue;
          if (!seen.has(key)) {
            seen.set(key, {
              id: data.id || key,
              name: data.name || workspaceSlug(norm) || norm,
              path: norm,
              managedFile: normalizeWorkspace(path.join(fsPath, '.agents', 'rules', MANAGED_PROJECT_FILENAME)),
            });
          }
        }
      } catch {
        // Ignore unreadable project manifests
      }
    }
  }

  for (const ws of extraWorkspaces || []) {
    const norm = normalizeWorkspace(ws);
    if (!norm) continue;
    const key = norm.toLowerCase();
    const fsPath = toFsPath(norm);
    if (!seen.has(key) && fs.existsSync(fsPath)) {
      seen.set(key, {
        id: key,
        name: workspaceSlug(norm) || norm,
        path: norm,
        managedFile: normalizeWorkspace(path.join(fsPath, '.agents', 'rules', MANAGED_PROJECT_FILENAME)),
      });
    }
  }

  return Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

export function getGlobalManagedPath(homeDir = os.homedir()) {
  return path.join(homeDir, '.gemini', 'config', 'rules', MANAGED_GLOBAL_FILENAME);
}

export function getProjectManagedPath(workspacePath) {
  const fsPath = toFsPath(normalizeWorkspace(workspacePath));
  if (!fsPath) return '';
  return path.join(fsPath, '.agents', 'rules', MANAGED_PROJECT_FILENAME);
}

/**
 * Formats active nodes for a given scope into clean Antigravity-native Markdown.
 */
export function renderManagedMarkdown({ scope, projectName = '', nodes = [] }) {
  const active = nodes
    .filter((n) => n.status === 'active' && n.source !== 'native_md')
    .sort((a, b) => (b.importance || 3) - (a.importance || 3) || String(b.updatedAt).localeCompare(String(a.updatedAt)));

  if (active.length === 0) return '';

  const headerTitle =
    scope === 'global'
      ? '# MemGraph 全局个人记忆（与图谱双向同步）'
      : `# MemGraph 项目记忆 · ${projectName || 'Workspace'}（与图谱双向同步）`;

  const lines = [
    headerTitle,
    '',
    '> 此文件由 Antigravity MemGraph 插件自动维护并被原生规则系统自动加载。',
    '> 你可以直接编辑、新增或删除下方条目，下次同步时将自动反映回知识图谱。',
    '',
  ];

  let byteCount = Buffer.byteLength(lines.join('\n'), 'utf8');

  for (const sec of SECTION_ORDER) {
    const group = active.filter((n) => n.category === sec.id);
    if (group.length === 0) continue;

    const secHeader = `## ${sec.heading}\n`;
    if (byteCount + Buffer.byteLength(secHeader, 'utf8') > MAX_RULE_BYTES) break;
    lines.push(`## ${sec.heading}`);
    byteCount += Buffer.byteLength(secHeader, 'utf8');

    for (const node of group) {
      const cleanTitle = String(node.title || '').replace(/\r?\n/g, ' ').trim();
      const cleanContent = String(node.content || '').replace(/\r?\n/g, ' ').trim();
      const entitiesPart = (node.entities || []).join(',');
      const meta = `<!-- memgraph:id=${node.id}|imp=${node.importance || 3}${
        entitiesPart ? `|entities=${entitiesPart}` : ''
      } -->`;
      const body =
        cleanContent === cleanTitle || cleanContent.startsWith(cleanTitle)
          ? cleanContent
          : `${cleanContent}`;
      const bullet = `- **[${cleanTitle}]** ${body} ${meta}`;
      const bulletBytes = Buffer.byteLength(`${bullet}\n`, 'utf8');
      if (byteCount + bulletBytes > MAX_RULE_BYTES) break;
      lines.push(bullet);
      byteCount += bulletBytes;
    }
    lines.push('');
  }

  return `${lines.join('\n').trim()}\n`;
}

/**
 * Parses a MemGraph-managed Markdown file back into structured items so direct manual edits
 * in memgraph-global.md or memgraph-project.md sync right back into the graph.
 */
export function parseManagedMarkdown(markdown, { scope, workspace = '' }) {
  const items = [];
  let currentCategory = null;

  for (const rawLine of String(markdown || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('>')) continue;

    const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch) {
      const h = headingMatch[1];
      if (/纠|红线|correction/i.test(h)) currentCategory = 'correction';
      else if (/用户|身份|画像|user/i.test(h)) currentCategory = 'user';
      else if (/工作流|偏好|习惯|workflow/i.test(h)) currentCategory = 'workflow';
      else if (/项目|背景|约定|project/i.test(h)) currentCategory = 'project';
      continue;
    }

    const bulletMatch = line.match(/^[-*]\s+(.+)$/);
    if (!bulletMatch) continue;

    let body = bulletMatch[1].trim();
    let id = null;
    let importance = null;
    let entities = [];

    const metaMatch = body.match(/<!--\s*memgraph:([^>]+?)\s*-->\s*$/);
    if (metaMatch) {
      body = body.slice(0, metaMatch.index).trim();
      for (const pair of metaMatch[1].split('|')) {
        const [k, ...rest] = pair.split('=');
        const val = rest.join('=').trim();
        if (k.trim() === 'id' && val) id = val;
        if (k.trim() === 'imp' && val) importance = Number(val);
        if (k.trim() === 'entities' && val) {
          entities = val.split(',').map((e) => e.trim()).filter(Boolean);
        }
      }
    }

    let title = '';
    let content = body;
    const titledMatch = body.match(/^\*\*\[([^\]]+)\]\*\*\s*(.*)$/);
    if (titledMatch) {
      title = titledMatch[1].trim();
      content = titledMatch[2].trim() || title;
    }

    if (!content) continue;

    const fallback = parseMemoryLocally(content, {
      defaultCategory: currentCategory || 'auto',
      workspace: scope === 'project' ? workspace : '',
    });

    items.push({
      id,
      category: currentCategory || fallback.category,
      title: title || fallback.title,
      content,
      entities: entities.length > 0 ? entities : fallback.entities,
      importance: importance || fallback.importance,
      scope,
      workspace: scope === 'project' ? normalizeWorkspace(workspace) : '',
    });
  }

  return items;
}

/**
 * Parses user-authored native Antigravity Markdown files (GEMINI.md, AGENTS.md, .agents/rules/*.md)
 * without modifying them, extracting meaningful memory/rule bullets and sections into Graph RAG nodes.
 */
export function parseNativeUserMarkdown(markdown, { filePath, scope, workspace = '' }) {
  const items = [];
  const fileLabel = path.basename(filePath);
  // Strip optional YAML frontmatter
  const stripped = String(markdown || '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  const lines = stripped.split(/\r?\n/);

  let currentHeading = fileLabel.replace(/\.md$/i, '');
  let inCodeBlock = false;
  let paragraphBuf = [];

  const flushParagraph = () => {
    const text = paragraphBuf.join(' ').trim();
    paragraphBuf = [];
    if (text.length < 8) return;
    pushItem(currentHeading, text);
  };

  const pushItem = (heading, text) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean.length < 6) return;
    const parsed = parseMemoryLocally(`${heading ? `${heading}：` : ''}${clean}`, {
      defaultCategory: scope === 'project' ? 'auto' : 'auto',
      workspace: scope === 'project' ? workspace : '',
    });
    const titleBase =
      heading && heading !== fileLabel.replace(/\.md$/i, '') && clean.length > 26
        ? `${heading.slice(0, 14)}·${clean.slice(0, 12)}`
        : parsed.title;
    const key = sha1(`${filePath}::${heading}::${clean}`).slice(0, 12);
    items.push({
      originKey: key,
      originFile: normalizeWorkspace(filePath),
      category:
        scope === 'project' && parsed.category === 'user' ? 'project' : parsed.category,
      title: titleBase.slice(0, 32),
      content: clean,
      entities: Array.from(new Set([...parsed.entities, fileLabel.replace(/\.md$/i, '')])).slice(0, 8),
      importance: parsed.importance,
      scope,
      workspace: scope === 'project' ? normalizeWorkspace(workspace) : '',
    });
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith('```')) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock) continue;

    if (!line) {
      flushParagraph();
      continue;
    }

    const hMatch = line.match(/^#{1,4}\s+(.+)$/);
    if (hMatch) {
      flushParagraph();
      currentHeading = hMatch[1].replace(/[*`]/g, '').trim();
      continue;
    }

    const bMatch = line.match(/^(?:[-*]|\d+\.)\s+(.+)$/);
    if (bMatch) {
      flushParagraph();
      const bulletText = bMatch[1].replace(/^\*\*([^*]+)\*\*[:：]?\s*/, '$1：').trim();
      if (bulletText.length >= 6) {
        pushItem(currentHeading, bulletText);
      }
      continue;
    }

    if (!line.startsWith('>') && !line.startsWith('|') && !line.startsWith('<!--')) {
      paragraphBuf.push(line);
    }
  }
  flushParagraph();

  return items.slice(0, 40);
}

/**
 * Bidirectional sync coordinator bridging GraphStore with Antigravity native Global & Project rules/memory.
 */
export class NativeMemorySync {
  constructor(store, { homeDir = process.env.MEMGRAPH_HOME_DIR || os.homedir() } = {}) {
    this.store = store;
    this.homeDir = homeDir;
    this.syncStatePath = path.join(store.dataDir, 'sync-state.json');
  }

  loadSyncState() {
    try {
      if (!fs.existsSync(this.syncStatePath)) {
        return { files: {}, managedFiles: [], lastSyncAt: null };
      }
      const parsed = JSON.parse(fs.readFileSync(this.syncStatePath, 'utf8'));
      return {
        files: parsed.files || {},
        managedFiles: Array.isArray(parsed.managedFiles) ? parsed.managedFiles : [],
        lastSyncAt: parsed.lastSyncAt || null,
      };
    } catch {
      return { files: {}, managedFiles: [], lastSyncAt: null };
    }
  }

  saveSyncState(state) {
    state.lastSyncAt = new Date().toISOString();
    atomicWriteText(this.syncStatePath, JSON.stringify(state, null, 2));
  }

  getProjects(extraWorkspaces = []) {
    return discoverAntigravityProjects({ homeDir: this.homeDir, extraWorkspaces });
  }

  /**
   * Collects all native Markdown files (managed + user-authored) for Global & Project scopes.
   */
  collectNativeTargets(extraWorkspaces = []) {
    const projects = this.getProjects(extraWorkspaces);
    const globalManaged = getGlobalManagedPath(this.homeDir);

    const globalUserFiles = [];
    const globalCandidates = [
      path.join(this.homeDir, '.gemini', 'GEMINI.md'),
      path.join(this.homeDir, '.gemini', 'AGENTS.md'),
      path.join(this.homeDir, '.gemini', 'config', 'GEMINI.md'),
      path.join(this.homeDir, '.gemini', 'config', 'AGENTS.md'),
    ];
    for (const p of globalCandidates) {
      if (fs.existsSync(p)) globalUserFiles.push(p);
    }
    const globalRulesDir = path.join(this.homeDir, '.gemini', 'config', 'rules');
    if (fs.existsSync(globalRulesDir)) {
      try {
        for (const f of fs.readdirSync(globalRulesDir)) {
          if (f.endsWith('.md') && f !== MANAGED_GLOBAL_FILENAME) {
            globalUserFiles.push(path.join(globalRulesDir, f));
          }
        }
      } catch {
        // Ignore
      }
    }

    const projectTargets = projects.map((proj) => {
      const fsRoot = toFsPath(proj.path);
      const userFiles = [];
      for (const rel of ['GEMINI.md', 'AGENTS.md', 'MEMORY.md']) {
        const full = path.join(fsRoot, rel);
        if (fs.existsSync(full)) userFiles.push(full);
      }
      for (const rulesRel of [path.join('.agents', 'rules'), path.join('.agent', 'rules')]) {
        const dir = path.join(fsRoot, rulesRel);
        if (!fs.existsSync(dir)) continue;
        try {
          for (const f of fs.readdirSync(dir)) {
            if (f.endsWith('.md') && f !== MANAGED_PROJECT_FILENAME) {
              userFiles.push(path.join(dir, f));
            }
          }
        } catch {
          // Ignore
        }
      }
      return {
        ...proj,
        managedPath: getProjectManagedPath(proj.path),
        userFiles,
      };
    });

    return {
      globalManaged,
      globalUserFiles,
      projectTargets,
    };
  }

  /**
   * Pulls changes from disk (user manual edits to managed files + user-authored GEMINI.md/AGENTS.md)
   * into GraphStore. Uses mtime+hash caching so unchanged files cost <1ms.
   */
  syncFromDisk({ extraWorkspaces = [], force = false } = {}) {
    const config = this.store.loadConfig();
    if (!config.nativeSync?.enabled) {
      return { changed: false, imported: 0, updated: 0, removed: 0, projects: this.getProjects(extraWorkspaces) };
    }

    const syncState = this.loadSyncState();
    const { globalManaged, globalUserFiles, projectTargets } = this.collectNativeTargets(extraWorkspaces);

    let imported = 0;
    let updated = 0;
    let removed = 0;
    let dirty = false;

    // Helper: reconcile a MemGraph-managed file edited directly by the user
    const reconcileManagedFile = (filePath, scope, workspace) => {
      if (!fs.existsSync(filePath)) return;
      const normKey = normalizeWorkspace(filePath).toLowerCase();
      const mtime = safeStatMtime(filePath);
      const prev = syncState.files[normKey];
      if (!force && prev && prev.mtime === mtime) return;

      const text = safeReadText(filePath);
      if (text === null) return;
      const hash = sha1(text);
      if (!force && prev && prev.hash === hash) {
        syncState.files[normKey] = { ...prev, mtime };
        dirty = true;
        return;
      }

      // File was genuinely modified externally by the user!
      const parsedItems = parseManagedMarkdown(text, { scope, workspace });
      const presentIds = new Set();
      let needWriteBack = false;

      for (const item of parsedItems) {
        if (item.id) {
          const existing = this.store.getNode(item.id);
          if (existing) {
            presentIds.add(item.id);
            if (
              existing.title !== item.title ||
              existing.content !== item.content ||
              existing.category !== item.category ||
              existing.importance !== item.importance
            ) {
              this.store.updateNode(item.id, {
                title: item.title,
                content: item.content,
                category: item.category,
                entities: item.entities,
                importance: item.importance,
                scope,
                workspace,
              });
              updated++;
            }
            continue;
          }
        }
        // User added a brand-new bullet directly into the managed .md file
        const res = this.store.upsertNode({
          category: item.category,
          title: item.title,
          content: item.content,
          entities: item.entities,
          importance: item.importance,
          scope,
          workspace,
          source: 'managed_md_edit',
        });
        presentIds.add(res.node.id);
        imported++;
        needWriteBack = true;
      }

      // If previous sync knew about specific managed IDs in this file that were deleted by the user, delete them
      if (Array.isArray(prev?.managedNodeIds)) {
        for (const oldId of prev.managedNodeIds) {
          if (!presentIds.has(oldId)) {
            const del = this.store.deleteNode(oldId, { hard: true });
            if (del.deleted) removed++;
          }
        }
      }

      syncState.files[normKey] = {
        kind: 'managed',
        mtime,
        hash,
        managedNodeIds: Array.from(presentIds),
      };
      dirty = true;

      if (needWriteBack) {
        this._writeManagedFileOnly(filePath, scope, workspace, projectTargets, syncState);
      }
    };

    // Helper: import/reconcile user-authored native Markdown (GEMINI.md / AGENTS.md / .agents/rules/*.md)
    const reconcileUserNativeFile = (filePath, scope, workspace) => {
      const normPath = normalizeWorkspace(filePath);
      const normKey = normPath.toLowerCase();
      const mtime = safeStatMtime(filePath);
      const prev = syncState.files[normKey];
      if (!force && prev && prev.mtime === mtime) return;

      const text = safeReadText(filePath);
      if (text === null) return;
      const hash = sha1(text);
      if (!force && prev && prev.hash === hash) {
        syncState.files[normKey] = { ...prev, mtime };
        dirty = true;
        return;
      }

      const parsedItems = parseNativeUserMarkdown(text, { filePath, scope, workspace });
      const graph = this.store.loadGraph();
      const existingByOriginKey = new Map();
      for (const n of graph.nodes) {
        if (n.source === 'native_md' && n.originFile?.toLowerCase() === normKey && n.originKey) {
          existingByOriginKey.set(n.originKey, n);
        }
      }

      const seenOriginKeys = new Set();
      for (const item of parsedItems) {
        seenOriginKeys.add(item.originKey);
        const existing = existingByOriginKey.get(item.originKey);
        if (existing) {
          if (existing.content !== item.content || existing.title !== item.title) {
            this.store.updateNode(existing.id, {
              title: item.title,
              content: item.content,
              entities: item.entities,
            });
            updated++;
          }
        } else {
          this.store.upsertNode({
            category: item.category,
            title: item.title,
            content: item.content,
            entities: item.entities,
            importance: item.importance,
            scope,
            workspace,
            source: 'native_md',
            originFile: normPath,
            originKey: item.originKey,
            forceNew: true,
          });
          imported++;
        }
      }

      // Remove nodes that were deleted from the user's native .md file
      for (const [k, oldNode] of existingByOriginKey.entries()) {
        if (!seenOriginKeys.has(k)) {
          this.store.deleteNode(oldNode.id, { hard: true });
          removed++;
        }
      }

      syncState.files[normKey] = { kind: 'native_md', mtime, hash, scope, workspace };
      dirty = true;
    };

    if (config.nativeSync.syncGlobalRules !== false) {
      reconcileManagedFile(globalManaged, 'global', '');
    }
    if (config.nativeSync.importNativeMarkdown !== false) {
      for (const f of globalUserFiles) {
        reconcileUserNativeFile(f, 'global', '');
      }
    }

    for (const proj of projectTargets) {
      if (config.nativeSync.syncProjectRules !== false) {
        reconcileManagedFile(proj.managedPath, 'project', proj.path);
      }
      if (config.nativeSync.importNativeMarkdown !== false) {
        for (const f of proj.userFiles) {
          reconcileUserNativeFile(f, 'project', proj.path);
        }
      }
    }

    // Clean up native_md nodes whose source file no longer exists on disk
    const existingNativeKeys = new Set(
      [...globalUserFiles, ...projectTargets.flatMap((p) => p.userFiles)].map((p) =>
        normalizeWorkspace(p).toLowerCase()
      )
    );
    const currentGraph = this.store.loadGraph();
    for (const n of currentGraph.nodes) {
      if (n.source === 'native_md' && n.originFile) {
        if (!existingNativeKeys.has(n.originFile.toLowerCase())) {
          this.store.deleteNode(n.id, { hard: true });
          removed++;
          dirty = true;
        }
      }
    }

    if (dirty || imported || updated || removed) {
      this.saveSyncState(syncState);
    }

    return {
      changed: Boolean(imported || updated || removed),
      imported,
      updated,
      removed,
      projects: projectTargets.map(({ id, name, path: p, managedFile, userFiles }) => ({
        id,
        name,
        path: p,
        managedFile,
        nativeFileCount: userFiles.length,
      })),
    };
  }

  /**
   * Writes current GraphStore state out to Antigravity's native Global & Project rule files.
   * Respects the global `enabled` toggle: when paused, removes managed rule files while keeping graph.json intact.
   */
  syncToDisk({ extraWorkspaces = [] } = {}) {
    const config = this.store.loadConfig();
    if (!config.nativeSync?.enabled) {
      return { writtenFiles: [], removedFiles: [] };
    }

    const syncState = this.loadSyncState();
    const graph = this.store.loadGraph();
    const projects = this.getProjects([
      ...extraWorkspaces,
      ...graph.nodes.map((n) => n.workspace).filter(Boolean),
    ]);

    const writtenFiles = [];
    const removedFiles = [];
    const activeManagedSet = new Set();

    const writeOrRemove = (filePath, content, nodeIds) => {
      const normKey = normalizeWorkspace(filePath).toLowerCase();
      if (!config.enabled || !content) {
        if (fs.existsSync(filePath)) {
          try {
            fs.unlinkSync(filePath);
            removedFiles.push(normalizeWorkspace(filePath));
          } catch {
            // Ignore unlink failure
          }
        }
        delete syncState.files[normKey];
        return;
      }

      activeManagedSet.add(normalizeWorkspace(filePath));
      const hash = sha1(content);
      const prev = syncState.files[normKey];
      if (prev && prev.hash === hash && fs.existsSync(filePath)) {
        syncState.files[normKey] = {
          kind: 'managed',
          mtime: safeStatMtime(filePath),
          hash,
          managedNodeIds: nodeIds,
        };
        return;
      }

      atomicWriteText(filePath, content);
      const mtime = safeStatMtime(filePath);
      syncState.files[normKey] = {
        kind: 'managed',
        mtime,
        hash,
        managedNodeIds: nodeIds,
      };
      writtenFiles.push(normalizeWorkspace(filePath));
    };

    // 1. Global managed rule file
    if (config.nativeSync.syncGlobalRules !== false) {
      const globalPath = getGlobalManagedPath(this.homeDir);
      const globalNodes = graph.nodes.filter(
        (n) => n.status === 'active' && n.source !== 'native_md' && (n.scope === 'global' || !n.workspace)
      );
      const md = renderManagedMarkdown({ scope: 'global', nodes: globalNodes });
      writeOrRemove(
        globalPath,
        md,
        globalNodes.map((n) => n.id)
      );
    }

    // 2. Project managed rule files (one per project that has project-scoped memories)
    if (config.nativeSync.syncProjectRules !== false) {
      const projByKey = new Map(projects.map((p) => [p.path.toLowerCase(), p]));
      const nodesByProj = new Map();

      for (const n of graph.nodes) {
        if (n.status !== 'active' || n.source === 'native_md') continue;
        if (n.scope !== 'project' && !n.workspace) continue;
        const ws = normalizeWorkspace(n.workspace);
        if (!ws) continue;
        const key = ws.toLowerCase();
        if (!nodesByProj.has(key)) nodesByProj.set(key, []);
        nodesByProj.get(key).push(n);
      }

      // Write files for projects with active memories
      for (const [key, list] of nodesByProj.entries()) {
        const proj = projByKey.get(key);
        const wsPath = proj?.path || list[0].workspace;
        if (!fs.existsSync(toFsPath(wsPath))) continue;
        const projFile = getProjectManagedPath(wsPath);
        const md = renderManagedMarkdown({
          scope: 'project',
          projectName: proj?.name || workspaceSlug(wsPath),
          nodes: list,
        });
        writeOrRemove(
          projFile,
          md,
          list.map((n) => n.id)
        );
      }

      // Clean up previously managed project files whose project now has 0 memories
      for (const oldFile of syncState.managedFiles || []) {
        if (oldFile.endsWith(MANAGED_PROJECT_FILENAME) && !activeManagedSet.has(oldFile)) {
          writeOrRemove(toFsPath(oldFile), '', []);
        }
      }
    }

    syncState.managedFiles = Array.from(activeManagedSet);
    this.saveSyncState(syncState);

    return {
      writtenFiles,
      removedFiles,
      globalManagedPath: normalizeWorkspace(getGlobalManagedPath(this.homeDir)),
      activeManagedFiles: syncState.managedFiles,
    };
  }

  _writeManagedFileOnly(filePath, scope, workspace, projectTargets, syncState) {
    const graph = this.store.loadGraph();
    const normWs = normalizeWorkspace(workspace).toLowerCase();
    const nodes = graph.nodes.filter((n) => {
      if (n.status !== 'active' || n.source === 'native_md') return false;
      if (scope === 'global') return n.scope === 'global' || !n.workspace;
      return normalizeWorkspace(n.workspace).toLowerCase() === normWs;
    });
    const projName =
      projectTargets.find((p) => p.path.toLowerCase() === normWs)?.name || workspaceSlug(workspace);
    const content = renderManagedMarkdown({ scope, projectName: projName, nodes });
    if (!content) return;
    atomicWriteText(filePath, content);
    const normKey = normalizeWorkspace(filePath).toLowerCase();
    syncState.files[normKey] = {
      kind: 'managed',
      mtime: safeStatMtime(filePath),
      hash: sha1(content),
      managedNodeIds: nodes.map((n) => n.id),
    };
  }

  getSyncSummary(extraWorkspaces = []) {
    const syncState = this.loadSyncState();
    const projects = this.getProjects(extraWorkspaces);
    const globalPath = normalizeWorkspace(getGlobalManagedPath(this.homeDir));
    const globalExists = fs.existsSync(getGlobalManagedPath(this.homeDir));

    return {
      lastSyncAt: syncState.lastSyncAt,
      globalManagedPath: globalPath,
      globalSynced: globalExists,
      activeManagedFiles: syncState.managedFiles || [],
      projects,
    };
  }
}
