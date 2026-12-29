/**
 * 结构化事件日志 —— 门面层（isomorphic，零依赖）。
 *
 * 为什么需要它：这套系统里有好几处**静默失效**，开发者这边看不到任何痕迹：
 *
 *   - 模型手写围栏写坏了 → 退化成源码文本，用户看到一坨 JSON，服务端零日志；
 *   - 组件签名预取没命中 → 模型不用那个组件，看起来像"模型不想用"，
 *     实际是"我们没给它形状"；
 *   - `emit_component` props 校验失败 → 回传给模型自愈了，但我们不知道它失败过几次。
 *
 * 没有这些事件，"要不要给组件加 keywords"、"提示词该不该再瘦身"这类判断
 * 就只能靠拍脑袋。所以先有事件，再谈调优。
 *
 * 分层（见 `docs/06-工程与基础设施/可观测性方案.md`）：
 *
 *   调用点（logEvent("x", {...})）
 *     ↓
 *   语义层：事件清单 + 字段约定 + "只记结构不记内容"   ← 这个项目的资产
 *     ↓
 *   **门面层（本文件）**：级别 / schema / 上下文 / sink 分发
 *     ↓
 *   输出层：默认 console | 服务端 pino（P1）| 测试内存 sink
 *
 * 门面层**刻意零依赖**：客户端 bundle 因此不会拖进任何日志库（system-prompt 在
 * 浏览器里也走这里），输出方式靠 `installSink()` 换，调用点一行都不用动。
 *
 * 约定：
 *
 *   - 一行一条 JSON，前缀 `[loom]`，便于 `grep "[loom]" | jq`；
 *   - **只记结构与原因，不记内容**：不落用户正文、不落 props 的具体文案；
 *     这一条现在是**机制**（非标量字段会被丢弃），不只是口头约定；
 *   - 日志失败绝不影响主流程（全部包 try/catch）。
 */

/** schema 版本。将来改字段靠它兼容，先看这个数字再决定怎么解析。 */
export const EVENT_SCHEMA_VERSION = 1;

