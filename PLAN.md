# Loom · 实施计划（v2：Agent 智库）

> 本地自托管、Agent 驱动的个人/团队智库。
> 项目位置：`D:\code\loom`
>
> **状态**：阶段一~四已完成；阶段五 P0（共享 ACL）与 P1 的评论/活动流已完成；
> 阶段六（Agent 编排）**A0–A4 已实施**（任务模型 + worker + 收件箱整理 + 任务台 +
> 文档体检 + 每日简报与调度 + 主题页编译，2026-12-03），方案与验收记录见
> `docs/05-对话与Agent/Agent编排方案.md` §十三。
> 本文件取代 v1「AI 对话 + 富渲染平台」的里程碑记录（v1 历史见 git 与各 `docs/`）。

---

## 0 · 定位

**一句话**：对话是上下文的出生地，不是终点；Agent 在后台把知识库整理成体系，
产出以"提案"交付，人签收。

```
产生（对话）→ 沉淀（文档 / 主题页）→ 复用（三级注入）
                     ↑                       │
                     └── Agent 编排（整理 / 体检 / 编译 / 简报）── 提案 → 人签收
```

三个不可动摇的产品判断：

1. **面向人的展示优先**——AI 的整理产物必须是能看、能点、能改的富渲染页面，
   不是藏在向量库里的中间层；
2. **上下文的单位是文档**——搜索、共享、权限、版本都以文档为边界；
3. **关联由产品建立，不靠人维护**——相关文档、双链、图谱、体检报告都是"被看见的关联"。

三条理念的权威出处与 LLM Wiki 架构见 `docs/00-总览与理念/智库理念与LLM-Wiki融合.md`。

---

## 1 · 已落地盘点（2026-12-03）

| 能力 | 落地内容 | 关键文档 |
| --- | --- | --- |
| 块协议 + 富渲染对话 | 10 种块（markdown/chart/canvas/table/form/component/scene3d/source/whiteboard/degraded）、流式增量解析、块 id 跨帧稳定 | `docs/01-渲染与块管线/项目运作机制与块渲染管线.md` |
| 工具产块 + 扩展机制 | `emit_*` / `describe_component` / `emit_component`、扩展包与能力门禁 | `docs/01-渲染与块管线/任务3-块由工具产出.md`、`docs/01-渲染与块管线/任务5-成功率与扩展包.md` |
| 文档系统 P0–P2 | 定稿、可写编辑（乐观锁 409）、目录/标签/置顶/检索/版本 diff/导出/分享 | `docs/03-文档系统与协作/文档系统方案.md`、`docs/03-文档系统与协作/文档系统P2方案.md` |
| 上下文语义 P0–P2 | 摘要/aiTags/docKind（人改冻结）、chunk + pgvector 混合检索、意图闸门 → 注入 → source 引用 | `docs/03-文档系统与协作/上下文系统设计.md`、`docs/03-文档系统与协作/上下文系统实现记录.md` |
| 自托管底座 | 邮箱魔法链接登录、多用户隔离、Docker 化数据库、演示部署 | `docs/06-工程与基础设施/上线前准备方案.md`、`docs/06-工程与基础设施/自托管与SaaS部署方案.md` |
| 团队协作 P0/P1 | 文档级共享 ACL + 统一可见性谓词（六条读路径过闸）、块级旁注评论 + @提及、活动流 | `docs/03-文档系统与协作/团队协作方案.md` |
| 智库能力 P0–P3 | 主题页/索引页（docKind）、QUERY 三级注入、source 层级徽标、`wiki_upsert` 整理进 Inbox、SAVE 并入去重、LINT 脚本 + 事件、`[[双链]]` + 反链 + 图谱 | `docs/04-知识区与Wiki/智库实施方案.md` |
| 智库可感知四阶段 | 模板卡 + 状态行 + 演示种子、知识图谱（2D/3D）、整理卡 + 鲁姆联动 + 注入横幅、Markdown 批量导入 | `docs/04-知识区与Wiki/智库可感知方案.md` |
| 工程底座 | pino 结构化事件（静默路径留痕）、Vitest 回归（1172 条）、演示 Provider | `docs/06-工程与基础设施/可观测性方案.md`、`docs/06-工程与基础设施/测试体系方案.md` |

---

## 2 · 阶段六：Agent 编排（A0–A4 已实施）

方案与实施细节：`docs/05-对话与Agent/Agent编排方案.md`。本节只记里程碑与验收口径。

目标：把"人肉逐次操作"升级为**指令下发 → 后台编排 → 提案签收**。
核心不变量：**Agent 永不直接改定稿文档，只产出提案；人签收才落库。**

