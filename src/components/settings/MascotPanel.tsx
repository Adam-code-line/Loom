"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { Sparkles } from "lucide-react";

import { APPEARANCE_SCOPE, usePref } from "@/lib/preferences/store";
import { useMascotStore } from "@/lib/mascot/store";
import {
  MASCOT_SIZE_OPTIONS,
  STATE_ART,
  mascotFilterFromAppearance,
  resolveMascotSize,
  type MascotSize,
} from "@/lib/mascot/sprite";
import { cn } from "@/lib/utils";

/** 尺寸档位的中文标签（穷尽映射：新增档位会编译报错）。 */
const SIZE_LABELS: Record<MascotSize, string> = {
  auto: "自动",
  sm: "小",
  md: "中",
  lg: "大",
};

/**
 * 设置页的虚拟形象面板（虚拟形象方案 §4 + 交互优化 I3 §3.8）。
 *
 * 所有开关/档位/归位都只写本地偏好（store 的 partialize 项），不碰服务端；
 * 隐藏鲁姆的恢复入口必须落在这里，否则用户只能清 localStorage 才能找回宠物。
 */
export function MascotPanel() {
  const hidden = useMascotStore((s) => s.hidden);
  const focusMode = useMascotStore((s) => s.focusMode);
  const sizePref = useMascotStore((s) => s.size);
  const followPointer = useMascotStore((s) => s.followPointer);
  const blink = useMascotStore((s) => s.blink);
  const pulses = useMascotStore((s) => s.pulses);
  const setHidden = useMascotStore((s) => s.setHidden);
  const setFocusMode = useMascotStore((s) => s.setFocusMode);
  const setSize = useMascotStore((s) => s.setSize);
  const setFollowPointer = useMascotStore((s) => s.setFollowPointer);
  const setBlink = useMascotStore((s) => s.setBlink);
  const setPulses = useMascotStore((s) => s.setPulses);
  const setPosition = useMascotStore((s) => s.setPosition);
  const [hydrated, setHydrated] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(1280);

  useEffect(() => {
    void useMascotStore.persist.rehydrate().then(() => setHydrated(true));
  }, []);

  useEffect(() => {
    const sync = () => setViewportWidth(window.innerWidth);
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);

  const appearance = usePref(APPEARANCE_SCOPE);
  const silkFilter = mascotFilterFromAppearance(appearance);
  const previewSize = resolveMascotSize(sizePref, viewportWidth);

  const switches = [
    {
      label: "显示鲁姆",
      desc: "右下角的像素蚕宝宝，会跟着对话与文档动作变化",
      checked: !hidden,
      toggle: () => setHidden(!hidden),
    },
    {
      label: "专注模式",
      desc: "平时睡成安静的小茧，只在结茧或出错时才动（尺寸不变）",
      checked: focusMode,
      toggle: () => setFocusMode(!focusMode),
    },
    {
      label: "视线跟随",
      desc: "整只朝鼠标方向轻轻挪一点（减少动效下自动关闭）",
      checked: followPointer,
      toggle: () => setFollowPointer(!followPointer),
    },
    {
      label: "随机眨眼",
      desc: "隔几秒眨一下眼睛",
      checked: blink,
      toggle: () => setBlink(!blink),
    },
    {
      label: "块脉冲",
      desc: "对话里每定稿一个块，跟着抖一针、歪头看或数数",
      checked: pulses,
      toggle: () => setPulses(!pulses),
    },
  ];

  return (
    <section className="rounded-xl border border-foreground/[0.08] bg-card/60 p-4">
      <div className="flex items-center gap-3 text-2xs text-muted-foreground">
        <Sparkles className="size-3 text-brand" />
        虚拟形象
      </div>

      {/* 实时预览：跟随当前大小档位与丝线色板，切换设置立刻看到效果。 */}
      <div className="mt-3 flex items-start gap-4">
        <div className="flex h-32 w-32 shrink-0 items-center justify-center rounded-xl border border-foreground/[0.06] bg-background/40">
          <div
            className="mascot-figure mascot-bob shrink-0"
            style={{ width: previewSize, height: previewSize }}
          >
            <Image
              src={STATE_ART.idle}
              alt="鲁姆预览"
              width={previewSize}
              height={previewSize}
              unoptimized
              draggable={false}
              className="h-full w-full object-contain"
              style={{ imageRendering: "pixelated", filter: silkFilter }}
            />
          </div>
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <p className="text-sm font-medium text-foreground">大小</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              自动档在窄屏（&lt;640px）用 72px，其余 96px
            </p>
            <div
              role="radiogroup"
              aria-label="虚拟形象大小"
              className="mt-2 flex flex-wrap gap-1.5"
            >
              {MASCOT_SIZE_OPTIONS.map((option) => {
                const selected = sizePref === option;
                return (
                  <button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={hydrated ? selected : option === "auto"}
                    disabled={!hydrated}
                    onClick={() => setSize(option)}
                    className={cn(
                      "min-w-10 rounded-md border px-2 py-1 text-xs transition disabled:opacity-50",
                      selected
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-foreground/[0.12] text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {SIZE_LABELS[option]}
                  </button>
                );
              })}
            </div>
          </div>
          <button
            type="button"
            disabled={!hydrated}
            onClick={() => setPosition(null)}
            className="rounded-md border border-foreground/[0.12] px-2 py-1 text-xs text-muted-foreground transition hover:text-foreground disabled:opacity-50"
          >
            回到右下角
          </button>
        </div>
      </div>

      <div className="mt-3 space-y-2">
        {switches.map(({ label, desc, checked, toggle }) => (
          <div
            key={label}
            className="flex items-center justify-between gap-4 rounded-lg border border-foreground/[0.06] px-3 py-2"
          >
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">{label}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{desc}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-label={label}
              aria-checked={hydrated ? checked : true}
              disabled={!hydrated}
              onClick={toggle}
              className={`relative h-5 w-9 shrink-0 rounded-full border transition disabled:opacity-50 ${
                checked ? "border-primary bg-primary" : "border-border bg-muted"
              }`}
            >
              <span
                className={`absolute top-0.5 size-3.5 rounded-full bg-background transition-all ${
                  checked ? "left-[18px]" : "left-0.5"
                }`}
              />
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