export type LoomEvent =
  /** 本轮有没有带工具、带了几个（含"网关不认 tools 而回落"）。 */
  | "chat.tools"
  /** 一次工具调用的结果：产出块 / 回传文字 / 参数写错 / 工具不存在 / 执行异常。 */
  | "tool.call"
  /**
   * 对话主动检索（docs/05-对话与Agent/对话检索工具方案.md §4.6）：工具名 / 结果文档数 /
   * 字符数 / 是否命中预算闸门。只记结构，不记查询词与文档内容。
   */
  | "chat.retrieval"
  /** describe_component：查了哪些 kind、哪些没注册。 */
  | "component.describe"
  /**
   * 对话显式引用文档（对话右栏上下文面板方案）：injected / skipped / error / fallback_full。
   * 只记数量、模式统计与 docId，不记文档正文（可观测性规矩）。
   */
  | "chat.doc_refs"
  /**
   * 画像注入（批 5 A7「记忆即文档」）：injected / skipped（没有画像或已关闭）/ error。
   * 只记篇数与字符数，不记画像正文（可观测性规矩）。
   */
  | "chat.profile"
  /**
   * 任务会话上下文注入（任务对话收敛方案 P3）：注入成功记结构（字数），
   * 失败只记原因；注入失败不打断对话。
   */
  | "chat.task_context"
  /**
   * 对话产出右栏联动（docs/05-对话与Agent/对话产出右栏联动方案.md）：
   * outcome = opened / toast / disabled / deduped / no_conversation。
   * 只记会话与 docId 截断、触发来源，不记文档内容。
   */
  | "chat.output_reveal"
  /**
   * 上游看门狗（/api/chat）：上游首帧 / 空闲超时被主动中断。
   * reason = first_frame / idle；只记模型名，不记请求内容。
   */
  | "chat.watchdog"
  /**
   * 会话归类与任务绑定（任务对话分流 P1）：chat → task 单向升级与任务回绑。
   * outcome: bound / promoted（正常留痕）或 failed（不挡任务，消息同步会兜底回填）。
   */
  | "conversation.task_link"
  /** emit_component：成功产出 / props 校验失败 / blockKind 未注册。 */
  | "component.emit"
  /** 围栏解析失败 → 退化成源码文本（静默降级的计数点）。 */
  | "block.degraded"
  /** scene3d 渲染结果：ok 由成功路径不打（省事件量），只打 webgl_unsupported / chunk_error。 */
  | "scene3d.render"
  /** 提示词预取挑中了哪些 kind（客户端，仅开发模式）。 */
  | "prompt.picks"
  /**
   * 文档语义字段的生成结果（docs/03-文档系统与协作/上下文系统设计.md §3.2）：
   * skipped / no_model / ok / invalid_output / stale / error，只记结构与原因。
   */
  | "context.summary"
  /** 切片嵌入结果（P1 §3.3）：chunk 数 / 嵌入数 / 复用数 / 原因（no_model 等）。 */
  | "context.ingest"
  /** pgvector 不可用回落进程内余弦的事件（§4.2 自动降级必须留痕）。 */
  | "context.vector_fallback"
  /**
   * 上下文注入结果（P2 §5.1）：本轮有没有查文档、注没注入、命中了哪些
   * 文档 id 与裁剪统计——只记结构与 id，不记内容（可观测性规矩）。
   * outcome：injected / skipped（L1 不查或 L0 空）/ error。
   */
  | "context.inject"
  /**
   * A2 检索重排（docs/00-总览与理念/对标WeKnora与screenpipe的第二大脑补全方向.md §五 A2）：
   * outcome = applied / skipped（no_model）/ fallback（unparsable / 调用异常）。
   * 只记候选数、置顶数、耗时与原因，不记查询词与文档标题（可观测性规矩）。
   */
  | "retrieval.rerank"
  /**
   * scene3d 可玩场景（G1，docs/02-3D与世界块/游戏块能力方案.md §四）的会话事件：
   * started / resumed / paused——回答"游戏是否真的被玩了"（比渲染率
   * 更诚实的指标）。由容器焦点状态迁移驱动，不节流。
   */
  | "game.session"
  | "game.travel"
  /**
   * 文档写权限（主流程审查 M2，docs/03-文档系统与协作/团队协作方案.md §5.4）：
   * 接收者（edit 档）只共编标题/正文，碰了仅所有者能动的字段（置顶/草稿/文件夹/
   * 标签/摘要/类型）→ 422 并留痕。出现即说明有 UI 没按 PATCH_FIELD_SCOPE 收口。
   */
  | "doc.patch.field_denied"
  /**
   * 整会话定稿的合并降级（主流程审查 M4，documents/compose.ts）：逐字校验
   * 不通过（草稿被人工编辑 / 消息被删 / 旧格式）→ 回退为末尾追加。
   * 降级本身保守安全，但顺序可能因此不符合时间序，必须能看见。
   */
  | "doc.merge.reorder_fallback"
  /**
   * 全量导出（第二大脑能力补全方案 F4）：范围 / 篇数 / 附件数 / 缺失数 / 字节 / 耗时，
   * 不记内容。attachment_missing = 磁盘缺附件文件（不挡导出，manifest 标注，必须留痕）。
   */
  | "docs.export"
  | "docs.export.attachment_missing"
  /**
   * 协作活动流写失败（团队协作方案 §5.2）：活动是旁路，写失败不阻塞
   * 主写入点但必须留痕——排查"通知没到"从这里进。
   */
  | "collab.activity_write_failed"
  | "collab.email_digest_sent"
  | "collab.email_digest_failed"
  | "collab.email_digest_skipped"
  /**
   * 通知中心（通知中心与任务台轻量化方案）：已见游标读写失败——游标是旁路，
   * 失败不阻塞铃铛但必须留痕，排查"完成通知一直不消 / 一直弹"从这里进。
   */
  | "notifications.cursor_read_failed"
  | "notifications.cursor_write_failed"
  /**
   * 知识回流（第二大脑能力补全方案 F1）：更新日志写入 / 清理失败与 wikiSeenAt
   * 游标读写失败——旁路失败不阻塞主写入，但必须留痕。
   */
  | "wiki.update.record"
  | "wiki.update.record_failed"
  | "wiki.update.prune_failed"
  | "wiki.cursor_read_failed"
  | "wiki.cursor_write_failed"
  /** 待裁决（F2）：只记结构（结果 / 选项 / 是否有说明 / 同篇条目数 / 是否派发提案任务），不记说明与摘录。 */
  | "wiki.adjudication"
  /**
   * 整理归档（智库实施方案 P1）：wiki_upsert 的落点结果。
   * outcome：created / merged / noop——noop（重复整理被去重挡下）是正常路径，
   * 也是"去重真的在工作"的唯一证据，必须留痕。
   */
  | "wiki.ingest"
  /**
   * 索引页自动维护（Wiki 能力补强 P1-1）：created / updated / unchanged /
   * frozen（人改已冻结）/ empty。frozen 是"自动维护真的停下来了"的唯一证据。
   */
  | "wiki.index"
  /**
   * 分区导语自动生成（docs/04-知识区与Wiki/索引导语自动生成.md）：
   * generated / frozen / empty / not_index / no_model / invalid_output / error。
   * frozen 是"人改过索引页、自动生成真的停了"的唯一证据。
   */
  | "wiki.intro"
  /**
   * L0 归属判定（主题页编译一致性 §5.3）：转正 / 导入 / 标签变更 / 提案签收后
   * 记一条确定性结论——merge-suggested / ambiguous / pending-cluster / unfiled。
   * 只做判定与留痕，不写来源；后续自动化（B6）据此决定要不要建编译任务。
   */
  | "wiki.membership"
  /**
   * 索引树自动归位（索引树可视化维护与自动归位方案 §4.3）：
   * placed / skipped / error。只记数量与批次，不记文档内容。
   * 没有匹配索引时 skipped 增加是正常路径，不是故障。
   */
  | "wiki.structure.auto"
  /**
   * 导航批次撤销（同方案 §3.4）：restored / error(reason)。
   * batch-missing / has-later-changes / index-not-empty 是"撤销被正确拒绝"的证据。
   */
  | "wiki.structure.undo"
  /**
   * 确定性自动并入（主题页编译一致性 §12.4）：唯一命中主题页时直接追加来源声明。
   * added = 本次真正新增的来源数；outcome=error 只出现在每日兜底单个 owner 失败。
   * 不花 token、不动正文，是「并入不再需要签收」的唯一证据。
   */
  | "wiki.merge.auto"
  /**
   * 自动并入撤销（主流程审查 M11）：主题页来源区手动撤销一条自动补入的来源。
   * 记 {topicId, docId} 便于对账；并发冲突走 409 返回，不在这里记 warn。
   */
  | "wiki.merge.auto_undo"
  /**
   * 主题页重复闸（主题页重复编译防护与合并方案 §4.3）：新建 / 转正被同源页拦下。
   * 只记目标页与相似度（不记正文）；"blocked" 说明硬闸在工作，不是故障。
   */
  | "wiki.topic.duplicate_blocked"
  /** 人工显式「仍然新建」（forceNewTopic）：越过 409 的唯一出口，必须留痕。 */
  | "wiki.topic.duplicate_override"
  /**
   * 主题页合并 / 撤销合并（主题页重复编译防护与合并方案 §4.5，P1）：人工直接执行。
   * 只记结构（from / to / 来源数 / 章节数 / 是否 unmerge），不记正文。
   */
  | "wiki.topic.merge"
  /**
   * 自动编译请求（主题页编译一致性 §5.4 / §6.3）：DB 队列的入队与派发。
   * outcome：queued / merged / skipped / deferred / dispatched / canceled / error。
   * "deferred" 是护栏在工作（owner 忙 / 冷却 / 每日预算），不是故障。
   */
  | "wiki.compile.request"
  /**
   * Markdown 批量导入（可感知方案 阶段四，/api/wiki/import）：一次一条汇总——
   * requested / imported / rejected / bytes。导入量是"冷启动转化"的核心指标，
   * rejected 里 not-markdown 占比能反过来指导"要不要支持 txt"。
   */
  | "wiki.import"
  /**
   * 网页剪藏（docs/05-对话与Agent/外部上下文源方案.md P0）：ok / duplicate / error(reason)。
   * 只记结构与原因（URL 不进事件），失败路径全靠它留痕；
   * ok 带 strategy（readability / article / jsonld）——看回退链哪一档在兜底。
   */
  | "wiki.clip"
  /**
   * 虚拟形象素材预加载（docs/02-3D与世界块/虚拟形象交互与体验优化方案.md §3.4）：
   * outcome=ok/partial/error，只记数量与失败数，不记资源内容。
   */
  | "mascot.preload"
  /**
   * 删除文档时的附件清理（网页剪藏整体优化方案 §6.3.7）：只记数量，不记文件名。
   * outcome=partial 表示磁盘文件删除失败（删稿不受影响，靠事件发现残留）。
   */
  | "doc.delete"
  /**
   * 图片画廊缩略图（docs/04-知识区与Wiki/图片画廊与对话图片引用方案.md §5.2）：
   * result = miss（首次生成）/ fail（回退原图）。生成失败是静默降级路径，
   * 必须留痕，否则"画廊首屏越来越慢"永远查不到原因。
   */
  | "gallery.thumb"
  /**
   * AI 图片描述（P2，图片画廊方案 §5.5）：
   * result = ok / skip（no_model / locked）/ fail。跳过与失败都是静默降级，
   * 不留痕就查不到"为什么这批图没有描述"。
   */
  | "gallery.caption"
  /**
   * 定稿内联图外置化（P2）：把 content 里的 base64 图搬成附件。
   * result = ok / partial（部分图没搬成功，保留原 data URL）。
   */
  | "doc.images"
  /**
   * 消息图片外置（图片存储与加载策略方案 §3.3 / P1）：落库前把 dataUrl 搬成附件。
   * result = ok / partial（单张失败保留 dataUrl，不阻断保存）。
   */
  | "message.image.persist"
  /**
   * 消息图片还原（P1）：`/api/chat` 组装请求前把附件引用读回 dataUrl。
   * result = missing 表示有图解析不到（已删 / 越权 / 文件丢失），只记张数。
   */
  | "message.image.resolve"
  /**
   * 存量消息图片迁移（P1 脚本 `db:migrate-message-images`）：
   * 只记扫描 / 改动 / 成功 / 失败计数，不记消息内容。
   */
  | "message.image.migrate"
  /** 附件盘余量不足（写路径 `statfs` 探测，每小时最多一条）：只记 MB 数。 */
  | "storage.warn"
  /**
   * 附件巡检（`pnpm db:audit-attachments`）：无主 / 缺失 / 大小不符 / 哈希不符 / 缺尺寸。
   * 只记五类计数，不记文件名。
   */
  | "attachment.audit"
  /**
   * 文档体检（智库实施方案 P2，scripts/wiki-lint.ts）：每次跑一条 summary，
   * 记 checked 与三类问题的计数——跨次运行对比趋势，这就是"LINT 先事件留痕"。
   */
  | "wiki.lint"
  /**
   * 体检问题同步（批 3 A4）：lint_audit 每次把结果写进生命周期表，
   * 记 opened / fixed / resolved / superseded 计数，不记原因文本与正文。
   */
  | "wiki.issue.sync"
  /** 体检问题状态变更（人显式忽略 / 已处理 / 重开）：只记 from/to 与档位。 */
  | "wiki.issue.status"
  /** L0 低风险自动修复（批 3 A4）：只记尝试 / 修复 / 跳过数，不记文档内容。 */
  | "wiki.issue.auto_fix"
  /**
   * 知识区 URL 降级（docs/04-知识区与Wiki/索引即分区方案.md D7）：旧 `?space=`
   * 随空间退役被忽略、回落「全部」。出现即说明存量分享链接仍在流转，值得看见。
   */
  | "wiki.query"
  /**
   * Agent 编排（docs/05-对话与Agent/Agent编排方案.md §10，A0）：任务与提案的全生命周期。
   * 只记结构不记正文——goal / 整理内容一概不进事件，靠 taskId 关联库内记录。
   * 签收率 = accepted / (accepted + rejected)，按 kind 分开统计。
   */
  | "agent.task.queued"
  | "agent.task.started"
  /** 任务工具循环的一步：本轮调了哪些工具、累计 token。卡在哪一步靠它。 */
  | "agent.step"
  /** 单步 usage 分项（预算治理方案 §4.2）：input / cached / output / billable，用于校准预算。 */
  | "agent.step.usage"
  /** 预算水位提醒（≥70%）：只记结构，不记正文（方案 §4.3）。 */
  | "agent.budget.warn"
  /** 进入 wrap-up 强制收尾（≥85%，方案 §4.3）。 */
  | "agent.budget.soft_limit"
  /** 步间上下文裁剪（方案 §4.5）：省略条数与估算节省 token。 */
  | "agent.context.pruned"
  | "agent.task.finished"
  | "agent.task.failed"
  | "agent.proposal.created"
  | "agent.proposal.accepted"
  /** 低风险元数据自动生效（提案简化方案 §3，L0）：标签追加 / 移动目录直接落库，不占签收。 */
  | "agent.proposal.auto_applied"
  /** 简报 / 体检报告自动入库（提案简化方案 §4.5 / 拍板 4）：固定产物直接落正式文档，不占签收。 */
  | "agent.report.auto_filed"
  /**
   * 任务事件（步骤时间线）写入失败（任务对话收敛方案 P2）：事件是旁路，
   * 写失败不打断任务，但必须留痕——否则对话任务卡的时间线缺失无从排查。
   */
  | "agent.task_event_failed"
  | "agent.proposal.rejected"
  | "agent.proposal.stale"
  /** 提案留存清理（B0）：超期 pending 转 stale / 历史删除的条数，低频巡检。 */
  | "agent.proposal.cleaned"
  /**
   * 签收时的类型白名单再校验（主流程审查 M3）：提案里的 docKind 不在
   * AGENT_WRITABLE_DOC_KINDS（如 index 或过期值）→ 落库前丢弃并留痕。
   * 出现即说明提案产生端与 taxonomy 白名单脱节了。
   */
  | "agent.proposal.docKind_dropped"
  /** 人工取消（只能撤 queued；running 靠租约回收，方案 §5.2）。 */
  | "agent.task.canceled"
  | "agent.task.cancel_requested"
  /** 命中在飞去重（B5）：重复点击没有新建任务，直接复用已有行。 */
  | "agent.task.deduped"
  /** 历史重复清理（B5）：取消多余在飞任务 / 取代同日旧简报提案的条数。 */
  | "agent.brief.deduped"
  /** 定时任务真的触发了吗（A3）：自动调度是否在跑的唯一证据。 */
  | "agent.schedule.fired"
  /**
   * 定时简报被成本闸跳过（今日上下文重构 §5.4 P0）：空库 / 无变化不值得跑模型。
   * 只记原因（cold_start / quiet），不记内容。
   */
  | "agent.brief.skipped"
  /**
   * 用户自定义任务模板（批 5 A8）：加载期校验失败 / id 重复 / 定时模板派发。
   * 只记文件名、id 与原因，不记目标正文（可观测性规矩）。
   */
  | "agent.user_task"
  /**
   * 订阅源同步（批 6 A6）：synced / error / item_error / added / removed。
   * 只记条数、订阅 id 截断与失败原因，不记 feed 内容与条目标题。
   */
  | "inbox.subscription"
  /**
   * 信号计数被扫描上限截断（主流程审查 M8 / §7.2-17）：`value` 只是下界，
   * UI 显示「≥N」。出现即说明过期主题 / 未读评论的量级超出单次扫描，
   * 该扩上限或换查询口径。
   */
  | "agent.signals.truncated"
  /** 预算耗尽但已有提案的软着陆（A4）：wiki_compile 的「部分完成」，值得看见。 */
  | "agent.task.partial"
  /** 提案全部签收、任务收进 done（A4 补）：任务生命周期闭环的一条证据。 */
  | "agent.task.reviewed"
  /** 待签收任务收敛（第 2 步）：提案处理完或超期后补写 done / expired 的条数。 */
  | "agent.task.reconciled"
  /**
   * worker 唤醒通道（B7）：LISTEN 建立 / 断开 / 通知通道报错。
   * 只记结果，不记任务内容——跨进程通知只是"看一眼队列"。
   */
  | "agent.worker"
  /**
   * MCP 只读出口（docs/05-对话与Agent/MCP服务端方案.md §7.1）：身份绑定 / 工具调用 / 检索降级。
   * 只记结构与原因——query 截断记前 40 字符，正文一概不进事件。
   */
  | "mcp.start"
  | "mcp.tool"
  | "mcp.search_mode"
  /** 令牌鉴权（HTTP / REST）：只记结果与 tokenId，不落令牌。 */
  | "mcp.auth"
  /** 写工具（save_to_inbox）：ok / duplicate / error。 */
  | "mcp.write"
  /** REST 上下文端点：ok / empty + 字符数。 */
  | "mcp.context"
  /**
   * 外部内容入库（docs/05-对话与Agent/外部内容投递入口方案.md §4.4）：REST / 扩展 / 快捷指令 / 邮件
   * 共用一条审计——source（api/clip/shortcut/extension/email）+ outcome + docId + chars。
   * 不落正文、不落 URL、不落令牌。
   */
  | "external.ingest"
  /**
   * 文件入库解析（批 4 A5）：source=upload + outcome（ok / degraded）+ 格式 / 字节 / 字符数。
   * 降级表示"原文留档但没提取出正文"（扫描件等），只记原因码，不记正文。
   */
  | "inbox.parse";

