import Link from "next/link";
import { ArrowLeft, Blocks, Cpu, Palette } from "lucide-react";

import { AppShell } from "@/components/layout/AppShell";
import { RailMenuButton } from "@/components/layout/RailMenuButton";
import {
  listExtensionMetadata,
  registryCounts,
  type ExtensionMetadata,
} from "@/lib/extensions/metadata";

/**
 * 扩展管理 /settings/extensions
 *
 * 这里展示的是"当前真的被加载了什么"，而不是一张可以随便填的配置表。
 * 数据来源是 Registry（代码事实）同步进数据库的元数据，
 * 因此新增一个扩展文件、刷新页面，它就会出现在列表里——这正是本项目的核心卖点，
 * 值得有一个页面把这件事明确地呈现出来。
 *
 * 形态是只读的：本页不做"启用/禁用"开关。
 * 因为区块的启停需要在渲染期过滤（BlockScheduler 与区块库都要读同一份状态），
 * 那是另一处独立改动；在此之前放一个没有真实效果的开关，
 * 比"暂时没有这个开关"更糟——它会让人以为禁用失效是 bug。
 */
export const dynamic = "force-dynamic";

const KIND_META: Record<
  string,
  { label: string; icon: typeof Blocks; hint: string }
> = {
  block: {
    label: "内容块",
    icon: Blocks,
    hint: "按 kind 注册，AI 回复里的围栏与页面区块都由它渲染。",
  },
  provider: {
    label: "模型供应商",
    icon: Cpu,
    hint: "统一接口 { listModels, streamChat }，任意 OpenAI-兼容服务都能接。",
  },
  theme: {
    label: "主题",
    icon: Palette,
    hint: "一组 CSS 变量，换肤就是换变量，组件本身不需要改。",
  },
};

const KIND_ORDER = ["block", "provider", "theme"];

export default async function ExtensionsPage() {
  const extensions = await listExtensionMetadata();
  const counts = registryCounts();

  const grouped = new Map<string, ExtensionMetadata[]>();
  for (const item of extensions) {
    const list = grouped.get(item.kind) ?? [];
    list.push(item);
    grouped.set(item.kind, list);
  }

  const kinds = [
    ...KIND_ORDER.filter((k) => grouped.has(k)),
    ...[...grouped.keys()].filter((k) => !KIND_ORDER.includes(k)),
  ];

  return (
    <AppShell>
      <header className="bar-surface sticky top-0 z-30 border-b border-foreground/[0.08]">
        <div className="mx-auto flex h-14 max-w-5xl items-center gap-3 px-4">
          <RailMenuButton />
          <Link
            href="/"
            className="inline-flex size-7 items-center justify-center rounded-lg border border-foreground/12 bg-card text-muted-foreground transition hover:text-foreground"
            title="回到首页"
          >
            <ArrowLeft className="size-3.5" />
          </Link>
          <span className="text-sm font-medium text-foreground">扩展管理</span>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-8">
        <div className="rounded-2xl border border-foreground/10 bg-card p-6 shadow-panel">
          <h1 className="text-lg font-semibold tracking-tight text-foreground">
            运行时注册表
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Loom 的扩展不写死在 import 里。把它们放进{" "}
            <code className="rounded bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-xs text-foreground">
              src/extensions/{"{blocks,providers,themes,tools}"}
            </code>
            ，启动时会扫描并注入中央注册表。新增一个文件，刷新本页就会看到它。
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Stat label="内容块" value={counts.block} />
            <Stat label="供应商" value={counts.provider} />
            <Stat label="主题" value={counts.theme} />
          </div>
        </div>

        {kinds.length === 0 ? (
          <p className="mt-8 text-sm text-muted-foreground">
            注册表里还没有任何扩展。这通常意味着扩展加载器没有跑起来。
          </p>
        ) : (
          kinds.map((kind) => {
            const meta = KIND_META[kind] ?? {
              label: kind,
              icon: Blocks,
              hint: "",
            };
            const Icon = meta.icon;
            const items = grouped.get(kind) ?? [];
            return (
              <section key={kind} className="mt-8">
                <div className="flex items-baseline justify-between">
                  <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight text-foreground">
                    <Icon className="size-4 text-muted-foreground" />
                    {meta.label}
                    <span className="text-xs font-normal text-muted-foreground">
                      {items.length} 项
                    </span>
                  </h2>
                </div>
                {meta.hint ? (
                  <p className="mt-1 text-xs text-muted-foreground">{meta.hint}</p>
                ) : null}

                <div className="mt-3 overflow-hidden rounded-xl border border-foreground/10 bg-card shadow-panel">
                  <div className="panel-header-surface border-b border-foreground/[0.07] px-4 py-2 text-xs uppercase tracking-wider text-muted-foreground">
                    kind / id
                  </div>
                  <ul className="divide-y divide-foreground/[0.07]">
                    {items.map((item) => (
                      <li
                        key={`${item.kind}:${item.name}`}
                        className="flex items-center justify-between gap-3 px-4 py-2.5"
                      >
                        <code className="truncate font-mono text-xs text-foreground">
                          {item.name}
                        </code>
                        <span className="truncate text-xs text-muted-foreground">
                          {item.description ?? ""}
                        </span>
                        <span className="shrink-0 rounded-full border border-foreground/12 px-2 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground">
                          {item.source === "builtin" ? "内置" : "用户"}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </section>
            );
          })
        )}
      </main>
    </AppShell>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-foreground/12 bg-muted/60 px-3 py-1 text-xs text-muted-foreground">
      {label}
      <span className="font-medium text-foreground">{value}</span>
    </span>
  );
}
