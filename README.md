# MemGraph · Antigravity Graph RAG 个人与项目记忆系统插件

<p align="center">
  <img src="assets/logo.svg" alt="MemGraph Logo" width="88" height="88" />
</p>

<p align="center">
  <b>中文</b> · <a href="README_EN.md">English</a>
</p>

**MemGraph** 是一款专为 **Google Antigravity** 打造的开源 **Graph RAG** 记忆系统插件。它拒绝制造与原生规则割裂的“黑盒平行记忆库”，而是将 **交互式双主题知识图谱 UI（MCP App）**、**本地零依赖多跳图检索引擎**、**对话生命周期 Hooks** 与 Antigravity 原生 **全局 Memory / 项目 Memory 规则文件** 彻底双向打通。

---

## 核心亮点

- **全局 Memory × 项目 Memory 实时双向打通**
  - **全局 Memory (`scope: "global"`)**：双向同步至 `~/.gemini/config/rules/memgraph-global.md`，同时无损反向解析 `~/.gemini/GEMINI.md`、`~/.gemini/AGENTS.md` 与 `~/.gemini/config/rules/*.md`。
  - **项目 Memory (`scope: "project"`)**：自动发现 `~/.gemini/config/projects/*.json` 中所有已注册的 Antigravity 项目，按需同步至 `<项目>/.agents/rules/memgraph-project.md`，并反向解析各项目已有的 `GEMINI.md` / `AGENTS.md` / `MEMORY.md` / `.agents/rules/*.md`（绝不覆盖手写原文件）。
  - **总开关真联动**：关闭右上角「记忆已开启」按钮后，不仅暂停 Hook 注入，也会同步撤下托管的 `.md` 规则文件（图谱数据安全保留），开启即恢复。
- **原创「神经棱镜」视觉 + 暗夜 / 白日双主题**
  - **Obsidian 暗夜模式** & **Porcelain 暖白画廊白日模式**：默认跟随 Antigravity 宿主主题，同时支持左上角一键手动切换并持久化。
  - 原生注册 Antigravity **左侧栏全局全屏 (`global`)** 与 **右侧辅助面板 (`aux_pane`)** 双入口；侧边栏支持将选中记忆节点一键「附带到下轮对话」或「发送给 Agent」。
  - **多节点防重叠排布 & 视觉降噪**：真实中英文包围盒计算 + 64 轮 AABB 碰撞排斥与障碍避让求解；右下角提供 **4 色分类多选过滤（双击单类聚焦）** 与 **语义连线三态开关（`仅焦点` / `全部` / `隐藏`，默认清爽 `仅焦点`）**；支持悬停速览卡、阅读态优先详情抽屉、点击空白画布或按 `Esc` 取消选中。
- **本地零依赖 Graph RAG 混合引擎（可选外部大模型增强）**
  - 开箱即用零外部 API：中英文分词 BM25 + 1~2 跳实体/项目子图扩展 + 当前工作区加权 + `纠正` 红线高优先级 + 冲突覆盖链（`overrides` / `superseded`）。
  - 渐进增强：在 UI 设置面板中随时接入本地 **Ollama / Qwen / OpenAI 兼容 / Google Gemini**，升级为语义向量混合检索与 LLM 三元组抽取。
- **全生命周期自动化闭环**
  - `SessionStart` / `PreInvocation`（仅每轮首步触发且按会话去重）：毫秒级召回高相关记忆子图静默注入。
  - `Stop` Hook：自动捕获明确偏好、身份、项目约定与“以后不要…/记住…”类纠正（内置闲聊、粘贴文档与密钥过滤），**默认先进入待审收件箱（Memory Inbox）**，确认后再写入图谱与原生规则文件，杜绝脏记忆污染。
  - **零依赖冲突侦测与收件箱审核**：自动识别工具/风格替换（如 `npm -> pnpm`）、正反极性冲突与近似重复，提供一键 **批准 / 覆盖旧记忆（`overrides`） / 合并 / 丢弃（含防重复指纹）** 以及批量通过无冲突项。
  - 内置 `memory-consolidate` 体检整理技能与 `memory_review` 工具，一键审计收件箱、排查冲突、清理冗余边并补全孤立节点。

---

## 系统架构

```mermaid
flowchart LR
    UI["MCP App 双主题图谱 UI<br/>(Global 侧栏 / Aux Pane)"] <-->|JSON-RPC app_*| MCP["MemGraph MCP Server<br/>(dist/mcp-server.mjs)"]
    Agent["Antigravity Agent"] <-->|memory_search / upsert / sync| MCP
    Hooks["Lifecycle Hooks<br/>(SessionStart / PreInvocation / Stop)"] <--> Engine["Graph RAG 引擎<br/>(graph.json + BM25 + 多跳扩展)"]
    MCP <--> Engine
    Engine <-->|双向实时同步| GlobalMD["全局 Memory<br/>~/.gemini/config/rules/memgraph-global.md<br/>+ GEMINI.md / AGENTS.md"]
    Engine <-->|双向实时同步| ProjectMD["项目 Memory<br/>&lt;项目&gt;/.agents/rules/memgraph-project.md<br/>+ 项目 GEMINI.md / AGENTS.md"]
```

---

## 快速安装（无需手动配环境）

仓库已包含零依赖构建产物 `dist/`，克隆后执行一键脚本即可安装（保留所有现有聊天记录与配置，绝不强关 Antigravity）：

### Windows (PowerShell)

```powershell
git clone https://github.com/syutenjun/AGY-Memgraph.git
cd AGY-Memgraph
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

### macOS / Linux

```bash
git clone https://github.com/syutenjun/AGY-Memgraph.git
cd AGY-Memgraph
chmod +x install.sh uninstall.sh
./install.sh
```

> 如需从源码重新打包再安装，可追加 `-Rebuild`（Windows）或 `--rebuild`（macOS/Linux）。

### 卸载

```powershell
# Windows（默认保留记忆数据，如需一并清空加 -PurgeData）
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
```

```bash
# macOS / Linux（默认保留记忆数据，如需一并清空加 --purge-data）
./uninstall.sh
```

---

## 日常使用

1. **打开图谱界面**：在 Antigravity 左侧栏点击 **个人记忆**，或在右侧辅助面板点 `+` 选择 **个人记忆**；也可以在对话中直接说「打开我的个人记忆图谱」。
2. **切换全局 / 项目 Memory**：使用画布顶部中央的 `全部 / 全局 Memory / 项目 Memory` 切换器与项目下拉框。
3. **整理与体检**：在对话中说「跑一次全图谱体检，排查冗余或冲突记忆」，会自动激活内置 `memory-consolidate` 技能。
4. **接入本地模型或外部 API（可选）**：点击图谱左上角齿轮图标，即可配置 Ollama / 本地 OpenAI 兼容服务（如 Qwen4-35B / vLLM / llama.cpp）/ OpenAI / Gemini。

---

## 本地开发与测试

```bash
npm install
npm run build
npm test
npm run install:plugin
```

所有本地数据均持久化在 `${PLUGIN_DATA}`（默认 `~/.gemini/antigravity/plugin_data/memgraph/`）：
- `graph.json`：图谱节点与关系边（原子写入）
- `config.json`：总开关、外观主题、Hook 与可选外部模型配置
- `sync-state.json`：原生 Markdown 文件 `mtime + sha1` 增量同步缓存
- `events.jsonl`：节点变更审计日志

---

## License

[MIT](./LICENSE)