export type LogLevel = "debug" | "info" | "warn" | "error";

/**
 * 一轮回答的上下文。
 *
 * `turnId` 是这里最重要的一个字段：以前 `tool.call` 事件里只有 provider / model，
 * 一条事件**归属不到某一轮**——出问题时只能靠时间戳猜。现在同一轮里所有事件
 * 都自动带上同一个 turnId，`grep '"turnId":"xxx"'` 就能把这一轮捞出来。
 */
export interface TurnContext {
  turnId: string;
  conversationId?: string;
  providerId?: string;
  model?: string;
}

export interface EventRecord {
  /** schema 版本，见 `EVENT_SCHEMA_VERSION`。 */
  v: number;
  /** ISO 时间戳。 */
  t: string;
  level: LogLevel;
  event: LoomEvent;
  /** 本轮上下文（由 ALS 自动填，客户端为 undefined）。 */
  ctx?: TurnContext;
  /** 事件自有字段，只含标量（见 `pickScalars`）。 */
  fields: Record<string, unknown>;
}

/**
 * 输出层接口。
 *
 * 换日志后端 = 换这个函数：P1 接 pino、测试接内存数组、客户端接 console，
 * 调用点与事件语义都不动。
 */
export type LogSink = (record: EventRecord) => void;

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

/** 只输出一次的 key 集合：流式期间同一条坏围栏会被反复解析，不能每帧都打。 */
const SEEN = new Set<string>();
const SEEN_MAX = 1000;

