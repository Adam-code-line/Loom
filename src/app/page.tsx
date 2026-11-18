import Link from "next/link";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { LogoMark } from "@/components/brand/Logo";
import { HeaderUserArea } from "@/components/auth/HeaderUserArea";
import { LiveDemo } from "@/components/landing/LiveDemo";
import { LiveBlockCard } from "@/components/landing/LiveBlockCard";
import { arrowIcon as ArrowRight, landing } from "@/content/landing";
import { registryStats } from "@/lib/extensions";

/**
 * 首页。
 *
 * 这一页**不含任何文案**：全部来自 `src/content/landing.ts`，
 * 改文案只改那一个文件。这里只负责排布，以及把注册表的真实数字填进去
 * （数字不写死在数据文件里 —— 否则加一个扩展就过期一次）。
 *
 * 与产品绑定的核心设计：**能"做"就不"讲"**——Hero 是本地模拟的流式演示
 * （LiveDemo，数据源是预置剧本、渲染链路与真实对话完全一致），块墙嵌的是
 * 真渲染器（LiveBlockCard）。别的落地页放截图，这里的每一块都会动，
 * 且随主题换肤、随代码改进，永远不会过期。
 * 主题跟随全局（顶栏 ThemeToggle 可切换），cosmic-field 在深色下最出彩。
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
      <ShuttleRule />
      <Flow />
      <RegistryBar stats={stats} />
      <CallToAction />
      <Footer />
    </main>
  );
}

/** section 之间的"梭线"：一段品牌色光沿细线往复穿行（globals.css 的 shuttle-rule）。 */
function ShuttleRule() {
  return (
    <div
      aria-hidden
      className="shuttle-rule container mx-auto mt-24 max-w-3xl opacity-70"
    />
  );
}

function Header() {
  const { nav, cta } = landing.header;
  return (
    <header className="bar-surface sticky top-0 z-40 border-b border-foreground/[0.07]">
      <div className="container mx-auto flex h-16 items-center justify-between">
        <div className="flex items-center gap-2">
          {/* 图形本身已是品牌蓝，不再需要品牌色底块 —— 直接放图 */}
          <LogoMark size={30} />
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
          <HeaderUserArea />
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
  const { eyebrow, titleLines, subtitle } = landing.hero;
  return (
    <section className="container mx-auto mt-20 text-center">
      <span className="inline-flex items-center gap-2 rounded-full border border-brand/25 bg-card/80 px-4 py-1.5 text-xs text-brand shadow-panel">
        <span className="size-1.5 rounded-full bg-brand" />
        {eyebrow}
      </span>

      {/* 织字标题：字符逐个从模糊里"织"出来（globals.css 的 woven-char）。
          完整文字写在 aria-label 上供读屏，字符 span 一律 aria-hidden——
          SSR 输出的是全文，动画只负责节奏，SEO 与可读性都不受影响。 */}
      <h1
        aria-label={titleLines.join("")}
        className="mx-auto mt-6 max-w-3xl text-balance text-5xl font-semibold leading-tight tracking-tight text-foreground md:text-6xl"
      >
        {titleLines.map((line, li) => (
          <span key={li} className="block" aria-hidden>
            {Array.from(line).map((ch, ci) => (
              <span
                key={ci}
                className="woven-char"
                style={{ animationDelay: `${(li * 0.3 + ci * 0.045).toFixed(3)}s` }}
              >
                {ch === " " ? "\u00A0" : ch}
              </span>
            ))}
          </span>
        ))}
      </h1>

      <p className="mx-auto mt-5 max-w-2xl text-pretty text-base text-muted-foreground md:text-lg">
        {subtitle}
      </p>

      {/* Hero 即产品：下面的演示接的是真的流式链路（use-chat-stream + demo provider），
          不落库、不可写——只有渲染层的那一半是"活"的。 */}
      <LiveDemo />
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

/**
 * 块种类墙：数据文件给文案，Registry 保证这些 kind 真实存在（verify/landing.ts）。
 *
 * 分两组：
 *   - 带 `sample` 的 kind → 活卡（LiveBlockCard）：卡内直接渲染真渲染器，
 *     进入视口时"生长"出来。不放截图——截图会过期，真组件不会。
 *   - 其余 → 保持原来的小图标卡（markdown 的样例是长文本，塞进小卡会挤；
 *     component / artifact 的完整体验在 LiveDemo 里能看到）。
 */
function BlockWall() {
  const { title, desc, items } = landing.blocks;
  const liveItems = items.filter((i) => i.sample && i.kind !== "markdown");
  const plainItems = items.filter((i) => !(i.sample && i.kind !== "markdown"));
  return (
    <section className="container mx-auto mt-24">
      <div className="mx-auto max-w-2xl text-center">
        <h2 className="text-2xl font-semibold tracking-tight text-foreground md:text-3xl">
          {title}
        </h2>
        <p className="mt-3 text-sm text-muted-foreground md:text-base">{desc}</p>
      </div>

      {/* 活卡：2×2，左文右块。icon 在服务端渲染成节点传入——
          组件（函数）不能跨 server→client 边界序列化。 */}
      <div className="mt-10 grid gap-4 lg:grid-cols-2">
        {liveItems.map(({ kind, icon: Icon, label, desc, sample }, i) => (
          <LiveBlockCard
            key={kind}
            kind={kind}
            label={label}
            desc={desc}
            sample={sample}
            index={i}
            icon={<Icon className="size-4" />}
          />
        ))}
      </div>

      {/* 小卡：一行三个 */}
      <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {plainItems.map(({ kind, icon: Icon, label, desc: itemDesc }) => (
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
          <LogoMark size={22} />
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
