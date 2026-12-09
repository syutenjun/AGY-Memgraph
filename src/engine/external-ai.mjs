import { normalizeCategory, normalizeRelation } from './schema.mjs';

const CORRECTION_RE =
  /(不要|别再|禁止|切忌|千万别|以后别|纠正|修正|错了|不应该|务必不要|避免|改用|必须先|never\b|don't\b|do not\b|stop\s+doing|avoid\b|correction:|instead\s+of)/i;
const WORKFLOW_RE =
  /(工作流|流程|习惯|偏好|风格|规范|模板|每次|总是|优先|回复用|回答用|代码风格|提交信息|commit|lint|test|workflow|prefer|style|convention|always\s+use|format)/i;
const PROJECT_RE =
  /(项目|仓库|代码库|目录|架构|技术栈|依赖|部署|编译|构建|接口|数据库|分支|project|repo|repository|workspace|stack|build|deploy|architecture|codebase)/i;
const USER_RE =
  /(我是|我的职业|我的角色|我的身份|职业设为|叫我|称呼|擅长|负责|目标|背景|我从事|i am\b|my role|my job|my name|career|consultant|engineer|designer)/i;

/**
 * Zero-API bilingual heuristic extractor for quick-add sentences.
 */
export function parseMemoryLocally(rawText, { defaultCategory = null, workspace = '' } = {}) {
  const text = String(rawText || '').trim();
  if (!text) {
    throw new Error('Input text is empty.');
  }

  // 1. Category inference (correction > project > workflow > user)
  let category;
  if (defaultCategory && defaultCategory !== 'auto') {
    category = normalizeCategory(defaultCategory);
  } else if (CORRECTION_RE.test(text)) {
    category = 'correction';
  } else if (USER_RE.test(text)) {
    category = 'user';
  } else if (PROJECT_RE.test(text)) {
    category = 'project';
  } else if (WORKFLOW_RE.test(text)) {
    category = 'workflow';
  } else if (workspace) {
    category = 'project';
  } else {
    category = 'user';
  }

  // 2. Entity extraction (quoted phrases + technical identifiers + concise noun chunks)
  const entities = new Set();

  // Quoted Chinese/English terms
  for (const m of text.matchAll(/[「『“"']([^「」『』“”"']{2,24})[」』”"']/g)) {
    entities.add(m[1].trim());
  }

  // Technical words / CamelCase / product names / extensions
  for (const m of text.matchAll(/\b([A-Za-z][A-Za-z0-9.+#_-]{1,28})\b/g)) {
    const word = m[1];
    if (!/^(the|and|for|with|that|this|from|have|will|not|but|use|set|my|our)$/i.test(word)) {
      entities.add(word);
    }
  }

  // Common role/domain phrases in Chinese
  for (const m of text.matchAll(
    /(前端顾问|前端工程师|后端工程师|全栈工程师|产品经理|设计师|架构师|知识图谱|个人记忆|工作流|暗黑模式|浅色模式|中文回复|代码审查|单元测试|自动化)/g
  )) {
    entities.add(m[1]);
  }

  // Extract pattern: 将我的X设为Y -> entity X, Y
  const setMatch = text.match(/将(?:我的)?([\u4e00-\u9fffA-Za-z0-9]{1,10})(?:设为|改为|设置为)([\u4e00-\u9fffA-Za-z0-9]{2,18})/);
  if (setMatch) {
    entities.add(setMatch[1]);
    entities.add(setMatch[2]);
  }

  // 3. Clean concise title
  let title = '';
  if (setMatch) {
    title = `${setMatch[1]}：${setMatch[2]}`;
  } else {
    const cleaned = text
      .replace(/^(记住|请记住|记录一下|帮我记住|注意|以后|remember|note)[:：，,\s]*/i, '')
      .split(/[。！？!?\n]/)[0]
      .trim();
    title = cleaned.length <= 20 ? cleaned : `${cleaned.slice(0, 19)}…`;
  }

  return {
    category,
    title: title || text.slice(0, 20),
    content: text,
    entities: Array.from(entities).slice(0, 8),
    workspace: category === 'project' ? workspace : '',
    importance: category === 'correction' ? 5 : category === 'user' ? 4 : 3,
    relations: [],
  };
}

/**
 * Optional external Embedding API caller (Ollama / OpenAI-compatible / Gemini).
 * Fails softly (returns null) so local Graph RAG never breaks.
 */
export async function computeExternalEmbedding(text, embeddingConfig) {
  if (!embeddingConfig?.enabled || !text?.trim()) return null;
  const provider = embeddingConfig.provider || 'ollama';
  const baseUrl = String(embeddingConfig.baseUrl || '').replace(/\/+$/, '');
  const model = embeddingConfig.model || '';
  const apiKey = embeddingConfig.apiKey || '';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    if (provider === 'ollama') {
      const url = `${baseUrl || 'http://localhost:11434'}/api/embed`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: model || 'nomic-embed-text', input: text }),
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (Array.isArray(data.embeddings?.[0])) return data.embeddings[0];
      if (Array.isArray(data.embedding)) return data.embedding;
      return null;
    }

    if (provider === 'openai') {
      const url = `${baseUrl || 'https://api.openai.com/v1'}/embeddings`;
      const headers = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: model || 'text-embedding-3-small', input: text }),
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data.data?.[0]?.embedding || null;
    }

    if (provider === 'gemini') {
      const m = model || 'text-embedding-004';
      const root = baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
      const url = `${root}/models/${encodeURIComponent(m)}:embedContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: `models/${m}`,
          content: { parts: [{ text }] },
        }),
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data.embedding?.values || null;
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
  return null;
}

/**
 * Optional external LLM structured extractor (Ollama / OpenAI-compatible / Gemini).
 * Falls back to parseMemoryLocally on any failure.
 */
export async function extractMemorySmart(rawText, config, { defaultCategory = null, workspace = '' } = {}) {
  const fallback = parseMemoryLocally(rawText, { defaultCategory, workspace });
  const llm = config?.llm;
  if (!llm?.enabled) return fallback;

  const systemPrompt =
    'Extract a structured personal memory JSON object from the user statement. Return ONLY valid JSON with keys: ' +
    '{"category":"workflow|user|project|correction","title":"<=18 chars concise title","content":"clear normalized fact","entities":["entity1"],"importance":1-5,"relations":[{"targetTitle":"optional existing concept","relation":"relates_to|uses|prefers|belongs_to|depends_on|overrides|fixes"}]}.';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);

  try {
    let rawJsonText = '';
    const provider = llm.provider || 'ollama';
    const baseUrl = String(llm.baseUrl || '').replace(/\/+$/, '');

    if (provider === 'ollama') {
      const res = await fetch(`${baseUrl || 'http://localhost:11434'}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: llm.model || 'qwen2.5:7b',
          format: 'json',
          stream: false,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: rawText },
          ],
        }),
        signal: controller.signal,
      });
      if (res.ok) {
        const data = await res.json();
        rawJsonText = data.message?.content || '';
      }
    } else if (provider === 'openai') {
      const headers = { 'Content-Type': 'application/json' };
      if (llm.apiKey) headers.Authorization = `Bearer ${llm.apiKey}`;
      const res = await fetch(`${baseUrl || 'https://api.openai.com/v1'}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: llm.model || 'gpt-4o-mini',
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: rawText },
          ],
        }),
        signal: controller.signal,
      });
      if (res.ok) {
        const data = await res.json();
        rawJsonText = data.choices?.[0]?.message?.content || '';
      }
    } else if (provider === 'gemini') {
      const m = llm.model || 'gemini-2.0-flash';
      const root = baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
      const res = await fetch(
        `${root}/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(llm.apiKey || '')}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: `${systemPrompt}\n\nUser: ${rawText}` }] }],
            generationConfig: { responseMimeType: 'application/json' },
          }),
          signal: controller.signal,
        }
      );
      if (res.ok) {
        const data = await res.json();
        rawJsonText = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
      }
    }

    if (!rawJsonText) return fallback;
    const cleaned = rawJsonText.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
    const parsed = JSON.parse(cleaned);

    return {
      category:
        defaultCategory && defaultCategory !== 'auto'
          ? normalizeCategory(defaultCategory)
          : normalizeCategory(parsed.category || fallback.category),
      title: String(parsed.title || fallback.title).trim().slice(0, 32),
      content: String(parsed.content || fallback.content).trim(),
      entities: Array.isArray(parsed.entities)
        ? Array.from(new Set([...parsed.entities.map((x) => String(x).trim()), ...fallback.entities])).slice(0, 10)
        : fallback.entities,
      workspace: workspace || fallback.workspace,
      importance: Math.min(5, Math.max(1, Number(parsed.importance || fallback.importance))),
      relations: Array.isArray(parsed.relations)
        ? parsed.relations.map((r) => ({
            targetTitle: String(r.targetTitle || '').trim(),
            relation: normalizeRelation(r.relation),
          }))
        : [],
    };
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}