### M6.0 · 文档对齐（本次）

- [x] README 定位改为 Agent 智库；PLAN 重写为 v2；
- [x] 新增 `docs/05-对话与Agent/Agent编排方案.md`（诊断 / 架构 / 数据模型 / 运行时 / 工具面 / 分期）；
- [x] AGENTS.md 文档索引登记。

验收：三份文档互链、与既有拍板不冲突；`npx tsc --noEmit` / `pnpm verify` 不受影响。

### M6.1 · Agent 运行时地基（2026-12-03 完成）

- [x] Prisma：`AgentTask` / `AgentProposal` 两张表 + 迁移；
- [x] `src/lib/agent/{types,queue,runner,prompts,tools}.ts`；
- [x] `scripts/agent-worker.ts` + `pnpm agent:worker`（dev 内嵌 `LOOM_AGENT_INLINE=1`，默认开）；
- [x] `finish_task` 强制终态；预算（步数 / token / 超时 / 文档数）参数化；
- [x] `agent.*` 观测事件登记进 `LoomEvent`。

验收：手工任务跑通"预计算 → 工具循环 → 提案落库 → 事件可查"；
杀 worker 后 running 任务按租约回到 queued。

### M6.2 · 收件箱整理 + 任务台 v1（2026-12-03 完成）

- [x] `inbox_triage`（读 inbox 草稿 → 标签/目录/标题建议 + 重复提示）；
- [x] `/tasks` 任务台：待签收 / 运行中 / 建议条 / 归档；
- [x] 提案签收：new_doc / tag_suggestions / move 的接受与拒绝；
- [x] 模板卡（复用 WikiStarter 交互）。

验收：10 篇草稿一次整理出提案，逐条接受后文档状态正确；签收率事件有数。

### M6.3 · 文档体检 + 编辑提案签收

- [x] `lint_audit`：`lint.ts` 预计算注入 + 新规则（过时摘要 / 幽灵双链 / 空壳主题 / 重复主题）；
- [x] 《体检报告》提案文档；修复提案走 `propose_tags` / `propose_links` / `propose_edit`；
- [x] edit_doc 的 diff 审阅、`baseUpdatedAt` 复验、stale 状态与重跑；
- [x] 文档页"待签收提案"入口；活动流合流（有目标文档时）。

验收：手工改文档使提案 stale；接受 edit 后版本抽屉出现「AI 提案转正」。
（2026-12-03 完成，`pnpm agent:a2` 端到端全绿，记录见方案 §13-A2）

### M6.4 · 每日简报 + 调度

- [x] `daily_brief`：近 N 天变更 + 未签收 + inbox → 《今日上下文》提案；
- [x] 建议条现算（inbox ≥ 5 / 体检到期 / 空壳主题）；
- [x] worker 定时器（每天 HH:mm / 每周 X HH:mm）+ `LOOM_AGENT_AUTO=0` 开关。

验收：到点自动生成简报提案；空库日诚实输出"今日无新增"；关开关后不再触发。
（2026-12-03 完成，`pnpm agent:a3` 端到端全绿，记录见方案 §13-A3）

### M6.5 · 主题页编译（多步）

- [x] `wiki_compile`：聚类 → 大纲 → 分节综合 → 并入/新建主题页，每条结论带 sourceDocIds；
- [x] 发现入口（2026-12-03）：供给侧"可编译主题簇"建议信号——同标签 ≥3 篇且无主题页
  覆盖的簇，任务台建议条一键下发（复用 `clusterByTags`，零新表）；检索命中统计表依赖流量，仍后置；
- [x] 与 `wiki_upsert` 轻形态并存（对话内一句话整理不变）。

验收：3 篇同主题文档编译出一篇主题页提案；超预算标"部分完成"，不静默截断。
（2026-12-03 完成，`pnpm agent:a4` 端到端全绿，记录见方案 §13-A4）

### 阶段六之后（不排期）

- **MCP 只读出口（已实施 2026-12-03）**：stdio + 直连库 + 官方 SDK，三件套
  search_docs / read_doc / list_topics，`LOOM_MCP_USER` 绑身份——见 `docs/05-对话与Agent/MCP服务端方案.md`；
- 团队任务分配 / 通知中心深化（与团队协作 P1 剩余合流）；
- **外部上下文源 P0 网页剪藏（已实施 2026-12-03）**：URL → 正文提取 → Inbox 草稿（带出处），
  复用 import 落库管线——见 `docs/05-对话与Agent/外部上下文源方案.md`；RSS 订阅 / Notion 直迁仍未排期；
