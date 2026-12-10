// src/hook.mjs
import { spawn } from "node:child_process";
import fs4 from "node:fs";
import os3 from "node:os";
import path5 from "node:path";
import { fileURLToPath } from "node:url";

// src/engine/graph-store.mjs
import crypto2 from "node:crypto";
import fs from "node:fs";
import path2 from "node:path";

// src/engine/schema.mjs
import os from "node:os";
import path from "node:path";
var CATEGORIES = {
  workflow: {
    id: "workflow",
    label: "\u5DE5\u4F5C\u6D41",
    enLabel: "Workflow",
    description: "\u7F16\u7801\u4E60\u60EF\u3001\u534F\u4F5C\u6D41\u7A0B\u3001\u56DE\u7B54\u98CE\u683C\u3001\u5DE5\u5177\u94FE\u4E0E\u5E38\u7528\u5DE5\u4F5C\u6D41\u504F\u597D",
    defaultImportance: 3,
    accent: "#38bdf8"
  },
  user: {
    id: "user",
    label: "\u7528\u6237",
    enLabel: "User",
    description: "\u804C\u4E1A\u8EAB\u4EFD\u3001\u4E13\u4E1A\u80CC\u666F\u3001\u8BED\u8A00\u504F\u597D\u3001\u957F\u671F\u76EE\u6807\u4E0E\u4E2A\u4EBA\u753B\u50CF",
    defaultImportance: 4,
    accent: "#2dd4bf"
  },
  project: {
    id: "project",
    label: "\u9879\u76EE",
    enLabel: "Project",
    description: "\u4EE3\u7801\u5E93\u7ED3\u6784\u3001\u6280\u672F\u6808\u7EA6\u675F\u3001\u90E8\u7F72\u7EA6\u5B9A\u4E0E\u7279\u5B9A\u9879\u76EE\u7684\u957F\u671F\u80CC\u666F",
    defaultImportance: 3,
    accent: "#a78bfa"
  },
  correction: {
    id: "correction",
    label: "\u7EA0\u6B63",
    enLabel: "Correction",
    description: "\u7528\u6237\u660E\u786E\u7EA0\u6B63\u8FC7\u7684\u9519\u8BEF\u884C\u4E3A\u4E0E\u5FC5\u987B\u9075\u5B88\u7684\u9AD8\u4F18\u5148\u7EA7\u7EA2\u7EBF",
    defaultImportance: 5,
    accent: "#fb7185"
  }
};
var CATEGORY_IDS = Object.keys(CATEGORIES);
var NODE_STATUSES = ["active", "pending", "superseded", "archived"];
var RELATION_TYPES = [
  "relates_to",
  "uses",
  "prefers",
  "belongs_to",
  "depends_on",
  "overrides",
  "derived_from",
  "fixes"
];
var RELATION_LABELS = {
  relates_to: "\u5173\u8054",
  uses: "\u4F7F\u7528",
  prefers: "\u504F\u597D",
  belongs_to: "\u5C5E\u4E8E",
  depends_on: "\u4F9D\u8D56",
  overrides: "\u8986\u76D6\u7EA0\u6B63",
  derived_from: "\u884D\u751F\u81EA",
  fixes: "\u4FEE\u6B63"
};
function createDefaultConfig() {
  return {
    enabled: true,
    uiTheme: "auto",
    // 'auto' | 'dark' | 'light'
    autoInject: true,
    autoCapture: true,
    asyncDistill: true,
    captureMode: "inbox",
    // 'inbox' (safe review first) | 'direct'
    maxInjectNodes: 6,
    maxHops: 2,
    minScore: 0.14,
    inbox: {
      enabled: true,
      routeAutoCapture: true,
      routeBootstrap: true,
      detectConflictsOnWrite: true,
      maxPending: 30
    },
    nativeSync: {
      enabled: true,
      syncGlobalRules: true,
      syncProjectRules: true,
      importNativeMarkdown: true
    },
    embedding: {
      enabled: false,
      provider: "ollama",
      // 'ollama' | 'openai' | 'gemini'
      baseUrl: "http://localhost:11434",
      model: "nomic-embed-text",
      apiKey: ""
    },
    llm: {
      enabled: false,
      provider: "ollama",
      // 'ollama' | 'openai' | 'gemini'
      baseUrl: "http://localhost:11434",
      model: "qwen2.5:7b",
      apiKey: ""
    }
  };
}
function createEmptyGraph() {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  return {
    version: 1,
    updatedAt: now,
    nodes: [],
    edges: [],
    dismissedHashes: []
  };
}
function normalizeCategory(cat) {
  if (!cat) return "user";
  const raw = String(cat).trim().toLowerCase();
  if (CATEGORY_IDS.includes(raw)) return raw;
  if (raw.includes("\u5DE5\u4F5C") || raw.includes("\u6D41\u7A0B") || raw.includes("\u4E60\u60EF") || raw.includes("work")) {
    return "workflow";
  }
  if (raw.includes("\u9879\u76EE") || raw.includes("\u5DE5\u7A0B") || raw.includes("\u4ED3\u5E93") || raw.includes("proj")) {
    return "project";
  }
  if (raw.includes("\u7EA0") || raw.includes("\u4FEE\u6B63") || raw.includes("\u7981\u6B62") || raw.includes("corr")) {
    return "correction";
  }
  return "user";
}
function normalizeRelation(rel) {
  if (!rel) return "relates_to";
  const raw = String(rel).trim().toLowerCase().replace(/\s+/g, "_");
  if (RELATION_TYPES.includes(raw)) return raw;
  return "relates_to";
}
function normalizeWorkspace(ws) {
  if (!ws || typeof ws !== "string") return "";
  let s = ws.trim();
  if (!s) return "";
  if (s.startsWith("file:///")) {
    try {
      s = decodeURIComponent(s.slice(8));
    } catch {
      s = s.slice(8);
    }
  }
  s = s.replace(/\\/g, "/").replace(/\/+$/, "");
  return s;
}
function normalizeScope(scope, workspace = "") {
  if (scope === "project") return "project";
  if (scope === "global") return "global";
  return normalizeWorkspace(workspace) ? "project" : "global";
}
function workspaceSlug(ws) {
  const norm = normalizeWorkspace(ws);
  if (!norm) return "";
  const parts = norm.split("/").filter(Boolean);
  return (parts[parts.length - 1] || "").toLowerCase();
}
function resolveDataDir(argv = process.argv) {
  for (const arg of argv) {
    if (arg.startsWith("--data-dir=")) {
      const val = arg.slice("--data-dir=".length).trim();
      if (val) return path.resolve(val);
    }
  }
  if (process.env.PLUGIN_DATA && process.env.PLUGIN_DATA.trim()) {
    return path.resolve(process.env.PLUGIN_DATA.trim());
  }
  if (process.env.MEMGRAPH_DATA_DIR && process.env.MEMGRAPH_DATA_DIR.trim()) {
    return path.resolve(process.env.MEMGRAPH_DATA_DIR.trim());
  }
  return path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "memgraph");
}

