import crypto from 'node:crypto';
import { normalizeCategory, normalizeScope, workspaceSlug } from './schema.mjs';
import { cosineSimilarity, jaccardSimilarity, tokenize } from './tokenizer.mjs';

export const CONFLICT_KINDS = {
  replacement: {
    id: 'replacement',
    label: '疑似替代',
    recommendedAction: 'override',
  },
  contradiction: {
    id: 'contradiction',
    label: '正反冲突',
    recommendedAction: 'override',
  },
  near_duplicate: {
    id: 'near_duplicate',
    label: '高度相似',
    recommendedAction: 'merge',
  },
};

const REPLACEMENT_SIGNAL_RE =
  /(?:改用|换成|改为|切换为|切换到|不再使用|不再用|别再用|不要再用|不要用|弃用|替换成|替代|取代|instead\s+of|switch\s+to|switched\s+to|replace\s+.{1,24}\s+with|prefer\s+.{1,24}\s+over|rather\s+than)/i;

const POSITIVE_POLARITY_RE =
  /(?:必须|务必|一律|统一|总是|优先|使用|采用|开启|启用|保留|默认用|强制|always\b|must\b|prefer\b|use\b|enforce\b|default\s+to)/i;

const NEGATIVE_POLARITY_RE =
  /(?:不要|别再|别用|禁止|切忌|千万别|绝不|避免|严禁|禁用|关闭|取消|切勿|never\b|don't\b|do\s+not\b|avoid\b|forbid|ban\b|stop\s+using|disable\b)/i;

/**
 * Curated mutually exclusive preference/tooling groups for zero-API conflict detection.
 * Each group is an array of synonym clusters; matching different clusters across two memories
 * signals a likely replacement or contradiction.
 */
const MUTUALLY_EXCLUSIVE_GROUPS = [
  {
    name: '包管理器',
    clusters: [
      ['npm'],
      ['yarn'],
      ['pnpm'],
      ['bun'],
    ],
  },
  {
    name: '界面主题',
    clusters: [
      ['暗黑模式', '深色模式', '暗色模式', '暗夜模式', 'dark mode', 'dark theme', 'obsidian'],
      ['浅色模式', '亮色模式', '白日模式', '日间模式', 'light mode', 'light theme', 'porcelain'],
    ],
  },
  {
    name: '回复语言',
    clusters: [
      ['中文', '简体中文', '汉语', 'chinese'],
      ['英文', '英语', 'english'],
    ],
  },
  {
    name: '缩进风格',
    clusters: [
      ['tabs', 'tab', '制表符'],
      ['spaces', '空格缩进', '2空格', '4空格'],
    ],
  },
  {
    name: '构建工具',
    clusters: [
      ['webpack'],
      ['vite'],
      ['rspack'],
      ['parcel'],
      ['turbopack'],
    ],
  },
  {
    name: '测试框架',
    clusters: [
      ['jest'],
      ['vitest'],
      ['mocha'],
      ['ava'],
    ],
  },
  {
    name: '前端框架',
    clusters: [
      ['react', 'next.js', 'nextjs'],
      ['vue', 'nuxt'],
      ['svelte', 'sveltekit'],
      ['angular'],
      ['solidjs', 'solid'],
    ],
  },
  {
    name: '样式方案',
    clusters: [
      ['tailwind', 'tailwindcss'],
      ['css modules', 'css-modules'],
      ['styled-components'],
      ['unocss'],
    ],
  },
  {
    name: 'API风格',
    clusters: [
      ['rest', 'restful'],
      ['graphql'],
      ['trpc'],
      ['grpc'],
    ],
  },
  {
    name: '数据库',
    clusters: [
      ['postgres', 'postgresql'],
      ['mysql', 'mariadb'],
      ['sqlite'],
      ['mongodb', 'mongo'],
    ],
  },
  {
    name: '代码检查',
    clusters: [
      ['eslint'],
      ['biome'],
      ['oxlint'],
    ],
  },
];

function containsTerm(lowerText, tokenSet, term) {
  const t = term.toLowerCase();
  if (/^[a-z0-9.+#_-]+$/.test(t) && !t.includes(' ')) {
    return tokenSet.has(t);
  }
  return lowerText.includes(t);
}

function findMatchedExclusiveClusters(text) {
  const lower = String(text || '').toLowerCase();
  const tokenSet = new Set(tokenize(lower));
  const matches = new Map(); // groupName -> Set(clusterIndex)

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

/**
 * Generates a stable short SHA-1 fingerprint for normalized memory text
 * so dismissed candidates won't be re-captured repeatedly.
 */
export function normalizeFingerprint(text) {
  const normalized = String(text || '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .trim();
  if (!normalized) return '';
  return crypto.createHash('sha1').update(normalized).digest('hex').slice(0, 12);
}

function isScopeCompatible(candScope, candWsSlug, nodeScope, nodeWsSlug, hasSharedEntity, hasExclusiveMismatch) {
  if (candScope === 'project' && nodeScope === 'project') {
    if (!candWsSlug || !nodeWsSlug) return candWsSlug === nodeWsSlug;
    return candWsSlug === nodeWsSlug;
  }
  if (candScope === 'global' && nodeScope === 'global') {
    return true;
  }
  // Cross-scope (global vs project): only flag if there is an explicit entity overlap or exclusive mismatch
  return hasSharedEntity || hasExclusiveMismatch;
}

/**
 * Zero-API conflict & near-duplicate detector (with optional cosine embedding boost).
 * Returns ranked conflict candidates with human-readable reasons and recommended action.
 */
export function detectConflicts(
  graph,
  candidate,
  { embedding = null, maxResults = 3, minScore = 0.42 } = {}
) {
  if (!graph || !Array.isArray(graph.nodes) || !candidate) return [];

  const candTitle = String(candidate.title || '').trim();
  const candContent = String(candidate.content || '').trim();
  const candText = `${candTitle} ${candContent}`.trim();
  if (!candText) return [];

  const candCat = normalizeCategory(candidate.category);
  const candScope = normalizeScope(candidate.scope, candidate.workspace);
  const candWsSlug = workspaceSlug(candidate.workspace || '');
  const candEntities = new Set(
    (Array.isArray(candidate.entities) ? candidate.entities : [])
      .map((e) => String(e).trim().toLowerCase())
      .filter((e) => e.length >= 2)
  );
  const candHasReplacement = REPLACEMENT_SIGNAL_RE.test(candText);
  const candHasNeg = NEGATIVE_POLARITY_RE.test(candText);
  const candHasPos = POSITIVE_POLARITY_RE.test(candText);
  const candExcl = findMatchedExclusiveClusters(candText);
  const candEmbedding = Array.isArray(embedding) && embedding.length > 0
    ? embedding
    : Array.isArray(candidate.embedding) && candidate.embedding.length > 0
    ? candidate.embedding
    : null;

  const results = [];

  for (const node of graph.nodes) {
    if (node.status !== 'active') continue;
    if (candidate.id && node.id === candidate.id) continue;

    const nodeText = `${node.title || ''} ${node.content || ''}`.trim();
    if (!nodeText) continue;

    const nodeScope = node.scope || (node.workspace ? 'project' : 'global');
    const nodeWsSlug = workspaceSlug(node.workspace || '');
    const nodeEntities = (node.entities || [])
      .map((e) => String(e).trim().toLowerCase())
      .filter((e) => e.length >= 2);
    const sharedEntities = nodeEntities.filter((e) => candEntities.has(e));

    // Check mutually exclusive preference/tool clusters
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

    if (
      !isScopeCompatible(
        candScope,
        candWsSlug,
        nodeScope,
        nodeWsSlug,
        sharedEntities.length > 0,
        exclusiveMismatches.length > 0
      )
    ) {
      continue;
    }

    const lexicalSim = jaccardSimilarity(candText, nodeText);
    const semanticSim =
      candEmbedding && Array.isArray(node.embedding) && node.embedding.length > 0
        ? cosineSimilarity(candEmbedding, node.embedding)
        : 0;
    const sameCategory = candCat === node.category;
    const isCorrectionPair =
      candCat === 'correction' || node.category === 'correction';

    const nodeHasNeg = NEGATIVE_POLARITY_RE.test(nodeText);
    const nodeHasPos = POSITIVE_POLARITY_RE.test(nodeText);
    const polarityFlip =
      (candHasNeg && nodeHasPos && !nodeHasNeg) ||
      (nodeHasNeg && candHasPos && !candHasNeg);

    let kind = null;
    let score = 0;
    const reasons = [];

    // 1. Replacement detection (explicit replacement language or mutually exclusive tooling/style switch)
    if (
      exclusiveMismatches.length > 0 &&
      (sameCategory || isCorrectionPair || sharedEntities.length > 0 || lexicalSim >= 0.14 || candHasReplacement)
    ) {
      const mm = exclusiveMismatches[0];
      kind = 'replacement';
      score = 0.72 + Math.min(0.2, lexicalSim * 0.4) + (candHasReplacement ? 0.08 : 0);
      reasons.push(`互斥${mm.groupName}: ${mm.oldTerm} -> ${mm.newTerm}`);
      if (candHasReplacement) reasons.push('检测到替换/变更指令');
    } else if (
      candHasReplacement &&
      (sharedEntities.length > 0 || lexicalSim >= 0.22 || semanticSim >= 0.72)
    ) {
      kind = 'replacement';
      score =
        0.54 +
        Math.min(0.22, sharedEntities.length * 0.14) +
        Math.min(0.2, Math.max(lexicalSim, semanticSim * 0.8) * 0.35);
      reasons.push('检测到替换/变更指令');
      if (sharedEntities.length > 0) {
        reasons.push(`共享实体: ${sharedEntities.slice(0, 2).join(', ')}`);
      }
    }

    // 2. Polarity contradiction (e.g. "统一使用 X" vs "不要使用 X")
    if (
      !kind &&
      polarityFlip &&
      (sharedEntities.length > 0 || lexicalSim >= 0.25 || semanticSim >= 0.72)
    ) {
      kind = 'contradiction';
      score =
        0.56 +
        Math.min(0.22, sharedEntities.length * 0.14) +
        Math.min(0.2, Math.max(lexicalSim, semanticSim * 0.8) * 0.35);
      reasons.push('正反约束极性相反');
      if (sharedEntities.length > 0) {
        reasons.push(`共享实体: ${sharedEntities.slice(0, 2).join(', ')}`);
      }
    }

    // 3. Near duplicate (high similarity below auto-dedup threshold)
    if (!kind) {
      const combinedSim = semanticSim > 0 ? Math.max(lexicalSim, semanticSim * 0.92) : lexicalSim;
      if (
        (sameCategory && combinedSim >= 0.40) ||
        combinedSim >= 0.56 ||
        (sameCategory && sharedEntities.length >= 2 && lexicalSim >= 0.28)
      ) {
        kind = 'near_duplicate';
        score = Math.min(0.95, 0.36 + combinedSim * 0.62 + Math.min(0.12, sharedEntities.length * 0.06));
        if (semanticSim >= 0.78) {
          reasons.push(`语义高度相似 (${Math.round(semanticSim * 100)}%)`);
        } else {
          reasons.push(`内容高度相似 (${Math.round(lexicalSim * 100)}%)`);
        }
        if (sharedEntities.length > 0) {
          reasons.push(`共享实体: ${sharedEntities.slice(0, 2).join(', ')}`);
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
        targetWorkspace: node.workspace || '',
        kind,
        kindLabel: meta.label,
        recommendedAction: meta.recommendedAction,
        score: Number(Math.min(0.99, score).toFixed(3)),
        reasons: reasons.slice(0, 3),
      });
    }
  }

  return results
    .sort((a, b) => b.score - a.score)
    .slice(0, maxResults);
}
