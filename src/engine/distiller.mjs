import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanUserMessage, extractHighSignalMemories } from './auto-capture.mjs';
import { parseMemoryLocally } from './external-ai.mjs';
import { normalizeCategory, normalizeScope, normalizeWorkspace } from './schema.mjs';

const IMPLICIT_PREF_PATTERNS = [
  {
    re: /(?:叫我|我是|英文名(?:叫|是)?|称呼我)\s*([A-Za-z][A-Za-z0-9_-]{1,18}|[\u4e00-\u9fff]{2,8})/i,
    category: 'user',
    scope: 'global',
    importance: 4,
    build: (m) => ({
      title: `用户称呼：${m[1]}`,
      content: `用户偏好/常用称呼为 ${m[1]}。`,
      entities: [m[1], '称呼'],
      reason: '从对话中识别到用户称呼信息',
    }),
  },
  {
    re: /(eli5|先(?:和我|给我)?说明.{1,16}(?:分析法|方法|思路|步骤).{0,16}(?:再|并)|要用我看得懂的(?:文字|话|语言)|用大白话|通俗易懂地解释)/i,
    category: 'workflow',
    scope: 'global',
    importance: 4,
    build: (m, sent) => ({
      title: '分析方法前置 + ELI5 通俗表达偏好',
      content: `执行深度分析或复杂汇报时，偏好先说明分析框架/方法，并用通俗易懂（ELI5 / 看得懂的大白话）方式表达（原句：「${sent.slice(0, 90)}」）。`,
      entities: ['ELI5', '分析方法', '通俗表达', '沟通偏好'],
      reason: '从对话中识别到稳定的协作与解释风格偏好',
    }),
  },
  {
    re: /(一份客观中立.{0,12}一份不留情面|客观中立.{0,8}不留情面|双视角|多视角.{0,10}剖析)/i,
    category: 'workflow',
    scope: 'global',
    importance: 4,
    build: (m, sent) => ({
      title: '个人复盘/剖析偏好双视角输出',
      content: `进行个人剖析或深度复盘时，偏好同时提供「客观中立版」与「不留情面直击短板版」双视角输出（原句：「${sent.slice(0, 90)}」）。`,
      entities: ['个人剖析', '双视角复盘', '沟通偏好'],
      reason: '从对话中识别到复盘/反馈输出风格偏好',
    }),
  },
];

/**
 * Extracts recent user & assistant exchanges from an Antigravity transcript.jsonl file.
 * Collapses multi-step tool-loop PLANNER_RESPONSE entries so intermediate tool steps
 * never evict actual USER_INPUT messages.
 */
