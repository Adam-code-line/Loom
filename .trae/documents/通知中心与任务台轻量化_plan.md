# 通知中心与任务台轻量化 实施计划

> 状态：方案（待审查）。服务业务目标：让用户在任意页面通过右上角统一通知中心第一时间感知「待签收提案 / 任务完成 / 协作动态」，简单编译与整理可在铃铛里快签，只有批量管理才需要进 `/today`。

---

## 一、仓库调研结论

### 1.1 任务台现状（痛点来源）
- `/tasks` 已重定向到 `/today?view=all`（[tasks/page.tsx](file:///d:/code/loom/src/app/tasks/page.tsx)），任务台并入工作台。
- **提案签收只能在 `/today?view=all` 的 `ProposalReview` 里做**（[TasksWorkbench.tsx](file:///d:/code/loom/src/app/today/TasksWorkbench.tsx) + [ProposalReview.tsx](file:///d:/code/loom/src/components/tasks/ProposalReview.tsx)），用户必须主动导航过去。
- **任务完成靠用户主动发现**：要么去 `/today`，要么盯着对话里的 [ChatTaskCard.tsx](file:///d:/code/loom/src/components/chat/ChatTaskCard.tsx)（5s 轮询 `/api/agent/tasks/{id}/status`，且只在**那条对话所在页面**有效，切走就不再刷新）。
- 编译入口 [CompileTopicButton.tsx](file:///d:/code/loom/src/components/wiki/CompileTopicButton.tsx) 完成后只显示「已下发 · 去任务台」链接，没有任何完成通知。
- 导入（[WikiImport.tsx](file:///d:/code/loom/src/components/wiki/WikiImport.tsx)）是**同步弹窗**（真实进度 + 完成画面），本就不走任务台；但导入后后台语义/标签补全若派发任务，完成同样无感知。

### 1.2 已有通知基础（可复用，不重造）
- [ActivityBell.tsx](file:///d:/code/loom/src/components/docs/ActivityBell.tsx)：协作动态铃铛，60s 轮询 `/api/activities`，含未读徽标 + Popover 列表 + 关闭面板标已读。**但只挂在文档族页面的 `AppHeader` `actions` 槽**（/docs、/docs/wiki 等 8 处），不是全局的，且**只含协作事件**（shared/revoke/comment/edit/mention/resolve/agent），不含任务/提案。
- [activity.ts](file:///d:/code/loom/src/lib/documents/activity.ts) + [api/activities/route.ts](file:///d:/code/loom/src/app/api/activities/route.ts)：协作活动流，`DocumentActivity` 表带 `readAt`，写入点顺手写一行（无后台扫表）。

### 1.3 数据与领域唯一来源
- 任务状态唯一来源：[task-status.ts](file:///d:/code/loom/src/lib/agent/task-status.ts)（queued/running/awaiting_review/done/failed/canceled/expired，含 in_flight / review / recoverable / closed 分组）。
- 提案状态唯一来源：[proposal-status.ts](file:///d:/code/loom/src/lib/agent/proposal-status.ts)（pending/accepted/rejected/stale/superseded）。
- 统一读模型：[work-overview.ts](file:///d:/code/loom/src/lib/agent/work-overview.ts) `loadWorkOverview` 一次查齐 pending 提案 / 活跃任务 / inbox / signals。
- Prisma：`AgentTask`、`AgentProposal`、`DocumentActivity`、`CompileRequest`、`UserPref`（已有 `scope` + `json`，可存游标，无需迁移）。

### 1.4 全局壳层
- [AppShell.tsx](file:///d:/code/loom/src/components/layout/AppShell.tsx) 包裹**所有应用页**：/today、/c（layout）、/docs\*、/settings\*、/tasks/[id]。登录页 / 首页 / 分享页不包——正好是铃铛该出现的范围。
- [layout.tsx](file:///d:/code/loom/src/app/layout.tsx) 已全局挂载 sonner `<Toaster />`；已有 toast 先例：[IndexRebuildButton.tsx](file:///d:/code/loom/src/components/wiki/IndexRebuildButton.tsx)。
- `AppHeader` 是每页自渲染的，右槽 `actions` **非全局**——所以要做「全局右上角」，挂在 `AppShell` 里（fixed 定位）是覆盖最全、改动最小的落点。

### 1.5 已有签收 API（直接复用，不重写）
- `/api/agent/proposals/[id]/accept`、`/reject`、`/rerun`
- `/api/agent/proposals/batch-accept`、`/cleanup`

---

## 二、设计决策

### 2.1 统一通知中心 `NotificationBell`
合并三类信息到**一个**右上角铃铛，全局挂在 `AppShell`：
1. **待签收提案**（actionable，保留到被签收）— 卡片内可直接「接受 / 拒绝」，需要编辑正文的给「查看详情」链到 `/today?view=all#review`。
2. **最近任务完成 / 失败**（自上次打开铃铛以来新结束的 done / failed）。
3. **协作动态**（现有 ActivityBell 的内容，并入同一块面板）。

移除文档族页面重复挂载的 `ActivityBell`，避免两个铃铛。

### 2.2 数据来源：不新建表、不写第二套事件系统
符合 agents.md「派生数据在写入点算、无后台扫表」哲学：
- 协作：复用 `DocumentActivity` 查询口径（`readAt` 未读）。
- 提案：直查 `AgentProposal where status=pending`（actionable，天然保留到签收）。
- 任务完成：查 `AgentTask` 终态 `done` / `failed`，用**已见游标**过滤出「新完成」项；游标存 `UserPref`（scope=`notifications`，json=`{ tasksSeenAt }`），**无需迁移**。

### 2.3 单一端点，单次轮询
- `GET /api/notifications` → `{ unreadCount, items: NotificationItem[] }`，`items` 是可辨识联合：`proposal` / `task_done` / `task_failed` / `collab`。服务端把 kind 文案、标题、时间拼好（前端不做 id 猜谜，沿用 `/api/activities` 做法）。
- `POST /api/notifications` `{ markSeen: true }` → 打开/关闭面板时统一标已见：协作写 `readAt` + 推进任务游标。
- 铃铛只轮询这一个端点：空闲 60s，**有在途任务时降到 ~15s**（让完成更快被发现）；页面不可见时暂停（沿用 `refetchIntervalInBackground:false`）。

### 2.4 面板结构
- **待处理**（上段，需动手）：待签收提案（内联接受/拒绝）+ 失败任务（重试链）。
- **最近动态**（下段，信息性）：协作动态 + 已完成任务（链到任务详情）。
- 底部一行「全部任务 → /today」——批量管理入口，呼应「大批任务才去任务台」。
- 空态收缩成一行提示（符合 §6.1 一屏一问、空态不占版面）。

### 2.5 轻量完成 = sonner 瞬态 toast
客户端轮询 diff：发现「上次轮询没有、这次新出现的完成项」时弹一次 `toast.success` / `toast.error`，用 ref 记录已 toast 的 id 去重。这样**编译/整理完成即有感知**，不必点开面板；导入已是同步弹窗不动，其后台任务完成也走铃铛 + toast。

### 2.6 `/today` 定位不变
`/today` 仍是「批量管理 / 盘点」全量界面（提案全文审阅与编辑、质量指标、历史任务）；铃铛是「轻量快签」入口。两者同读一套数据，不产生第二份口径。

---

## 三、涉及文件与模块

| 文件 | 变更 |
| --- | --- |
| `src/lib/notifications/feed.ts`（新增） | 纯函数：合并三类 item、计算未读数、按游标过滤新完成项。verify 可直测 |
| `src/lib/notifications/cursor.ts`（新增） | `UserPref` 读写封装：`getTasksSeenAt` / `setTasksSeenAt` |
| `src/app/api/notifications/route.ts`（新增） | GET 合并 feed + 未读数；POST 标已见（协作 readAt + 推进游标） |
| `src/components/notifications/NotificationBell.tsx`（新增） | 客户端：铃铛 + 徽标 + Popover 面板 + 轮询 + toast 触发 |
| `src/components/notifications/NotificationProposalCard.tsx`（新增） | 紧凑提案卡：接受/拒绝/查看详情，复用现有 accept/reject 端点 |
| `src/components/layout/AppShell.tsx`（改） | 全局挂载 `<NotificationBell />`（fixed top-right，z-40） |
| 文档族 8 个 page.tsx（改） | 从 `AppHeader` 的 `actions` 移除 `<ActivityBell />` |
| `src/components/wiki/CompileTopicButton.tsx`（可选改） | 「去任务台」文案/链接评估后微调为「去签收」，依赖铃铛提示 |
| `docs/03-文档系统与协作/团队协作方案.md`（改） | §5.2 增补「统一通知中心」（B6 三同步） |
| `docs/README.md` + `agents.md §4/§10`（改） | 索引同步（B6） |
| `verify/notifications-feed.test.ts`（新增） | 纯函数口径守卫：合并、未读计数、游标过滤、空态 |

---

## 四、实施步骤（依赖序）

1. **领域层 + 测试先行**：新增 `feed.ts` 纯函数与 `cursor.ts`，先写 `verify/notifications-feed.test.ts` 锁口径（合并 / 未读 / 游标 / 空态），跑通。
2. **API**：实现 `/api/notifications` GET/POST，复用 `loadWorkOverview` 的查询思路与 `DocumentActivity` 查询；`pnpm tsx` 或起 dev 手测返回结构。
3. **客户端组件**：`NotificationProposalCard`（内联 accept/reject，乐观移除 + invalidate）→ `NotificationBell`（轮询 + 徽标 + 面板 + 关闭标已见）。
4. **全局挂载 + 收敛**：挂到 `AppShell`；逐页移除文档族重复 `ActivityBell`；处理与对话页右槽（模型切换器）、文档头右槽的重叠；窄屏适配。
5. **瞬态 toast**：轮询 diff 触发 sonner，id 去重；完成/失败文案。
6. **文档与索引同步**（B6）。
7. **全量验证**：`npx tsc --noEmit` + `pnpm verify` + 起 dev 手测全页面闭环。

---

## 五、依赖与注意事项

- **不新增依赖**：用已有的 `lucide-react`、`@tanstack/react-query`、`sonner`、`@/components/ui/popover`（B2/B3）。
- **只消费不修改** `task-status.ts` / `proposal-status.ts` 唯一来源。
- 游标用 `UserPref`（last-write-writes），单人自托管无并发问题；写入失败打 `logEvent` 不阻塞主链路（§5.9）。
- 与 `ChatTaskCard` 的 5s 轮询互不冲突：铃铛是全局补充，不重复造状态。
- 样式只吃 `tokens.ts`（§6）：禁颜色字面量、禁 `text-[Npx]`（`verify/theme-tokens.test.ts` 守卫）。
- **重叠风险**：铃铛 fixed top-right，宽屏落在 `max-w-6xl` 右侧留白区不与页头右槽重叠；窄屏需实测，必要时给 `ChatPanel` 头/文档头补右内边距，或在 `<lg` 把铃铛收进左轨 `Rail`（`Rail` 是全局的）。实施时逐页验证。

---

## 六、验证

- `pnpm verify -- notifications`（新增纯函数测试）
- `npx tsc --noEmit`
- `pnpm verify`（全量回归，无破坏）
- 手测清单：
  - 登录后 `/today`、`/c`、`/docs`、`/settings`、`/tasks/[id]` 均出现铃铛，且**无重复铃铛**；登录/首页/分享页不出现。
  - 制造一条 pending 提案：面板「待处理」出现，点「接受」后即时消失，`/today` 同步消失；点「拒绝」同理。
  - 派发一个会失败的任务：失败项进「待处理」+ toast.error；一个完成任务：toast.success + 进「最近动态」。
  - 协作动态（共享/评论/@）仍正常出现在面板，关闭面板后已见项不再标新。
  - 页面切到后台标签页不打 API；回来后恢复轮询。

---

## 七、风险与处理

| 风险 | 处理 |
| --- | --- |
| 铃铛 fixed 遮挡页头右槽动作 | 实施时逐页实测窄屏；必要时给头补右 padding 或 `<lg` 收进 `Rail` |
| 轮询频率打后端 | 空闲 60s / 有在途任务 15s，`refetchIntervalInBackground:false`，页面不可见暂停 |
| 内联签收与 `/today` 缓存不一致 | 签收后 `invalidateQueries(["notifications"])` + `router.refresh()`，与现有 `ProposalReview` 同策略 |
| 游标推进时机导致漏通知 / 闪烁 | 关闭面板才推进（对齐协作「关闭标已读」语义）；先读后写，测试覆盖边界 |
| 合并 feed 口径漂移 | 纯函数进 `verify/notifications-feed.test.ts`，改动即破测试 |
