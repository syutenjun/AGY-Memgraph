// src/distill-worker.mjs
import fs4 from "node:fs";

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

// src/engine/distiller.mjs
import fs3 from "node:fs";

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

// src/engine/distiller.mjs
var IMPLICIT_PREF_PATTERNS = [
  {
    re: /(?:叫我|我是|英文名(?:叫|是)?|称呼我)\s*([A-Za-z][A-Za-z0-9_-]{1,18}|[\u4e00-\u9fff]{2,8})/i,
    category: "user",
    scope: "global",
    importance: 4,
    build: (m) => ({
      title: `\u7528\u6237\u79F0\u547C\uFF1A${m[1]}`,
      content: `\u7528\u6237\u504F\u597D/\u5E38\u7528\u79F0\u547C\u4E3A ${m[1]}\u3002`,
      entities: [m[1], "\u79F0\u547C"],
      reason: "\u4ECE\u5BF9\u8BDD\u4E2D\u8BC6\u522B\u5230\u7528\u6237\u79F0\u547C\u4FE1\u606F"
    })
  },
  {
    re: /(eli5|先(?:和我|给我)?说明.{1,16}(?:分析法|方法|思路|步骤).{0,16}(?:再|并)|要用我看得懂的(?:文字|话|语言)|用大白话|通俗易懂地解释)/i,
    category: "workflow",
    scope: "global",
    importance: 4,
    build: (m, sent) => ({
      title: "\u5206\u6790\u65B9\u6CD5\u524D\u7F6E + ELI5 \u901A\u4FD7\u8868\u8FBE\u504F\u597D",
      content: `\u6267\u884C\u6DF1\u5EA6\u5206\u6790\u6216\u590D\u6742\u6C47\u62A5\u65F6\uFF0C\u504F\u597D\u5148\u8BF4\u660E\u5206\u6790\u6846\u67B6/\u65B9\u6CD5\uFF0C\u5E76\u7528\u901A\u4FD7\u6613\u61C2\uFF08ELI5 / \u770B\u5F97\u61C2\u7684\u5927\u767D\u8BDD\uFF09\u65B9\u5F0F\u8868\u8FBE\uFF08\u539F\u53E5\uFF1A\u300C${sent.slice(0, 90)}\u300D\uFF09\u3002`,
      entities: ["ELI5", "\u5206\u6790\u65B9\u6CD5", "\u901A\u4FD7\u8868\u8FBE", "\u6C9F\u901A\u504F\u597D"],
      reason: "\u4ECE\u5BF9\u8BDD\u4E2D\u8BC6\u522B\u5230\u7A33\u5B9A\u7684\u534F\u4F5C\u4E0E\u89E3\u91CA\u98CE\u683C\u504F\u597D"
    })
  },
  {
    re: /(一份客观中立.{0,12}一份不留情面|客观中立.{0,8}不留情面|双视角|多视角.{0,10}剖析)/i,
    category: "workflow",
    scope: "global",
    importance: 4,
    build: (m, sent) => ({
      title: "\u4E2A\u4EBA\u590D\u76D8/\u5256\u6790\u504F\u597D\u53CC\u89C6\u89D2\u8F93\u51FA",
      content: `\u8FDB\u884C\u4E2A\u4EBA\u5256\u6790\u6216\u6DF1\u5EA6\u590D\u76D8\u65F6\uFF0C\u504F\u597D\u540C\u65F6\u63D0\u4F9B\u300C\u5BA2\u89C2\u4E2D\u7ACB\u7248\u300D\u4E0E\u300C\u4E0D\u7559\u60C5\u9762\u76F4\u51FB\u77ED\u677F\u7248\u300D\u53CC\u89C6\u89D2\u8F93\u51FA\uFF08\u539F\u53E5\uFF1A\u300C${sent.slice(0, 90)}\u300D\uFF09\u3002`,
      entities: ["\u4E2A\u4EBA\u5256\u6790", "\u53CC\u89C6\u89D2\u590D\u76D8", "\u6C9F\u901A\u504F\u597D"],
      reason: "\u4ECE\u5BF9\u8BDD\u4E2D\u8BC6\u522B\u5230\u590D\u76D8/\u53CD\u9988\u8F93\u51FA\u98CE\u683C\u504F\u597D"
    })
  }
];
function readRecentTranscriptTurns(transcriptPath, { maxTurns = 4 } = {}) {
  if (!transcriptPath || !fs3.existsSync(transcriptPath)) return [];
  let raw = "";
  try {
    raw = fs3.readFileSync(transcriptPath, "utf8");
  } catch {
    return [];
  }
  const turns = [];
  let currentTurn = null;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line);
      if (obj.type === "USER_INPUT" && obj.source === "USER_EXPLICIT") {
        const cleaned = cleanUserMessage(obj.content || "");
        if (cleaned) {
          if (currentTurn) turns.push(currentTurn);
          currentTurn = {
            user: { role: "user", step: obj.step_index ?? 0, text: cleaned.slice(0, 1200) },
            assistant: null
          };
        }
      } else if (obj.type === "PLANNER_RESPONSE" && typeof obj.content === "string" && obj.content.trim()) {
        const reply = { role: "assistant", step: obj.step_index ?? 0, text: obj.content.trim().slice(0, 1400) };
        if (currentTurn) {
          currentTurn.assistant = reply;
        }
      }
    } catch {
    }
  }
  if (currentTurn) turns.push(currentTurn);
  const recentTurns = turns.slice(-maxTurns);
  const flattened = [];
  for (const t of recentTurns) {
    if (t.user) flattened.push(t.user);
    if (t.assistant) flattened.push(t.assistant);
  }
  return flattened;
}
async function distillWithExternalLLM(turns, { workspace = "", llmConfig }) {
  if (!llmConfig?.enabled || !turns.length) return null;
  const dialogue = turns.map((t) => `[${t.role === "user" ? "User" : "Assistant"}]
${t.text}`).join("\n\n");
  const systemPrompt = [
    "You are a high-precision memory distiller for an AI coding & productivity assistant.",
    "Analyze the recent conversation snippet and extract ONLY durable, reusable long-term memories (0 to 3 items).",
    "STRICTLY IGNORE: one-off task requests, transient bugs, small talk, secrets/API keys/passwords.",
    "Extract ONLY: user identity/name/role (user), recurring workflow/style preferences (workflow), persistent project architecture/rules (project), or explicit corrections/guardrails (correction).",
    `Current workspace (if project-specific): ${workspace || "(none - default to global)"}`,
    'Return ONLY valid JSON: {"memories":[{"category":"user|workflow|project|correction","scope":"global|project","title":"concise <=20 chars","content":"clear standalone fact/rule","entities":["tag1","tag2"],"importance":3-5,"reason":"brief reason"}]}'
  ].join("\n");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25e3);
  try {
    let rawJson = "";
    const provider = llmConfig.provider || "ollama";
    const baseUrl = String(llmConfig.baseUrl || "").replace(/\/+$/, "");
    if (provider === "ollama") {
      const res = await fetch(`${baseUrl || "http://localhost:11434"}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: llmConfig.model || "qwen2.5:7b",
          format: "json",
          stream: false,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: dialogue }
          ]
        }),
        signal: controller.signal
      });
      if (res.ok) {
        const data = await res.json();
        rawJson = data.message?.content || "";
      }
    } else if (provider === "openai") {
      const headers = { "Content-Type": "application/json" };
      if (llmConfig.apiKey) headers.Authorization = `Bearer ${llmConfig.apiKey}`;
      const res = await fetch(`${baseUrl || "https://api.openai.com/v1"}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: llmConfig.model || "gpt-4o-mini",
          temperature: 0.2,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: dialogue }
          ]
        }),
        signal: controller.signal
      });
      if (res.ok) {
        const data = await res.json();
        rawJson = data.choices?.[0]?.message?.content || "";
      }
    } else if (provider === "gemini") {
      const m = llmConfig.model || "gemini-2.0-flash";
      const root = baseUrl || "https://generativelanguage.googleapis.com/v1beta";
      const res = await fetch(
        `${root}/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(llmConfig.apiKey || "")}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: `${systemPrompt}

${dialogue}` }] }],
            generationConfig: { responseMimeType: "application/json" }
          }),
          signal: controller.signal
        }
      );
      if (res.ok) {
        const data = await res.json();
        rawJson = data.candidates?.[0]?.content?.parts?.[0]?.text || "";
      }
    }
    if (!rawJson) return null;
    const cleaned = rawJson.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^```json\s*/i, "").replace(/```\s*$/, "").trim();
    const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]);
    const list = Array.isArray(parsed.memories) ? parsed.memories : [];
    return list.slice(0, 3).map((m) => ({
      category: normalizeCategory(m.category),
      scope: normalizeScope(m.scope, m.scope === "project" ? workspace : ""),
      workspace: m.scope === "project" ? normalizeWorkspace(workspace) : "",
      title: String(m.title || "").trim().slice(0, 32),
      content: String(m.content || "").trim(),
      entities: Array.isArray(m.entities) ? m.entities.map((e) => String(e).trim()).filter(Boolean) : [],
      importance: Math.min(5, Math.max(1, Number(m.importance || 4))),
      reason: String(m.reason || "\u5916\u90E8/\u672C\u5730 LLM \u5F02\u6B65\u84B8\u998F\u63D0\u70BC").trim(),
      source: "async_llm"
    }));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
function distillLocally(turns, { workspace = "", lastInput = "" } = {}) {
  const candidates = [];
  const userTexts = [
    ...turns.filter((t) => t.role === "user").map((t) => t.text),
    ...lastInput ? [cleanUserMessage(lastInput)] : []
  ].filter(Boolean);
  const uniqueTexts = Array.from(new Set(userTexts));
  for (const text of uniqueTexts) {
    const explicit = extractHighSignalMemories(text, { workspace, maxItems: 2 });
    for (const item of explicit) {
      candidates.push({
        ...item,
        reason: "\u81EA\u52A8\u8BC6\u522B\u5230\u663E\u5F0F\u89C4\u5219/\u504F\u597D/\u7EA0\u6B63\u6307\u4EE4",
        source: "async_heuristic"
      });
    }
    for (const rule of IMPLICIT_PREF_PATTERNS) {
      const m = text.match(rule.re);
      if (m) {
        const built = rule.build(m, text);
        candidates.push({
          category: rule.category,
          scope: rule.scope,
          workspace: rule.scope === "project" ? normalizeWorkspace(workspace) : "",
          importance: rule.importance,
          ...built,
          source: "async_heuristic"
        });
      }
    }
    const namePrefix = text.match(/^([A-Za-z][A-Za-z0-9_-]{2,14})[，,]\s*(?:可以|帮我|请|加|分析)/);
    if (namePrefix && !/^(ok|yes|no|hi|hello|pls|please|thanks|git|npm|node|qwen|mcp)$/i.test(namePrefix[1])) {
      const nm = namePrefix[1];
      candidates.push({
        category: "user",
        scope: "global",
        workspace: "",
        title: `\u7528\u6237\u82F1\u6587\u540D\uFF1A${nm}`,
        content: `\u7528\u6237\u5728\u4F1A\u8BAE\u4E0E\u534F\u4F5C\u4E2D\u4F7F\u7528\u7684\u82F1\u6587\u540D/\u79F0\u547C\u4E3A ${nm}\u3002`,
        entities: [nm, "\u7528\u6237\u79F0\u547C"],
        importance: 4,
        reason: "\u4ECE\u5BF9\u8BDD\u4E2D\u8BC6\u522B\u5230\u7528\u6237\u82F1\u6587\u540D/\u4F1A\u8BAE\u79F0\u547C",
        source: "async_heuristic"
      });
    }
  }
  const seen = /* @__PURE__ */ new Set();
  return candidates.filter((c) => {
    const k = `${c.category}::${c.title.toLowerCase()}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, 4);
}
async function distillConversationToInbox(graphStore, inboxStore, { transcriptPath = "", conversationId = "", workspace = "", lastInput = "" } = {}) {
  const config = graphStore.loadConfig();
  const turns = readRecentTranscriptTurns(transcriptPath, { maxTurns: 3 });
  const lastStep = turns.length > 0 ? turns[turns.length - 1].step : 0;
  const turnKey = conversationId ? `${conversationId}::${lastStep}::${String(lastInput || "").slice(0, 32)}` : "";
  if (turnKey && inboxStore.hasDistilledTurn(turnKey)) {
    return { added: [], skipped: "already_distilled" };
  }
  let extracted = null;
  if (config.llm?.enabled) {
    extracted = await distillWithExternalLLM(turns, { workspace, llmConfig: config.llm });
  }
  if (!extracted || extracted.length === 0) {
    extracted = distillLocally(turns, { workspace, lastInput });
  }
  const added = [];
  const maxPending = config.inbox?.maxPending ?? 30;
  for (const cand of extracted) {
    const res = graphStore.enqueuePendingNode(
      {
        category: cand.category,
        scope: cand.scope,
        workspace: cand.workspace,
        title: cand.title,
        content: cand.content,
        entities: cand.entities,
        importance: cand.importance,
        source: cand.source || "async_distill",
        rawSnippet: cand.reason || cand.content
      },
      { maxPending }
    );
    if (res.action === "pending" && res.node) {
      added.push(res.node);
    }
  }
  if (turnKey) inboxStore.markTurnDistilled(turnKey);
  inboxStore.recordHookEvent({
    lastDistillAt: (/* @__PURE__ */ new Date()).toISOString(),
    totalDistilled: (inboxStore.loadHookStatus().totalDistilled || 0) + added.length
  });
  return { added };
}

// src/distill-worker.mjs
function getArg(name) {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : "";
}
async function main() {
  const dataDir = resolveDataDir(process.argv);
  if (!dataDir || !fs4.existsSync(dataDir)) return;
  const transcriptPath = getArg("transcript");
  const conversationId = getArg("conversation-id");
  const workspace = getArg("workspace");
  const lastInput = process.env.MEMGRAPH_LAST_INPUT || "";
  const graphStore = new GraphStore(dataDir);
  const config = graphStore.loadConfig();
  if (!config.enabled || config.asyncDistill === false || config.inbox?.enabled === false) return;
  const inboxStore = new InboxStore(dataDir);
  await distillConversationToInbox(graphStore, inboxStore, {
    transcriptPath,
    conversationId,
    workspace,
    lastInput
  });
}
main().catch(() => {
});