export function readRecentTranscriptTurns(transcriptPath, { maxTurns = 4 } = {}) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return [];
  let raw = '';
  try {
    raw = fs.readFileSync(transcriptPath, 'utf8');
  } catch {
    return [];
  }

  const turns = [];
  let currentTurn = null;

  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line);
      if (obj.type === 'USER_INPUT' && obj.source === 'USER_EXPLICIT') {
        const cleaned = cleanUserMessage(obj.content || '');
        if (cleaned) {
          if (currentTurn) turns.push(currentTurn);
          currentTurn = {
            user: { role: 'user', step: obj.step_index ?? 0, text: cleaned.slice(0, 1200) },
            assistant: null,
          };
        }
      } else if (obj.type === 'PLANNER_RESPONSE' && typeof obj.content === 'string' && obj.content.trim()) {
        const reply = { role: 'assistant', step: obj.step_index ?? 0, text: obj.content.trim().slice(0, 1400) };
        if (currentTurn) {
          // Keep the latest assistant response in this turn (the final answer to the user)
          currentTurn.assistant = reply;
        }
      }
    } catch {
      // Skip malformed line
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

/**
 * Calls optional external LLM (Ollama / OpenAI-compatible local Qwen4 / OpenAI / Gemini)
 * to distill 0..3 durable personal or project memories from a finished turn.
 */
async function distillWithExternalLLM(turns, { workspace = '', llmConfig }) {
  if (!llmConfig?.enabled || !turns.length) return null;

  const dialogue = turns
    .map((t) => `[${t.role === 'user' ? 'User' : 'Assistant'}]\n${t.text}`)
    .join('\n\n');

  const systemPrompt = [
    'You are a high-precision memory distiller for an AI coding & productivity assistant.',
    'Analyze the recent conversation snippet and extract ONLY durable, reusable long-term memories (0 to 3 items).',
    'STRICTLY IGNORE: one-off task requests, transient bugs, small talk, secrets/API keys/passwords.',
    'Extract ONLY: user identity/name/role (user), recurring workflow/style preferences (workflow), persistent project architecture/rules (project), or explicit corrections/guardrails (correction).',
    `Current workspace (if project-specific): ${workspace || '(none - default to global)'}`,
    'Return ONLY valid JSON: {"memories":[{"category":"user|workflow|project|correction","scope":"global|project","title":"concise <=20 chars","content":"clear standalone fact/rule","entities":["tag1","tag2"],"importance":3-5,"reason":"brief reason"}]}',
  ].join('\n');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);

  try {
    let rawJson = '';
    const provider = llmConfig.provider || 'ollama';
    const baseUrl = String(llmConfig.baseUrl || '').replace(/\/+$/, '');

    if (provider === 'ollama') {
      const res = await fetch(`${baseUrl || 'http://localhost:11434'}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: llmConfig.model || 'qwen2.5:7b',
          format: 'json',
          stream: false,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: dialogue },
          ],
        }),
        signal: controller.signal,
      });
      if (res.ok) {
        const data = await res.json();
        rawJson = data.message?.content || '';
      }
    } else if (provider === 'openai') {
      const headers = { 'Content-Type': 'application/json' };
      if (llmConfig.apiKey) headers.Authorization = `Bearer ${llmConfig.apiKey}`;
      const res = await fetch(`${baseUrl || 'https://api.openai.com/v1'}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: llmConfig.model || 'gpt-4o-mini',
          temperature: 0.2,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: dialogue },
          ],
        }),
        signal: controller.signal,
      });
      if (res.ok) {
        const data = await res.json();
        rawJson = data.choices?.[0]?.message?.content || '';
      }
    } else if (provider === 'gemini') {
      const m = llmConfig.model || 'gemini-2.0-flash';
      const root = baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
      const res = await fetch(
        `${root}/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(llmConfig.apiKey || '')}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: `${systemPrompt}\n\n${dialogue}` }] }],
            generationConfig: { responseMimeType: 'application/json' },
          }),
          signal: controller.signal,
        }
      );
      if (res.ok) {
        const data = await res.json();
        rawJson = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
      }
    }

    if (!rawJson) return null;
    // Strip optional <think>...</think> tags from reasoning models like Qwen4
    const cleaned = rawJson
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/^```json\s*/i, '')
      .replace(/```\s*$/, '')
      .trim();
    const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]);
    const list = Array.isArray(parsed.memories) ? parsed.memories : [];
    return list.slice(0, 3).map((m) => ({
      category: normalizeCategory(m.category),
      scope: normalizeScope(m.scope, m.scope === 'project' ? workspace : ''),
      workspace: m.scope === 'project' ? normalizeWorkspace(workspace) : '',
      title: String(m.title || '').trim().slice(0, 32),
      content: String(m.content || '').trim(),
      entities: Array.isArray(m.entities) ? m.entities.map((e) => String(e).trim()).filter(Boolean) : [],
      importance: Math.min(5, Math.max(1, Number(m.importance || 4))),
      reason: String(m.reason || '外部/本地 LLM 异步蒸馏提炼').trim(),
      source: 'async_llm',
    }));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Zero-API local distiller combining explicit directives + implicit user/workflow signals.
 */
export function distillLocally(turns, { workspace = '', lastInput = '' } = {}) {
  const candidates = [];
  const userTexts = [
    ...turns.filter((t) => t.role === 'user').map((t) => t.text),
    ...(lastInput ? [cleanUserMessage(lastInput)] : []),
  ].filter(Boolean);

  const uniqueTexts = Array.from(new Set(userTexts));

  for (const text of uniqueTexts) {
    // 1. Explicit high-signal directives
    const explicit = extractHighSignalMemories(text, { workspace, maxItems: 2 });
    for (const item of explicit) {
      candidates.push({
        ...item,
        reason: '自动识别到显式规则/偏好/纠正指令',
        source: 'async_heuristic',
      });
    }

    // 2. Implicit profile & workflow preferences (e.g. name, ELI5, dual-perspective review)
    for (const rule of IMPLICIT_PREF_PATTERNS) {
      const m = text.match(rule.re);
      if (m) {
        const built = rule.build(m, text);
        candidates.push({
          category: rule.category,
          scope: rule.scope,
          workspace: rule.scope === 'project' ? normalizeWorkspace(workspace) : '',
          importance: rule.importance,
          ...built,
          source: 'async_heuristic',
        });
      }
    }

    // 3. Standalone short name declaration like "kevin，可以加MBTI..."
    const namePrefix = text.match(/^([A-Za-z][A-Za-z0-9_-]{2,14})[，,]\s*(?:可以|帮我|请|加|分析)/);
    if (namePrefix && !/^(ok|yes|no|hi|hello|pls|please|thanks|git|npm|node|qwen|mcp)$/i.test(namePrefix[1])) {
      const nm = namePrefix[1];
      candidates.push({
        category: 'user',
        scope: 'global',
        workspace: '',
        title: `用户英文名：${nm}`,
        content: `用户在会议与协作中使用的英文名/称呼为 ${nm}。`,
        entities: [nm, '用户称呼'],
        importance: 4,
        reason: '从对话中识别到用户英文名/会议称呼',
        source: 'async_heuristic',
      });
    }
  }

  // Deduplicate by title within this batch
  const seen = new Set();
  return candidates.filter((c) => {
    const k = `${c.category}::${c.title.toLowerCase()}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, 4);
}

