import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseMemoryLocally } from './external-ai.mjs';
import { normalizeWorkspace } from './schema.mjs';
import { jaccardSimilarity } from './tokenizer.mjs';
import { normalizeFingerprint } from './conflict-detector.mjs';

const SECRET_RE =
  /(sk-[a-z0-9]{16,}|ghp_[a-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|api[_-]?key\s*[:=]|password\s*[:=]|secret\s*[:=]|bearer\s+[a-z0-9._-]{16,}|-----BEGIN\s+[A-Z ]*PRIVATE KEY-----)/i;

const TRANSIENT_NOISE_RE =
  /(帮我看|看一下|帮我查|查一下|为什么|怎么回事|报错|出错了|刚才|刚刚|这份|这个文件|这个ppt|这张图|这张截图|提取一下|总结一下|分析一下|写一个|生成一个|运行一下|跑一下|打开一下|测试一下|谢谢|好的|继续|可以吗|懂我意思|能帮我)/i;

const CORRECTION_SIGNAL_RE =
  /((?:以后|下次|之后|今后|永远|务必|千万|绝对|切忌|统一|一律)(?:不要|别再|别|避免|禁止|必须|都要|优先|改用|改为|换成|先)|(?:记住|请记住|记下来|牢记|切记)[:：，,\s]?|不要再.{1,24}|别再.{1,24}|千万别.{1,24}|禁止.{2,24}|不要用.{1,16}(?:改用|换成|而是)|\b(?:never|from now on|remember to|always use|do not ever|don't ever|prefer .+ over)\b)/i;

const USER_PROFILE_SIGNAL_RE =
  /((?:我是做|我是一个|我是一名|我的职业是|我的角色是|我目前负责|我主要负责|我平时主要|我擅长|将我的.{1,8}(?:设为|改为|设置为)|以后叫我|可以叫我|称呼我为)|\b(?:i am a |my role is |my profession is |i work as |call me )\b)/i;

const WORKFLOW_SIGNAL_RE =
  /((?:我习惯|我偏好|我喜欢用|回复(?:请|要|尽量|一律|统一)|回答(?:请|要|尽量|一律|统一)|输出(?:请|要|尽量|统一)|写作风格|代码风格|工作流(?:偏好|要求|固定)|汇报风格|每次.{1,12}(?:都要|先|必须|统一))|\b(?:my workflow|my style|always respond|prefer concise|output format)\b)/i;

const PROJECT_SIGNAL_RE =
  /((?:这个项目|本项目|当前项目|这个仓库|该仓库|该项目)(?:使用|采用|基于|是做|主要|要求|不能|必须|构建|编译|部署|技术栈|架构))/i;

export function cleanUserMessage(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let text = raw;
  const reqMatch = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (reqMatch) text = reqMatch[1];

  // Strip code blocks, attachment tags, mentions, URLs
  text = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[(?:Image|Document|File|Audio|Video)\s*#\d+[^\]]*\]/gi, ' ')
    .replace(/@\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\r/g, '\n')
    .trim();
  return text;
}

function splitCandidateSentences(text) {
  return text
    .split(/[\n。！？!?；;]+/)
    .map((s) => s.replace(/^[-*•\d.)、\s]+/, '').trim())
    .filter((s) => s.length >= 8 && s.length <= 200);
}

/**
 * Extracts ONLY high-signal, durable personal/project memories from a user message.
 * Designed for high precision (zero casual-chat spam).
 */
export function extractHighSignalMemories(rawText, { workspace = '', maxItems = 2 } = {}) {
  const cleaned = cleanUserMessage(rawText);
  if (!cleaned || cleaned.length < 8 || cleaned.length > 900) return [];
  if (SECRET_RE.test(cleaned)) return [];
  // Skip pasted multi-section Markdown documents/specs
  if ((cleaned.match(/^#{1,4}\s+/gm) || []).length >= 2) return [];

  const sentences = splitCandidateSentences(cleaned);
  const results = [];

  for (const sent of sentences) {
    if (results.length >= maxItems) break;
    if (SECRET_RE.test(sent)) continue;
    // Skip Markdown headings or fragments from pasted docs
    if (/^#{1,6}\s/.test(sent) || /\*\*[^*]*$/.test(sent) || /^[^*]*\*\*/.test(sent)) continue;
    // Skip pure questions
    if (/[？?]\s*$/.test(sent) && !CORRECTION_SIGNAL_RE.test(sent)) continue;

    let detectedCat = null;
    let importance = 4;

    if (CORRECTION_SIGNAL_RE.test(sent)) {
      detectedCat = 'correction';
      importance = 5;
    } else if (USER_PROFILE_SIGNAL_RE.test(sent)) {
      detectedCat = 'user';
      importance = 4;
    } else if (PROJECT_SIGNAL_RE.test(sent)) {
      detectedCat = 'project';
      importance = 4;
    } else if (WORKFLOW_SIGNAL_RE.test(sent)) {
      detectedCat = 'workflow';
      importance = 4;
    } else {
      continue;
    }

    // Reject sentences that are primarily one-off task/debug requests unless it's a strong correction/profile
    if (
      TRANSIENT_NOISE_RE.test(sent) &&
      detectedCat !== 'user' &&
      !/(以后|下次|永远|记住|每次|一律|统一|绝不|千万别)/.test(sent)
    ) {
      continue;
    }

    const parsed = parseMemoryLocally(sent, {
      defaultCategory: detectedCat,
      workspace,
    });

    const isProjectScoped =
      Boolean(normalizeWorkspace(workspace)) &&
      (detectedCat === 'project' ||
        /(这个项目|本项目|当前项目|这个仓库|该仓库|该项目)/.test(sent));

    results.push({
      category: detectedCat,
      scope: isProjectScoped ? 'project' : 'global',
      workspace: isProjectScoped ? normalizeWorkspace(workspace) : '',
      title: parsed.title,
      content: sent,
      entities: parsed.entities,
      importance,
    });
  }

  return results;
}

/**
 * Captures high-signal memories from a finished turn into GraphStore (with dedup & inbox routing).
 */
export function captureFromTurn(
  store,
  nativeSync,
  { userInput = '', workspace = '', source = 'auto_hook', routeToInbox = null } = {}
) {
  const candidates = extractHighSignalMemories(userInput, { workspace, maxItems: 2 });
  if (candidates.length === 0) return { captured: [], pending: [], routedToInbox: false };

  const config = store.loadConfig();
  const useInbox =
    typeof routeToInbox === 'boolean'
      ? routeToInbox
      : Boolean(config.inbox?.enabled && config.inbox?.routeAutoCapture);

  const graph = store.loadGraph();
  const dismissedSet = new Set(Array.isArray(graph.dismissedHashes) ? graph.dismissedHashes : []);
  const existingTexts = graph.nodes
    .filter((n) => n.status === 'active' || n.status === 'pending')
    .map((n) => `${n.title} ${n.content}`);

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
          rawSnippet: item.content,
        },
        { maxPending: config.inbox?.maxPending || 30 }
      );
      if (res.action === 'pending' && res.node) {
        existingTexts.push(candidateStr);
        pending.push(res.node);
      }
    } else {
      const res = store.upsertNode({
        ...item,
        source,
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

/**
 * Cold-start bootstrap: scans Antigravity's local brain transcripts (~/.gemini/antigravity/brain/)
 * to extract high-signal durable user preferences, workflows, project rules, and corrections.
 */
export function bootstrapFromHistory(
  store,
  nativeSync,
  {
    homeDir = process.env.MEMGRAPH_HOME_DIR || os.homedir(),
    maxConversations = 80,
    maxNewNodes = 20,
    routeToInbox = null,
  } = {}
) {
  const brainDir = path.join(homeDir, '.gemini', 'antigravity', 'brain');
  if (!fs.existsSync(brainDir)) {
    return {
      scannedConversations: 0,
      scannedMessages: 0,
      created: [],
      pending: [],
      routedToInbox: false,
      skippedDuplicates: 0,
    };
  }

  const config = store.loadConfig();
  const useInbox =
    typeof routeToInbox === 'boolean'
      ? routeToInbox
      : Boolean(config.inbox?.enabled && config.inbox?.routeBootstrap);

  const projects = nativeSync ? nativeSync.getProjects() : [];
  const projectMatchers = projects
    .map((p) => ({
      path: p.path,
      name: p.name.toLowerCase(),
      slug: path.basename(p.path).toLowerCase(),
    }))
    .filter((p) => p.slug.length >= 2);

  // Collect transcripts sorted newest first
  const convFiles = [];
  for (const dir of fs.readdirSync(brainDir)) {
    const tPath = path.join(brainDir, dir, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(tPath)) continue;
    try {
      const stat = fs.statSync(tPath);
      convFiles.push({ convId: dir, tPath, mtimeMs: stat.mtimeMs });
    } catch {
      // Ignore unreadable files
    }
  }
  convFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const targets = convFiles.slice(0, maxConversations);

  const existingGraph = store.loadGraph();
  const dismissedSet = new Set(
    Array.isArray(existingGraph.dismissedHashes) ? existingGraph.dismissedHashes : []
  );
  const seenTexts = existingGraph.nodes
    .filter((n) => n.status === 'active' || n.status === 'pending')
    .map((n) => `${n.title} ${n.content}`);

  let scannedMessages = 0;
  let skippedDuplicates = 0;
  const created = [];
  const pending = [];

  for (const conv of targets) {
    if (created.length + pending.length >= maxNewNodes) break;
    let raw;
    try {
      raw = fs.readFileSync(conv.tPath, 'utf8');
    } catch {
      continue;
    }

    // Try inferring workspace from full transcript mentions of registered projects
    const lowerRaw = raw.toLowerCase().replace(/\\/g, '/');
    let inferredWs = '';
    for (const pm of projectMatchers) {
      if (lowerRaw.includes(pm.path.toLowerCase())) {
        inferredWs = pm.path;
        break;
      }
    }

    const lines = raw.split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      if (created.length + pending.length >= maxNewNodes) break;
      let step;
      try {
        step = JSON.parse(line);
      } catch {
        continue;
      }
      if (step.type !== 'USER_INPUT' || step.source !== 'USER_EXPLICIT') continue;
      scannedMessages++;

      const candidates = extractHighSignalMemories(step.content || '', {
        workspace: inferredWs,
        maxItems: 2,
      });

      for (const item of candidates) {
        if (created.length + pending.length >= maxNewNodes) break;
        const fp = normalizeFingerprint(item.content);
        if (fp && dismissedSet.has(fp)) {
          skippedDuplicates++;
          continue;
        }
        const candStr = `${item.title} ${item.content}`;
        if (seenTexts.some((t) => jaccardSimilarity(t, candStr) >= 0.62)) {
          skippedDuplicates++;
          continue;
        }

        if (useInbox) {
          const res = store.enqueuePendingNode(
            {
              ...item,
              source: 'history_bootstrap',
              rawSnippet: item.content,
            },
            { maxPending: config.inbox?.maxPending || 30 }
          );
          if (res.action === 'pending' && res.node) {
            seenTexts.push(candStr);
            pending.push(res.node);
          } else {
            skippedDuplicates++;
          }
        } else {
          const res = store.upsertNode({
            ...item,
            source: 'history_bootstrap',
          });
          seenTexts.push(candStr);
          created.push(res.node);
        }
      }
    }
  }

  if (created.length > 0 && nativeSync) {
    nativeSync.syncToDisk({
      extraWorkspaces: created.map((n) => n.workspace).filter(Boolean),
    });
  }

  return {
    scannedConversations: targets.length,
    scannedMessages,
    created: useInbox ? pending : created,
    pending,
    routedToInbox: useInbox,
    skippedDuplicates,
  };
}
