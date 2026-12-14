import Link from "next/link";

import { Button } from "@/components/ui/button";
import { LogoMark } from "@/components/brand/Logo";
import { ThreadDivider } from "@/components/brand/ThreadDivider";
import { HeaderUserArea } from "@/components/auth/HeaderUserArea";
import { KnowledgeWeave } from "@/components/landing/KnowledgeWeave";
import { LoomHero } from "@/components/landing/LoomHero";
import { arrowIcon as ArrowRight, landing } from "@/content/landing";
import { ensureExtensions } from "@/lib/extensions/loader";
import { registryStats } from "@/lib/extensions/registry";

/**
 * 首页（P5：交互织机 + 知识织锦）。
 *
 * 这一页**不含任何文案**：全部来自 `src/content/landing.ts`，
 * 改文案只改那一个文件。这里只负责排布，以及把注册表的真实数字填进去
 * （数字不写死在数据文件里 —— 否则加一个扩展就过期一次）。
 *
 * 叙事从"能动的演示"换成"一台运转的织机"：
 *   - LoomHero：Canvas 织机场——梭子把对话一行行织进布面，指针能拨动经线；
 *   - 三步主线：产生 → 沉淀 → 复用，用织机语言重述；
 *   - KnowledgeWeave：知识织锦——相关文档不是列表，是布面上连着的线；
 *   - Agent 一节：理线的织工（任务台 / 体检 / 简报 / 编译）。
 *
 * 校验见 `verify/landing.test.ts`：文案非空、链接站内、织锦演示图的
 * 节点与边自洽、数字不写死。
 */
