const EN_STOPWORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'should',
  'can', 'could', 'may', 'might', 'must', 'shall', 'to', 'of', 'in',
  'on', 'at', 'by', 'for', 'with', 'about', 'against', 'between', 'into',
  'through', 'during', 'before', 'after', 'above', 'below', 'from', 'up',
  'down', 'out', 'off', 'over', 'under', 'again', 'further', 'then', 'once',
  'here', 'there', 'when', 'where', 'why', 'how', 'all', 'any', 'both',
  'each', 'few', 'more', 'most', 'other', 'some', 'such', 'no', 'nor',
  'not', 'only', 'own', 'same', 'so', 'than', 'too', 'very', 'and', 'but',
  'if', 'or', 'because', 'as', 'until', 'while', 'this', 'that', 'these',
  'those', 'it', 'its', 'i', 'me', 'my', 'we', 'our', 'you', 'your',
  'please', 'help', 'want', 'need', 'just', 'like',
]);

const ZH_STOPWORDS = new Set([
  '的', '了', '在', '是', '我', '你', '他', '她', '它', '们', '这', '那',
  '和', '与', '或', '也', '都', '就', '把', '被', '让', '给', '对', '从',
  '到', '为', '以', '及', '等', '很', '非常', '一下', '一个', '一些',
  '请', '帮', '帮我', '想要', '希望', '可以', '能够', '如果', '但是',
  '因为', '所以', '然后', '或者', '已经', '现在', '目前', '进行', '使用',
  '设为', '设置', '我的', '这个', '那个', '什么', '怎么', '如何', '吗',
  '呢', '吧', '啊', '哦', '嗯',
]);

/**
 * Bilingual tokenizer tailored for Chinese + English + technical identifiers.
 * Emits normalized Latin/code tokens (with camelCase split) plus CJK unigrams/bigrams.
 */
export function tokenize(text) {
  if (!text || typeof text !== 'string') return [];
  const tokens = [];

  // 1. Extract Latin/numeric/code tokens (including dot/dash/underscore tech names)
  const latinMatches = text.match(/[A-Za-z0-9][A-Za-z0-9._+#/-]{0,40}/g) || [];
  for (const raw of latinMatches) {
    const cleaned = raw.replace(/^[._/-]+|[._/-]+$/g, '');
    if (!cleaned) continue;
    const lower = cleaned.toLowerCase();
    if (lower.length >= 2 && !EN_STOPWORDS.has(lower)) {
      tokens.push(lower);
    }
    // Split camelCase and punctuation parts for richer recall
    const subParts = cleaned
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .split(/[._/\-\s]+/)
      .map((p) => p.toLowerCase())
      .filter((p) => p.length >= 2 && !EN_STOPWORDS.has(p));
    for (const sp of subParts) {
      if (sp !== lower) tokens.push(sp);
    }
  }

  // 2. Extract CJK continuous segments -> bigrams (strong signal) + filtered unigrams
  const cjkSegments = text.match(/[\u4e00-\u9fff]{1,}/g) || [];
  for (const seg of cjkSegments) {
    if (seg.length === 1) {
      if (!ZH_STOPWORDS.has(seg)) tokens.push(seg);
      continue;
    }
    // Emit full short phrases (2-4 chars)
    if (seg.length <= 4 && !ZH_STOPWORDS.has(seg)) {
      tokens.push(seg);
    }
    // Emit sliding bigrams
    for (let i = 0; i < seg.length - 1; i++) {
      const bi = seg.slice(i, i + 2);
      if (!ZH_STOPWORDS.has(bi)) tokens.push(bi);
    }
    // Emit non-stop unigrams (for short technical terms like 图 / 栈 / 键)
    for (let i = 0; i < seg.length; i++) {
      const ch = seg[i];
      if (!ZH_STOPWORDS.has(ch)) tokens.push(ch);
    }
  }

  return tokens;
}

export function uniqueTokenSet(text) {
  return new Set(tokenize(text));
}

export function jaccardSimilarity(textA, textB) {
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

/**
 * Computes BM25 relevance scores across weighted document fields.
 * Each doc: { id, fields: [{ tokens: string[], weight: number }] }
 */
export function computeBM25(queryTokens, docs, { k1 = 1.4, b = 0.7 } = {}) {
  const scores = new Map();
  if (!queryTokens.length || !docs.length) return scores;

  const uniqueQuery = Array.from(new Set(queryTokens));
  const N = docs.length;

  // Build weighted term frequencies and document lengths
  const docTF = new Map();
  const docLen = new Map();
  const df = new Map();
  let totalLen = 0;

  for (const doc of docs) {
    const tf = new Map();
    let len = 0;
    const seenInDoc = new Set();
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
      const denom = f + k1 * (1 - b + (b * dl) / avgdl);
      rawScore += idf * (numer / denom);
    }
    if (rawScore > 0) {
      // Normalize smoothly into (0, 1) using saturation curve
      const normalized = rawScore / (rawScore + 2.6);
      scores.set(doc.id, normalized);
    }
  }

  return scores;
}

export function cosineSimilarity(vecA, vecB) {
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