/* ------------------------------ 输出层 ------------------------------ */

/**
 * 默认 sink：一行一条 JSON 打到 console。
 *
 * 它是"没装别的 sink 时"的兜底（客户端、verify 脚本都走它），
 * 所以**行为必须保持跟改造前一致**，否则 verify/observability.ts 会突然抓不到事件。
 */
export const consoleSink: LogSink = ({ v, t, level, event, ctx, fields }) => {
  console.info(
    `[loom] ${JSON.stringify({ t, v, level, event, ...(ctx ? { ctx } : {}), ...fields })}`,
  );
};

/**
 * sink 存在 **globalThis** 上，而不是模块内的一个变量。
 *
 * 原因：`instrumentation.ts` 与 Route Handler **不共享模块实例**（这个项目里已经
 * 踩过一次，见 loader 那边的注释）。如果 sink 只是模块变量，那么 instrumentation
 * 装好的 pino 只有它自己那一份能看到，route handler 里的 `logEvent` 仍然走默认
 * console sink —— 装了等于没装。走 globalThis 才是"进程内一处安装、到处生效"。
 */
declare global {
  // eslint-disable-next-line no-var
  var __loomSink: LogSink | undefined;
}

function currentSink(): LogSink {
  return globalThis.__loomSink ?? consoleSink;
}