export default function HomePage() {
  // 从中央注册表实时读取扩展数量（块 / 模型 / 主题 / 工具 / 包）。
  // 这个模块实例不经过 instrumentation，必须自己确保注册表就绪，
  // 否则首屏稳定显示 0 个块（与 /api/extensions 同一套做法）。
  ensureExtensions();
  const stats = registryStats();

  return (
    <main className="cosmic-field cosmic-drift relative isolate min-h-screen overflow-hidden bg-transparent">
      <Header />
      <Hero />
      <Steps />
      <WeaveSection />
      <AgentSection />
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
          <LogoMark size={30} />
          <span className="text-lg font-semibold tracking-tight text-foreground">Loom</span>
        </div>
        <nav className="flex items-center gap-3">
          {nav.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="hidden text-sm text-muted-foreground transition hover:text-foreground sm:inline"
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
  const { eyebrow, titleLines, subtitle, primary, secondary, canvasCaption, canvasHint } =
    landing.hero;
  return (
    <section className="container mx-auto mt-16">
      <div className="mx-auto max-w-3xl text-center">
        <span className="inline-flex items-center gap-2 rounded-full border border-brand/25 bg-card/80 px-4 py-1.5 text-xs text-brand shadow-panel">
          <span className="size-1.5 rounded-full bg-thread" />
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

      {/* 织机场：画布本体 + 上下机架线 + 眉题。
          hint 摆在画布旁，告诉用户可以上手（指针拨线）。 */}
      <div className="relative mx-auto mt-12 max-w-5xl overflow-hidden rounded-2xl border border-foreground/[0.08] bg-card/40 shadow-panel-lg">
        <div className="weave-field absolute inset-0 opacity-40" aria-hidden />
        <div className="relative">
          <LoomHero />
        </div>
        <div className="relative flex items-center justify-between gap-4 border-t border-foreground/[0.08] px-5 py-3">
          <span className="text-xs tracking-wide text-muted-foreground">{canvasCaption}</span>
          <span className="hidden text-2xs text-thread/90 md:inline">{canvasHint}</span>
        </div>
      </div>
    </section>
  );
}

function Steps() {
  const { title, desc, items } = landing.steps;
  return (
    <section className="container mx-auto mt-24">
      <ThreadDivider className="mx-auto mb-16 max-w-3xl opacity-70" />
      <div className="mx-auto max-w-2xl text-center">
        <h2 className="text-2xl font-semibold tracking-tight text-foreground md:text-3xl">
          {title}
        </h2>
        <p className="mt-3 text-sm text-muted-foreground md:text-base">{desc}</p>
      </div>

      <ol className="mx-auto mt-12 grid max-w-5xl gap-4 md:grid-cols-3">
        {items.map(({ icon: Icon, kicker, title: stepTitle, desc: stepDesc }, i) => (
          <li
            key={kicker}
            className="weft-in relative rounded-2xl border border-foreground/10 bg-card/80 p-6 shadow-panel backdrop-blur-sm"
            style={{ animationDelay: `${i * 90}ms` }}
          >
            {/* 工序号 + 金线节点：把三步串成一根线上的三个梭口。 */}
            <div className="flex items-center gap-3">
              <span className="inline-flex size-9 items-center justify-center rounded-xl border border-thread/40 bg-thread/[0.08] text-thread">
                <Icon className="size-4" />
              </span>
              <span className="text-xs font-medium tracking-[0.2em] text-muted-foreground">
                {String(i + 1).padStart(2, "0")} · {kicker}
              </span>
            </div>
            <h3 className="mt-4 text-base font-semibold text-foreground">{stepTitle}</h3>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{stepDesc}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

function WeaveSection() {
  const { title, desc, hint, cta, nodes, links } = landing.weave;
  return (
    <section className="container mx-auto mt-24">
      <div className="mx-auto max-w-2xl text-center">
        <h2 className="text-2xl font-semibold tracking-tight text-foreground md:text-3xl">
          {title}
        </h2>
        <p className="mt-3 text-sm text-muted-foreground md:text-base">{desc}</p>
      </div>

      <div className="mx-auto mt-10 max-w-5xl overflow-hidden rounded-2xl border border-foreground/10 bg-card/60 shadow-panel-lg">
        <div className="cloth-surface">
          <KnowledgeWeave />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-foreground/[0.08] px-5 py-3">
          <span className="text-2xs text-muted-foreground">
            {nodes.length} 个节点 · {links.length} 条关联 · {hint}
          </span>
          <Link
            href={cta.href}
            className="inline-flex items-center gap-1.5 rounded-md border border-thread/40 bg-thread/[0.08] px-3 py-1 text-xs font-medium text-thread transition hover:bg-thread/[0.14]"
          >
            {cta.label} <ArrowRight className="size-3.5" />
          </Link>
        </div>
      </div>
    </section>
  );
}

function AgentSection() {
  const { kicker, title, desc, points } = landing.agent;
  return (
    <section className="container mx-auto mt-24">
      <div className="mx-auto max-w-5xl overflow-hidden rounded-2xl border border-foreground/10 bg-card/80 shadow-panel backdrop-blur-sm">
        <div className="panel-header-surface flex items-center justify-between gap-4 border-b border-foreground/[0.07] px-8 py-3">
          <span className="text-xs font-medium uppercase tracking-[0.14em] text-muted-foreground">
            Agent
          </span>
          <span className="hidden text-xs text-muted-foreground md:inline">{kicker}</span>
        </div>

        <div className="p-8 md:p-10">
          <div className="max-w-2xl">
            <h2 className="text-2xl font-semibold tracking-tight text-foreground">{title}</h2>
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{desc}</p>
          </div>

          <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {points.map(({ icon: Icon, title: pointTitle, desc: pointDesc }) => (
              <div
                key={pointTitle}
                className="rounded-xl border border-foreground/[0.08] bg-background/40 p-4"
              >
                <Icon className="size-4 text-thread" />
                <h3 className="mt-3 text-sm font-medium text-foreground">{pointTitle}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                  {pointDesc}
                </p>
              </div>
            ))}
          </div>

          <div className="mt-8">
            <Button asChild variant="outline" size="sm">
              <Link href="/today?view=all">
                去工作台看看 <ArrowRight className="size-3.5" />
              </Link>
            </Button>
          </div>
        </div>
      </div>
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
        <div className="weave-field pointer-events-none absolute inset-0 opacity-30" aria-hidden />
        <div className="relative">
          <h2 className="text-2xl font-semibold tracking-tight text-foreground md:text-3xl">
            {title}
          </h2>
          <p className="mx-auto mt-3 max-w-xl text-sm text-muted-foreground md:text-base">
            {desc}
          </p>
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
