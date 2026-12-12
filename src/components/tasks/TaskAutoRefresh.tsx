"use client";

import { useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";

/**
 * 任务台自动刷新：有进行中的任务时每 5s 拉一次 RSC 数据。
 *
 * 为什么是 router.refresh 而不是轮询 API：任务台的取数本来就在服务端
 * （提案要拼目标文档标题、目录路径），refresh 让整页以同一时点重算，
 * 不会出现"任务进度新、提案列表旧"的错位。
 */
export function TaskAutoRefresh({ active }: { active: boolean }) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      if (document.hidden || refreshing) return;
      startTransition(() => router.refresh());
    }, 5_000);
    return () => clearInterval(timer);
  }, [active, refreshing, router]);

  return null;
}