/**
 * 换掉输出层。
 *
 * `instrumentation.ts` 在服务端启动时装 pino sink；测试里可以装一个内存 sink
 * 直接断言事件内容，不用再去抓 console。
 */
export function installSink(next: LogSink): void {
  globalThis.__loomSink = next;
}

/** 恢复默认输出（测试用）。 */
export function resetSink(): void {
  globalThis.__loomSink = undefined;
}

/* ------------------------------ 上下文层 ------------------------------ */

/**
 * 异步上下文存储（ALS）的抽象。
 *
 * 这里只声明接口、不 import `node:async_hooks`：那个模块是**服务端专用**，
 * 而本文件会被打进客户端 bundle（system-prompt 在浏览器里也打事件），
 * 静态引用 node: 内置模块会让客户端构建失败或引入 polyfill。
 * 真正的实现由 `observability-node.ts` 通过 `installTurnStore()` 注册进来。
 */
export interface TurnStore {
  run<T>(store: TurnContext, fn: () => T): T;
  getStore(): TurnContext | undefined;
}

let turnStore: TurnStore | null = null;

/** 服务端启动时调用一次（见 `observability-node.ts`）。客户端不调用 → 没有上下文。 */
export function installTurnStore(store: TurnStore | null): void {
  turnStore = store;
}

