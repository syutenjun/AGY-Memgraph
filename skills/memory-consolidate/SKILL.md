---
name: memory-consolidate
description: 审计、整理和合并个人记忆图谱：识别重复节点、消解冲突规则（建立 overrides 覆盖链）、补全跨分类图谱关系边，并输出简洁的个人记忆体检报告。当用户要求整理记忆、清理冲突或复盘个人知识图谱时激活。
---

# 个人记忆图谱整理（Memory Consolidation）

当用户希望整理、清理、合并重复或排查冲突的个人记忆时，按以下步骤执行：

## 步骤 1：盘点待审收件箱与现有记忆图谱
1. 调用 `memory_stats` 获取当前开关状态、四类节点计数、边数以及待审收件箱数量。
2. 若待审收件箱有条目，调用 `memory_review(action: "list")` 查看所有待确认记忆及其自动检测出的冲突预警；无冲突的高质量条目可直接批量或逐条 `approve`，命中冲突的条目标注给用户确认后执行 `override` / `merge` / `dismiss`。
3. 分别按分类或空查询调用 `memory_search`（设置 `topK: 30, includeSuperseded: true`）拉取所有活跃与已覆盖节点及关系边。

## 步骤 2：四项健康检查
- **重复合并**：同分类下语义高度重叠的多个节点，合并为一条更清晰完整的节点（保留所有有价值的 `entities`），用 `memory_upsert` 更新主节点并用 `memory_delete` 清理冗余节点。
- **冲突消解**：检查是否存在互相矛盾的偏好/规范（尤其是 `correction` 与旧 `workflow` / `user` 冲突）。保留最新且明确的规则，通过 `memory_upsert(..., supersedesId: oldId)` 将旧节点标记为 `superseded` 并建立 `overrides` 边。
- **关系补全**：识别语义强相关但尚未连线的节点（例如某 `project` 节点与对应的 `workflow` 技术规范或 `correction` 踩坑红线），调用 `memory_link` 补全 `uses` / `prefers` / `depends_on` / `fixes` 等有向边，增强 Graph RAG 多跳召回能力。
- **降噪与脱敏**：若发现误存入的临时任务碎片或疑似敏感凭据，提醒用户并征得同意后删除。

## 步骤 3：输出整理摘要并展示图谱
- 向用户汇总本次合并、消解冲突和补全连线的具体清单。
- 调用 `open_memory_graph` 让用户直观查看整理后的个人记忆知识图谱。
