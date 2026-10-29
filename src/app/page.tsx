import Link from "next/link";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { arrowIcon as ArrowRight, brandIcon as Layers, landing } from "@/content/landing";
import { registryStats } from "@/lib/extensions";

/**
 * 首页。
 *
 * 这一页**不含任何文案**：全部来自 `src/content/landing.ts`，
 * 改文案只改那一个文件。这里只负责排布，以及把注册表的真实数字填进去
 * （数字不写死在数据文件里 —— 否则加一个扩展就过期一次）。
 *
 * 校验见 `verify/landing.ts`：它会核对数据文件里列的块 kind 是否真的注册过。
 */
export default function HomePage() {
  // 从中央注册表实时读取扩展数量（块 / 模型 / 主题 / 工具 / 包）。
  const stats = registryStats();

  return (
    <main className="cosmic-field cosmic-drift relative isolate min-h-screen overflow-hidden bg-transparent">
      <Header />
      <Hero />
      <Capabilities />
      <BlockWall />
      <Flow />
      <RegistryBar stats={stats} />
      <CallToAction />
      <Footer />
    </main>
  );
}

function Header() {
  const { nav, cta } = landing.header;
  return (
    <header className="bar-surface sticky top-0 z-40 border-b border-foreground/[0.07]">
      <div className="container mx-auto flex h-16 items-center justify-between">
        <div className="flex items-center gap-2">
          {/* Logo 圆点：品牌色填充，作为全页的品牌锚点 */}
          <span className="inline-flex size-8 items-center justify-center rounded-lg bg-brand text-brand-foreground">
            <Layers className="size-4" />
          </span>
          <span className="text-lg font-semibold tracking-tight text-foreground">Loom</span>
        </div>
        <nav className="flex items-center gap-3">
          {nav.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="text-sm text-muted-foreground transition hover:text-foreground"
            >
              {item.label}
            </Link>
          ))}
          <Button asChild size="sm">
            <Link href={cta.href}>
              {cta.label} <ArrowRight className="size-4" />
            </Link>
          </Button>
        </nav>
      </div>
    </header>
  );
}

function Hero() {
  const { eyebrow, titleLines, subtitle, placeholder, cta, hint } = landing.hero;
  return (
    <section className="container mx-auto mt-20 text-center">
      <span className="inline-flex items-center gap-2 rounded-full border border-brand/25 bg-card/80 px-4 py-1.5 text-xs text-brand shadow-panel">
        <span className="size-1.5 rounded-full bg-brand" />
        {eyebrow}
      </span>

      {/* 大标题保持深墨色：渐变文字在浅底上会牺牲对比度，
          而"明亮"由品牌色元素与背景星云来承担，不必用标题去换。 */}
      <h1 className="mx-auto mt-6 max-w-3xl text-balance text-5xl font-semibold leading-tight tracking-tight text-foreground md:text-6xl">
        {titleLines.map((line) => (
          <span key={line} className="block">
            {line}
          </span>
        ))}
      </h1>

      <p className="mx-auto mt-5 max-w-2xl text-pretty text-base text-muted-foreground md:text-lg">
        {subtitle}
      </p>

      <form
        action="/c/new"
        className="mx-auto mt-10 flex max-w-2xl gap-3 rounded-2xl border border-foreground/10 bg-card p-3 shadow-panel-lg brand-glow transition focus-within:border-primary/40"
      >
        <input
          name="q"
          placeholder={placeholder}
          className="h-12 flex-1 rounded-xl bg-transparent px-4 text-sm text-foreground outline-none placeholder:text-muted-foreground"
        />
        <Button type="submit" size="lg" className="rounded-xl">
          {cta} <ArrowRight className="size-4" />
        </Button>
      </form>

      <p className="mt-3 text-xs text-muted-foreground">{hint}</p>
    </section>
  );
}

function Capabilities() {
  return (
    <section className="container mx-auto mt-24 grid gap-6 md:grid-cols-3">
      {landing.capabilities.map(({ icon: Icon, title, desc }) => (
        <Card key={title} className="bg-card/90 backdrop-blur-sm">
          <CardHeader>
            {/* 图标容器用品牌色描边 + 极淡品牌底色：比原来的灰框更亮，
                但仍是"描边"而不是"填充"，避免在三张卡上大面积用色。 */}
            <div className="mb-3 inline-flex size-10 items-center justify-center rounded-xl border border-brand/25 bg-brand/[0.06] text-brand">
              <Icon className="size-5" />
            </div>
            <CardTitle>{title}</CardTitle>
            <CardDescription>{desc}</CardDescription>
          </CardHeader>
        </Card>
      ))}
    </section>
  );
}