export function currentTurnContext(): TurnContext | undefined {
  try {
    return turnStore?.getStore();
  } catch {
    return undefined;
  }
}

/**
 * 把一段执行包进"本轮"上下文。
 *
 * ALS 的上下文会沿异步延续传播：ReadableStream 的 start() 在 run 内执行，
 * 后面 `await runTool(...)` 自然带着同一个 turnId，于是 tool.call /
 * component.emit 不用手传任何参数就自动归属到这一轮。
 *
 * 没有装 store 时（客户端 / 没初始化）退化成直接执行 fn —— 不抛错、不影响主流程。
 */
export function withTurnContext<T>(ctx: TurnContext, fn: () => T): T {
  const store = turnStore;
  return store ? store.run(ctx, fn) : fn();
}

/** 生成一轮回答的 id。短一点够 grep 用就行（不追求全局唯一）。 */
export function newTurnId(): string {
  const c = typeof crypto !== "undefined" ? crypto : undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID().slice(0, 8);
  return Math.random().toString(36).slice(2, 10);
}

/* ------------------------------ 级别与 schema ------------------------------ */

/**
 * 事件的默认级别。
 *
 * 级别的意义是"这条值不值得在正常运行时看见"：
 * 正常路径（block / text / ok）是 debug——量大、只在排查时看；
 * 出了偏差（invalid_args / has_unknown / degraded）是 warn；
 * 工具自己炸了才是 error。调用点可以显式传 level 覆盖。
 */
