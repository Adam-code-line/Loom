![Loom 知识织机](./docs/assets/readme/banner.jpg)

# Loom · 知识织机

> **对话是线，文档是布。**

[![Next.js 15](https://img.shields.io/badge/Next.js-15-000000?logo=nextdotjs&logoColor=white)](https://nextjs.org)
[![React 19](https://img.shields.io/badge/React-19-087EA4?logo=react&logoColor=white)](https://react.dev)
[![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![PostgreSQL 18 + pgvector](https://img.shields.io/badge/PostgreSQL-18%20%2B%20pgvector-4169E1?logo=postgresql&logoColor=white)](https://github.com/pgvector/pgvector)
[![Tests](https://img.shields.io/badge/tests-1866%20passing-brightgreen)](./verify)
[![Self-hosted](https://img.shields.io/badge/deploy-self--hosted-8B5E34)](./docs/06-工程与基础设施/自托管与SaaS部署方案.md)

Loom 是一个**自托管的对话式智库**。AI 不只是回答问题——它把聊出来的结论定稿成文档、
编译成主题页，并在后台持续整理你的知识库；下一次提问时，它先读你已经沉淀的那部分。

数据留在你自己的本机 PostgreSQL。每一次回答引用库里的哪几篇、哪一层（编译知识还是原始片段），
都写在回复的「来源」块里，可以点开核对。

## 为什么做 Loom

今天大多数人用 AI 的方式，上下文在对话里出生，也在对话里消失：关掉窗口，结论就散了；
下次再问，模型从零开始检索推理。RAG 解决了「查得到」，但没有解决「知识没有积累」。

Karpathy 在 2026 年 4 月提出的 **LLM Wiki** 设想给出了另一条路：让模型维护一层可读、可改、
可回滚的 Markdown 知识层，写入时就编译好，查询时直接读。Loom 把这套设想做成了有权限、
可协作、可审计的产品：

1. **对话即创作**——聊出来的结论一键定稿为文档，继续写、继续改，块保持可交互；
2. **文档反哺对话**——Agent 把文档编译成主题页与索引页；下一轮对话先注入编译知识，
   不够再检索原始片段，并标注来源层级；
3. **AI 在后台打工**——整理收件箱、体检文档、编译主题、生成每日简报；
   所有产出以**提案**交付，人签收之后才入库，**AI 永不直接修改定稿**。

![Loom 首页：交互织机](./docs/assets/readme/home.png)

## 它和一般 Chat 有什么不同

| 一般 Chat | Loom |
| --- | --- |
| 回复是一段 Markdown 文本 | 回复是**类型化块流**：图表、画布、表格、表单、3D 场景逐块渲染 |
| 表格与图表只能"看" | 块**可交互、可就地编辑**，改完直接回写这条消息 |
| 模型手写 JSON，常写坏 | 块**由工具产出**：模型只填结构化参数，schema 校验失败会回传错误让模型自愈 |
| 每次提问都从零检索 | **三级注入**：主题页 / 索引页优先，原始片段兜底，来源逐条标注 |
| 知识越用越乱，收件箱永不空 | Agent **整理 / 体检 / 编译 / 简报**，产出提案，人只签收 |
| 知识散落在各家云服务 | 文档、向量、登录态全部在本机 PostgreSQL，可备份可迁移 |

## 产品一览

### 对话即创作：回复是活的页面

模型输出围栏，客户端增量解析成 10 类块（`markdown` / `chart` / `canvas` / `table` / `form` /
`component` / `scene3d` / `source` / `whiteboard` / `degraded`），逐帧渲染、块 id 跨帧稳定。
图表能点柱子追问，表格能排序与点行发问，场景能走进——下图是一段「画个太阳系」的对话，
行星轨道由声明式 3D 块实时渲染：

![对话中的 3D 场景块](./docs/assets/readme/chat.png)

### 知识沉淀：文档与主题页

会话中的结论可以定稿为文档：可写编辑、目录树、标签、中文全文检索、版本 diff、只读分享。
文档之上再编译出主题页与索引页，作为下一轮对话的**优先上下文**。草稿先进收件箱，
每会话最多一份、按时间序合并，人工改动即冻结自动覆盖。

![知识首页：主题页、索引页与收件箱](./docs/assets/readme/wiki.png)

![文档阅读页：可写、可回溯](./docs/assets/readme/doc.png)

### 知识网络：双链与图谱

`[[双链]]` 自动建立反链；知识图谱从引用、标签、语义相似三种真实关系派生边，
2D / 3D 两种视图。图不是装饰——它是检索与解释的导航层。

![知识图谱](./docs/assets/readme/graph.png)

### Agent 在后台打工：提案与签收

后台 Worker 执行四类任务：收件箱整理、文档体检（孤立 / 过时 / 矛盾 / 缺链）、
主题页编译、每日简报。产物一律作为提案进入任务台，diff 审阅后接受或拒绝；
被拒绝的提案同样留痕——执行可以回滚，经验不会丢。

![任务台：模板任务、签收率与收件箱](./docs/assets/readme/today.png)

## 理论根基

Loom 的每个关键机制都能对应到 2025–2026 年的研究与工程实践，不是凭手感堆出来的：

| 论文 | 出处 | 落点在 Loom |
| --- | --- | --- |
| **WikiSkill: Compiling Agent Experience into Persistent Knowledge for Skill Evolution** | [arXiv:2608.27454](https://arxiv.org/abs/2608.27454)（2026） | Agent 产出经门控校验与回滚后才落库；提案被拒也是可复用经验 |
| **Infini Memory: Maintainable Topic Documents for Long-Term LLM Agent Memory** | [arXiv:2606.10677](https://arxiv.org/abs/2606.10677)（2026） | 记忆 = 可维护的主题文档：草稿缓冲区、周期固化、主题页与相关文档 |
| **Agentic Context Engineering (ACE): Evolving Contexts for Self-Improving Language Models** | [arXiv:2510.04618](https://arxiv.org/abs/2510.04618)（ICLR 2026） | 上下文按轮增量修订而非重写：提示词按本轮输入裁剪，编译知识优先注入 |
| **NoLiMa: Long-Context Evaluation Beyond Literal Matching** | [arXiv:2502.05167](https://arxiv.org/abs/2502.05167)（ICML 2025） | 注入链做预算裁剪：检索优先，而不是把上下文无脑塞满 |
| **Generative User Interfaces: A Definition and Design Space** | [arXiv:2612.10732](https://arxiv.org/abs/2612.10732)（2026） | 块协议 = 类型化数据 + 声明式渲染 + 就地编辑；一份 Zod schema 三用（校验 / 表单 / 示例） |
| **Stop DDoS Attacking the Research Community with AI-Generated Survey Papers** | [arXiv:2510.09686](https://arxiv.org/abs/2510.09686)（NeurIPS 2025 立场论文） | Human-AI Curation Loop：AI 只产出提案，人签收；治理结构内建在产品里 |

范式源头是 Karpathy 的 [LLM Wiki idea file](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)
（2026-04）：raw / wiki / schema 三层与 ingest / query / lint 三个动作，
对应 Loom 的定稿、主题页、`wiki:lint` 与索引生成。延伸阅读：A-MEM（[arXiv:2502.12110](https://arxiv.org/abs/2502.12110)）、
GraphRAG-Bench（[arXiv:2506.05690](https://arxiv.org/abs/2506.05690)）、
Context Engineering 综述（[arXiv:2507.13334](https://arxiv.org/abs/2507.13334)）、
MCP 综述（[arXiv:2503.23278](https://arxiv.org/abs/2503.23278)）。

## 架构

```mermaid
flowchart LR
  U[你的输入] --> API["/api/chat"]
  API --> LLM["LLM 适配层<br/>四家官方 + OpenAI 兼容网关"]
  LLM -- NDJSON 流 --> PARSE["增量块解析<br/>跨帧 id 稳定"]
  PARSE --> RENDER["BlockScheduler<br/>10 类块渲染"]
  API --> TOOL["工具循环<br/>emit_* 产块"]
  API --> INJECT["三级注入<br/>主题页 → 原始片段"]
  DOC[("文档<br/>pgvector 混合检索")] --> INJECT
  WIKI[("主题页 / 索引页")] --> INJECT
  AGENT["Agent Worker<br/>整理 / 体检 / 编译 / 简报"] -- 提案 --> REVIEW["任务台签收"]
  REVIEW -- 接受 --> DOC
  REVIEW -- 接受 --> WIKI
  DOC --> WIKI
```

**技术底盘**：Next.js 15（App Router）+ React 19 + TypeScript strict；PostgreSQL 18 + pgvector，
Prisma 管理 32 个数据模型，58 个 API 路由；检索是中文分词词法 + 向量双路召回、RRF 融合；
登录用邮箱魔法链接（better-auth），对话与文档按用户隔离；另有只读 MCP 出口，
Cursor / Claude Desktop 等工具可以直接检索这座智库。

**回归**：110 个测试文件、1866 条断言（`pnpm verify`），覆盖流式增量解析、注入闸门、
提案状态机、权限谓词与主题令牌扫描。

### 工程上难在哪

- **流式块协议**：跨帧保持块 id 稳定，增量解析不重排、不闪烁；解析失败退化为源码文本而不是抛错。
  通用 parser 给不了这两条，所以自研（见 [依赖清单](./docs/06-工程与基础设施/依赖清单与引入标准.md)）。
- **上下文注入**：先编译知识、再原始片段，按预算裁剪；没命中、被裁剪都要留结构化事件，
  否则"AI 为什么这么答"无从排查。
- **Agent 治理**：提案状态机 + 租约回收 + 合并可撤销；接收者只共编标题与正文，
  可见性谓词管住全部读路径——"无权 = 不存在"。

## 设计理念

- **面向人的展示优先于面向机器的组织。** chunk、向量、摘要都是可重建的派生层；
  整理出来的知识必须是愿意打开的页面，而不是一堆索引。
- **上下文的联系可以加强人的联系。** 协作从"共享一份整理好的上下文"开始，粒度永远是文档。
- **关联胜过切换。** 对话负责产生与整理，文档负责沉淀与复用；搜索、共享、权限都以文档为边界。
- **自托管优先。** 上下文是个人与团队的敏感资产，云服务只做可选的演示与转发。

## 五分钟跑起来

```bash
git clone https://github.com/Adam-code-line/Loom.git && cd Loom
pnpm install
docker compose up -d        # PostgreSQL 18 + pgvector，容器 loom-db，端口 5433
cp .env.local.example .env  # 填 DATABASE_URL：Docker 默认 postgresql://postgres:123456@localhost:5433/loom（必须放 .env）
pnpm db:migrate             # 首次：按 prisma/migrations 建表
pnpm dev                    # http://localhost:3000
```

不配任何模型 Key 也能完整体验：自动进入**演示模式（离线 Provider）**，
走一遍对话 → 块渲染 → 定稿 → 主题页的全链路。配上 Key 后自动切换真实模型。

## 路线与文档

已上线：富渲染对话、文档与主题页、混合检索注入、团队共享 ACL、四类 Agent 任务与提案签收、
MCP 只读出口。接下来：团队任务分配、RSS 与 Notion 直迁、实时共编（触发条件成熟再排期）。

完整文档索引见 [docs/README.md](./docs/README.md)；从零参与开发见
[协作开发入门指南](./docs/00-总览与理念/协作开发入门指南.md)；非技术背景可先读
[项目计划书](./docs/00-总览与理念/项目计划书.md)。