- 检索信号驱动的自动选题（需轻量统计表）；
- LLM Wiki QUERY 的索引页深化（索引页自动维护）。

---

## 3 · 阶段三 / 阶段五的剩余项

| 项 | 现状 | 触发条件 |
| --- | --- | --- |
| Docker 化整站（Web + worker + db 一套 compose） | db 已 Docker 化；Web 未容器化 | 部署到常驻机器 / 内测分发时 |
| 团队协作 P1 剩余：通知中心、presence | 评论 + @ + 活动流已实施 | 活动流使用频率起来后 |
| 团队协作 P2：实时同编 | 未做 | 多人同时编辑成为真实痛点时 |
| 后台语义生成队列化 | 进程内异步（semaphore） | 文档量级上来、任务与语义生成抢模型配额时 |

---

## 4 · 关键契约（先写死，防止实现时漂移）

### 4.1 数据

- `AgentTask`：owner + kind + goal + scope(JSON) + budget(JSON) + status + output(JSON)；
- `AgentProposal`：taskId + kind + targetDocId? + baseUpdatedAt? + payload(JSON) + status；
- 状态机：`queued → running → awaiting_review → done`，任意态可 `failed/canceled`；
  提案：`pending → accepted | rejected | stale | superseded`。

### 4.2 不变量（违反即事故）

1. **提案制**：Agent 的写操作只能产生 `AgentProposal`；正文落库只发生在人接受之后。
2. **身份来自会话**：`ownerId` 绑定在任务上，worker 只读；绝不信模型自报。
3. **可见性谓词进每个查询**：读工具、写提案、接受动作三层都过 `access.ts`；
   接受时复验 `edit` 角色。
4. **预算硬截断**：超步数 / token / 超时 → `failed` + reason，不静默截断、不"假装完成"。
5. **终态明确**：任务必须调 `finish_task` 收尾；没调 = 失败。
6. **观测只记结构**：`agent.*` 事件不落正文与提案内容。
7. **单 owner 串行**：同一用户的任务不并发；同一文档的 pending edit 只留最新。

### 4.3 新增依赖的判定线

- v1 目标**零新依赖**（队列用 PG + 乐观更新，定时用自实现两档时间语义）；
- 满足以下之一才引入：`croner`（需要完整 cron 表达式，且自实现成本明显）；
  `pg-boss`（多 worker / 复杂重试成为真实需求）；
- 不引入：图数据库、LangGraph/Temporal、记忆中间件、可视化工作流引擎
  （理由见 `docs/05-对话与Agent/Agent编排方案.md` §二 / §十二）。

---

## 5 · 风险与对策

| 风险 | 对策 |
| --- | --- |
| 后台任务被进程重启打断 | 独立 worker + 租约（`startedAt` 超时重置 queued）；dev 内嵌用 globalThis 守卫 |
| 提示词注入（文档里藏指令） | 提示词声明数据与指令的边界 + 工具输出包装 + 只能产提案 + 逐条预览 |
| 成本失控 | 每 kind 预算 + token 落库 + 串行 + 签收率监控 |
| 提案积压、审不过来 | 低风险批量 + 分组 + 建议条控制节奏 + 提案 30 天清理 |
| 模型能力不足（本地小模型） | 任务模型独立选择；失败原因进事件；不做"降级为自动接受" |
| worker 与 Web 抢 Prisma 连接 | worker 连接池设小；单实例串行执行 |
| 与团队协作耦合 | 活动流只写有目标文档的提案；任务台是兜底入口 |

---

## 6 · 非目标（本阶段明确不做）

- 可视化工作流编辑器、节点 DSL；
- AI 直接改定稿文档、"自动全部接受"；
- 联网 / 跑 shell / 多 Agent 自主协作的通用 Agent；
- 团队任务指派与审批流（BPM 化）；
- 为编排新建任何存储设施（主题页 = Document、队列 = PostgreSQL）。

---

## 7 · 工程状态（2026-12-03）

- 回归：`pnpm verify` **1265 条**全过（60 文件，`verify/**/*.test.ts(x)`，`check()` 一条一事）；
- 数据库：PostgreSQL 18 + pgvector（Docker 容器 `loom-db`，端口 5433，`restart: unless-stopped`）；
  Prisma 26 张表；迁移链为单一基线 `0_init` + 后续正式迁移；`db:push` 禁用
  （会删运行期 `embeddingVec` 列）；
- 分支：`main`；无 CI / git hooks —— 合入前手动 `npx tsc --noEmit` + `pnpm verify`；
- 回归命令：`pnpm verify -- agent`（只跑名字含 agent 的文件）；涉及工具注册的改动要起服务验证
  `/api/extensions`。