function defaultLevel(
  event: LoomEvent,
  fields: Record<string, unknown>,
): LogLevel {
  const outcome = typeof fields.outcome === "string" ? fields.outcome : "";
  switch (event) {
    case "prompt.picks":
      return "debug";
    case "chat.tools":
      // 声明支持工具却被网关拒：supportsTools 不可信的直接证据，值得看见。
      return outcome === "gateway_rejected_tools" ? "warn" : "debug";
    case "tool.call":
      if (outcome === "error") return "error";
      if (outcome === "invalid_args" || outcome === "unknown_tool") return "warn";
      return "debug";
    case "chat.retrieval":
      // 预算触顶说明模型在反复检索，值得看见；正常检索只留 debug。
      return outcome === "over_budget" ? "warn" : "debug";
    case "component.describe":
      return outcome === "has_unknown" ? "warn" : "debug";
    case "component.emit":
      // 成功了也留 info：它是"组件块成功率"这个核心指标的分母。
      if (outcome === "invalid_props" || outcome === "unregistered") return "warn";
      return "info";
    case "block.degraded":
      // 静默失效的唯一信号，必须是 warn。
      return "warn";
    case "scene3d.render":
      // 只有降级才打（见事件清单注释），都是 warn。
      return "warn";
    case "wiki.ingest":
    case "wiki.index":
    case "wiki.import":
    case "wiki.lint":
    case "wiki.issue.status":
    case "wiki.issue.auto_fix":
    case "wiki.topic.merge":
      // 体检与问题生命周期都是低频正常路径：debug 够用。
      return "debug";
    case "wiki.issue.sync":
      // 同步失败会让问题清单静默失真，必须看得见。
      return outcome === "error" ? "warn" : "debug";
    case "wiki.membership":
    case "wiki.compile.request":
    case "wiki.structure.auto":
    case "wiki.structure.undo":
      // 智库事件都是低频正常路径：debug 够用（noop 也走这里——它是好消息）。
      return "debug";
    case "wiki.merge.auto":
      // 并入失败要看得见（每日兜底里单个 owner 出错不能静默）。
      return outcome === "error" ? "warn" : "debug";
    case "wiki.merge.auto_undo":
      // 撤销是低频正常路径（手动动作，天然留痕即可）。
      return "debug";
    case "wiki.query":
      // 静默丢筛选是降级路径：必须能被看见，靠 surface 定位还在流传的旧链接。
      return "warn";
    case "wiki.intro":
      // 正常生成 / 无主题是低频正常路径；冻结、模型缺失、输出无效都要看得见。
      return outcome === "generated" || outcome === "empty" ? "debug" : "warn";
    case "wiki.clip":
      // 剪藏失败（抓取/提取/私网拒绝）必须看得见；成功与幂等命中是正常路径。
      return outcome === "error" ? "warn" : "debug";
    case "mascot.preload":
      // 预加载是静默路径：成功只留 debug，部分/全部失败要看得见。
      return outcome === "ok" ? "debug" : "warn";
    case "doc.delete":
      // 删稿正常；附件文件清理失败（partial）说明磁盘有残留，需要看得见。
      return outcome === "partial" ? "warn" : "debug";
    case "gallery.thumb":
      // 生成失败会回退原图（用户无感，但首屏变慢）：必须能被看见。
      return fields.result === "fail" ? "warn" : "debug";
    case "gallery.caption":
      // 视觉调用失败要看得见；no_model 是配置缺口，警告；其余按调试留痕。
      return fields.result === "fail" || fields.reason === "no_model" ? "warn" : "debug";
    case "doc.images":
      // 部分图没搬成功（保留 base64）不会坏文档，但体积与画廊覆盖会变差。
      return fields.result === "partial" ? "warn" : "debug";
    case "wiki.update.record":
      return "debug";
    case "wiki.update.record_failed":
    case "wiki.update.prune_failed":
    case "wiki.cursor_read_failed":
    case "wiki.cursor_write_failed":
      // 更新流是旁路：失败不挡主写入，但静默不得——必须在日志里看见。
      return "warn";
    case "wiki.adjudication":
      // 正常记录 / 派发起草任务低频留痕即可；派发任务失败才 warn。
      return outcome === "error" ? "warn" : "debug";
    case "agent.step":
      // 正常步骤量大，debug；工具执行异常值得看见。
      return outcome === "error" ? "warn" : "debug";
    case "agent.step.usage":
      // 每步一条、量大且正常路径：debug，排查与校准按 kind 聚合。
      return "debug";
    case "agent.budget.warn":
    case "agent.budget.soft_limit":
      // 预算吃紧是"值得看见"的信号（任务即将收尾 / 可能降级）。
      return "warn";
    case "agent.context.pruned":
      return "debug";
    case "agent.task.failed":
      // 任务失败是"静默不了"的路径：不静默截断、必须留痕（方案 §9-4）。
      return "warn";
    case "agent.task.partial":
      // 「部分完成」是诚实的截断，但仍是预算不够的信号：warn。
      return "warn";
    case "agent.signals.truncated":
      // 计数被截断后只是下界：低估必须看得见，否则"数字偏低"永远没人发现。
      return "warn";
    case "agent.proposal.stale":
      // 并发冲突频率：说明任务窗口太长或范围太大，值得看见。
      return "warn";
    case "agent.proposal.docKind_dropped":
      // 提案端与白名单脱节是缺陷信号，丢弃本身是静默降级：必须看得见。
      return "warn";
    case "chat.task_context":
      return outcome === "error" ? "warn" : "debug";
    case "chat.profile":
      // 正常注入 / 无画像是静默路径；注入报错要看得见（但不打断对话）。
      return outcome === "error" ? "warn" : "debug";
    case "chat.watchdog":
      // 上游超时中断是用户可感知的失败（表现为"回答中断"），必须留痕。
      return "warn";
    case "agent.user_task":
      // 模板文件写坏是静默失效的入口（用户以为模板在跑，其实没加载）：必须 warn。
      return outcome === "fired" ? "debug" : "warn";
    case "inbox.subscription":
      // 同步失败会让订阅静默停更；单条条目失败只留 debug。
      return outcome === "error" ? "warn" : "debug";
    case "agent.task_event_failed":
      // 事件旁路写入失败：任务照常跑，但时间线会缺行，必须能被看见。
      return "warn";
    case "conversation.task_link":
      // 正常归类 / 回绑是低频正常路径；绑定失败要看得见（虽由消息同步兜底）。
      return outcome === "failed" ? "warn" : "debug";
    case "doc.patch.field_denied":
      // 权限拒绝发生在正常路径之外（UI 没按字段授权收口）：必须看得见。
      return "warn";
    case "doc.merge.reorder_fallback":
      // 降级是预期内的保守行为（人工编辑过的草稿），但顺序可能失真：keep info。
      return "info";
    case "agent.task.queued":
    case "agent.task.started":
    case "agent.task.finished":
    case "agent.task.reviewed":
    case "agent.task.reconciled":
    case "agent.proposal.created":
    case "agent.proposal.accepted":
    case "agent.proposal.auto_applied":
    case "agent.report.auto_filed":
    case "agent.proposal.rejected":
    case "agent.proposal.cleaned":
    case "agent.task.canceled":
    case "agent.task.cancel_requested":
    case "agent.task.deduped":
    case "agent.brief.deduped":
    case "agent.schedule.fired":
    case "agent.brief.skipped":
    case "agent.worker":
      return "debug";
    case "mcp.start":
      // 身份绑定失败 = 进程拒绝启动的原因，必须看得见。
      return outcome === "ok" ? "debug" : "warn";
    case "mcp.tool":
      if (outcome === "error") return "error";
      if (outcome === "invalid_args") return "warn";
      return "debug";
    case "mcp.search_mode":
      // 向量路降级成纯词法：召回变窄的信号，与 context.vector_fallback 同口径留痕。
      return outcome === "lexical" ? "warn" : "debug";
    case "retrieval.rerank":
      // 正常重排 / 无模型跳过是低频路径（debug）；坏输出与调用异常由调用点显式置 warn。
      return "debug";
    case "mcp.auth":
      return outcome === "ok" ? "debug" : "warn";
    case "mcp.write":
      return outcome === "error" ? "error" : outcome === "duplicate" ? "debug" : "info";
    case "mcp.context":
      return outcome === "empty" ? "warn" : "debug";
    case "external.ingest":
      // 入库成功是核心指标（info）；幂等命中是正常路径；写失败必须 error。
      return outcome === "error" ? "error" : outcome === "duplicate" ? "debug" : "info";
    case "inbox.parse":
      // 正常解析是低频 debug；降级（原文留档但没正文）要让维护者看得见。
      return outcome === "degraded" ? "warn" : "debug";
    default:
      return "info";
  }
}

