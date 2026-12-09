# MemGraph 个人记忆系统使用规范（全局 Memory + 项目 Memory 双向打通）

本插件为 Antigravity 提供基于 Graph RAG 的长期记忆图谱，并与 Antigravity 原生规则/记忆系统实时双向打通：
- **全局 Memory (`scope: "global"`)**：双向同步至 `~/.gemini/config/rules/memgraph-global.md`，并自动反向索引 `~/.gemini/GEMINI.md`、`~/.gemini/AGENTS.md` 与 `~/.gemini/config/rules/*.md`。
- **项目 Memory (`scope: "project"`)**：双向同步至 `<项目>/.agents/rules/memgraph-project.md`，并自动反向索引各已注册项目的 `GEMINI.md`、`AGENTS.md`、`MEMORY.md` 与 `.agents/rules/*.md`。

## 1. 遵循召回记忆与作用域边界
- 会话启动与每轮对话开始时，原生规则文件与 Hook 会共同提供高相关记忆（`<memgraph_recalled_memories>`）。
- 优先严格遵守「纠正 (`correction`)」红线与当前工作区匹配的「项目 Memory」。
- 若用户提及过往项目、习惯、偏好或问“你还记得……”，主动调用 `memgraph_memgraph` 的 `memory_search`（可按 `scope: "global" | "project"` 精准检索）。

## 2. 写入时正确区分「全局 Memory」与「项目 Memory」(`memory_upsert`)
当出现高价值长期信息时，主动调用 `memory_upsert` 并明确 `scope`（同时提取关键 `entities` 以便自动构图）：
- **写入全局 Memory (`scope: "global"`)**：
  - `user`：职业角色、技术专长、语言偏好、称呼、长期目标
  - `workflow`：跨项目通用的工具偏好、代码风格、回复格式与工作流习惯
  - `correction`：跨项目通用的行为红线（`importance: 5`）
- **写入项目 Memory (`scope: "project"`, 必填 `workspace` 为当前项目根路径)**：
  - `project`：当前仓库的架构决策、构建命令、目录约定、技术栈限制
  - `correction` / `workflow`：仅适用于当前项目的踩坑规避与开发规范
- 若新纠正推翻了旧记忆，先用 `memory_search` 找到旧节点 ID 并传 `supersedesId` 建立 `overrides` 覆盖链。

## 3. 写入克制原则
- **禁止写入**：密码、API Key、Token、私钥、敏感证件号等机密信息。
- **不要写入**：一次性临时任务指令、偶发报错日志或寒暄内容。
- 如用户手动编辑了 `GEMINI.md` / `AGENTS.md` 或要求立刻刷新同步，可调用 `memory_sync`。

## 4. 打开可视化图谱
- 当用户说“打开个人记忆 / 查看全局记忆 / 查看项目记忆图谱”时，调用 `open_memory_graph`（可传 `scope: "global"` 或 `scope: "project"` + `workspace`）。
