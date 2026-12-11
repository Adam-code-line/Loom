"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Activity, ChevronDown, Cpu, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { ChatUsage, ModelCatalog, ModelOption } from "@/lib/chat/types";

/**
 * 顶部模型切换器 + 用量栏（合并控件）。
 *
 * 默认只显示"当前模型"；**鼠标悬浮**（或点击，照顾触屏/键盘）弹出面板——
 * 动画向下滑出，面板顶部是本会话累计 token，下面才是 Provider / Model 二级清单。
 * 把用量收进面板而不是常驻顶栏：它是低频信息，常驻会一直抢视觉权重。
 *
 *   - 客户端组件，初始化时 fetch /api/models 拿到 Provider + Model 二级列表。
 *   - 切换后通过 onChange 把"最终选定的 model"通知父组件（ChatPanel），
 *     ChatPanel 会把它喂给 useChatStream，触发下一次请求走新模型。
 *
 * 主题色仅在「当前激活的 Provider / Model」上画一个点，其它位置全部黑白灰。
 */
export function ModelSwitcher({
  value,
  onChange,
  onCatalog,
  usage,
}: {
  value: ModelOption;
  onChange: (next: ModelOption) => void;
  /**
   * 目录到达时通知父组件。ChatPanel 需要它来查"当前模型能不能调工具"——
   * 那个字段（ModelInfo.supportsTools）只有服务端知道，而系统提示词是在客户端生成的
   * （见 docs/01-渲染与块管线/组件签名获取策略.md §6.4）。
   */
  onCatalog?: (catalog: ModelCatalog) => void;
  /** 本会话累计 token（来自流式收尾帧的累加）。null / 未传时面板里不显示用量区。 */
  usage?: ChatUsage | null;
}) {
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);

  /* 悬浮开合：面板被 portal 到 body，所以"移进面板不算离开"要自己画——
     离开触发器后延迟 140ms 再关，面板的 mouseenter 会取消这个计时。 */
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverOpened = useRef(false);
  const cancelClose = () => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };
  const hoverOpen = () => {
    cancelClose();
    hoverOpened.current = true;
    setOpen(true);
  };
  const hoverClose = () => {
    cancelClose();
    closeTimer.current = setTimeout(() => setOpen(false), 140);
  };
  useEffect(() => cancelClose, []);

  const onCatalogRef = useRef(onCatalog);
  onCatalogRef.current = onCatalog;

  useEffect(() => {
    let cancelled = false;
    fetch("/api/models")
      .then((r) => r.json() as Promise<ModelCatalog>)
      .then((data) => {
        if (cancelled) return;
        setCatalog(data);
        // 引用必须稳定，否则这个 effect 会跟着父组件的重渲染反复拉取。
        onCatalogRef.current?.(data);
      })
      .catch((e) => {
        console.error("[ModelSwitcher] 拉取模型列表失败：", e);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const provider = useMemo(
    () => catalog?.providers.find((p) => p.id === value.providerId),
    [catalog, value.providerId],
  );
  const models = provider?.models ?? [];

  /**
   * 首屏兜底：catalog 到达之前，`defaultModelOption()` 给的是一个写死的选项（DeepSeek）。
   * 如果那个供应商其实没配 Key（`configured === false`），用户第一次发消息必然失败，
   * 而界面上完全看不出原因。所以拿到 catalog 后立刻检查当前选项是否可用，
   * 不可用就自动切到第一个"已配置且有模型"的供应商。
   *
   * 只在当前选项不可用时才动，避免与用户的手动选择打架。
   */
  useEffect(() => {
    if (!catalog) return;
    const usable = (p: ModelCatalog["providers"][number]) =>
      p.configured !== false && p.models.length > 0;

    if (provider && usable(provider)) return;

    const fallback = catalog.providers.find(usable);
    if (!fallback) return;
    const first = fallback.models[0];
    if (fallback.id === value.providerId && first.id === value.modelId) return;

    onChange({
      providerId: fallback.id,
      providerDisplayName: fallback.displayName,
      modelId: first.id,
      modelDisplayName: first.displayName,
    });
  }, [catalog, provider, value.providerId, value.modelId, onChange]);

  // 当用户新选了 Provider，自动把 Model 切到该 Provider 的第一个。
  function pickProvider(providerId: string) {
    const p = catalog?.providers.find((x) => x.id === providerId);
    if (!p || p.models.length === 0) return;
    const first = p.models[0];
    onChange({
      providerId: p.id,
      providerDisplayName: p.displayName,
      modelId: first.id,
      modelDisplayName: first.displayName,
    });
  }
  function pickModel(modelId: string) {
    if (!provider) return;
    const m = provider.models.find((x) => x.id === modelId);
    if (!m) return;
    onChange({
      providerId: provider.id,
      providerDisplayName: provider.displayName,
      modelId: m.id,
      modelDisplayName: m.displayName,
    });
    setOpen(false);
  }

  return (
    // min-w-0 + max-w-full：作为 flex 子项时默认 min-width:auto 不可收缩，
    // 在 320px 左栏里会把整行按钮撑出面板、盖住预览区。
    // 有了这两条，按钮才能被压缩，内部文字走 truncate 截断。
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          onMouseEnter={hoverOpen}
          onMouseLeave={hoverClose}
          className="min-w-0 max-w-full gap-2"
        >
          <Cpu className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate text-foreground">
            {value.providerDisplayName}
          </span>
          <span className="shrink-0 text-muted-foreground">/</span>
          <span className="min-w-0 truncate font-mono text-xs">
            {value.modelDisplayName ?? value.modelId}
          </span>
          <ChevronDown
            className={`size-3.5 shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
          />
        </Button>
      </PopoverTrigger>

      <PopoverContent
        className="w-80"
        onMouseEnter={hoverOpen}
        onMouseLeave={hoverClose}
        // 悬浮打开时不抢焦点（键盘打开时 Radix 照常把焦点移进面板）。
        onOpenAutoFocus={(event) => {
          if (hoverOpened.current) {
            event.preventDefault();
            hoverOpened.current = false;
          }
        }}
      >
        {/* 本会话累计用量：收进面板的第一节。0 token 时也显示，保持结构稳定。 */}
        {usage ? (
            <div className="mb-2 rounded-lg bg-secondary/70 px-3 py-2">
              <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                <Activity className="size-3" aria-hidden />
                本会话累计
              </div>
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
          {loading && (
            <div className="flex items-center gap-2 p-3 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              加载模型列表中…
            </div>
          )}
          {!loading && catalog?.providers.length === 0 && (
            <div className="p-3 text-sm text-muted-foreground">
              还没有注册任何 Provider，请检查 .env.local。
            </div>
          )}
          {!loading && catalog && (
            <div className="max-h-80 overflow-y-auto">
              {catalog.providers.map((p) => {
                const active = p.id === value.providerId;
                return (
                  <div key={p.id} className="px-1 py-1">
                    <button
                      type="button"
                      onClick={() => pickProvider(p.id)}
                      className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-sm transition hover:bg-secondary ${
                        active ? "text-foreground" : "text-muted-foreground"
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <span
                          className={`inline-block size-1.5 rounded-full ${
                            active ? "bg-primary" : "bg-foreground/15"
                          }`}
                        />
                        {p.displayName}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {p.configured === false
                          ? "未配置 Key"
                          : `${p.models.length} 个模型`}
                      </span>
                    </button>
                    {active && p.models.length > 0 && (
                      <div className="ml-3 mt-1 space-y-0.5 border-l border-foreground/10 pl-3">
                        {p.models.map((m) => {
                          const selected = m.id === value.modelId;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => pickModel(m.id)}
                              className={`block w-full rounded-md px-2 py-1 text-left font-mono text-xs transition hover:bg-secondary ${
                                selected
                                  ? "bg-secondary text-foreground"
                                  : "text-muted-foreground"
                              }`}
                            >
                              {m.displayName ?? m.id}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * 新会话的默认模型选项——当 /api/models 还没返回时使用，避免 UI 闪烁。
 *
 * 这里是"新会话默认模型"的唯一写死处：ChatPanel 从这里取初值。
 * 注意 modelId 必须与 lib/llm/providers/deepseek.ts 里 defaultModels 的 id 完全一致，
 * 否则下拉框会显示成一个"模型不存在"的名字。
 */
/**
 * 首屏兜底模型。
 *
 * 选 flash 而不是 pro：旗舰模型（deepseek-v4-pro）带思考模式，首 token 常常要等
 * 十几秒，而思考期间的输出走 `delta.reasoning_content`，解析器只读 `delta.content`
 * （见 lib/llm/providers/openai-compatible.ts），那段时间界面上一个字都没有。
 * 默认给响应更快的 flash，需要更长推理的用户在下拉里自己切 pro。
 */
export function defaultModelOption(): ModelOption {
  return {
    providerId: "deepseek",
    providerDisplayName: "DeepSeek",
    modelId: "deepseek-flash",
    modelDisplayName: "DeepSeek V4.1 Flash（1M 上下文 · 含图像理解）",
  };
}