/**
 * 字段清洗：**只留标量**。
 *
 * 这是"事件里不落用户内容"这条规矩的机制化：以前只靠写的人自觉，
 * 现在就算有人手滑传了对象/数组，也只留下一个类型标记，不会把 props 的
 * 具体文案写进日志。（P1 的 pino redact 是第二道防线。）
 */
function pickScalars(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      out[k] = v;
    } else if (v === null || v === undefined) {
      out[k] = v ?? null;
    } else {
      out[k] = `<${Array.isArray(v) ? "array" : typeof v}>`;
    }
  }
  return out;
}

/**
 * 是否输出。
 *
 * 服务端每轮就几条，值得一直留着（自部署时排障就靠它）；
 * 客户端只在开发模式输出——生产环境往用户控制台刷日志不合适。
 */
function enabled(): boolean {
  return typeof window === "undefined" || process.env.NODE_ENV !== "production";
}

/**
 * 级别门槛，来自 `LOOM_LOG_LEVEL`（默认 debug = 全给，跟改造前一致）。
 *
 * 注意门槛设在**门面层**而不是 sink 里：这样不管后面换成 pino 还是别的后端，
 * 级别过滤的语义都一样（P1 的 pino 只是多一道它自己的过滤）。
 */
function minLevel(): LogLevel {
  const raw = process.env.LOOM_LOG_LEVEL?.toLowerCase();
  return raw === "debug" ||
    raw === "info" ||
    raw === "warn" ||
    raw === "error"
    ? raw
    : "debug";
}

/* ------------------------------ 对外 API ------------------------------ */

/**
 * 打一条事件。
 *
 * 级别不传时按 `defaultLevel` 的映射来（正常路径 debug、偏差 warn、炸了 error）。
 */
export function logEvent(
  event: LoomEvent,
  fields: Record<string, unknown> = {},
  level?: LogLevel,
): void {
  if (!enabled()) return;
  const resolved = level ?? defaultLevel(event, fields);
  if (LEVEL_RANK[resolved] < LEVEL_RANK[minLevel()]) return;

  const record: EventRecord = {
    v: EVENT_SCHEMA_VERSION,
    t: new Date().toISOString(),
    level: resolved,
    event,
    fields: pickScalars(fields),
  };
  const ctx = currentTurnContext();
  if (ctx) record.ctx = ctx;

  try {
    currentSink()(record);
  } catch {
    // 日志写不出来（比如 sink 自己炸了）也不能拖累主流程。
  }
}

/**
 * 同一个 key 只打一次。
 *
 * 给"流式期间会被反复求值"的事件用：一条坏围栏在整个流式过程中会被重解析几十次，
 * 每次都打一条等于刷爆控制台，而我们关心的只是"它发生过 + 原因是什么"。
 */
export function logEventOnce(
  key: string,
  event: LoomEvent,
  fields: Record<string, unknown> = {},
  level?: LogLevel,
): void {
  if (SEEN.has(key)) return;
  // 兜底：长期运行的进程里 key 会无限增长，超了就整体丢弃重新计数。
  if (SEEN.size >= SEEN_MAX) SEEN.clear();
  SEEN.add(key);
  logEvent(event, fields, level);
}
