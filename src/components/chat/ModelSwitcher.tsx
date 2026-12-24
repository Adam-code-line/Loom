"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, Loader2, Sparkles } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  AUTO_MODEL,
  isAutoModel,
  resolveChatModel,
} from "@/lib/chat/model-option";
import type { ChatUsage, ModelCatalog, ModelOption } from "@/lib/chat/types";

/**
 * 模型选择器（输入卡片工具条里的紧凑胶囊）。
 *
 * 位置与形态对齐 Qoder 的 composer：触发按钮是"✦ 当前模型 ⌄"的低强调胶囊，
 * 点击向上弹出面板（面板在输入框上方，避免盖住输入区）。
 *
 *   - 面板第一项是 **Auto**（默认模型），右侧显示它当前解析到的具体模型，
 *     让"auto 到底用的是什么"一眼可见；
 *   - 下面是按供应商分组的模型清单；**未配 Key 的供应商整组不显示**——
 *     它的模型点了也发不出去，列出来只会让人误以为可选；只剩 Auto 可点时
 *     面板直接给出"先去配 Key"的提示；
 *   - 顶部保留"本会话累计 token"——它是低频信息，收进面板而不是常驻工具条。
 *
 * 组件是**展示型**：目录由 ChatPanel 统一拉取（它还要用同一份目录判断
 * supportsTools），这里只管渲染与回调，避免二次请求和两份状态。
 */
export function ModelSwitcher({
  value,
  onChange,
  catalog,
  loading = false,
  usage,
}: {
  /** 用户当前的选择（可能是 Auto）。 */
  value: ModelOption;
  onChange: (next: ModelOption) => void;
  /** 模型目录；null 表示还没到。 */
  catalog: ModelCatalog | null;
  loading?: boolean;
  /** 本会话累计 token（来自流式收尾帧的累加）。 */
  usage?: ChatUsage | null;
}) {
  const [open, setOpen] = useState(false);

  const autoTarget = useMemo(
    () => resolveChatModel(AUTO_MODEL, catalog),
    [catalog],
  );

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

      <PopoverContent side="top" align="end" className="w-72 p-1.5">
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
            {/* Auto：默认模型。右侧标注它当前解析到哪个具体模型。 */}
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
                  return (
                    <button
                      key={model.id}
                      type="button"
                      onClick={() => pickModel(provider, model.id)}
                      className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition hover:bg-secondary ${
                        selected
                          ? "bg-secondary text-foreground"
                          : "text-muted-foreground"
                      }`}
                    >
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
                })}
              </div>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
