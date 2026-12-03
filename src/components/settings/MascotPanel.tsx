"use client";

import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";

import { useMascotStore } from "@/lib/mascot/store";

/**
 * 设置页的鲁姆开关（虚拟形象方案 §4「显隐」一列）。
 *
 * dock 上的「隐藏」是单向的，恢复入口必须落在这里，否则用户只能清
 * localStorage 才能把宠物找回来。两个开关都只写本地偏好（store 的
 * partialize 项），不碰服务端。
 */
export function MascotPanel() {
  const hidden = useMascotStore((s) => s.hidden);
  const focusMode = useMascotStore((s) => s.focusMode);
  const setHidden = useMascotStore((s) => s.setHidden);
  const setFocusMode = useMascotStore((s) => s.setFocusMode);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    void useMascotStore.persist.rehydrate().then(() => setHydrated(true));
  }, []);

  const items = [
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
  ];

  return (
    <section className="rounded-xl border border-foreground/[0.08] bg-card/60 p-4">
      <div className="flex items-center gap-3 text-2xs text-muted-foreground">
        <Sparkles className="size-3 text-brand" />
        虚拟形象
      </div>
      <div className="mt-2.5 space-y-2">
        {items.map(({ label, desc, checked, toggle }) => (
          <div key={label} className="flex items-center justify-between gap-4 rounded-lg border border-foreground/[0.06] px-3 py-2">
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