/**
 * Full distillation pipeline for one conversation turn: tries configured LLM first, falls back to local distiller,
 * and enqueues resulting candidates into InboxStore.
 */
export async function distillConversationToInbox(
  graphStore,
  inboxStore,
  { transcriptPath = '', conversationId = '', workspace = '', lastInput = '' } = {}
) {
  const config = graphStore.loadConfig();
  const turns = readRecentTranscriptTurns(transcriptPath, { maxTurns: 3 });

  const lastStep = turns.length > 0 ? turns[turns.length - 1].step : 0;
  const turnKey = conversationId
    ? `${conversationId}::${lastStep}::${String(lastInput || '').slice(0, 32)}`
    : '';
  if (turnKey && inboxStore.hasDistilledTurn(turnKey)) {
    return { added: [], skipped: 'already_distilled' };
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
        source: cand.source || 'async_distill',
        rawSnippet: cand.reason || cand.content,
      },
      { maxPending }
    );
    if (res.action === 'pending' && res.node) {
      added.push(res.node);
    }
  }

  if (turnKey) inboxStore.markTurnDistilled(turnKey);
  inboxStore.recordHookEvent({
    lastDistillAt: new Date().toISOString(),
    totalDistilled: (inboxStore.loadHookStatus().totalDistilled || 0) + added.length,
  });

  return { added };
}

/**
 * Scans recent Antigravity brain conversations (e.g. last 10) and distills new candidates into Inbox.
 */
export async function distillRecentSessionsToInbox(
  graphStore,
  inboxStore,
  nativeSync,
  { homeDir = process.env.MEMGRAPH_HOME_DIR || os.homedir(), maxConversations = 12, excludeConvId = '' } = {}
) {
  const brainDir = path.join(homeDir, '.gemini', 'antigravity', 'brain');
  if (!fs.existsSync(brainDir)) return { scanned: 0, added: [] };

  const projects = nativeSync ? nativeSync.getProjects() : [];
  const convs = [];
  for (const d of fs.readdirSync(brainDir)) {
    if (excludeConvId && d === excludeConvId) continue;
    const tPath = path.join(brainDir, d, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(tPath)) continue;
    try {
      convs.push({ id: d, tPath, mtimeMs: fs.statSync(tPath).mtimeMs });
    } catch {
      // Ignore
    }
  }
  convs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const targets = convs.slice(0, maxConversations);

  const allAdded = [];
  for (const c of targets) {
    let inferredWs = '';
    try {
      const lower = fs.readFileSync(c.tPath, 'utf8').toLowerCase().replace(/\\/g, '/');
      for (const p of projects) {
        if (lower.includes(p.path.toLowerCase())) {
          inferredWs = p.path;
          break;
        }
      }
    } catch {
      // Ignore
    }

    const res = await distillConversationToInbox(graphStore, inboxStore, {
      transcriptPath: c.tPath,
      conversationId: c.id,
      workspace: inferredWs,
    });
    if (res.added?.length) allAdded.push(...res.added);
  }

  return { scanned: targets.length, added: allAdded };
}
