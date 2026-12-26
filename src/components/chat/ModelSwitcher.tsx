"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, Loader2, Sparkles } from "lucide-react";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  AUTO_MODEL,
  isAutoModel,
  resolveChatModel,
} from "@/lib/chat/model-option";
import type { ChatUsage, ModelCatalog, ModelOption } from "@/lib/chat/types";

type CatalogModel = ModelCatalog["providers"][number]["models"][number];

/**
 * 把上下文窗口折成一个短标签（1M / 195K / 8K）。
 *
 * 列表里不显示它，只有悬停卡片用；口径按 1024 进制，与供应商习惯一致。
 */
function formatContextWindow(tokens: number): string | null {
  if (tokens <= 0) return null;
  if (tokens >= 1_048_576) return `${Math.round(tokens / 1_048_576)}M 上下文`;
  if (tokens >= 1024) return `${Math.round(tokens / 1024)}K 上下文`;
  return `${tokens} 上下文`;
}

/**
 * 模型详情悬停卡片（对齐 Qoder）：列表行只留名字，定位说明 / 能力标签
 * 全部收进这里，鼠标停住才出现，不在列表里挤成一长串括号。
 *
 * 没有可展示的信息时不渲染卡片（调用方用 `hasModelDetail` 判断），
 * 避免为占位而弹出一个空壳。
 */
function ModelDetailCard({
  title,
  providerName,
  model,
  extra,
}: {
  title: string;
  providerName: string;
  model?: CatalogModel;
  /** 卡片里的补充说明（Auto 用它解释"解析到哪个模型"）。 */
  extra?: string;
}) {
  const tags = [
    model?.contextWindow ? formatContextWindow(model.contextWindow) : null,
    model?.supportsTools ? "工具调用" : null,
    model?.supportsVision ? "图像理解" : null,
  ].filter((tag): tag is string => Boolean(tag));

  return (
    <HoverCardContent side="left" align="start">
      <div className="text-sm font-medium text-foreground">{title}</div>
      {model?.description || extra ? (
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          {model?.description ?? extra}
        </p>
      ) : null}
      {tags.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1">
          {tags.map((tag) => (
            <span
              key={tag}
              className="rounded-md bg-secondary px-1.5 py-0.5 text-3xs text-muted-foreground"
            >
              {tag}
            </span>
          ))}
        </div>
      ) : null}
      <div className="mt-2 border-t border-foreground/[0.06] pt-1.5 text-3xs text-muted-foreground">
        {providerName}
      </div>
    </HoverCardContent>
  );
}

/** 该模型是否有值得放进悬停卡片的信息。 */
function hasModelDetail(model: CatalogModel): boolean {
  return Boolean(
    model.description ||
      model.contextWindow ||
      model.supportsTools ||
      model.supportsVision,
  );
}

/**
 * 模型选择器（输入卡片工具条里的紧凑胶囊）。
 *
 * 位置与形态对齐 Qoder 的 composer：触发按钮是"✦ 当前模型 ⌄"的低强调胶囊，
 * 点击向上弹出面板（面板在输入框上方，避免盖住输入区）。
 *
 *   - Auto 的右侧只写它解析到的**模型名**；
 *   - 下面是按供应商分组的模型清单，行内**只显示模型名**；定位说明（上下文 /
 *     侧重能力）与能力标签统一放进鼠标悬停卡片，窄面板里不再被截断成省略号；
 *     **未配 Key 的供应商整组不显示**——它的模型点了也发不出去，列出来只会
 *     让人误以为可选；只剩 Auto 可点时面板直接给出"先去配 Key"的提示；
 *   - 顶部保留"本会话累计 token"——它是低频信息，收进面板而不是常驻工具条。
 *
 * 组件是**展示型**：目录由 ChatPanel 统一拉取（它还要用同一份目录判断
 * supportsTools），这里只管渲染与回调，避免二次请求和两份状态。
 */