/** 块种类墙：数据文件给文案，Registry 保证这些 kind 真实存在（verify/landing.ts）。 */
function BlockWall() {
  const { title, desc, items } = landing.blocks;
  return (
    <section className="container mx-auto mt-24">
      <div className="mx-auto max-w-2xl text-center">
        <h2 className="text-2xl font-semibold tracking-tight text-foreground md:text-3xl">
          {title}
        </h2>
        <p className="mt-3 text-sm text-muted-foreground md:text-base">{desc}</p>
      </div>

      <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {items.map(({ kind, icon: Icon, label, desc: itemDesc }) => (
          <div
            key={kind}
            className="group rounded-2xl border border-foreground/10 bg-card/90 p-5 shadow-panel backdrop-blur-sm transition hover:-translate-y-0.5 hover:border-brand/40 hover:shadow-panel-lg"
          >
            <div className="inline-flex size-9 items-center justify-center rounded-lg border border-foreground/12 text-brand transition group-hover:border-brand/40">
              <Icon className="size-4" />
            </div>
            <h3 className="mt-3 text-sm font-medium text-foreground">{label}</h3>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{itemDesc}</p>
            <code className="mt-3 inline-block rounded bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              {kind}
            </code>
          </div>
        ))}
      </div>
    </section>
  );
}

function Flow() {
  const { title, desc, steps } = landing.flow;
  return (
    <section className="container mx-auto mt-24">
      <div className="mx-auto max-w-2xl text-center">
        <h2 className="text-2xl font-semibold tracking-tight text-foreground md:text-3xl">
          {title}
        </h2>
        <p className="mt-3 text-sm text-muted-foreground md:text-base">{desc}</p>
      </div>

      <ol className="mt-10 grid gap-4 md:grid-cols-4">
        {steps.map(({ icon: Icon, title: stepTitle, desc: stepDesc }, i) => (
          <li
            key={stepTitle}
            className="relative rounded-2xl border border-foreground/10 bg-card/90 p-5 shadow-panel backdrop-blur-sm"
          >
            <div className="flex items-center gap-2">
              <span className="inline-flex size-7 items-center justify-center rounded-lg bg-brand/10 text-xs font-medium text-brand">
                {String(i + 1).padStart(2, "0")}
              </span>
              <Icon className="size-4 text-muted-foreground" />
            </div>
            <h3 className="mt-3 text-sm font-medium text-foreground">{stepTitle}</h3>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{stepDesc}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

function RegistryBar({ stats }: { stats: ReturnType<typeof registryStats> }) {
  const { label, aside, title, desc } = landing.registry;
  return (
    <section className="container mx-auto mt-24 overflow-hidden rounded-2xl border border-foreground/10 bg-card/90 shadow-panel backdrop-blur-sm">
      <div className="panel-header-surface flex items-center justify-between gap-4 border-b border-foreground/[0.07] px-8 py-3">
        <span className="text-xs font-medium uppercase tracking-[0.14em] text-muted-foreground">
          {label}
        </span>
        <span className="hidden text-xs text-muted-foreground md:inline">{aside}</span>
      </div>
      <div className="flex flex-col items-start justify-between gap-6 p-10 md:flex-row md:items-center">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">{title}</h2>
          <p className="mt-2 max-w-xl text-sm text-muted-foreground">{desc}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {[
            { n: stats.blocks, label: "块" },
            { n: stats.providers, label: "模型" },
            { n: stats.themes, label: "主题" },
            { n: stats.tools, label: "工具" },
            { n: stats.packs, label: "扩展包" },
          ].map((s) => (
            <span
              key={s.label}
              className="inline-flex items-center gap-1.5 rounded-full border border-brand/20 bg-brand/[0.06] px-3 py-1 text-xs text-foreground"
            >
              <span className="font-medium text-brand">{s.n}</span> {s.label}
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}

function CallToAction() {
  const { title, desc, primary, secondary } = landing.cta;
  return (
    <section className="container mx-auto mt-24">
      <div className="relative overflow-hidden rounded-3xl border border-brand/20 bg-card/90 px-8 py-14 text-center shadow-panel-lg backdrop-blur-sm">
        <h2 className="text-2xl font-semibold tracking-tight text-foreground md:text-3xl">
          {title}
        </h2>
        <p className="mx-auto mt-3 max-w-xl text-sm text-muted-foreground md:text-base">{desc}</p>
        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <Button asChild size="lg">
            <Link href={primary.href}>
              {primary.label} <ArrowRight className="size-4" />
            </Link>
          </Button>
          <Button asChild size="lg" variant="outline">
            <Link href={secondary.href}>{secondary.label}</Link>
          </Button>
        </div>
      </div>
    </section>
  );
}

function Footer() {
  const { tagline, links } = landing.footer;
  return (
    <footer className="container mx-auto mt-28 border-t border-foreground/10 pt-10 pb-16 text-sm text-muted-foreground">
      <div className="flex flex-col items-start justify-between gap-4 md:flex-row md:items-center">
        <div className="flex items-center gap-2">
          <span className="inline-flex size-6 items-center justify-center rounded-md bg-brand text-brand-foreground">
            <Layers className="size-3" />
          </span>
          <span>{tagline}</span>
        </div>
        <div className="flex gap-6">
          {links.map((l) => (
            <Link key={l.href} href={l.href} className="hover:text-foreground">
              {l.label}
            </Link>
          ))}
        </div>
      </div>
    </footer>
  );
}
