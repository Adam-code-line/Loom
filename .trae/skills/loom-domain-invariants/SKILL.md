---
name: loom-domain-invariants
description: 在 Loom 项目（D:\code\loom）修改文档分类、正式性、简报、可见性、任务状态、提案状态、统计指标或列表上限时使用。先定位领域唯一来源，再决定 SQL / 内存两种形态，最后用等价性测试与架构守卫防止口径再次分裂。适用于「改文档列表 / 任务台 / 状态展示 / 统计数字 / 来源校验 / 搜索筛选」等任务。
---

# Loom 领域口径单一来源工作流

## 什么时候必须用

任务里出现以下任意概念：

- 正式文档 / 草稿 / 收件箱 / 派生内容 / 主题页 / 索引页 / 简报；
- 主题来源 `sourceDocIds`、可见性、共享文档；
- 任务状态（queued / running / awaiting_review / done / failed / canceled / expired）；
- 提案状态（pending / accepted / rejected / stale / superseded）；
- 签收率、接受率、失效率、活跃任务数、文档总数；
- `take` / limit / 分页 / 「最多展示 N 条」。

## 第零步：先找唯一来源

| 概念 | 唯一来源 |
| --- | --- |
| 文档类型 / 正式性 / 简报 / 编译知识 | `src/lib/documents/taxonomy.ts` |
| 主题来源解析与可见性校准 | `src/lib/wiki/sources.ts` |
| 任务状态与分组 | `src/lib/agent/task-status.ts` |
| 提案状态（文案 / 分组 / 已决 / 失效集合） | `src/lib/agent/proposal-status.ts` |
| 提案指标公式（签收率 / 失效率） | `src/lib/agent/metrics.ts`（枚举在 `src/lib/agent/types.ts`） |
| 任务读模型 | `src/lib/agent/work-overview.ts` / `loadTaskBoard` |
| 文档可见性 | `src/lib/documents/access.ts` |
| Wiki 取数上限 | `src/lib/wiki/limits.ts` |

找不到对应模块时，**先新建领域模块**，不要在页面或 API 里直接写判断。

## 第一步：判断技术形态

同一个概念可能需要两种形态：

1. **SQL 形态**：Prisma `where` 片段，用于 `findMany` / `count`；
2. **内存形态**：纯函数，用于已加载对象、组件和测试。

要求：

- 两者由同一组常量派生，禁止各写一份字符串数组；
- 新增一种 docKind / status 时，先改常量与 `Record<Union, …>`；
- 加一条测试：用最小 where 模拟器验证 SQL 形态与内存谓词对同一批样本给出相同结果。

## 第二步：检查调用点

- 页面 / 组件是否自己 `prisma.findMany` 了已有读模型的数据？改为调用读模型。
- 是否在组件里维护 `Record<string, string>` 状态表？改为 `TASK_STATUS_META`。
- 是否用 `take: N` 的结果算总数、活跃数、覆盖率、查重？改为 `limit + 1` + `truncated`。
- 是否手写了 `docKind: { notIn: […] }`、`"今日上下文"`、`docKind === "brief"`？改为领域函数。

## 第三步：写测试

至少覆盖：

- SQL / 内存等价性；
- 新增枚举值的穷尽映射；
- 架构守卫：禁止在领域模块之外复制关键字符串或 `notIn` 过滤；
- 若涉及用户可见行为，补一条组件或读模型契约测试。

## 第四步：验证与提交

```bash
npx tsc --noEmit
pnpm verify
```

涉及共享来源、任务台分组、Wiki 搜索时，再手动检查相关页面：

- `/docs/wiki`：主题来源数、broken 状态；
- `/docs/:id`：阅读左栏、反链；
- `/today?view=all`：活跃 / 历史 / 过期任务；
- `/docs/wiki/search?q=…&space=…`：空间筛选是否同时作用于主题与文档。

## 反模式清单

- 在组件里复制一份状态文案或状态集合；
- 在 API route 里重新拼「正式文档」条件；
- 用 `take` 的结果当总数；
- 只改 SQL 不改内存谓词，或反过来；
- 发现重复逻辑后说「以后统一」；
- 为兼容旧代码保留一个同名 re-export，而不是更新调用点。