// src/engine/tokenizer.mjs
var EN_STOPWORDS = /* @__PURE__ */ new Set([
  "a",
  "an",
  "the",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "will",
  "would",
  "should",
  "can",
  "could",
  "may",
  "might",
  "must",
  "shall",
  "to",
  "of",
  "in",
  "on",
  "at",
  "by",
  "for",
  "with",
  "about",
  "against",
  "between",
  "into",
  "through",
  "during",
  "before",
  "after",
  "above",
  "below",
  "from",
  "up",
  "down",
  "out",
  "off",
  "over",
  "under",
  "again",
  "further",
  "then",
  "once",
  "here",
  "there",
  "when",
  "where",
  "why",
  "how",
  "all",
  "any",
  "both",
  "each",
  "few",
  "more",
  "most",
  "other",
  "some",
  "such",
  "no",
  "nor",
  "not",
  "only",
  "own",
  "same",
  "so",
  "than",
  "too",
  "very",
  "and",
  "but",
  "if",
  "or",
  "because",
  "as",
  "until",
  "while",
  "this",
  "that",
  "these",
  "those",
  "it",
  "its",
  "i",
  "me",
  "my",
  "we",
  "our",
  "you",
  "your",
  "please",
  "help",
  "want",
  "need",
  "just",
  "like"
]);
var ZH_STOPWORDS = /* @__PURE__ */ new Set([
  "\u7684",
  "\u4E86",
  "\u5728",
  "\u662F",
  "\u6211",
  "\u4F60",
  "\u4ED6",
  "\u5979",
  "\u5B83",
  "\u4EEC",
  "\u8FD9",
  "\u90A3",
  "\u548C",
  "\u4E0E",
  "\u6216",
  "\u4E5F",
  "\u90FD",
  "\u5C31",
  "\u628A",
  "\u88AB",
  "\u8BA9",
  "\u7ED9",
  "\u5BF9",
  "\u4ECE",
  "\u5230",
  "\u4E3A",
  "\u4EE5",
  "\u53CA",
  "\u7B49",
  "\u5F88",
  "\u975E\u5E38",
  "\u4E00\u4E0B",
  "\u4E00\u4E2A",
  "\u4E00\u4E9B",
  "\u8BF7",
  "\u5E2E",
  "\u5E2E\u6211",
  "\u60F3\u8981",
  "\u5E0C\u671B",
  "\u53EF\u4EE5",
  "\u80FD\u591F",
  "\u5982\u679C",
  "\u4F46\u662F",
  "\u56E0\u4E3A",
  "\u6240\u4EE5",
  "\u7136\u540E",
  "\u6216\u8005",
  "\u5DF2\u7ECF",
  "\u73B0\u5728",
  "\u76EE\u524D",
  "\u8FDB\u884C",
  "\u4F7F\u7528",
  "\u8BBE\u4E3A",
  "\u8BBE\u7F6E",
  "\u6211\u7684",
  "\u8FD9\u4E2A",
  "\u90A3\u4E2A",
  "\u4EC0\u4E48",
  "\u600E\u4E48",
  "\u5982\u4F55",
  "\u5417",
  "\u5462",
  "\u5427",
  "\u554A",
  "\u54E6",
  "\u55EF"
]);
function tokenize(text) {
  if (!text || typeof text !== "string") return [];
  const tokens = [];
  const latinMatches = text.match(/[A-Za-z0-9][A-Za-z0-9._+#/-]{0,40}/g) || [];
  for (const raw of latinMatches) {
    const cleaned = raw.replace(/^[._/-]+|[._/-]+$/g, "");
    if (!cleaned) continue;
    const lower = cleaned.toLowerCase();
    if (lower.length >= 2 && !EN_STOPWORDS.has(lower)) {
      tokens.push(lower);
    }
    const subParts = cleaned.replace(/([a-z])([A-Z])/g, "$1 $2").split(/[._/\-\s]+/).map((p) => p.toLowerCase()).filter((p) => p.length >= 2 && !EN_STOPWORDS.has(p));
    for (const sp of subParts) {
      if (sp !== lower) tokens.push(sp);
    }
  }
  const cjkSegments = text.match(/[\u4e00-\u9fff]{1,}/g) || [];
  for (const seg of cjkSegments) {
    if (seg.length === 1) {
      if (!ZH_STOPWORDS.has(seg)) tokens.push(seg);
      continue;
    }
    if (seg.length <= 4 && !ZH_STOPWORDS.has(seg)) {
      tokens.push(seg);
    }
    for (let i = 0; i < seg.length - 1; i++) {
      const bi = seg.slice(i, i + 2);
      if (!ZH_STOPWORDS.has(bi)) tokens.push(bi);
    }
    for (let i = 0; i < seg.length; i++) {
      const ch = seg[i];
      if (!ZH_STOPWORDS.has(ch)) tokens.push(ch);
    }
  }
  return tokens;
}
function uniqueTokenSet(text) {
  return new Set(tokenize(text));
}
function jaccardSimilarity(textA, textB) {
  const setA = uniqueTokenSet(textA);
  const setB = uniqueTokenSet(textB);
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}
function computeBM25(queryTokens, docs, { k1 = 1.4, b = 0.7 } = {}) {
  const scores = /* @__PURE__ */ new Map();
  if (!queryTokens.length || !docs.length) return scores;
  const uniqueQuery = Array.from(new Set(queryTokens));
  const N = docs.length;
  const docTF = /* @__PURE__ */ new Map();
  const docLen = /* @__PURE__ */ new Map();
  const df = /* @__PURE__ */ new Map();
  let totalLen = 0;
  for (const doc of docs) {
    const tf = /* @__PURE__ */ new Map();
    let len = 0;
    const seenInDoc = /* @__PURE__ */ new Set();
    for (const field of doc.fields) {
      const w = field.weight || 1;
      for (const tok of field.tokens) {
        tf.set(tok, (tf.get(tok) || 0) + w);
        len += w;
        seenInDoc.add(tok);
      }
    }
    docTF.set(doc.id, tf);
    docLen.set(doc.id, len || 1);
    totalLen += len || 1;
    for (const tok of seenInDoc) {
      df.set(tok, (df.get(tok) || 0) + 1);
    }
  }
  const avgdl = totalLen / N || 1;
  for (const doc of docs) {
    const tf = docTF.get(doc.id);
    const dl = docLen.get(doc.id);
    let rawScore = 0;
    for (const q of uniqueQuery) {
      const f = tf.get(q) || 0;
      if (f === 0) continue;
      const nq = df.get(q) || 0;
      const idf = Math.log(1 + (N - nq + 0.5) / (nq + 0.5));
      const numer = f * (k1 + 1);
      const denom = f + k1 * (1 - b + b * dl / avgdl);
      rawScore += idf * (numer / denom);
    }
    if (rawScore > 0) {
      const normalized = rawScore / (rawScore + 2.6);
      scores.set(doc.id, normalized);
    }
  }
  return scores;
}
function cosineSimilarity(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    const a = vecA[i];
    const b = vecB[i];
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  if (normA === 0 || normB === 0) return 0;
  return Math.max(0, dot / (Math.sqrt(normA) * Math.sqrt(normB)));
}

// src/engine/conflict-detector.mjs
import crypto from "node:crypto";
var CONFLICT_KINDS = {
  replacement: {
    id: "replacement",
    label: "\u7591\u4F3C\u66FF\u4EE3",
    recommendedAction: "override"
  },
  contradiction: {
    id: "contradiction",
    label: "\u6B63\u53CD\u51B2\u7A81",
    recommendedAction: "override"
  },
  near_duplicate: {
    id: "near_duplicate",
    label: "\u9AD8\u5EA6\u76F8\u4F3C",
    recommendedAction: "merge"
  }
};
var REPLACEMENT_SIGNAL_RE = /(?:改用|换成|改为|切换为|切换到|不再使用|不再用|别再用|不要再用|不要用|弃用|替换成|替代|取代|instead\s+of|switch\s+to|switched\s+to|replace\s+.{1,24}\s+with|prefer\s+.{1,24}\s+over|rather\s+than)/i;
var POSITIVE_POLARITY_RE = /(?:必须|务必|一律|统一|总是|优先|使用|采用|开启|启用|保留|默认用|强制|always\b|must\b|prefer\b|use\b|enforce\b|default\s+to)/i;
var NEGATIVE_POLARITY_RE = /(?:不要|别再|别用|禁止|切忌|千万别|绝不|避免|严禁|禁用|关闭|取消|切勿|never\b|don't\b|do\s+not\b|avoid\b|forbid|ban\b|stop\s+using|disable\b)/i;
var MUTUALLY_EXCLUSIVE_GROUPS = [
  {
    name: "\u5305\u7BA1\u7406\u5668",
    clusters: [
      ["npm"],
      ["yarn"],
      ["pnpm"],
      ["bun"]
    ]
  },
  {
    name: "\u754C\u9762\u4E3B\u9898",
    clusters: [
      ["\u6697\u9ED1\u6A21\u5F0F", "\u6DF1\u8272\u6A21\u5F0F", "\u6697\u8272\u6A21\u5F0F", "\u6697\u591C\u6A21\u5F0F", "dark mode", "dark theme", "obsidian"],
      ["\u6D45\u8272\u6A21\u5F0F", "\u4EAE\u8272\u6A21\u5F0F", "\u767D\u65E5\u6A21\u5F0F", "\u65E5\u95F4\u6A21\u5F0F", "light mode", "light theme", "porcelain"]
    ]
  },
  {
    name: "\u56DE\u590D\u8BED\u8A00",
    clusters: [
      ["\u4E2D\u6587", "\u7B80\u4F53\u4E2D\u6587", "\u6C49\u8BED", "chinese"],
      ["\u82F1\u6587", "\u82F1\u8BED", "english"]
    ]
  },
  {
    name: "\u7F29\u8FDB\u98CE\u683C",
    clusters: [
      ["tabs", "tab", "\u5236\u8868\u7B26"],
      ["spaces", "\u7A7A\u683C\u7F29\u8FDB", "2\u7A7A\u683C", "4\u7A7A\u683C"]
    ]
  },
  {
    name: "\u6784\u5EFA\u5DE5\u5177",
    clusters: [
      ["webpack"],
      ["vite"],
      ["rspack"],
      ["parcel"],
      ["turbopack"]
    ]
  },
  {
    name: "\u6D4B\u8BD5\u6846\u67B6",
    clusters: [
      ["jest"],
      ["vitest"],
      ["mocha"],
      ["ava"]
    ]
  },
  {
    name: "\u524D\u7AEF\u6846\u67B6",
    clusters: [
      ["react", "next.js", "nextjs"],
      ["vue", "nuxt"],
      ["svelte", "sveltekit"],
      ["angular"],
      ["solidjs", "solid"]
    ]
  },
  {
    name: "\u6837\u5F0F\u65B9\u6848",
    clusters: [
      ["tailwind", "tailwindcss"],
      ["css modules", "css-modules"],
      ["styled-components"],
      ["unocss"]
    ]
  },
  {
    name: "API\u98CE\u683C",
    clusters: [
      ["rest", "restful"],
      ["graphql"],
      ["trpc"],
      ["grpc"]
    ]
  },
  {
    name: "\u6570\u636E\u5E93",
    clusters: [
      ["postgres", "postgresql"],
      ["mysql", "mariadb"],
      ["sqlite"],
      ["mongodb", "mongo"]
    ]
  },
  {
    name: "\u4EE3\u7801\u68C0\u67E5",
    clusters: [
      ["eslint"],
      ["biome"],
      ["oxlint"]
    ]
  }
];
function containsTerm(lowerText, tokenSet, term) {
  const t = term.toLowerCase();
  if (/^[a-z0-9.+#_-]+$/.test(t) && !t.includes(" ")) {
    return tokenSet.has(t);
  }
  return lowerText.includes(t);
}
function findMatchedExclusiveClusters(text) {
  const lower = String(text || "").toLowerCase();
  const tokenSet = new Set(tokenize(lower));
  const matches = /* @__PURE__ */ new Map();
  for (const group of MUTUALLY_EXCLUSIVE_GROUPS) {
    for (let idx = 0; idx < group.clusters.length; idx++) {
      const cluster = group.clusters[idx];
      const hit = cluster.find((term) => containsTerm(lower, tokenSet, term));
      if (hit) {
        if (!matches.has(group.name)) matches.set(group.name, []);
        matches.get(group.name).push({ idx, term: hit });
      }
    }
  }
  return matches;
}
function normalizeFingerprint(text) {
  const normalized = String(text || "").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "").trim();
  if (!normalized) return "";
  return crypto.createHash("sha1").update(normalized).digest("hex").slice(0, 12);
}
function isScopeCompatible(candScope, candWsSlug, nodeScope, nodeWsSlug, hasSharedEntity, hasExclusiveMismatch) {
  if (candScope === "project" && nodeScope === "project") {
    if (!candWsSlug || !nodeWsSlug) return candWsSlug === nodeWsSlug;
    return candWsSlug === nodeWsSlug;
  }
  if (candScope === "global" && nodeScope === "global") {
    return true;
  }
  return hasSharedEntity || hasExclusiveMismatch;
}
function detectConflicts(graph, candidate, { embedding = null, maxResults = 3, minScore = 0.42 } = {}) {
  if (!graph || !Array.isArray(graph.nodes) || !candidate) return [];
  const candTitle = String(candidate.title || "").trim();
  const candContent = String(candidate.content || "").trim();
  const candText = `${candTitle} ${candContent}`.trim();
  if (!candText) return [];
  const candCat = normalizeCategory(candidate.category);
  const candScope = normalizeScope(candidate.scope, candidate.workspace);
  const candWsSlug = workspaceSlug(candidate.workspace || "");
  const candEntities = new Set(
    (Array.isArray(candidate.entities) ? candidate.entities : []).map((e) => String(e).trim().toLowerCase()).filter((e) => e.length >= 2)
  );
  const candHasReplacement = REPLACEMENT_SIGNAL_RE.test(candText);
  const candHasNeg = NEGATIVE_POLARITY_RE.test(candText);
  const candHasPos = POSITIVE_POLARITY_RE.test(candText);
  const candExcl = findMatchedExclusiveClusters(candText);
  const candEmbedding = Array.isArray(embedding) && embedding.length > 0 ? embedding : Array.isArray(candidate.embedding) && candidate.embedding.length > 0 ? candidate.embedding : null;
  const results = [];
  for (const node of graph.nodes) {
    if (node.status !== "active") continue;
    if (candidate.id && node.id === candidate.id) continue;
    const nodeText = `${node.title || ""} ${node.content || ""}`.trim();
    if (!nodeText) continue;
    const nodeScope = node.scope || (node.workspace ? "project" : "global");
    const nodeWsSlug = workspaceSlug(node.workspace || "");
    const nodeEntities = (node.entities || []).map((e) => String(e).trim().toLowerCase()).filter((e) => e.length >= 2);
    const sharedEntities = nodeEntities.filter((e) => candEntities.has(e));
    const nodeExcl = findMatchedExclusiveClusters(nodeText);
    const exclusiveMismatches = [];
    for (const [groupName, candHits] of candExcl.entries()) {
      const nodeHits = nodeExcl.get(groupName);
      if (!nodeHits) continue;
      const candIdxSet = new Set(candHits.map((h) => h.idx));
      const nodeIdxSet = new Set(nodeHits.map((h) => h.idx));
      const hasDiff = Array.from(candIdxSet).some((i) => !nodeIdxSet.has(i));
      if (hasDiff) {
        const oldTerm = nodeHits[0].term;
        const newTerm = candHits.find((h) => !nodeIdxSet.has(h.idx))?.term || candHits[0].term;
        exclusiveMismatches.push({ groupName, oldTerm, newTerm });
      }
    }
    if (!isScopeCompatible(
      candScope,
      candWsSlug,
      nodeScope,
      nodeWsSlug,
      sharedEntities.length > 0,
      exclusiveMismatches.length > 0
    )) {
      continue;
    }
    const lexicalSim = jaccardSimilarity(candText, nodeText);
    const semanticSim = candEmbedding && Array.isArray(node.embedding) && node.embedding.length > 0 ? cosineSimilarity(candEmbedding, node.embedding) : 0;
    const sameCategory = candCat === node.category;
    const isCorrectionPair = candCat === "correction" || node.category === "correction";
    const nodeHasNeg = NEGATIVE_POLARITY_RE.test(nodeText);
    const nodeHasPos = POSITIVE_POLARITY_RE.test(nodeText);
    const polarityFlip = candHasNeg && nodeHasPos && !nodeHasNeg || nodeHasNeg && candHasPos && !candHasNeg;
    let kind = null;
    let score = 0;
    const reasons = [];
    if (exclusiveMismatches.length > 0 && (sameCategory || isCorrectionPair || sharedEntities.length > 0 || lexicalSim >= 0.14 || candHasReplacement)) {
      const mm = exclusiveMismatches[0];
      kind = "replacement";
      score = 0.72 + Math.min(0.2, lexicalSim * 0.4) + (candHasReplacement ? 0.08 : 0);
      reasons.push(`\u4E92\u65A5${mm.groupName}: ${mm.oldTerm} -> ${mm.newTerm}`);
      if (candHasReplacement) reasons.push("\u68C0\u6D4B\u5230\u66FF\u6362/\u53D8\u66F4\u6307\u4EE4");
    } else if (candHasReplacement && (sharedEntities.length > 0 || lexicalSim >= 0.22 || semanticSim >= 0.72)) {
      kind = "replacement";
      score = 0.54 + Math.min(0.22, sharedEntities.length * 0.14) + Math.min(0.2, Math.max(lexicalSim, semanticSim * 0.8) * 0.35);
      reasons.push("\u68C0\u6D4B\u5230\u66FF\u6362/\u53D8\u66F4\u6307\u4EE4");
      if (sharedEntities.length > 0) {
        reasons.push(`\u5171\u4EAB\u5B9E\u4F53: ${sharedEntities.slice(0, 2).join(", ")}`);
      }
    }
    if (!kind && polarityFlip && (sharedEntities.length > 0 || lexicalSim >= 0.25 || semanticSim >= 0.72)) {
      kind = "contradiction";
      score = 0.56 + Math.min(0.22, sharedEntities.length * 0.14) + Math.min(0.2, Math.max(lexicalSim, semanticSim * 0.8) * 0.35);
      reasons.push("\u6B63\u53CD\u7EA6\u675F\u6781\u6027\u76F8\u53CD");
      if (sharedEntities.length > 0) {
        reasons.push(`\u5171\u4EAB\u5B9E\u4F53: ${sharedEntities.slice(0, 2).join(", ")}`);
      }
    }
    if (!kind) {
      const combinedSim = semanticSim > 0 ? Math.max(lexicalSim, semanticSim * 0.92) : lexicalSim;
      if (sameCategory && combinedSim >= 0.4 || combinedSim >= 0.56 || sameCategory && sharedEntities.length >= 2 && lexicalSim >= 0.28) {
        kind = "near_duplicate";
        score = Math.min(0.95, 0.36 + combinedSim * 0.62 + Math.min(0.12, sharedEntities.length * 0.06));
        if (semanticSim >= 0.78) {
          reasons.push(`\u8BED\u4E49\u9AD8\u5EA6\u76F8\u4F3C (${Math.round(semanticSim * 100)}%)`);
        } else {
          reasons.push(`\u5185\u5BB9\u9AD8\u5EA6\u76F8\u4F3C (${Math.round(lexicalSim * 100)}%)`);
        }
        if (sharedEntities.length > 0) {
          reasons.push(`\u5171\u4EAB\u5B9E\u4F53: ${sharedEntities.slice(0, 2).join(", ")}`);
        }
      }
    }
    if (kind && score >= minScore) {
      const meta = CONFLICT_KINDS[kind];
      results.push({
        targetId: node.id,
        targetTitle: node.title,
        targetContent: node.content,
        targetCategory: node.category,
        targetScope: nodeScope,
        targetWorkspace: node.workspace || "",
        kind,
        kindLabel: meta.label,
        recommendedAction: meta.recommendedAction,
        score: Number(Math.min(0.99, score).toFixed(3)),
        reasons: reasons.slice(0, 3)
      });
    }
  }
  return results.sort((a, b) => b.score - a.score).slice(0, maxResults);
}

// src/engine/graph-store.mjs
function shortId(prefix) {
  return `${prefix}_${crypto2.randomBytes(5).toString("hex")}`;
}
function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path2.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmpPath, filePath);
}
function safeReadJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, "utf8");
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}
var GraphStore = class {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.graphPath = path2.join(dataDir, "graph.json");
    this.configPath = path2.join(dataDir, "config.json");
    this.eventsPath = path2.join(dataDir, "events.jsonl");
    fs.mkdirSync(dataDir, { recursive: true });
  }
  loadConfig() {
    const defaults = createDefaultConfig();
    const saved = safeReadJson(this.configPath, {});
    return {
      ...defaults,
      ...saved,
      inbox: { ...defaults.inbox, ...saved.inbox || {} },
      nativeSync: { ...defaults.nativeSync, ...saved.nativeSync || {} },
      embedding: { ...defaults.embedding, ...saved.embedding || {} },
      llm: { ...defaults.llm, ...saved.llm || {} }
    };
  }
  saveConfig(patch) {
    const current = this.loadConfig();
    const next = {
      ...current,
      ...patch,
      inbox: { ...current.inbox, ...patch.inbox || {} },
      nativeSync: { ...current.nativeSync, ...patch.nativeSync || {} },
      embedding: { ...current.embedding, ...patch.embedding || {} },
      llm: { ...current.llm, ...patch.llm || {} }
    };
    atomicWriteJson(this.configPath, next);
    return next;
  }
  loadGraph() {
    const graph = safeReadJson(this.graphPath, null);
    if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
      return createEmptyGraph();
    }
    if (!Array.isArray(graph.dismissedHashes)) {
      graph.dismissedHashes = [];
    }
    return graph;
  }
  saveGraph(graph) {
    graph.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    atomicWriteJson(this.graphPath, graph);
    return graph;
  }
  appendEvent(type, detail) {
    try {
      const entry = JSON.stringify({ ts: (/* @__PURE__ */ new Date()).toISOString(), type, ...detail });
      fs.appendFileSync(this.eventsPath, `${entry}
`, "utf8");
    } catch {
    }
  }
  getNode(id) {
    const graph = this.loadGraph();
    return graph.nodes.find((n) => n.id === id) || null;
  }
  findNodeByTitle(title, category) {
    const graph = this.loadGraph();
    const needle = String(title || "").trim().toLowerCase();
    return graph.nodes.find(
      (n) => n.status !== "archived" && n.title.trim().toLowerCase() === needle && (!category || n.category === normalizeCategory(category))
    ) || null;
  }
  upsertNode(input) {
    const graph = this.loadGraph();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const category = normalizeCategory(input.category);
    const title = String(input.title || "").trim() || String(input.content || "").trim().slice(0, 22);
    const content = String(input.content || input.title || "").trim();
    if (!content) {
      throw new Error("Memory content cannot be empty.");
    }
    const entities = Array.from(
      new Set(
        (Array.isArray(input.entities) ? input.entities : []).map((e) => String(e).trim()).filter((e) => e.length >= 1 && e.length <= 48)
      )
    );
    const rawWorkspace = normalizeWorkspace(input.workspace || "");
    const scope = normalizeScope(input.scope, rawWorkspace);
    const workspace = scope === "project" ? rawWorkspace : "";
    const importance = Math.min(
      5,
      Math.max(1, Number(input.importance ?? CATEGORIES[category].defaultImportance))
    );
    const confidence = Math.min(1, Math.max(0.1, Number(input.confidence ?? 0.9)));
    const targetStatus = NODE_STATUSES.includes(input.status) ? input.status : "active";
    let existing = input.id ? graph.nodes.find((n) => n.id === input.id) : null;
    if (!existing && !input.forceNew) {
      const candidateText = `${title} ${content}`;
      existing = graph.nodes.find((n) => {
        if (n.status !== targetStatus || n.category !== category) return false;
        if (n.title.trim().toLowerCase() === title.toLowerCase()) return true;
        return jaccardSimilarity(`${n.title} ${n.content}`, candidateText) >= 0.78;
      });
    }
    let node;
    let action;
    if (existing) {
      action = "updated";
      existing.title = title;
      existing.content = content;
      existing.category = category;
      existing.scope = scope;
      existing.entities = Array.from(/* @__PURE__ */ new Set([...existing.entities || [], ...entities]));
      existing.workspace = scope === "project" ? workspace || existing.workspace || "" : "";
      existing.importance = Math.max(existing.importance || 3, importance);
      existing.confidence = confidence;
      existing.status = targetStatus;
      if (input.pendingMeta !== void 0) {
        existing.pendingMeta = input.pendingMeta || void 0;
      } else if (targetStatus === "active") {
        delete existing.pendingMeta;
      }
      if (input.originFile) existing.originFile = input.originFile;
      if (input.originKey) existing.originKey = input.originKey;
      if (Array.isArray(input.embedding) && input.embedding.length > 0) {
        existing.embedding = input.embedding;
      }
      existing.updatedAt = now;
      node = existing;
    } else {
      action = "created";
      node = {
        id: shortId("mem"),
        category,
        scope,
        title,
        content,
        entities,
        workspace,
        importance,
        confidence,
        source: input.source || "agent",
        originFile: input.originFile || void 0,
        originKey: input.originKey || void 0,
        status: targetStatus,
        pendingMeta: targetStatus === "pending" ? input.pendingMeta || void 0 : void 0,
        embedding: Array.isArray(input.embedding) ? input.embedding : void 0,
        accessCount: 0,
        createdAt: now,
        updatedAt: now,
        lastAccessedAt: now
      };
      graph.nodes.push(node);
    }
    const createdEdges = [];
    let conflicts = [];
    if (input.supersedesId && input.supersedesId !== node.id) {
      const oldNode = graph.nodes.find((n) => n.id === input.supersedesId);
      if (oldNode) {
        oldNode.status = "superseded";
        oldNode.updatedAt = now;
        const edge = this._ensureEdgeInGraph(graph, {
          source: node.id,
          target: oldNode.id,
          relation: "overrides",
          label: "\u8986\u76D6\u7EA0\u6B63",
          weight: 0.95,
          auto: false
        });
        if (edge) createdEdges.push(edge);
      }
    }
    if (node.status === "active" && Array.isArray(input.links)) {
      for (const link of input.links) {
        let targetNode = null;
        if (link.targetId) {
          targetNode = graph.nodes.find((n) => n.id === link.targetId);
        } else if (link.targetTitle) {
          const needle = String(link.targetTitle).trim().toLowerCase();
          targetNode = graph.nodes.find(
            (n) => n.id !== node.id && n.status === "active" && n.title.toLowerCase().includes(needle)
          );
        }
        if (targetNode && targetNode.id !== node.id) {
          const edge = this._ensureEdgeInGraph(graph, {
            source: node.id,
            target: targetNode.id,
            relation: normalizeRelation(link.relation),
            label: link.label || "",
            weight: Number(link.weight ?? 0.85),
            auto: false
          });
          if (edge) createdEdges.push(edge);
        }
      }
    }
    if (node.status === "active") {
      createdEdges.push(...this._autoLinkNodeInGraph(graph, node));
      if (input.detectConflicts && !input.supersedesId) {
        conflicts = detectConflicts(graph, node, { embedding: node.embedding });
      }
    }
    this.saveGraph(graph);
    this.appendEvent(`node_${action}`, {
      id: node.id,
      category: node.category,
      status: node.status,
      title: node.title,
      edgesCreated: createdEdges.length
    });
    return { action, node, createdEdges, conflicts };
  }
  _autoLinkNodeInGraph(graph, node) {
    const createdEdges = [];
    const nodeEntitySet = new Set((node.entities || []).map((e) => e.toLowerCase()));
    const nodeWsSlug = workspaceSlug(node.workspace);
    for (const other of graph.nodes) {
      if (other.id === node.id || other.status !== "active") continue;
      const otherEntities = (other.entities || []).map((e) => e.toLowerCase());
      const shared = otherEntities.filter((e) => nodeEntitySet.has(e));
      const sameWorkspace = nodeWsSlug && nodeWsSlug === workspaceSlug(other.workspace);
      if (shared.length > 0) {
        const relation = node.category === "correction" ? "fixes" : node.category === "project" && other.category === "workflow" ? "uses" : "relates_to";
        const weight = Math.min(0.92, 0.55 + shared.length * 0.15);
        const edge = this._ensureEdgeInGraph(graph, {
          source: node.id,
          target: other.id,
          relation,
          label: shared.slice(0, 2).join(" \xB7 "),
          weight,
          auto: true
        });
        if (edge) createdEdges.push(edge);
      } else if (sameWorkspace && node.category !== other.category) {
        const edge = this._ensureEdgeInGraph(graph, {
          source: node.id,
          target: other.id,
          relation: "belongs_to",
          label: nodeWsSlug,
          weight: 0.6,
          auto: true
        });
        if (edge) createdEdges.push(edge);
      }
    }
    return createdEdges;
  }
  isDismissed(text) {
    const fp = normalizeFingerprint(text);
    if (!fp) return false;
    const graph = this.loadGraph();
    return Array.isArray(graph.dismissedHashes) && graph.dismissedHashes.includes(fp);
  }
  _recordDismissedHash(graph, text) {
    const fp = normalizeFingerprint(text);
    if (!fp) return;
    if (!Array.isArray(graph.dismissedHashes)) graph.dismissedHashes = [];
    graph.dismissedHashes = graph.dismissedHashes.filter((h) => h !== fp);
    graph.dismissedHashes.push(fp);
    if (graph.dismissedHashes.length > 200) {
      graph.dismissedHashes = graph.dismissedHashes.slice(-200);
    }
  }
  checkConflicts(candidate, { embedding = null, maxResults = 3 } = {}) {
    const graph = this.loadGraph();
    return detectConflicts(graph, candidate, { embedding, maxResults });
  }
  enqueuePendingNode(input, { maxPending = 30 } = {}) {
    const graph = this.loadGraph();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const category = normalizeCategory(input.category);
    const title = String(input.title || "").trim() || String(input.content || "").trim().slice(0, 22);
    const content = String(input.content || input.title || "").trim();
    if (!content) {
      throw new Error("Memory content cannot be empty.");
    }
    const fp = normalizeFingerprint(content);
    if (fp && graph.dismissedHashes.includes(fp)) {
      return { action: "skipped_dismissed", node: null, conflicts: [] };
    }
    const candidateText = `${title} ${content}`;
    const exactDup = graph.nodes.find((n) => {
      if (n.status !== "active" && n.status !== "pending") return false;
      if (n.title.trim().toLowerCase() === title.toLowerCase() && n.category === category) return true;
      return jaccardSimilarity(`${n.title} ${n.content}`, candidateText) >= 0.78;
    });
    if (exactDup) {
      return { action: "skipped_duplicate", node: exactDup, conflicts: [] };
    }
    const entities = Array.from(
      new Set(
        (Array.isArray(input.entities) ? input.entities : []).map((e) => String(e).trim()).filter((e) => e.length >= 1 && e.length <= 48)
      )
    );
    const rawWorkspace = normalizeWorkspace(input.workspace || "");
    const scope = normalizeScope(input.scope, rawWorkspace);
    const workspace = scope === "project" ? rawWorkspace : "";
    const importance = Math.min(
      5,
      Math.max(1, Number(input.importance ?? CATEGORIES[category].defaultImportance))
    );
    const confidence = Math.min(1, Math.max(0.1, Number(input.confidence ?? 0.85)));
    const candidateObj = {
      category,
      scope,
      title,
      content,
      entities,
      workspace,
      embedding: Array.isArray(input.embedding) ? input.embedding : void 0
    };
    const conflicts = detectConflicts(graph, candidateObj, { embedding: candidateObj.embedding });
    const node = {
      id: shortId("mem"),
      category,
      scope,
      title,
      content,
      entities,
      workspace,
      importance,
      confidence,
      source: input.source || "auto_hook",
      status: "pending",
      pendingMeta: {
        capturedAt: now,
        source: input.source || "auto_hook",
        rawSnippet: String(input.rawSnippet || content).slice(0, 240),
        conflicts
      },
      embedding: candidateObj.embedding,
      accessCount: 0,
      createdAt: now,
      updatedAt: now,
      lastAccessedAt: now
    };
    graph.nodes.push(node);
    const pendingList = graph.nodes.filter((n) => n.status === "pending").sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    if (pendingList.length > maxPending) {
      const dropIds = new Set(pendingList.slice(0, pendingList.length - maxPending).map((n) => n.id));
      graph.nodes = graph.nodes.filter((n) => !dropIds.has(n.id));
    }
    this.saveGraph(graph);
    this.appendEvent("node_pending", {
      id: node.id,
      category: node.category,
      title: node.title,
      source: node.source,
      conflictCount: conflicts.length
    });
    return { action: "pending", node, conflicts };
  }
  reviewPendingNode(id, { action = "approve", targetId = "", patch = {}, embedding = null } = {}) {
    const graph = this.loadGraph();
    const idx = graph.nodes.findIndex((n) => n.id === id);
    if (idx === -1) throw new Error(`Pending memory node not found: ${id}`);
    const node = graph.nodes[idx];
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const applyPatchToNode = (target, p) => {
      if (!p || typeof p !== "object") return;
      if (p.title !== void 0 && String(p.title).trim()) target.title = String(p.title).trim();
      if (p.content !== void 0 && String(p.content).trim()) target.content = String(p.content).trim();
      if (p.category !== void 0) target.category = normalizeCategory(p.category);
      if (p.entities !== void 0) {
        target.entities = Array.from(
          new Set(
            (Array.isArray(p.entities) ? p.entities : String(p.entities).split(/[,，、\s]+/)).map((e) => e.trim()).filter(Boolean)
          )
        );
      }
      if (p.workspace !== void 0) target.workspace = normalizeWorkspace(p.workspace);
      if (p.scope !== void 0) {
        target.scope = normalizeScope(p.scope, target.workspace);
        if (target.scope === "global") target.workspace = "";
      } else if (p.workspace !== void 0) {
        target.scope = target.workspace ? "project" : "global";
      }
      if (p.importance !== void 0) {
        target.importance = Math.min(5, Math.max(1, Number(p.importance)));
      }
    };
    if (action === "dismiss") {
      graph.nodes.splice(idx, 1);
      graph.edges = graph.edges.filter((e) => e.source !== id && e.target !== id);
      this._recordDismissedHash(graph, node.content || node.title);
      this.saveGraph(graph);
      this.appendEvent("pending_dismissed", { id, title: node.title });
      return { action: "dismissed", node };
    }
    if (action === "merge") {
      const target = graph.nodes.find((n) => n.id === targetId && n.status === "active");
      if (!target) throw new Error(`Target active memory node not found: ${targetId}`);
      const nextContent = patch?.content && String(patch.content).trim() ? String(patch.content).trim() : target.content.includes(node.content) ? target.content : `${target.content.replace(/[。；;.\s]+$/, "")}\uFF1B${node.content}`;
      target.content = nextContent;
      if (patch?.title && String(patch.title).trim()) {
        target.title = String(patch.title).trim();
      }
      target.entities = Array.from(/* @__PURE__ */ new Set([...target.entities || [], ...node.entities || []]));
      target.importance = Math.max(target.importance || 3, node.importance || 3);
      if (Array.isArray(embedding) && embedding.length > 0) target.embedding = embedding;
      target.updatedAt = now;
      graph.nodes.splice(idx, 1);
      const createdEdges2 = this._autoLinkNodeInGraph(graph, target);
      this.saveGraph(graph);
      this.appendEvent("pending_merged", {
        pendingId: id,
        targetId: target.id,
        title: target.title
      });
      return { action: "merged", node: target, removedPendingId: id, createdEdges: createdEdges2 };
    }
    if (action === "override") {
      const target = graph.nodes.find((n) => n.id === targetId && n.status === "active");
      if (!target) throw new Error(`Target active memory node not found: ${targetId}`);
      applyPatchToNode(node, patch);
      node.status = "active";
      delete node.pendingMeta;
      if (Array.isArray(embedding) && embedding.length > 0) node.embedding = embedding;
      node.updatedAt = now;
      target.status = "superseded";
      target.updatedAt = now;
      const createdEdges2 = [];
      const overrideEdge = this._ensureEdgeInGraph(graph, {
        source: node.id,
        target: target.id,
        relation: "overrides",
        label: "\u8986\u76D6\u7EA0\u6B63",
        weight: 0.95,
        auto: false
      });
      if (overrideEdge) createdEdges2.push(overrideEdge);
      createdEdges2.push(...this._autoLinkNodeInGraph(graph, node));
      this.saveGraph(graph);
      this.appendEvent("pending_overridden", {
        id: node.id,
        supersedesId: target.id,
        title: node.title
      });
      return { action: "overridden", node, supersededNode: target, createdEdges: createdEdges2 };
    }
    applyPatchToNode(node, patch);
    node.status = "active";
    delete node.pendingMeta;
    if (Array.isArray(embedding) && embedding.length > 0) node.embedding = embedding;
    node.updatedAt = now;
    const createdEdges = this._autoLinkNodeInGraph(graph, node);
    this.saveGraph(graph);
    this.appendEvent("pending_approved", {
      id: node.id,
      title: node.title,
      edgesCreated: createdEdges.length
    });
    return { action: "approved", node, createdEdges };
  }
  bulkReviewPending({ action = "approve_safe" } = {}) {
    const graph = this.loadGraph();
    const pendingNodes = graph.nodes.filter((n) => n.status === "pending");
    if (pendingNodes.length === 0) {
      return { action, processed: 0, remaining: 0, workspaces: [] };
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const workspaces = /* @__PURE__ */ new Set();
    let processed = 0;
    if (action === "dismiss_all") {
      const dropIds = new Set(pendingNodes.map((n) => n.id));
      for (const n of pendingNodes) {
        this._recordDismissedHash(graph, n.content || n.title);
      }
      graph.nodes = graph.nodes.filter((n) => !dropIds.has(n.id));
      processed = pendingNodes.length;
      this.saveGraph(graph);
      this.appendEvent("pending_bulk_dismissed", { count: processed });
      return { action, processed, remaining: 0, workspaces: [] };
    }
    for (const node of pendingNodes) {
      const freshConflicts = detectConflicts(graph, node, { embedding: node.embedding });
      if (freshConflicts.length > 0) {
        node.pendingMeta = { ...node.pendingMeta || {}, conflicts: freshConflicts };
        continue;
      }
      node.status = "active";
      delete node.pendingMeta;
      node.updatedAt = now;
      this._autoLinkNodeInGraph(graph, node);
      if (node.workspace) workspaces.add(node.workspace);
      processed++;
    }
    const remaining = graph.nodes.filter((n) => n.status === "pending").length;
    this.saveGraph(graph);
    this.appendEvent("pending_bulk_approved", { processed, remaining });
    return { action, processed, remaining, workspaces: Array.from(workspaces) };
  }
  updateNode(id, patch) {
    const graph = this.loadGraph();
    const node = graph.nodes.find((n) => n.id === id);
    if (!node) throw new Error(`Memory node not found: ${id}`);
    if (patch.title !== void 0) node.title = String(patch.title).trim() || node.title;
    if (patch.content !== void 0) node.content = String(patch.content).trim() || node.content;
    if (patch.category !== void 0) node.category = normalizeCategory(patch.category);
    if (patch.entities !== void 0) {
      node.entities = Array.from(
        new Set(
          (Array.isArray(patch.entities) ? patch.entities : String(patch.entities).split(/[,，、\s]+/)).map((e) => e.trim()).filter(Boolean)
        )
      );
    }
    if (patch.workspace !== void 0) node.workspace = normalizeWorkspace(patch.workspace);
    if (patch.scope !== void 0) {
      node.scope = normalizeScope(patch.scope, node.workspace);
      if (node.scope === "global") node.workspace = "";
    } else if (patch.workspace !== void 0) {
      node.scope = node.workspace ? "project" : "global";
    }
    if (patch.importance !== void 0) {
      node.importance = Math.min(5, Math.max(1, Number(patch.importance)));
    }
    if (patch.status !== void 0 && NODE_STATUSES.includes(patch.status)) {
      node.status = patch.status;
      if (patch.status === "active") delete node.pendingMeta;
    }
    if (Array.isArray(patch.embedding)) {
      node.embedding = patch.embedding;
    }
    node.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    this.saveGraph(graph);
    this.appendEvent("node_updated", { id: node.id, title: node.title });
    return node;
  }
  deleteNode(id, { hard = true } = {}) {
    const graph = this.loadGraph();
    const idx = graph.nodes.findIndex((n) => n.id === id);
    if (idx === -1) return { deleted: false };
    const [removed] = graph.nodes.splice(idx, 1);
    if (!hard) {
      removed.status = "archived";
      removed.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      graph.nodes.push(removed);
    } else {
      graph.edges = graph.edges.filter((e) => e.source !== id && e.target !== id);
    }
    this.saveGraph(graph);
    this.appendEvent(hard ? "node_deleted" : "node_archived", { id, title: removed.title });
    return { deleted: true, node: removed };
  }
  createEdge({ source, target, relation = "relates_to", label = "", weight = 0.8, auto = false }) {
    const graph = this.loadGraph();
    if (source === target) throw new Error("Cannot link a node to itself.");
    const hasSrc = graph.nodes.some((n) => n.id === source);
    const hasTgt = graph.nodes.some((n) => n.id === target);
    if (!hasSrc || !hasTgt) throw new Error("Both source and target nodes must exist.");
    const edge = this._ensureEdgeInGraph(graph, {
      source,
      target,
      relation: normalizeRelation(relation),
      label: String(label || "").trim(),
      weight: Math.min(1, Math.max(0.1, Number(weight || 0.8))),
      auto: Boolean(auto)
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
    const now = (/* @__PURE__ */ new Date()).toISOString();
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
    const nodes = graph.nodes.filter((n) => {
      if (n.status === "pending") return false;
      if (!includeArchived && n.status === "archived") return false;
      return true;
    });
    const rawPending = graph.nodes.filter((n) => n.status === "pending").sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    const pendingNodes = rawPending.map(({ embedding, ...rest }) => {
      const freshConflicts = detectConflicts(graph, { ...rest, embedding }, { embedding });
      return {
        ...rest,
        scope: rest.scope || (rest.workspace ? "project" : "global"),
        hasEmbedding: Array.isArray(embedding) && embedding.length > 0,
        pendingMeta: {
          ...rest.pendingMeta || {},
          conflicts: freshConflicts
        }
      };
    });
    const conflictPendingCount = pendingNodes.filter(
      (n) => (n.pendingMeta?.conflicts || []).length > 0
    ).length;
    const activeIds = new Set(nodes.map((n) => n.id));
    const edges = graph.edges.filter((e) => activeIds.has(e.source) && activeIds.has(e.target));
    const counts = { workflow: 0, user: 0, project: 0, correction: 0 };
    const scopeCounts = { global: 0, project: 0 };
    const projectCounts = {};
    const workspaces = /* @__PURE__ */ new Set();
    for (const n of nodes) {
      const resolvedScope = n.scope || (n.workspace ? "project" : "global");
      if (n.status === "active") {
        if (counts[n.category] !== void 0) counts[n.category]++;
        scopeCounts[resolvedScope]++;
        if (resolvedScope === "project" && n.workspace) {
          const k = n.workspace.toLowerCase();
          projectCounts[k] = (projectCounts[k] || 0) + 1;
        }
      }
      if (n.workspace) workspaces.add(n.workspace);
    }
    const lightNodes = nodes.map(({ embedding, ...rest }) => ({
      ...rest,
      scope: rest.scope || (rest.workspace ? "project" : "global"),
      hasEmbedding: Array.isArray(embedding) && embedding.length > 0
    }));
    return {
      version: graph.version,
      updatedAt: graph.updatedAt,
      dataDir: this.dataDir,
      config,
      categories: CATEGORY_IDS.map((id) => ({
        ...CATEGORIES[id],
        count: counts[id]
      })),
      counts,
      scopeCounts,
      projectCounts,
      totalActive: Object.values(counts).reduce((a, b) => a + b, 0),
      totalEdges: edges.length,
      pendingCount: pendingNodes.length,
      conflictPendingCount,
      pendingNodes,
      workspaces: Array.from(workspaces),
      nodes: lightNodes,
      edges
    };
  }
  exportData() {
    return {
      exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
      graph: this.loadGraph()
    };
  }
  importData(payload, { mode = "merge" } = {}) {
    const incoming = payload?.graph || payload;
    if (!incoming || !Array.isArray(incoming.nodes)) {
      throw new Error("Invalid import payload: expected { nodes: [...], edges: [...] }");
    }
    if (mode === "replace") {
      const clean = {
        version: 1,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
        nodes: incoming.nodes,
        edges: Array.isArray(incoming.edges) ? incoming.edges : []
      };
      this.saveGraph(clean);
      return { importedNodes: clean.nodes.length, importedEdges: clean.edges.length };
    }
    let importedNodes = 0;
    const idMap = /* @__PURE__ */ new Map();
    for (const raw of incoming.nodes) {
      const res = this.upsertNode({
        category: raw.category,
        title: raw.title,
        content: raw.content,
        entities: raw.entities || [],
        workspace: raw.workspace || "",
        importance: raw.importance,
        confidence: raw.confidence,
        source: "import"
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
          auto: edge.auto
        });
        importedEdges++;
      } catch {
      }
    }
    return { importedNodes, importedEdges };
  }
  _ensureEdgeInGraph(graph, spec) {
    const dup = graph.edges.find((e) => {
      const sameDir = e.source === spec.source && e.target === spec.target;
      const revDir = e.source === spec.target && e.target === spec.source;
      if (spec.auto && (sameDir || revDir)) {
        return true;
      }
      return (sameDir || revDir && spec.relation === "relates_to") && e.relation === spec.relation;
    });
    if (dup) {
      dup.weight = Math.max(dup.weight || 0.5, spec.weight || 0.5);
      if (spec.label && !dup.label) dup.label = spec.label;
      return null;
    }
    const edge = {
      id: shortId("edge"),
      source: spec.source,
      target: spec.target,
      relation: spec.relation,
      label: spec.label || "",
      weight: spec.weight ?? 0.75,
      auto: Boolean(spec.auto),
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    graph.edges.push(edge);
    return edge;
  }
};

// src/engine/inbox-store.mjs
import fs2 from "node:fs";
import path3 from "node:path";
function atomicWriteJson2(filePath, data) {
  fs2.mkdirSync(path3.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs2.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
  fs2.renameSync(tmpPath, filePath);
}
function safeReadJson2(filePath, fallback) {
  try {
    if (!fs2.existsSync(filePath)) return fallback;
    const raw = fs2.readFileSync(filePath, "utf8");
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}
var InboxStore = class {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.hookStatusPath = path3.join(dataDir, "hook-status.json");
    this.distillStatePath = path3.join(dataDir, "distill-state.json");
    fs2.mkdirSync(dataDir, { recursive: true });
  }
  loadDistillState() {
    const data = safeReadJson2(this.distillStatePath, null);
    return {
      distilledTurns: data?.distilledTurns && typeof data.distilledTurns === "object" ? data.distilledTurns : {}
    };
  }
  hasDistilledTurn(turnKey) {
    if (!turnKey) return false;
    return Boolean(this.loadDistillState().distilledTurns[turnKey]);
  }
  markTurnDistilled(turnKey) {
    if (!turnKey) return;
    const state = this.loadDistillState();
    state.distilledTurns[turnKey] = (/* @__PURE__ */ new Date()).toISOString();
    const keys = Object.keys(state.distilledTurns);
    if (keys.length > 400) {
      for (const oldKey of keys.slice(0, keys.length - 400)) {
        delete state.distilledTurns[oldKey];
      }
    }
    atomicWriteJson2(this.distillStatePath, state);
  }
  loadHookStatus() {
    return safeReadJson2(this.hookStatusPath, {
      lastSessionStartAt: null,
      lastPreInvocationAt: null,
      lastStopAt: null,
      lastDistillAt: null,
      totalInjections: 0,
      totalDistilled: 0,
      lastEvent: null
    });
  }
  recordHookEvent(patch) {
    try {
      const curr = this.loadHookStatus();
      atomicWriteJson2(this.hookStatusPath, { ...curr, ...patch });
    } catch {
    }
  }
};

// src/engine/retriever.mjs
function retrieveSubgraph(graph, {
  query = "",
  queryEmbedding = null,
  workspace = "",
  scope = "all",
  // 'all' | 'global' | 'project'
  categories = null,
  topK = 8,
  maxHops = 2,
  minScore = 0.14,
  includeSuperseded = false
} = {}) {
  const allowedCats = Array.isArray(categories) && categories.length > 0 ? new Set(categories.map(normalizeCategory)) : null;
  const activeWsSlug = workspaceSlug(workspace);
  const activeNodes = graph.nodes.filter((n) => {
    if (n.status === "archived" || n.status === "pending") return false;
    if (!includeSuperseded && n.status === "superseded") return false;
    if (allowedCats && !allowedCats.has(n.category)) return false;
    const nodeScope = n.scope || (n.workspace ? "project" : "global");
    if (scope === "global" && nodeScope !== "global") return false;
    if (scope === "project") {
      if (nodeScope !== "project") return false;
      if (activeWsSlug && workspaceSlug(n.workspace) !== activeWsSlug) return false;
    }
    return true;
  });
  if (activeNodes.length === 0) {
    return {
      nodes: [],
      edges: [],
      paths: [],
      promptBlock: ""
    };
  }
  const queryTokens = tokenize(query);
  const nowMs = Date.now();
  const docs = activeNodes.map((n) => ({
    id: n.id,
    fields: [
      { tokens: tokenize(n.title), weight: 2.5 },
      { tokens: tokenize((n.entities || []).join(" ")), weight: 2.2 },
      { tokens: tokenize(workspaceSlug(n.workspace)), weight: 1.6 },
      { tokens: tokenize(CATEGORIES[n.category]?.label || ""), weight: 0.9 },
      { tokens: tokenize(n.content), weight: 1 }
    ]
  }));
  const bm25Scores = computeBM25(queryTokens, docs);
  const seedScores = /* @__PURE__ */ new Map();
  const nodeById = new Map(activeNodes.map((n) => [n.id, n]));
  for (const node of activeNodes) {
    const lexical = bm25Scores.get(node.id) || 0;
    const semantic = queryEmbedding && Array.isArray(node.embedding) && node.embedding.length > 0 ? cosineSimilarity(queryEmbedding, node.embedding) : 0;
    let base = semantic > 0 ? 0.55 * semantic + 0.45 * lexical : lexical;
    if (!query.trim()) {
      base = 0.25;
      if (node.category === "user") base += 0.2;
      if (node.category === "correction") base += 0.25;
    }
    const nodeWs = workspaceSlug(node.workspace);
    const wsMatch = Boolean(activeWsSlug && nodeWs && activeWsSlug === nodeWs);
    if (wsMatch) {
      base += query.trim() ? 0.26 : 0.35;
    }
    if (node.category === "correction") {
      base *= 1.24;
    }
    const imp = Math.min(5, Math.max(1, Number(node.importance || 3)));
    base *= 0.78 + imp * 0.08;
    const updatedMs = Date.parse(node.updatedAt || node.createdAt || "") || nowMs;
    const ageDays = Math.max(0, (nowMs - updatedMs) / 864e5);
    const recency = 0.78 + 0.22 * Math.exp(-ageDays / 180);
    base *= recency;
    if (base >= minScore) {
      seedScores.set(node.id, {
        score: Number(base.toFixed(4)),
        hop: 0,
        lexical: Number(lexical.toFixed(4)),
        semantic: Number(semantic.toFixed(4)),
        wsMatch
      });
    }
  }
  const sortedSeeds = Array.from(seedScores.entries()).sort((a, b) => b[1].score - a[1].score).slice(0, Math.max(4, Math.ceil(topK * 0.75)));
  const adj = /* @__PURE__ */ new Map();
  for (const edge of graph.edges) {
    if (!nodeById.has(edge.source) || !nodeById.has(edge.target)) continue;
    if (!adj.has(edge.source)) adj.set(edge.source, []);
    if (!adj.has(edge.target)) adj.set(edge.target, []);
    adj.get(edge.source).push({ neighbor: edge.target, edge, direction: "out" });
    adj.get(edge.target).push({ neighbor: edge.source, edge, direction: "in" });
  }
  const finalScores = new Map(sortedSeeds);
  const paths = [];
  let frontier = sortedSeeds.map(([id, meta]) => ({ id, score: meta.score }));
  for (let hop = 1; hop <= Math.max(0, maxHops); hop++) {
    const nextFrontier = [];
    for (const curr of frontier) {
      const neighbors = adj.get(curr.id) || [];
      for (const { neighbor, edge, direction } of neighbors) {
        const edgeWeight = Math.min(1, Math.max(0.2, Number(edge.weight || 0.7)));
        const propagated = curr.score * 0.58 * edgeWeight;
        if (propagated < minScore * 0.75) continue;
        const existing = finalScores.get(neighbor);
        if (!existing || propagated > existing.score) {
          finalScores.set(neighbor, {
            score: Number(propagated.toFixed(4)),
            hop,
            via: curr.id,
            viaRelation: edge.relation
          });
          nextFrontier.push({ id: neighbor, score: propagated });
        }
        const srcNode = nodeById.get(curr.id);
        const dstNode = nodeById.get(neighbor);
        if (srcNode && dstNode) {
          paths.push({
            fromId: srcNode.id,
            fromTitle: srcNode.title,
            toId: dstNode.id,
            toTitle: dstNode.title,
            relation: edge.relation,
            relationLabel: edge.label || RELATION_LABELS[edge.relation] || edge.relation,
            direction,
            hop
          });
        }
      }
    }
    frontier = nextFrontier.sort((a, b) => b.score - a.score).slice(0, topK);
    if (frontier.length === 0) break;
  }
  const ranked = Array.from(finalScores.entries()).sort((a, b) => b[1].score - a[1].score).slice(0, topK).map(([id, meta]) => {
    const { embedding, ...cleanNode } = nodeById.get(id);
    return {
      ...cleanNode,
      _score: meta.score,
      _hop: meta.hop,
      _via: meta.via || null,
      _viaRelation: meta.viaRelation || null
    };
  });
  const selectedIds = new Set(ranked.map((n) => n.id));
  const subgraphEdges = graph.edges.filter(
    (e) => selectedIds.has(e.source) && selectedIds.has(e.target)
  );
  const filteredPaths = paths.filter((p) => selectedIds.has(p.fromId) && selectedIds.has(p.toId)).slice(0, 8);
  const promptBlock = formatPromptBlock(ranked, subgraphEdges, nodeById);
  return {
    nodes: ranked,
    edges: subgraphEdges,
    paths: filteredPaths,
    promptBlock
  };
}
function formatPromptBlock(nodes, edges, nodeById = null) {
  if (!nodes || nodes.length === 0) return "";
  const map = nodeById || new Map(nodes.map((n) => [n.id, n]));
  const corrections = nodes.filter((n) => n.category === "correction");
  const others = nodes.filter((n) => n.category !== "correction");
  const lines = ["<memgraph_recalled_memories>"];
  if (corrections.length > 0) {
    lines.push("## \u9AD8\u4F18\u5148\u7EA7\u7EA0\u6B63\u4E0E\u7EA6\u675F\uFF08\u52A1\u5FC5\u9075\u5B88\uFF09");
    for (const n of corrections) {
      const scopeTag = n.workspace ? ` [\u9879\u76EE:${workspaceSlug(n.workspace)}]` : " [\u5168\u5C40]";
      lines.push(`- [${n.title}]${scopeTag}: ${n.content}`);
    }
  }
  if (others.length > 0) {
    lines.push("## \u76F8\u5173\u4E2A\u4EBA\u8BB0\u5FC6\u4E0E\u80CC\u666F");
    for (const n of others) {
      const catLabel = CATEGORIES[n.category]?.label || n.category;
      const scopeTag = n.workspace ? ` [\u9879\u76EE:${workspaceSlug(n.workspace)}]` : " [\u5168\u5C40]";
      const hopTag = n._hop > 0 ? ` (${n._hop}\u8DF3\u5173\u8054)` : "";
      lines.push(`- [${catLabel}\xB7${n.title}]${scopeTag}${hopTag}: ${n.content}`);
    }
  }
  if (edges && edges.length > 0) {
    const relLines = [];
    for (const e of edges.slice(0, 6)) {
      const s = map.get(e.source);
      const t = map.get(e.target);
      if (s && t) {
        const rel = e.label || RELATION_LABELS[e.relation] || e.relation;
        relLines.push(`- ${s.title} --(${rel})--> ${t.title}`);
      }
    }
    if (relLines.length > 0) {
      lines.push("## \u56FE\u8C31\u5173\u7CFB\u94FE");
      lines.push(...relLines);
    }
  }
  lines.push("</memgraph_recalled_memories>");
  return lines.join("\n");
}

// src/engine/native-sync.mjs
import crypto3 from "node:crypto";
import fs3 from "node:fs";
import os2 from "node:os";
import path4 from "node:path";

// src/engine/external-ai.mjs
var CORRECTION_RE = /(不要|别再|禁止|切忌|千万别|以后别|纠正|修正|错了|不应该|务必不要|避免|改用|必须先|never\b|don't\b|do not\b|stop\s+doing|avoid\b|correction:|instead\s+of)/i;
var WORKFLOW_RE = /(工作流|流程|习惯|偏好|风格|规范|模板|每次|总是|优先|回复用|回答用|代码风格|提交信息|commit|lint|test|workflow|prefer|style|convention|always\s+use|format)/i;
var PROJECT_RE = /(项目|仓库|代码库|目录|架构|技术栈|依赖|部署|编译|构建|接口|数据库|分支|project|repo|repository|workspace|stack|build|deploy|architecture|codebase)/i;
var USER_RE = /(我是|我的职业|我的角色|我的身份|职业设为|叫我|称呼|擅长|负责|目标|背景|我从事|i am\b|my role|my job|my name|career|consultant|engineer|designer)/i;
function parseMemoryLocally(rawText, { defaultCategory = null, workspace = "" } = {}) {
  const text = String(rawText || "").trim();
  if (!text) {
    throw new Error("Input text is empty.");
  }
  let category;
  if (defaultCategory && defaultCategory !== "auto") {
    category = normalizeCategory(defaultCategory);
  } else if (CORRECTION_RE.test(text)) {
    category = "correction";
  } else if (USER_RE.test(text)) {
    category = "user";
  } else if (PROJECT_RE.test(text)) {
    category = "project";
  } else if (WORKFLOW_RE.test(text)) {
    category = "workflow";
  } else if (workspace) {
    category = "project";
  } else {
    category = "user";
  }
  const entities = /* @__PURE__ */ new Set();
  for (const m of text.matchAll(/[「『“"']([^「」『』“”"']{2,24})[」』”"']/g)) {
    entities.add(m[1].trim());
  }
  for (const m of text.matchAll(/\b([A-Za-z][A-Za-z0-9.+#_-]{1,28})\b/g)) {
    const word = m[1];
    if (!/^(the|and|for|with|that|this|from|have|will|not|but|use|set|my|our)$/i.test(word)) {
      entities.add(word);
    }
  }
  for (const m of text.matchAll(
    /(前端顾问|前端工程师|后端工程师|全栈工程师|产品经理|设计师|架构师|知识图谱|个人记忆|工作流|暗黑模式|浅色模式|中文回复|代码审查|单元测试|自动化)/g
  )) {
    entities.add(m[1]);
  }
  const setMatch = text.match(/将(?:我的)?([\u4e00-\u9fffA-Za-z0-9]{1,10})(?:设为|改为|设置为)([\u4e00-\u9fffA-Za-z0-9]{2,18})/);
  if (setMatch) {
    entities.add(setMatch[1]);
    entities.add(setMatch[2]);
  }
  let title = "";
  if (setMatch) {
    title = `${setMatch[1]}\uFF1A${setMatch[2]}`;
  } else {
    const cleaned = text.replace(/^(记住|请记住|记录一下|帮我记住|注意|以后|remember|note)[:：，,\s]*/i, "").split(/[。！？!?\n]/)[0].trim();
    title = cleaned.length <= 20 ? cleaned : `${cleaned.slice(0, 19)}\u2026`;
  }
  return {
    category,
    title: title || text.slice(0, 20),
    content: text,
    entities: Array.from(entities).slice(0, 8),
    workspace: category === "project" ? workspace : "",
    importance: category === "correction" ? 5 : category === "user" ? 4 : 3,
    relations: []
  };
}

// src/engine/native-sync.mjs
var MANAGED_GLOBAL_FILENAME = "memgraph-global.md";
var MANAGED_PROJECT_FILENAME = "memgraph-project.md";
var MAX_RULE_BYTES = 21e3;
var SECTION_ORDER = [
  { id: "correction", heading: "\u7EA0\u6B63\uFF08\u9AD8\u4F18\u5148\u7EA7\u7EA2\u7EBF\uFF09" },
  { id: "user", heading: "\u7528\u6237\u753B\u50CF\u4E0E\u8EAB\u4EFD" },
  { id: "workflow", heading: "\u5DE5\u4F5C\u6D41\u4E0E\u504F\u597D" },
  { id: "project", heading: "\u9879\u76EE\u7EA6\u5B9A\u4E0E\u80CC\u666F" }
];
function sha1(text) {
  return crypto3.createHash("sha1").update(String(text || ""), "utf8").digest("hex");
}
function safeReadText(filePath) {
  try {
    if (!fs3.existsSync(filePath)) return null;
    return fs3.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}
function safeStatMtime(filePath) {
  try {
    return fs3.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}
function atomicWriteText(filePath, content) {
  fs3.mkdirSync(path4.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs3.writeFileSync(tmpPath, content, "utf8");
  fs3.renameSync(tmpPath, filePath);
}
function toFsPath(normPath) {
  if (!normPath) return "";
  return path4.resolve(normPath);
}
function discoverAntigravityProjects({ homeDir = os2.homedir(), extraWorkspaces = [] } = {}) {
  const projectsDir = path4.join(homeDir, ".gemini", "config", "projects");
  const seen = /* @__PURE__ */ new Map();
  if (fs3.existsSync(projectsDir)) {
    let entries = [];
    try {
      entries = fs3.readdirSync(projectsDir);
    } catch {
      entries = [];
    }
    for (const file of entries) {
      if (!file.endsWith(".json")) continue;
      try {
        const raw = fs3.readFileSync(path4.join(projectsDir, file), "utf8");
        const data = JSON.parse(raw);
        if (data.sidecar) continue;
        const resources = data.projectResources?.resources || [];
        for (const r of resources) {
          if (!r?.folderUri) continue;
          const norm = normalizeWorkspace(r.folderUri);
          if (!norm) continue;
          const key = norm.toLowerCase();
          const fsPath = toFsPath(norm);
          if (!fs3.existsSync(fsPath)) continue;
          if (!seen.has(key)) {
            seen.set(key, {
              id: data.id || key,
              name: data.name || workspaceSlug(norm) || norm,
              path: norm,
              managedFile: normalizeWorkspace(path4.join(fsPath, ".agents", "rules", MANAGED_PROJECT_FILENAME))
            });
          }
        }
      } catch {
      }
    }
  }
  for (const ws of extraWorkspaces || []) {
    const norm = normalizeWorkspace(ws);
    if (!norm) continue;
    const key = norm.toLowerCase();
    const fsPath = toFsPath(norm);
    if (!seen.has(key) && fs3.existsSync(fsPath)) {
      seen.set(key, {
        id: key,
        name: workspaceSlug(norm) || norm,
        path: norm,
        managedFile: normalizeWorkspace(path4.join(fsPath, ".agents", "rules", MANAGED_PROJECT_FILENAME))
      });
    }
  }
  return Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
}
function getGlobalManagedPath(homeDir = os2.homedir()) {
  return path4.join(homeDir, ".gemini", "config", "rules", MANAGED_GLOBAL_FILENAME);
}
function getProjectManagedPath(workspacePath) {
  const fsPath = toFsPath(normalizeWorkspace(workspacePath));
  if (!fsPath) return "";
  return path4.join(fsPath, ".agents", "rules", MANAGED_PROJECT_FILENAME);
}
function renderManagedMarkdown({ scope, projectName = "", nodes = [] }) {
  const active = nodes.filter((n) => n.status === "active" && n.source !== "native_md").sort((a, b) => (b.importance || 3) - (a.importance || 3) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
  if (active.length === 0) return "";
  const headerTitle = scope === "global" ? "# MemGraph \u5168\u5C40\u4E2A\u4EBA\u8BB0\u5FC6\uFF08\u4E0E\u56FE\u8C31\u53CC\u5411\u540C\u6B65\uFF09" : `# MemGraph \u9879\u76EE\u8BB0\u5FC6 \xB7 ${projectName || "Workspace"}\uFF08\u4E0E\u56FE\u8C31\u53CC\u5411\u540C\u6B65\uFF09`;
  const lines = [
    headerTitle,
    "",
    "> \u6B64\u6587\u4EF6\u7531 Antigravity MemGraph \u63D2\u4EF6\u81EA\u52A8\u7EF4\u62A4\u5E76\u88AB\u539F\u751F\u89C4\u5219\u7CFB\u7EDF\u81EA\u52A8\u52A0\u8F7D\u3002",
    "> \u4F60\u53EF\u4EE5\u76F4\u63A5\u7F16\u8F91\u3001\u65B0\u589E\u6216\u5220\u9664\u4E0B\u65B9\u6761\u76EE\uFF0C\u4E0B\u6B21\u540C\u6B65\u65F6\u5C06\u81EA\u52A8\u53CD\u6620\u56DE\u77E5\u8BC6\u56FE\u8C31\u3002",
    ""
  ];
  let byteCount = Buffer.byteLength(lines.join("\n"), "utf8");
  for (const sec of SECTION_ORDER) {
    const group = active.filter((n) => n.category === sec.id);
    if (group.length === 0) continue;
    const secHeader = `## ${sec.heading}
`;
    if (byteCount + Buffer.byteLength(secHeader, "utf8") > MAX_RULE_BYTES) break;
    lines.push(`## ${sec.heading}`);
    byteCount += Buffer.byteLength(secHeader, "utf8");
    for (const node of group) {
      const cleanTitle = String(node.title || "").replace(/\r?\n/g, " ").trim();
      const cleanContent = String(node.content || "").replace(/\r?\n/g, " ").trim();
      const entitiesPart = (node.entities || []).join(",");
      const meta = `<!-- memgraph:id=${node.id}|imp=${node.importance || 3}${entitiesPart ? `|entities=${entitiesPart}` : ""} -->`;
      const body = cleanContent === cleanTitle || cleanContent.startsWith(cleanTitle) ? cleanContent : `${cleanContent}`;
      const bullet = `- **[${cleanTitle}]** ${body} ${meta}`;
      const bulletBytes = Buffer.byteLength(`${bullet}
`, "utf8");
      if (byteCount + bulletBytes > MAX_RULE_BYTES) break;
      lines.push(bullet);
      byteCount += bulletBytes;
    }
    lines.push("");
  }
  return `${lines.join("\n").trim()}
`;
}
function parseManagedMarkdown(markdown, { scope, workspace = "" }) {
  const items = [];
  let currentCategory = null;
  for (const rawLine of String(markdown || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(">")) continue;
    const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch) {
      const h = headingMatch[1];
      if (/纠|红线|correction/i.test(h)) currentCategory = "correction";
      else if (/用户|身份|画像|user/i.test(h)) currentCategory = "user";
      else if (/工作流|偏好|习惯|workflow/i.test(h)) currentCategory = "workflow";
      else if (/项目|背景|约定|project/i.test(h)) currentCategory = "project";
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
      for (const pair of metaMatch[1].split("|")) {
        const [k, ...rest] = pair.split("=");
        const val = rest.join("=").trim();
        if (k.trim() === "id" && val) id = val;
        if (k.trim() === "imp" && val) importance = Number(val);
        if (k.trim() === "entities" && val) {
          entities = val.split(",").map((e) => e.trim()).filter(Boolean);
        }
      }
    }
    let title = "";
    let content = body;
    const titledMatch = body.match(/^\*\*\[([^\]]+)\]\*\*\s*(.*)$/);
    if (titledMatch) {
      title = titledMatch[1].trim();
      content = titledMatch[2].trim() || title;
    }
    if (!content) continue;
    const fallback = parseMemoryLocally(content, {
      defaultCategory: currentCategory || "auto",
      workspace: scope === "project" ? workspace : ""
    });
    items.push({
      id,
      category: currentCategory || fallback.category,
      title: title || fallback.title,
      content,
      entities: entities.length > 0 ? entities : fallback.entities,
      importance: importance || fallback.importance,
      scope,
      workspace: scope === "project" ? normalizeWorkspace(workspace) : ""
    });
  }
  return items;
}
function parseNativeUserMarkdown(markdown, { filePath, scope, workspace = "" }) {
  const items = [];
  const fileLabel = path4.basename(filePath);
  const stripped = String(markdown || "").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const lines = stripped.split(/\r?\n/);
  let currentHeading = fileLabel.replace(/\.md$/i, "");
  let inCodeBlock = false;
  let paragraphBuf = [];
  const flushParagraph = () => {
    const text = paragraphBuf.join(" ").trim();
    paragraphBuf = [];
    if (text.length < 8) return;
    pushItem(currentHeading, text);
  };
  const pushItem = (heading, text) => {
    const clean = text.replace(/\s+/g, " ").trim();
    if (clean.length < 6) return;
    const parsed = parseMemoryLocally(`${heading ? `${heading}\uFF1A` : ""}${clean}`, {
      defaultCategory: scope === "project" ? "auto" : "auto",
      workspace: scope === "project" ? workspace : ""
    });
    const titleBase = heading && heading !== fileLabel.replace(/\.md$/i, "") && clean.length > 26 ? `${heading.slice(0, 14)}\xB7${clean.slice(0, 12)}` : parsed.title;
    const key = sha1(`${filePath}::${heading}::${clean}`).slice(0, 12);
    items.push({
      originKey: key,
      originFile: normalizeWorkspace(filePath),
      category: scope === "project" && parsed.category === "user" ? "project" : parsed.category,
      title: titleBase.slice(0, 32),
      content: clean,
      entities: Array.from(/* @__PURE__ */ new Set([...parsed.entities, fileLabel.replace(/\.md$/i, "")])).slice(0, 8),
      importance: parsed.importance,
      scope,
      workspace: scope === "project" ? normalizeWorkspace(workspace) : ""
    });
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith("```")) {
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
      currentHeading = hMatch[1].replace(/[*`]/g, "").trim();
      continue;
    }
    const bMatch = line.match(/^(?:[-*]|\d+\.)\s+(.+)$/);
    if (bMatch) {
      flushParagraph();
      const bulletText = bMatch[1].replace(/^\*\*([^*]+)\*\*[:：]?\s*/, "$1\uFF1A").trim();
      if (bulletText.length >= 6) {
        pushItem(currentHeading, bulletText);
      }
      continue;
    }
    if (!line.startsWith(">") && !line.startsWith("|") && !line.startsWith("<!--")) {
      paragraphBuf.push(line);
    }
  }
  flushParagraph();
  return items.slice(0, 40);
}
var NativeMemorySync = class {
  constructor(store, { homeDir = process.env.MEMGRAPH_HOME_DIR || os2.homedir() } = {}) {
    this.store = store;
    this.homeDir = homeDir;
    this.syncStatePath = path4.join(store.dataDir, "sync-state.json");
  }
  loadSyncState() {
    try {
      if (!fs3.existsSync(this.syncStatePath)) {
        return { files: {}, managedFiles: [], lastSyncAt: null };
      }
      const parsed = JSON.parse(fs3.readFileSync(this.syncStatePath, "utf8"));
      return {
        files: parsed.files || {},
        managedFiles: Array.isArray(parsed.managedFiles) ? parsed.managedFiles : [],
        lastSyncAt: parsed.lastSyncAt || null
      };
    } catch {
      return { files: {}, managedFiles: [], lastSyncAt: null };
    }
  }
  saveSyncState(state) {
    state.lastSyncAt = (/* @__PURE__ */ new Date()).toISOString();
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
      path4.join(this.homeDir, ".gemini", "GEMINI.md"),
      path4.join(this.homeDir, ".gemini", "AGENTS.md"),
      path4.join(this.homeDir, ".gemini", "config", "GEMINI.md"),
      path4.join(this.homeDir, ".gemini", "config", "AGENTS.md")
    ];
    for (const p of globalCandidates) {
      if (fs3.existsSync(p)) globalUserFiles.push(p);
    }
    const globalRulesDir = path4.join(this.homeDir, ".gemini", "config", "rules");
    if (fs3.existsSync(globalRulesDir)) {
      try {
        for (const f of fs3.readdirSync(globalRulesDir)) {
          if (f.endsWith(".md") && f !== MANAGED_GLOBAL_FILENAME) {
            globalUserFiles.push(path4.join(globalRulesDir, f));
          }
        }
      } catch {
      }
    }
    const projectTargets = projects.map((proj) => {
      const fsRoot = toFsPath(proj.path);
      const userFiles = [];
      for (const rel of ["GEMINI.md", "AGENTS.md", "MEMORY.md"]) {
        const full = path4.join(fsRoot, rel);
        if (fs3.existsSync(full)) userFiles.push(full);
      }
      for (const rulesRel of [path4.join(".agents", "rules"), path4.join(".agent", "rules")]) {
        const dir = path4.join(fsRoot, rulesRel);
        if (!fs3.existsSync(dir)) continue;
        try {
          for (const f of fs3.readdirSync(dir)) {
            if (f.endsWith(".md") && f !== MANAGED_PROJECT_FILENAME) {
              userFiles.push(path4.join(dir, f));
            }
          }
        } catch {
        }
      }
      return {
        ...proj,
        managedPath: getProjectManagedPath(proj.path),
        userFiles
      };
    });
    return {
      globalManaged,
      globalUserFiles,
      projectTargets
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
    const reconcileManagedFile = (filePath, scope, workspace) => {
      if (!fs3.existsSync(filePath)) return;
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
      const parsedItems = parseManagedMarkdown(text, { scope, workspace });
      const presentIds = /* @__PURE__ */ new Set();
      let needWriteBack = false;
      for (const item of parsedItems) {
        if (item.id) {
          const existing = this.store.getNode(item.id);
          if (existing) {
            presentIds.add(item.id);
            if (existing.title !== item.title || existing.content !== item.content || existing.category !== item.category || existing.importance !== item.importance) {
              this.store.updateNode(item.id, {
                title: item.title,
                content: item.content,
                category: item.category,
                entities: item.entities,
                importance: item.importance,
                scope,
                workspace
              });
              updated++;
            }
            continue;
          }
        }
        const res = this.store.upsertNode({
          category: item.category,
          title: item.title,
          content: item.content,
          entities: item.entities,
          importance: item.importance,
          scope,
          workspace,
          source: "managed_md_edit"
        });
        presentIds.add(res.node.id);
        imported++;
        needWriteBack = true;
      }
      if (Array.isArray(prev?.managedNodeIds)) {
        for (const oldId of prev.managedNodeIds) {
          if (!presentIds.has(oldId)) {
            const del = this.store.deleteNode(oldId, { hard: true });
            if (del.deleted) removed++;
          }
        }
      }
      syncState.files[normKey] = {
        kind: "managed",
        mtime,
        hash,
        managedNodeIds: Array.from(presentIds)
      };
      dirty = true;
      if (needWriteBack) {
        this._writeManagedFileOnly(filePath, scope, workspace, projectTargets, syncState);
      }
    };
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
      const existingByOriginKey = /* @__PURE__ */ new Map();
      for (const n of graph.nodes) {
        if (n.source === "native_md" && n.originFile?.toLowerCase() === normKey && n.originKey) {
          existingByOriginKey.set(n.originKey, n);
        }
      }
      const seenOriginKeys = /* @__PURE__ */ new Set();
      for (const item of parsedItems) {
        seenOriginKeys.add(item.originKey);
        const existing = existingByOriginKey.get(item.originKey);
        if (existing) {
          if (existing.content !== item.content || existing.title !== item.title) {
            this.store.updateNode(existing.id, {
              title: item.title,
              content: item.content,
              entities: item.entities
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
            source: "native_md",
            originFile: normPath,
            originKey: item.originKey,
            forceNew: true
          });
          imported++;
        }
      }
      for (const [k, oldNode] of existingByOriginKey.entries()) {
        if (!seenOriginKeys.has(k)) {
          this.store.deleteNode(oldNode.id, { hard: true });
          removed++;
        }
      }
      syncState.files[normKey] = { kind: "native_md", mtime, hash, scope, workspace };
      dirty = true;
    };
    if (config.nativeSync.syncGlobalRules !== false) {
      reconcileManagedFile(globalManaged, "global", "");
    }
    if (config.nativeSync.importNativeMarkdown !== false) {
      for (const f of globalUserFiles) {
        reconcileUserNativeFile(f, "global", "");
      }
    }
    for (const proj of projectTargets) {
      if (config.nativeSync.syncProjectRules !== false) {
        reconcileManagedFile(proj.managedPath, "project", proj.path);
      }
      if (config.nativeSync.importNativeMarkdown !== false) {
        for (const f of proj.userFiles) {
          reconcileUserNativeFile(f, "project", proj.path);
        }
      }
    }
    const existingNativeKeys = new Set(
      [...globalUserFiles, ...projectTargets.flatMap((p) => p.userFiles)].map(
        (p) => normalizeWorkspace(p).toLowerCase()
      )
    );
    const currentGraph = this.store.loadGraph();
    for (const n of currentGraph.nodes) {
      if (n.source === "native_md" && n.originFile) {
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
        nativeFileCount: userFiles.length
      }))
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
      ...graph.nodes.map((n) => n.workspace).filter(Boolean)
    ]);
    const writtenFiles = [];
    const removedFiles = [];
    const activeManagedSet = /* @__PURE__ */ new Set();
    const writeOrRemove = (filePath, content, nodeIds) => {
      const normKey = normalizeWorkspace(filePath).toLowerCase();
      if (!config.enabled || !content) {
        if (fs3.existsSync(filePath)) {
          try {
            fs3.unlinkSync(filePath);
            removedFiles.push(normalizeWorkspace(filePath));
          } catch {
          }
        }
        delete syncState.files[normKey];
        return;
      }
      activeManagedSet.add(normalizeWorkspace(filePath));
      const hash = sha1(content);
      const prev = syncState.files[normKey];
      if (prev && prev.hash === hash && fs3.existsSync(filePath)) {
        syncState.files[normKey] = {
          kind: "managed",
          mtime: safeStatMtime(filePath),
          hash,
          managedNodeIds: nodeIds
        };
        return;
      }
      atomicWriteText(filePath, content);
      const mtime = safeStatMtime(filePath);
      syncState.files[normKey] = {
        kind: "managed",
        mtime,
        hash,
        managedNodeIds: nodeIds
      };
      writtenFiles.push(normalizeWorkspace(filePath));
    };
    if (config.nativeSync.syncGlobalRules !== false) {
      const globalPath = getGlobalManagedPath(this.homeDir);
      const globalNodes = graph.nodes.filter(
        (n) => n.status === "active" && n.source !== "native_md" && (n.scope === "global" || !n.workspace)
      );
      const md = renderManagedMarkdown({ scope: "global", nodes: globalNodes });
      writeOrRemove(
        globalPath,
        md,
        globalNodes.map((n) => n.id)
      );
    }
    if (config.nativeSync.syncProjectRules !== false) {
      const projByKey = new Map(projects.map((p) => [p.path.toLowerCase(), p]));
      const nodesByProj = /* @__PURE__ */ new Map();
      for (const n of graph.nodes) {
        if (n.status !== "active" || n.source === "native_md") continue;
        if (n.scope !== "project" && !n.workspace) continue;
        const ws = normalizeWorkspace(n.workspace);
        if (!ws) continue;
        const key = ws.toLowerCase();
        if (!nodesByProj.has(key)) nodesByProj.set(key, []);
        nodesByProj.get(key).push(n);
      }
      for (const [key, list] of nodesByProj.entries()) {
        const proj = projByKey.get(key);
        const wsPath = proj?.path || list[0].workspace;
        if (!fs3.existsSync(toFsPath(wsPath))) continue;
        const projFile = getProjectManagedPath(wsPath);
        const md = renderManagedMarkdown({
          scope: "project",
          projectName: proj?.name || workspaceSlug(wsPath),
          nodes: list
        });
        writeOrRemove(
          projFile,
          md,
          list.map((n) => n.id)
        );
      }
      for (const oldFile of syncState.managedFiles || []) {
        if (oldFile.endsWith(MANAGED_PROJECT_FILENAME) && !activeManagedSet.has(oldFile)) {
          writeOrRemove(toFsPath(oldFile), "", []);
        }
      }
    }
    syncState.managedFiles = Array.from(activeManagedSet);
    this.saveSyncState(syncState);
    return {
      writtenFiles,
      removedFiles,
      globalManagedPath: normalizeWorkspace(getGlobalManagedPath(this.homeDir)),
      activeManagedFiles: syncState.managedFiles
    };
  }
  _writeManagedFileOnly(filePath, scope, workspace, projectTargets, syncState) {
    const graph = this.store.loadGraph();
    const normWs = normalizeWorkspace(workspace).toLowerCase();
    const nodes = graph.nodes.filter((n) => {
      if (n.status !== "active" || n.source === "native_md") return false;
      if (scope === "global") return n.scope === "global" || !n.workspace;
      return normalizeWorkspace(n.workspace).toLowerCase() === normWs;
    });
    const projName = projectTargets.find((p) => p.path.toLowerCase() === normWs)?.name || workspaceSlug(workspace);
    const content = renderManagedMarkdown({ scope, projectName: projName, nodes });
    if (!content) return;
    atomicWriteText(filePath, content);
    const normKey = normalizeWorkspace(filePath).toLowerCase();
    syncState.files[normKey] = {
      kind: "managed",
      mtime: safeStatMtime(filePath),
      hash: sha1(content),
      managedNodeIds: nodes.map((n) => n.id)
    };
  }
  getSyncSummary(extraWorkspaces = []) {
    const syncState = this.loadSyncState();
    const projects = this.getProjects(extraWorkspaces);
    const globalPath = normalizeWorkspace(getGlobalManagedPath(this.homeDir));
    const globalExists = fs3.existsSync(getGlobalManagedPath(this.homeDir));
    return {
      lastSyncAt: syncState.lastSyncAt,
      globalManagedPath: globalPath,
      globalSynced: globalExists,
      activeManagedFiles: syncState.managedFiles || [],
      projects
    };
  }
};

// src/engine/auto-capture.mjs
var SECRET_RE = /(sk-[a-z0-9]{16,}|ghp_[a-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|api[_-]?key\s*[:=]|password\s*[:=]|secret\s*[:=]|bearer\s+[a-z0-9._-]{16,}|-----BEGIN\s+[A-Z ]*PRIVATE KEY-----)/i;
var TRANSIENT_NOISE_RE = /(帮我看|看一下|帮我查|查一下|为什么|怎么回事|报错|出错了|刚才|刚刚|这份|这个文件|这个ppt|这张图|这张截图|提取一下|总结一下|分析一下|写一个|生成一个|运行一下|跑一下|打开一下|测试一下|谢谢|好的|继续|可以吗|懂我意思|能帮我)/i;
var CORRECTION_SIGNAL_RE = /((?:以后|下次|之后|今后|永远|务必|千万|绝对|切忌|统一|一律)(?:不要|别再|别|避免|禁止|必须|都要|优先|改用|改为|换成|先)|(?:记住|请记住|记下来|牢记|切记)[:：，,\s]?|不要再.{1,24}|别再.{1,24}|千万别.{1,24}|禁止.{2,24}|不要用.{1,16}(?:改用|换成|而是)|\b(?:never|from now on|remember to|always use|do not ever|don't ever|prefer .+ over)\b)/i;
var USER_PROFILE_SIGNAL_RE = /((?:我是做|我是一个|我是一名|我的职业是|我的角色是|我目前负责|我主要负责|我平时主要|我擅长|将我的.{1,8}(?:设为|改为|设置为)|以后叫我|可以叫我|称呼我为)|\b(?:i am a |my role is |my profession is |i work as |call me )\b)/i;
var WORKFLOW_SIGNAL_RE = /((?:我习惯|我偏好|我喜欢用|回复(?:请|要|尽量|一律|统一)|回答(?:请|要|尽量|一律|统一)|输出(?:请|要|尽量|统一)|写作风格|代码风格|工作流(?:偏好|要求|固定)|汇报风格|每次.{1,12}(?:都要|先|必须|统一))|\b(?:my workflow|my style|always respond|prefer concise|output format)\b)/i;
var PROJECT_SIGNAL_RE = /((?:这个项目|本项目|当前项目|这个仓库|该仓库|该项目)(?:使用|采用|基于|是做|主要|要求|不能|必须|构建|编译|部署|技术栈|架构))/i;
function cleanUserMessage(raw) {
  if (!raw || typeof raw !== "string") return "";
  let text = raw;
  const reqMatch = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (reqMatch) text = reqMatch[1];
  text = text.replace(/```[\s\S]*?```/g, " ").replace(/\[(?:Image|Document|File|Audio|Video)\s*#\d+[^\]]*\]/gi, " ").replace(/@\[[^\]]*\]\([^)]*\)/g, " ").replace(/https?:\/\/\S+/g, " ").replace(/\r/g, "\n").trim();
  return text;
}
function splitCandidateSentences(text) {
  return text.split(/[\n。！？!?；;]+/).map((s) => s.replace(/^[-*•\d.)、\s]+/, "").trim()).filter((s) => s.length >= 8 && s.length <= 200);
}
function extractHighSignalMemories(rawText, { workspace = "", maxItems = 2 } = {}) {
  const cleaned = cleanUserMessage(rawText);
  if (!cleaned || cleaned.length < 8 || cleaned.length > 900) return [];
  if (SECRET_RE.test(cleaned)) return [];
  if ((cleaned.match(/^#{1,4}\s+/gm) || []).length >= 2) return [];
  const sentences = splitCandidateSentences(cleaned);
  const results = [];
  for (const sent of sentences) {
    if (results.length >= maxItems) break;
    if (SECRET_RE.test(sent)) continue;
    if (/^#{1,6}\s/.test(sent) || /\*\*[^*]*$/.test(sent) || /^[^*]*\*\*/.test(sent)) continue;
    if (/[？?]\s*$/.test(sent) && !CORRECTION_SIGNAL_RE.test(sent)) continue;
    let detectedCat = null;
    let importance = 4;
    if (CORRECTION_SIGNAL_RE.test(sent)) {
      detectedCat = "correction";
      importance = 5;
    } else if (USER_PROFILE_SIGNAL_RE.test(sent)) {
      detectedCat = "user";
      importance = 4;
    } else if (PROJECT_SIGNAL_RE.test(sent)) {
      detectedCat = "project";
      importance = 4;
    } else if (WORKFLOW_SIGNAL_RE.test(sent)) {
      detectedCat = "workflow";
      importance = 4;
    } else {
      continue;
    }
    if (TRANSIENT_NOISE_RE.test(sent) && detectedCat !== "user" && !/(以后|下次|永远|记住|每次|一律|统一|绝不|千万别)/.test(sent)) {
      continue;
    }
    const parsed = parseMemoryLocally(sent, {
      defaultCategory: detectedCat,
      workspace
    });
    const isProjectScoped = Boolean(normalizeWorkspace(workspace)) && (detectedCat === "project" || /(这个项目|本项目|当前项目|这个仓库|该仓库|该项目)/.test(sent));
    results.push({
      category: detectedCat,
      scope: isProjectScoped ? "project" : "global",
      workspace: isProjectScoped ? normalizeWorkspace(workspace) : "",
      title: parsed.title,
      content: sent,
      entities: parsed.entities,
      importance
    });
  }
  return results;
}
function captureFromTurn(store, nativeSync, { userInput = "", workspace = "", source = "auto_hook", routeToInbox = null } = {}) {
  const candidates = extractHighSignalMemories(userInput, { workspace, maxItems: 2 });
  if (candidates.length === 0) return { captured: [], pending: [], routedToInbox: false };
  const config = store.loadConfig();
  const useInbox = typeof routeToInbox === "boolean" ? routeToInbox : Boolean(config.inbox?.enabled && config.inbox?.routeAutoCapture);
  const graph = store.loadGraph();
  const dismissedSet = new Set(Array.isArray(graph.dismissedHashes) ? graph.dismissedHashes : []);
  const existingTexts = graph.nodes.filter((n) => n.status === "active" || n.status === "pending").map((n) => `${n.title} ${n.content}`);
  const captured = [];
  const pending = [];
  for (const item of candidates) {
    const fp = normalizeFingerprint(item.content);
    if (fp && dismissedSet.has(fp)) continue;
    const candidateStr = `${item.title} ${item.content}`;
    const isDup = existingTexts.some((t) => jaccardSimilarity(t, candidateStr) >= 0.65);
    if (isDup) continue;
    if (useInbox) {
      const res = store.enqueuePendingNode(
        {
          ...item,
          source,
          rawSnippet: item.content
        },
        { maxPending: config.inbox?.maxPending || 30 }
      );
      if (res.action === "pending" && res.node) {
        existingTexts.push(candidateStr);
        pending.push(res.node);
      }
    } else {
      const res = store.upsertNode({
        ...item,
        source
      });
      existingTexts.push(candidateStr);
      captured.push(res.node);
    }
  }
  if (captured.length > 0 && nativeSync) {
    const extraWs = captured.map((n) => n.workspace).filter(Boolean);
    nativeSync.syncToDisk({ extraWorkspaces: extraWs });
  }
  return { captured, pending, routedToInbox: useInbox };
}

// src/hook.mjs
var __dirname = path5.dirname(fileURLToPath(import.meta.url));
function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    const timer = setTimeout(() => resolve(data), 1500);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => {
      clearTimeout(timer);
      resolve(data);
    });
    process.stdin.on("error", () => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}
function getStateFilePath(payload) {
  if (payload?.artifactDirectoryPath) {
    return path5.join(payload.artifactDirectoryPath, "scratch", ".memgraph_hook_state.json");
  }
  return path5.join(os3.tmpdir(), "memgraph_hook_state.json");
}
function loadHookState(filePath) {
  try {
    if (!fs4.existsSync(filePath)) return {};
    return JSON.parse(fs4.readFileSync(filePath, "utf8")) || {};
  } catch {
    return {};
  }
}
function saveHookState(filePath, state) {
  try {
    fs4.mkdirSync(path5.dirname(filePath), { recursive: true });
    fs4.writeFileSync(filePath, JSON.stringify(state), "utf8");
  } catch {
  }
}
function writeOut(obj) {
  process.stdout.write(JSON.stringify(obj));
}
function spawnAsyncDistillWorker({ dataDir, transcriptPath, conversationId, workspace, userInput }) {
  const workerPath = path5.join(__dirname, "distill-worker.mjs");
  if (!fs4.existsSync(workerPath)) return false;
  const args = [
    workerPath,
    `--data-dir=${dataDir}`,
    `--transcript=${transcriptPath || ""}`,
    `--conversation-id=${conversationId || ""}`,
    `--workspace=${workspace || ""}`
  ];
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: {
      ...process.env,
      MEMGRAPH_LAST_INPUT: String(userInput || "").slice(0, 1500)
    }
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
  const eventName = process.argv[2] || payload.hookEventName || "";
  const dataDir = resolveDataDir(process.argv);
  const store = new GraphStore(dataDir);
  const inboxStore = new InboxStore(dataDir);
  const config = store.loadConfig();
  if (!config.enabled) {
    writeOut({});
    return;
  }
  const workspace = Array.isArray(payload.workspacePaths) && payload.workspacePaths[0] || payload.cwd || "";
  const convId = payload.conversationId || "default";
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  if (eventName === "Stop") {
    inboxStore.recordHookEvent({ lastStopAt: nowIso, lastEvent: "Stop" });
    if (!payload.terminationReason || payload.terminationReason === "NO_TOOL_CALL") {
      const userInput = String(payload.lastUserInput || "").trim();
      const transcriptPath = String(payload.transcriptPath || "").trim();
      const routeToInbox = config.inbox?.enabled !== false && config.inbox?.routeAutoCapture !== false;
      let syncCapturedCount = 0;
      if (config.autoCapture !== false && userInput.length >= 8) {
        try {
          const statePath2 = getStateFilePath(payload);
          const hookState2 = loadHookState(statePath2);
          const convRecord2 = hookState2[convId] || { injected: {}, capturedHashes: [] };
          const key = `${userInput.length}:${userInput.slice(0, 64)}`;
          if (!Array.isArray(convRecord2.capturedHashes)) convRecord2.capturedHashes = [];
          if (!convRecord2.capturedHashes.includes(key)) {
            const nativeSync = config.nativeSync?.enabled ? new NativeMemorySync(store) : null;
            const capRes = captureFromTurn(store, nativeSync, {
              userInput,
              workspace,
              source: "auto_hook",
              routeToInbox
            });
            syncCapturedCount = (capRes.captured?.length || 0) + (capRes.pending?.length || 0);
            convRecord2.capturedHashes.push(key);
            if (convRecord2.capturedHashes.length > 50) convRecord2.capturedHashes.shift();
            hookState2[convId] = convRecord2;
            saveHookState(statePath2, hookState2);
          }
        } catch {
        }
      }
      if (config.asyncDistill !== false && config.inbox?.enabled !== false && (transcriptPath || userInput.length >= 6 && syncCapturedCount === 0)) {
        try {
          spawnAsyncDistillWorker({
            dataDir,
            transcriptPath,
            conversationId: convId,
            workspace,
            userInput
          });
        } catch {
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
  if (config.nativeSync?.enabled && (eventName === "SessionStart" || Number(payload.invocationNum || 0) === 0)) {
    try {
      const nativeSync = new NativeMemorySync(store);
      nativeSync.syncFromDisk({ extraWorkspaces: workspace ? [workspace] : [] });
    } catch {
    }
  }
  const graph = store.loadGraph();
  if (!graph.nodes || graph.nodes.length === 0) {
    if (eventName === "SessionStart") {
      inboxStore.recordHookEvent({ lastSessionStartAt: nowIso, lastEvent: "SessionStart" });
    } else if (eventName === "PreInvocation" && Number(payload.invocationNum || 0) === 0) {
      inboxStore.recordHookEvent({ lastPreInvocationAt: nowIso, lastEvent: "PreInvocation" });
    }
    writeOut({});
    return;
  }
  const statePath = getStateFilePath(payload);
  const hookState = loadHookState(statePath);
  const convRecord = hookState[convId] || { injected: {} };
  if (eventName === "SessionStart") {
    inboxStore.recordHookEvent({ lastSessionStartAt: nowIso, lastEvent: "SessionStart" });
    const recalled = retrieveSubgraph(graph, {
      query: "",
      workspace,
      topK: Math.min(4, config.maxInjectNodes || 6),
      maxHops: 1,
      minScore: 0.2
    });
    if (recalled.nodes.length === 0) {
      writeOut({});
      return;
    }
    for (const n of recalled.nodes) {
      convRecord.injected[n.id] = n.updatedAt || "1";
    }
    hookState[convId] = convRecord;
    saveHookState(statePath, hookState);
    inboxStore.recordHookEvent({
      totalInjections: (inboxStore.loadHookStatus().totalInjections || 0) + recalled.nodes.length
    });
    writeOut({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: recalled.promptBlock
          }
        }
      ]
    });
    return;
  }
  if (eventName === "PreInvocation") {
    if (Number(payload.invocationNum || 0) !== 0) {
      writeOut({ injectSteps: [], terminationBehavior: "" });
      return;
    }
    inboxStore.recordHookEvent({ lastPreInvocationAt: nowIso, lastEvent: "PreInvocation" });
    const userInput = String(payload.lastUserInput || "").trim();
    if (!userInput || userInput.length < 2) {
      writeOut({ injectSteps: [], terminationBehavior: "" });
      return;
    }
    const recalled = retrieveSubgraph(graph, {
      query: userInput,
      workspace,
      topK: config.maxInjectNodes || 6,
      maxHops: config.maxHops ?? 2,
      minScore: config.minScore ?? 0.14
    });
    const freshNodes = recalled.nodes.filter(
      (n) => convRecord.injected[n.id] !== (n.updatedAt || "1")
    );
    if (freshNodes.length === 0) {
      writeOut({ injectSteps: [], terminationBehavior: "" });
      return;
    }
    const freshIds = new Set(freshNodes.map((n) => n.id));
    const freshEdges = recalled.edges.filter((e) => freshIds.has(e.source) && freshIds.has(e.target));
    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    const block = formatPromptBlock(freshNodes, freshEdges, nodeById);
    for (const n of freshNodes) {
      convRecord.injected[n.id] = n.updatedAt || "1";
    }
    hookState[convId] = convRecord;
    saveHookState(statePath, hookState);
    inboxStore.recordHookEvent({
      totalInjections: (inboxStore.loadHookStatus().totalInjections || 0) + freshNodes.length
    });
    writeOut({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: block
          }
        }
      ],
      terminationBehavior: ""
    });
    return;
  }
  writeOut({});
}
main().catch(() => {
  try {
    writeOut({});
  } catch {
  }
});