export function ModelSwitcher({
  value,
  onChange,
  catalog,
  fallbackModel = null,
  loading = false,
  usage,
}: {
  /** 用户当前的选择（可能是 Auto）。 */
  value: ModelOption;
  onChange: (next: ModelOption) => void;
  /** 模型目录；null 表示还没到。 */
  catalog: ModelCatalog | null;
  /** Auto 在目录到达前的服务端默认值（与请求解析共用同一份）。 */
  fallbackModel?: ModelOption | null;
  loading?: boolean;
  /** 本会话累计 token（来自流式收尾帧的累加）。 */
  usage?: ChatUsage | null;
}) {
  const [open, setOpen] = useState(false);

  const autoTarget = useMemo(
    () => resolveChatModel(AUTO_MODEL, catalog, fallbackModel ?? undefined),
    [catalog, fallbackModel],
  );

  /** Auto 当前解析到的模型在目录里的条目（供悬停卡片展示定位说明）。 */
  const autoTargetModel = useMemo(() => {
    const provider = catalog?.providers.find(
      (p) => p.id === autoTarget.providerId,
    );
    return provider?.models.find((m) => m.id === autoTarget.modelId);
  }, [catalog, autoTarget]);

  /**
   * 兜底：会话里存着某个具体模型，但它的供应商已经没配 Key（或模型下线）时，
   * 自动切到第一个可用供应商——否则用户一发消息就报配置错误，界面上看不出原因。
   * Auto 自身不参与这条判断（它发送前才解析）。
   */
  useEffect(() => {
    if (!catalog || isAutoModel(value)) return;
    const usable = (p: ModelCatalog["providers"][number]) =>
      p.configured !== false && p.models.length > 0;

    const provider = catalog.providers.find((p) => p.id === value.providerId);
    if (provider && usable(provider)) return;

    const fallback = catalog.providers.find(usable);
    if (!fallback) return;
    const first = fallback.models[0];
    onChange({
      providerId: fallback.id,
      providerDisplayName: fallback.displayName,
      modelId: first.id,
      modelDisplayName: first.displayName ?? first.id,
    });
  }, [catalog, value, onChange]);

  function pick(next: ModelOption) {
    onChange(next);
    setOpen(false);
  }

  function pickModel(provider: ModelCatalog["providers"][number], modelId: string) {
    const model = provider.models.find((m) => m.id === modelId);
    if (!model) return;
    pick({
      providerId: provider.id,
      providerDisplayName: provider.displayName,
      modelId: model.id,
      modelDisplayName: model.displayName ?? model.id,
    });
  }

  const label = isAutoModel(value)
    ? "Auto"
    : (value.modelDisplayName ?? value.modelId);

  /**
   * 面板里只列**配好 Key 且有模型**的供应商：未配置的那几家点了也发不出去，
   * 摆出来只会让人误以为可选。
   */
  const providers = (catalog?.providers ?? []).filter(
    (provider) => provider.configured !== false && provider.models.length > 0,
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title="选择模型"
          aria-label="选择模型"
          className="inline-flex h-7 min-w-0 max-w-[9rem] shrink items-center gap-1.5 rounded-full px-2 text-xs text-muted-foreground transition hover:bg-foreground/[0.06] hover:text-foreground data-[state=open]:bg-foreground/[0.06] data-[state=open]:text-foreground"
        >
          <Sparkles className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 truncate">{label}</span>
          <ChevronDown
            className={`size-3 shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
            aria-hidden
          />
        </button>
      </PopoverTrigger>

      {/*
        onOpenAutoFocus 必须拦掉：Radix Popover 打开时会把焦点塞给第一个可聚焦元素，
        而第一项恰好是 Auto 行——它是 HoverCard 的触发器，会**在 focus 时也展开**
        （悬停卡片为了键盘可达性支持 focus 触发），于是面板一打开就挂着 Auto 的详情卡。
        焦点留在触发胶囊上即可，需要键盘浏览时 Tab 进去，卡片再随焦点出现。
      */}
      <PopoverContent
        side="top"
        align="end"
        className="w-72 p-1.5"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        {/* 本会话累计用量：0 token 时也显示，保持结构稳定。 */}
        {usage ? (
          <div className="mb-1 rounded-lg bg-secondary/70 px-3 py-2">
            <div className="text-2xs text-muted-foreground">本会话累计</div>
            <div className="mt-1.5 grid grid-cols-3 gap-2 text-center">
              {[
                { label: "输入", value: usage.inputTokens },
                { label: "输出", value: usage.outputTokens },
                {
                  label: "合计",
                  value: usage.inputTokens + usage.outputTokens,
                },
              ].map((item) => (
                <div key={item.label}>
                  <div className="font-mono text-sm text-foreground">
                    {item.value.toLocaleString()}
                  </div>
                  <div className="text-3xs text-muted-foreground">
                    {item.label} tokens
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {loading ? (
          <div className="flex items-center gap-2 p-3 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            加载模型列表中…
          </div>
        ) : providers.length === 0 ? (
          <div className="p-3 text-sm text-muted-foreground">
            还没有可用的模型，请先在环境变量里配好某个 Provider 的 Key。
          </div>
        ) : (
          <div className="max-h-80 overflow-y-auto">
            {/* Auto：默认模型。右侧标注它当前解析到哪个具体模型（只写名字，
                详细定位在悬停卡片里看）。 */}
            <HoverCard openDelay={150} closeDelay={80}>
              <HoverCardTrigger asChild>
                <button
                  type="button"
                  onClick={() => pick(AUTO_MODEL)}
                  className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition hover:bg-secondary ${
                    isAutoModel(value) ? "text-foreground" : "text-muted-foreground"
                  }`}
                >
                  <Sparkles className="size-3.5 shrink-0" aria-hidden />
                  <span className="shrink-0">Auto</span>
                  <span className="min-w-0 flex-1 truncate text-right text-2xs text-muted-foreground">
                    {autoTarget.modelDisplayName ?? autoTarget.modelId}
                  </span>
                  {isAutoModel(value) ? (
                    <Check className="size-3.5 shrink-0 text-primary" aria-hidden />
                  ) : null}
                </button>
              </HoverCardTrigger>
              <ModelDetailCard
                title="Auto（默认模型）"
                providerName={autoTarget.providerDisplayName}
                model={autoTargetModel}
                extra={`自动使用默认模型，当前解析到 ${autoTarget.modelDisplayName ?? autoTarget.modelId}。`}
              />
            </HoverCard>

            <div className="my-1 h-px bg-foreground/[0.06]" />

            {providers.map((provider) => (
              <div key={provider.id} className="px-1">
                <div className="flex items-center justify-between px-1 pb-1 pt-1.5 text-2xs text-muted-foreground">
                  <span className="truncate">{provider.displayName}</span>
                  <span className="shrink-0">{provider.models.length} 个模型</span>
                </div>
                {provider.models.map((model) => {
                  const selected =
                    !isAutoModel(value) &&
                    provider.id === value.providerId &&
                    model.id === value.modelId;
                  const row = (
                    <button
                      type="button"
                      onClick={() => pickModel(provider, model.id)}
                      className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition hover:bg-secondary ${
                        selected
                          ? "bg-secondary text-foreground"
                          : "text-muted-foreground"
                      }`}
                    >
                      {/* 行内只放名字：括号里的定位说明会让窄面板截断成省略号，
                          那些信息统一进悬停卡片。 */}
                      <span className="min-w-0 flex-1 truncate">
                        {model.displayName ?? model.id}
                      </span>
                      {selected ? (
                        <Check
                          className="size-3.5 shrink-0 text-primary"
                          aria-hidden
                        />
                      ) : null}
                    </button>
                  );
                  // 没有可展示的详情就裸渲染这一行，别为占位弹空卡片。
                  if (!hasModelDetail(model)) {
                    return <Fragment key={model.id}>{row}</Fragment>;
                  }
                  return (
                    <HoverCard key={model.id} openDelay={150} closeDelay={80}>
                      <HoverCardTrigger asChild>{row}</HoverCardTrigger>
                      <ModelDetailCard
                        title={model.displayName ?? model.id}
                        providerName={provider.displayName}
                        model={model}
                      />
                    </HoverCard>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
