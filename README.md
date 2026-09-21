# Loom

> **把任意对话编织成任意界面。**
>
> Loom 是一个基于 Next.js 15 构建的多 LLM Chat 平台。它把 AI 回复当作
> "类型化块（Markdown / React 组件 / 图表 / Canvas / 工件）"的流来处理——
> 让用户能读、能复用、能二次精修 AI 产出的任何内容。
>
> Loom **以扩展优先**：所有块、Provider、主题、工具都注册在运行时注册表里，
> 往 `src/extensions/` 丢一个 `.tsx`，就能点亮整个产品。

## 快速开始

```bash
pnpm install
cp .env.local.example .env.local        # 至少填一个供应商的 Key
pnpm dev                                # http://localhost:3000
```

## 目录结构

```
.
├── app/                     # Next.js App Router 页面
├── components/              # UI 基础组件 + 块渲染器 + 工作台外壳
├── lib/                     # llm 网关、对话管线、schema、db、扩展层
├── src/extensions/          # 用户扩展点（git tracked，开箱即用）
│   ├── blocks/              # 注册自定义块
│   ├── providers/           # 注册自定义 LLM Provider
│   ├── themes/              # 注册视觉主题
│   └── tools/               # 注册 AI 可调用的工具（后续里程碑）
├── src/themes/              # 内置主题（默认 + 备选）
├── prisma/                  # SQLite + Prisma schema（里程碑 6 引入）
├── templates/               # 内置工件模板（里程碑 5 引入）
├── PLAN.md                  # 完整实施计划
└── README.md
```

## 设计风格

- **配色**：木色调（沙土 #D4A373 · 赭石棕 #A0522D · 深咖 #6F4E37），奶白底，柔和暖光。
- **字体**：Inter / PingFang SC / Noto Sans SC，等宽 JetBrains Mono。
- **关键词**：现代极简 SaaS、对话优先、柔和暖色、可扩展。
- **支持深色模式**：自动跟随系统。

## 当前进度

里程碑 **1 / 7**（骨架 + 扩展层）进行中——详见 `PLAN.md`。