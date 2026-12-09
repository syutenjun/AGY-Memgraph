import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CATEGORIES,
  CATEGORY_IDS,
  createDefaultConfig,
  createEmptyGraph,
  normalizeCategory,
  normalizeRelation,
  normalizeScope,
  normalizeWorkspace,
  workspaceSlug,
} from './schema.mjs';
import { jaccardSimilarity } from './tokenizer.mjs';

function shortId(prefix) {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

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

export class GraphStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.graphPath = path.join(dataDir, 'graph.json');
    this.configPath = path.join(dataDir, 'config.json');
    this.eventsPath = path.join(dataDir, 'events.jsonl');
    fs.mkdirSync(dataDir, { recursive: true });
  }

  loadConfig() {
    const defaults = createDefaultConfig();
    const saved = safeReadJson(this.configPath, {});
    return {
      ...defaults,
      ...saved,
      nativeSync: { ...defaults.nativeSync, ...(saved.nativeSync || {}) },
      embedding: { ...defaults.embedding, ...(saved.embedding || {}) },
      llm: { ...defaults.llm, ...(saved.llm || {}) },
    };
  }

  saveConfig(patch) {
    const current = this.loadConfig();
    const next = {
      ...current,
      ...patch,
      nativeSync: { ...current.nativeSync, ...(patch.nativeSync || {}) },
      embedding: { ...current.embedding, ...(patch.embedding || {}) },
      llm: { ...current.llm, ...(patch.llm || {}) },
    };
    atomicWriteJson(this.configPath, next);
    return next;
  }

  loadGraph() {
    const graph = safeReadJson(this.graphPath, null);
    if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
      return createEmptyGraph();
    }
    return graph;
  }

  saveGraph(graph) {
    graph.updatedAt = new Date().toISOString();
    atomicWriteJson(this.graphPath, graph);
    return graph;
  }

  appendEvent(type, detail) {
    try {
      const entry = JSON.stringify({ ts: new Date().toISOString(), type, ...detail });
      fs.appendFileSync(this.eventsPath, `${entry}\n`, 'utf8');
    } catch {
      // Audit log is best-effort
    }
  }

  getNode(id) {
    const graph = this.loadGraph();
    return graph.nodes.find((n) => n.id === id) || null;
  }

  findNodeByTitle(title, category) {
    const graph = this.loadGraph();
    const needle = String(title || '').trim().toLowerCase();
    return (
      graph.nodes.find(
        (n) =>
          n.status !== 'archived' &&
          n.title.trim().toLowerCase() === needle &&
          (!category || n.category === normalizeCategory(category))
      ) || null
    );
  }

  upsertNode(input) {
    const graph = this.loadGraph();
    const now = new Date().toISOString();
    const category = normalizeCategory(input.category);
    const title = String(input.title || '').trim() || String(input.content || '').trim().slice(0, 22);
    const content = String(input.content || input.title || '').trim();
    if (!content) {
      throw new Error('Memory content cannot be empty.');
    }

    const entities = Array.from(
      new Set(
        (Array.isArray(input.entities) ? input.entities : [])
          .map((e) => String(e).trim())
          .filter((e) => e.length >= 1 && e.length <= 48)
      )
    );
    const rawWorkspace = normalizeWorkspace(input.workspace || '');
    const scope = normalizeScope(input.scope, rawWorkspace);
    const workspace = scope === 'project' ? rawWorkspace : '';
    const importance = Math.min(
      5,
      Math.max(1, Number(input.importance ?? CATEGORIES[category].defaultImportance))
    );
    const confidence = Math.min(1, Math.max(0.1, Number(input.confidence ?? 0.9)));

    // 1. Check explicit id match or near-duplicate active node in same category
    let existing = input.id ? graph.nodes.find((n) => n.id === input.id) : null;
    if (!existing && !input.forceNew) {
      const candidateText = `${title} ${content}`;
      existing = graph.nodes.find((n) => {
        if (n.status !== 'active' || n.category !== category) return false;
        if (n.title.trim().toLowerCase() === title.toLowerCase()) return true;
        return jaccardSimilarity(`${n.title} ${n.content}`, candidateText) >= 0.78;
      });
    }

    let node;
    let action;
    if (existing) {
      action = 'updated';
      existing.title = title;
      existing.content = content;
      existing.category = category;
      existing.scope = scope;
      existing.entities = Array.from(new Set([...(existing.entities || []), ...entities]));
      existing.workspace = scope === 'project' ? (workspace || existing.workspace || '') : '';
      existing.importance = Math.max(existing.importance || 3, importance);
      existing.confidence = confidence;
      existing.status = input.status || 'active';
      if (input.originFile) existing.originFile = input.originFile;
      if (input.originKey) existing.originKey = input.originKey;
      if (Array.isArray(input.embedding) && input.embedding.length > 0) {
        existing.embedding = input.embedding;
      }
      existing.updatedAt = now;
      node = existing;
    } else {
      action = 'created';
      node = {
        id: shortId('mem'),
        category,
        scope,
        title,
        content,
        entities,
        workspace,
        importance,
        confidence,
        source: input.source || 'agent',
        originFile: input.originFile || undefined,
        originKey: input.originKey || undefined,
        status: 'active',
        embedding: Array.isArray(input.embedding) ? input.embedding : undefined,
        accessCount: 0,
        createdAt: now,
        updatedAt: now,
        lastAccessedAt: now,
      };
      graph.nodes.push(node);
    }

    const createdEdges = [];

    // 2. Handle explicit superseding (conflict resolution / correction)
    if (input.supersedesId && input.supersedesId !== node.id) {
      const oldNode = graph.nodes.find((n) => n.id === input.supersedesId);
      if (oldNode) {
        oldNode.status = 'superseded';
        oldNode.updatedAt = now;
        const edge = this._ensureEdgeInGraph(graph, {
          source: node.id,
          target: oldNode.id,
          relation: 'overrides',
          label: '覆盖纠正',
          weight: 0.95,
          auto: false,
        });
        if (edge) createdEdges.push(edge);
      }
    }

    // 3. Explicit links requested by caller
    if (Array.isArray(input.links)) {
      for (const link of input.links) {
        let targetNode = null;
        if (link.targetId) {
          targetNode = graph.nodes.find((n) => n.id === link.targetId);
        } else if (link.targetTitle) {
          const needle = String(link.targetTitle).trim().toLowerCase();
          targetNode = graph.nodes.find(
            (n) => n.id !== node.id && n.status === 'active' && n.title.toLowerCase().includes(needle)
          );
        }
        if (targetNode && targetNode.id !== node.id) {
          const edge = this._ensureEdgeInGraph(graph, {
            source: node.id,
            target: targetNode.id,
            relation: normalizeRelation(link.relation),
            label: link.label || '',
            weight: Number(link.weight ?? 0.85),
            auto: false,
          });
          if (edge) createdEdges.push(edge);
        }
      }
    }

    // 4. Automatic Graph RAG entity & workspace linking
    const nodeEntitySet = new Set(node.entities.map((e) => e.toLowerCase()));
    const nodeWsSlug = workspaceSlug(node.workspace);

    for (const other of graph.nodes) {
      if (other.id === node.id || other.status !== 'active') continue;
      const otherEntities = (other.entities || []).map((e) => e.toLowerCase());
      const shared = otherEntities.filter((e) => nodeEntitySet.has(e));
      const sameWorkspace = nodeWsSlug && nodeWsSlug === workspaceSlug(other.workspace);

      if (shared.length > 0) {
        const relation =
          node.category === 'correction'
            ? 'fixes'
            : node.category === 'project' && other.category === 'workflow'
            ? 'uses'
            : 'relates_to';
        const weight = Math.min(0.92, 0.55 + shared.length * 0.15);
        const edge = this._ensureEdgeInGraph(graph, {
          source: node.id,
          target: other.id,
          relation,
          label: shared.slice(0, 2).join(' · '),
          weight,
          auto: true,
        });
        if (edge) createdEdges.push(edge);
      } else if (sameWorkspace && node.category !== other.category) {
        const edge = this._ensureEdgeInGraph(graph, {
          source: node.id,
          target: other.id,
          relation: 'belongs_to',
          label: nodeWsSlug,
          weight: 0.6,
          auto: true,
        });
        if (edge) createdEdges.push(edge);
      }
    }

    this.saveGraph(graph);
    this.appendEvent(`node_${action}`, {
      id: node.id,
      category: node.category,
      title: node.title,
      edgesCreated: createdEdges.length,
    });

    return { action, node, createdEdges };
  }

  updateNode(id, patch) {
    const graph = this.loadGraph();
    const node = graph.nodes.find((n) => n.id === id);
    if (!node) throw new Error(`Memory node not found: ${id}`);

    if (patch.title !== undefined) node.title = String(patch.title).trim() || node.title;
    if (patch.content !== undefined) node.content = String(patch.content).trim() || node.content;
    if (patch.category !== undefined) node.category = normalizeCategory(patch.category);
    if (patch.entities !== undefined) {
      node.entities = Array.from(
        new Set(
          (Array.isArray(patch.entities) ? patch.entities : String(patch.entities).split(/[,，、\s]+/))
            .map((e) => e.trim())
            .filter(Boolean)
        )
      );
    }
    if (patch.workspace !== undefined) node.workspace = normalizeWorkspace(patch.workspace);
    if (patch.scope !== undefined) {
      node.scope = normalizeScope(patch.scope, node.workspace);
      if (node.scope === 'global') node.workspace = '';
    } else if (patch.workspace !== undefined) {
      node.scope = node.workspace ? 'project' : 'global';
    }
    if (patch.importance !== undefined) {
      node.importance = Math.min(5, Math.max(1, Number(patch.importance)));
    }
    if (patch.status !== undefined && ['active', 'superseded', 'archived'].includes(patch.status)) {
      node.status = patch.status;
    }
    if (Array.isArray(patch.embedding)) {
      node.embedding = patch.embedding;
    }
    node.updatedAt = new Date().toISOString();

    this.saveGraph(graph);
    this.appendEvent('node_updated', { id: node.id, title: node.title });
    return node;
  }

  deleteNode(id, { hard = true } = {}) {
    const graph = this.loadGraph();
    const idx = graph.nodes.findIndex((n) => n.id === id);
    if (idx === -1) return { deleted: false };

    const [removed] = graph.nodes.splice(idx, 1);
    if (!hard) {
      removed.status = 'archived';
      removed.updatedAt = new Date().toISOString();
      graph.nodes.push(removed);
    } else {
      graph.edges = graph.edges.filter((e) => e.source !== id && e.target !== id);
    }

    this.saveGraph(graph);
    this.appendEvent(hard ? 'node_deleted' : 'node_archived', { id, title: removed.title });
    return { deleted: true, node: removed };
  }

  createEdge({ source, target, relation = 'relates_to', label = '', weight = 0.8, auto = false }) {
    const graph = this.loadGraph();
    if (source === target) throw new Error('Cannot link a node to itself.');
    const hasSrc = graph.nodes.some((n) => n.id === source);
    const hasTgt = graph.nodes.some((n) => n.id === target);
    if (!hasSrc || !hasTgt) throw new Error('Both source and target nodes must exist.');

    const edge = this._ensureEdgeInGraph(graph, {
      source,
      target,
      relation: normalizeRelation(relation),
      label: String(label || '').trim(),
      weight: Math.min(1, Math.max(0.1, Number(weight || 0.8))),
      auto: Boolean(auto),
    });
    this.saveGraph(graph);
    return edge;
  }

  deleteEdge(edgeId) {
    const graph = this.loadGraph();
    const before = graph.edges.length;
    graph.edges = graph.edges.filter((e) => e.id !== edgeId);
    if (graph.edges.length !== before) {
      this.saveGraph(graph);
      return { deleted: true };
    }
    return { deleted: false };
  }

  touchNodes(ids) {
    if (!ids || !ids.length) return;
    const graph = this.loadGraph();
    const idSet = new Set(ids);
    const now = new Date().toISOString();
    let changed = false;
    for (const n of graph.nodes) {
      if (idSet.has(n.id)) {
        n.accessCount = (n.accessCount || 0) + 1;
        n.lastAccessedAt = now;
        changed = true;
      }
    }
    if (changed) this.saveGraph(graph);
  }

  getState({ includeArchived = false } = {}) {
    const graph = this.loadGraph();
    const config = this.loadConfig();
    const nodes = includeArchived
      ? graph.nodes
      : graph.nodes.filter((n) => n.status !== 'archived');

    const activeIds = new Set(nodes.map((n) => n.id));
    const edges = graph.edges.filter((e) => activeIds.has(e.source) && activeIds.has(e.target));

    const counts = { workflow: 0, user: 0, project: 0, correction: 0 };
    const scopeCounts = { global: 0, project: 0 };
    const projectCounts = {};
    const workspaces = new Set();
    for (const n of nodes) {
      const resolvedScope = n.scope || (n.workspace ? 'project' : 'global');
      if (n.status === 'active') {
        if (counts[n.category] !== undefined) counts[n.category]++;
        scopeCounts[resolvedScope]++;
        if (resolvedScope === 'project' && n.workspace) {
          const k = n.workspace.toLowerCase();
          projectCounts[k] = (projectCounts[k] || 0) + 1;
        }
      }
      if (n.workspace) workspaces.add(n.workspace);
    }

    // Strip heavy embeddings before sending to UI/model payloads
    const lightNodes = nodes.map(({ embedding, ...rest }) => ({
      ...rest,
      scope: rest.scope || (rest.workspace ? 'project' : 'global'),
      hasEmbedding: Array.isArray(embedding) && embedding.length > 0,
    }));

    return {
      version: graph.version,
      updatedAt: graph.updatedAt,
      dataDir: this.dataDir,
      config,
      categories: CATEGORY_IDS.map((id) => ({
        ...CATEGORIES[id],
        count: counts[id],
      })),
      counts,
      scopeCounts,
      projectCounts,
      totalActive: Object.values(counts).reduce((a, b) => a + b, 0),
      totalEdges: edges.length,
      workspaces: Array.from(workspaces),
      nodes: lightNodes,
      edges,
    };
  }

  exportData() {
    return {
      exportedAt: new Date().toISOString(),
      graph: this.loadGraph(),
    };
  }

  importData(payload, { mode = 'merge' } = {}) {
    const incoming = payload?.graph || payload;
    if (!incoming || !Array.isArray(incoming.nodes)) {
      throw new Error('Invalid import payload: expected { nodes: [...], edges: [...] }');
    }
    if (mode === 'replace') {
      const clean = {
        version: 1,
        updatedAt: new Date().toISOString(),
        nodes: incoming.nodes,
        edges: Array.isArray(incoming.edges) ? incoming.edges : [],
      };
      this.saveGraph(clean);
      return { importedNodes: clean.nodes.length, importedEdges: clean.edges.length };
    }
    let importedNodes = 0;
    const idMap = new Map();
    for (const raw of incoming.nodes) {
      const res = this.upsertNode({
        category: raw.category,
        title: raw.title,
        content: raw.content,
        entities: raw.entities || [],
        workspace: raw.workspace || '',
        importance: raw.importance,
        confidence: raw.confidence,
        source: 'import',
      });
      if (raw.id) idMap.set(raw.id, res.node.id);
      importedNodes++;
    }
    let importedEdges = 0;
    for (const edge of incoming.edges || []) {
      const s = idMap.get(edge.source) || edge.source;
      const t = idMap.get(edge.target) || edge.target;
      try {
        this.createEdge({
          source: s,
          target: t,
          relation: edge.relation,
          label: edge.label,
          weight: edge.weight,
          auto: edge.auto,
        });
        importedEdges++;
      } catch {
        // Ignore edges whose endpoints were skipped
      }
    }
    return { importedNodes, importedEdges };
  }

  _ensureEdgeInGraph(graph, spec) {
    const dup = graph.edges.find((e) => {
      const sameDir = e.source === spec.source && e.target === spec.target;
      const revDir = e.source === spec.target && e.target === spec.source;
      if (spec.auto && (sameDir || revDir)) {
        // Avoid adding redundant reverse auto-edges when a link already exists between the pair
        return true;
      }
      return (sameDir || (revDir && spec.relation === 'relates_to')) && e.relation === spec.relation;
    });
    if (dup) {
      dup.weight = Math.max(dup.weight || 0.5, spec.weight || 0.5);
      if (spec.label && !dup.label) dup.label = spec.label;
      return null;
    }
    const edge = {
      id: shortId('edge'),
      source: spec.source,
      target: spec.target,
      relation: spec.relation,
      label: spec.label || '',
      weight: spec.weight ?? 0.75,
      auto: Boolean(spec.auto),
      createdAt: new Date().toISOString(),
    };
    graph.edges.push(edge);
    return edge;
  }
}
