# MemGraph 个人记忆系统使用规范（全局 Memory + 项目 Memory 双向打通）

本插件为 Antigravity 提供基于 Graph RAG 的长期记忆图谱，并与 Antigravity 原生规则/记忆系统实时双向打通：
- **全局 Memory (`scope: "global"`)**：双向同步至 `~/.gemini/config/rules/memgraph-global.md`，并自动反向索引 `~/.gemini/GEMINI.md`、`~/.gemini/AGENTS.md` 与 `~/.gemini/config/rules/*.md`。
- **项目 Memory (`scope: "project"`)**：双向同步至 `<项目>/.agents/rules/memgraph-project.md`，并自动反向索引各已注册项目的 `GEMINI.md`、`AGENTS.md`、`MEMORY.md` 与 `.agents/rules/*.md`。

## 1. 遵循召回记忆与作用域边界
- 会话启动与每轮对话开始时，原生规则文件与 Hook 会共同提供高相关记忆（`<memgraph_recalled_memories>`）。
- 优先严格遵守「纠正 (`correction`)」红线与当前工作区匹配的「项目 Memory」。
- 若用户提及过往项目、习惯、偏好或问“你还记得……”，直接调用 `memory_search`（可按 `scope: "global" | "project"` 精准检索）。

## 2. 主动沉淀长期记忆的明确触发条件（无需用户点名“记住”）
`memory_upsert` 已常驻就绪。只要本轮对话出现以下**任意一类**高价值长期信息，请在给出最终回复前**主动调用 `memory_upsert`**（明确 `scope` 并提取 `entities`）：
1. **用户身份与个人剖析 (`scope: "global", category: "user"`)**：用户透露英文名/称呼、职业角色、专业特长、长期目标，或你刚为用户完成了深度个人画像/风格/领导力剖析。
2. **稳定协作与输出偏好 (`scope: "global", category: "workflow"`)**：用户表达了对解释方式（如先讲方法再执行、ELI5、双视角输出）、写作/代码风格、汇报结构或工具链的偏好。
3. **项目架构与业务沉淀 (`scope: "project", workspace: "<项目绝对路径>", category: "project"`)**：完成新项目方案定稿、核心指标口径对齐、架构决策或跨轮复盘方法论总结。
4. **明确纠正与行为红线 (`category: "correction", importance: 5`)**：用户指出你的错误或设定禁区。若新纠正推翻了旧记忆，先用 `memory_search` 找到旧节点 ID 并传 `supersedesId` 建立 `overrides` 覆盖链。

## 3. 写入克制原则与待审收件箱（Inbox）
- **禁止写入**：密码、API Key、Token、私钥、手机号、敏感证件号等机密信息。
- **不要写入**：一次性偶发报错、寒暄或无复用价值的临时问答。
- 后台 `Stop` Hook 会异步蒸馏候选记忆至待审收件箱（Inbox）；用户需要查看或批量审批时，可调用 `memory_review` 或打开图谱。

## 4. 打开可视化图谱
- 当用户说“打开个人记忆 / 查看全局记忆 / 查看待审收件箱”时，调用 `open_memory_graph`。
