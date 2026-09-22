import Link from "next/link";
import {
  ArrowRight,
  Blocks,
  Bot,
  Layers,
  Sparkles,
  Workflow,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { registryStats } from "@/lib/extensions";

export default function HomePage() {
  // 从中央注册表实时读取扩展数量（块 / 模型 / 主题 / 工具）。
  const stats = registryStats();
  return (
    <main className="relative isolate min-h-screen overflow-hidden bg-transparent">
      <Header />
      <Hero />

      {/* 价值三栏：icon 容器改用边框 + 主题色文字，不再用主题色填充背景，避免滥用 */}
      <section className="container mx-auto mt-24 grid gap-6 md:grid-cols-3">
        <Feature
          icon={<Bot className="size-5" />}
          title="多 LLM 网关"
          desc="OpenAI · Anthropic · DeepSeek · 任意 OpenAI-兼容供应商——一键切换，会话上下文不丢失。"
        />
        <Feature
          icon={<Blocks className="size-5" />}
          title="可组合块"
          desc="AI 回复按「块协议」路由：Markdown / 组件 / 图表 / Canvas / 工件，五类渲染器自由组合。"
        />
        <Feature
          icon={<Workflow className="size-5" />}
          title="生成式工件"
          desc="一个完整的落地页也能在对话里「提升为工件」，进入「对话 + 预览 + 检视器」工作台二次精修。"
        />
      </section>

      {/* 「由注册表驱动」信息条：白卡 + 浅灰标题条，用来示范"标题框走灰"的层次规范 */}
      <section className="container mx-auto mt-24 overflow-hidden rounded-2xl border border-foreground/10 bg-card shadow-panel">
        <div className="panel-header-surface flex items-center justify-between gap-4 border-b border-foreground/[0.07] px-8 py-3">
          <span className="text-xs font-medium uppercase tracking-[0.14em] text-muted-foreground">
            运行时注册表
          </span>
          <span className="hidden text-xs text-muted-foreground md:inline">
            extensions / blocks · providers · themes · tools
          </span>
        </div>
        <div className="flex items-center justify-between gap-6 p-10">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight text-foreground">
              由注册表驱动
            </h2>
            <p className="mt-2 max-w-xl text-sm text-muted-foreground">
              运行时扩展层支持热插拔。在{" "}
              <code className="font-mono text-foreground">src/extensions/</code>{" "}
              下加自定义块、Provider、主题或工具，无需改动框架代码。
            </p>
          </div>
          <div className="hidden md:block">
            <span className="inline-flex items-center gap-2 rounded-full border border-foreground/12 bg-muted/60 px-3 py-1 text-xs text-muted-foreground">
              <Sparkles className="size-3.5 text-foreground" /> {stats.blocks} 个块 ·{" "}
              {stats.providers} 个模型 · {stats.themes} 个主题 ·{" "}
              {stats.tools} 个工具
            </span>
          </div>
        </div>
      </section>

      <Footer />
    </main>
  );
}

function Header() {
  return (
    /* 顶部标题栏：浅灰条 + 细下边框 + 毛玻璃，是"标题框走灰"的主要落点 */
    <header className="bar-surface sticky top-0 z-40 border-b border-foreground/[0.07]">
      <div className="container mx-auto flex h-16 items-center justify-between">
        <div className="flex items-center gap-2">
          {/* Logo 圆点：唯一使用主题色填充的位置之一，作为品牌锚点 */}
          <span className="inline-flex size-8 items-center justify-center rounded-lg bg-brand text-brand-foreground">
            <Layers className="size-4" />
          </span>
          <span className="text-lg font-semibold tracking-tight text-foreground">Loom</span>
        </div>
        <nav className="flex items-center gap-3">
          <Link
            href="/c/new"
            className="text-sm text-muted-foreground transition hover:text-foreground"
          >
            新对话
          </Link>
          {/* 工作台是"对话 → 工件"链路的终点：没有工件时先建一个再进三栏精修 */}
          <Link
            href="/workspace/new"
            className="text-sm text-muted-foreground transition hover:text-foreground"
          >
            工作台
          </Link>
          <Link
            href="/projects"
            className="text-sm text-muted-foreground transition hover:text-foreground"
          >
            我的项目
          </Link>
          <Button asChild size="sm">
            <Link href="/c/new">
              开始 <ArrowRight className="size-4" />
            </Link>
          </Button>
        </nav>
      </div>
    </header>
  );
}

function Hero() {
  return (
    <section className="container mx-auto mt-16 text-center">
      <span className="inline-flex items-center gap-2 rounded-full border border-foreground/12 bg-card px-4 py-1.5 text-xs text-muted-foreground shadow-panel">
        <span className="size-1.5 rounded-full bg-foreground" />
        Loom 0.1 · 多 LLM，扩展优先
      </span>
      {/* Hero 大标题：去掉渐变与主题色，纯黑字，让正文成为视觉焦点 */}
      <h1 className="mx-auto mt-6 max-w-3xl text-balance text-5xl font-semibold leading-tight tracking-tight text-foreground md:text-6xl">
        把对话
        <br />
        编织成任意界面。
      </h1>
      <p className="mx-auto mt-5 max-w-2xl text-pretty text-base text-muted-foreground md:text-lg">
        Loom 是一个多 LLM Chat 平台，对话流可混排 Markdown / 白名单 React 组件 /
        recharts 图表 / Mermaid & Canvas / 工件落地页。把扩展丢进{" "}
        <code className="font-mono text-foreground">src/extensions/</code>，它们会点亮整个产品。
      </p>

      {/*
        顶部输入区：白底卡片 + 聚焦环主题色，是除主 CTA 外唯一保留主题色的"必要"位置。
      */}
      <form
        action="/c/new"
        className="mx-auto mt-10 flex max-w-2xl gap-3 rounded-2xl border border-foreground/10 bg-card p-3 shadow-panel-lg brand-glow transition focus-within:border-primary/40"
      >
        <input
          name="q"
          placeholder="例如：对比一下 React 与 Vue 的虚拟 DOM，并画一张图"
          className="h-12 flex-1 rounded-xl bg-transparent px-4 text-sm text-foreground outline-none placeholder:text-muted-foreground"
        />
        {/* 主 CTA：唯一用主题色填充的高权重按钮 */}
        <Button type="submit" size="lg" className="rounded-xl">
          开始 <ArrowRight className="size-4" />
        </Button>
      </form>
    </section>
  );
}

function Feature({
  icon,
  title,
  desc,
}: {
  icon: React.ReactNode;
  title: string;
  desc: string;
}) {
  return (
    <Card className="bg-card">
      <CardHeader>
        {/* Icon 容器：去主题色背景，改用细边框 + 黑色 icon，仅作"必要"指示 */}
        <div className="mb-3 inline-flex size-10 items-center justify-center rounded-xl border border-foreground/15 text-foreground">
          {icon}
        </div>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{desc}</CardDescription>
      </CardHeader>
    </Card>
  );
}

function Footer() {
  return (
    <footer className="container mx-auto mt-28 border-t border-foreground/10 pt-10 pb-16 text-sm text-muted-foreground">
      <div className="flex flex-col items-start justify-between gap-4 md:flex-row md:items-center">
        <div className="flex items-center gap-2">
          <span className="inline-flex size-6 items-center justify-center rounded-md bg-brand text-brand-foreground">
            <Layers className="size-3" />
          </span>
          <span>Loom · 把任意对话编织成任意界面。</span>
        </div>
        <div className="flex gap-6">
          <Link href="/projects" className="hover:text-foreground">
            我的项目
          </Link>
          <Link href="/c/new" className="hover:text-foreground">
            新对话
          </Link>
          <Link href="/settings/extensions" className="hover:text-foreground">
            扩展管理
          </Link>
        </div>
      </div>
    </footer>
  );
}