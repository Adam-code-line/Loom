"use client";

import { useEffect, useState } from "react";

import type { Artifact, ArtifactBlockNode } from "./types";
import { createArtifact } from "./types";

/**
 * 工件仓库（浏览器侧缓存 + 服务端持久化）。
 *
 * 同步界面、异步落库：所有写操作都是"先改内存、立刻通知订阅者，再异步推给服务端"。
 * 这样输入框不会因为等网络而卡顿，预览也不会落后于按键。
 *
 * 落库策略是**整份覆盖（last-write-wins）**而不是字段级 diff：
 *   - 工件本质是一个人正在编辑的一页内容，没有多人并发写同一处字段的场景；
 *   - 字段级 diff 需要在客户端维护"哪些字段脏了"，而检视器的 patch 是函数式的
 *     （patch(prev) => next），本来就不产生 diff，硬拆反而要在 store 里再实现一遍比对。
 * 因此每次更新都把当前完整状态 PATCH 上去，语义清晰且天然幂等。
 *
 * 写请求做 400ms 防抖：拖动滑块 / 连续敲键盘时不必每个字符都发一次请求，
 * 用户在停止输入后约半秒内会看到状态栏提示"已保存"。
 */

const EMPTY: Artifact[] = [];

/** 防抖窗口：太短会打爆接口，太长会让用户刷新页面时丢最后几个字。 */
const SAVE_DELAY_MS = 400;

let cache: Artifact[] = EMPTY;
let loaded = false;
let loading = false;
let lastError: string | null = null;
/** 最近一次成功落库的时间戳，状态栏用它显示"已保存"。 */
let lastSavedAt: number | null = null;

const listeners = new Set<() => void>();
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();

/* ----------------------- 内部工具 ----------------------- */

function emit() {
  for (const cb of listeners) cb();
}

function replace(artifact: Artifact) {
  cache = cache.some((a) => a.id === artifact.id)
    ? cache.map((a) => (a.id === artifact.id ? artifact : a))
    : [artifact, ...cache];
}

function setError(message: string | null) {
  lastError = message;
  if (message) {
    // eslint-disable-next-line no-console
    console.error("[loom] 工件同步失败：", message);
  }
  emit();
}

/** 统一的请求封装：失败不抛异常，而是记到 lastError 上供 UI 展示。 */
async function request<T>(url: string, init?: RequestInit): Promise<T | null> {
  try {
    const res = await fetch(url, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      setError(`HTTP ${res.status} ${detail.slice(0, 200)}`);
      return null;
    }
    return (await res.json()) as T;
  } catch (e) {
    setError(e instanceof Error ? e.message : String(e));
    return null;
  }
}

/* ----------------------- 订阅 / 读取 ----------------------- */

export function subscribeArtifacts(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function listArtifacts(): Artifact[] {
  return cache;
}

export function getArtifact(id: string | null | undefined): Artifact | null {
  if (!id) return null;
  return cache.find((a) => a.id === id) ?? null;
}

export function isArtifactsLoaded(): boolean {
  return loaded;
}

export function getLastSavedAt(): number | null {
  return lastSavedAt;
}

/**
 * 把服务端已经查好的数据灌进缓存（工作台 / 项目页的 RSC 首屏用）。
 *
 * 必须只在浏览器里调用：模块级缓存在服务端进程里是跨请求共享的，
 * 在 SSR 期间写入会把 A 用户的工件泄漏给 B 用户。
 */
export function hydrateArtifacts(list: Artifact[]): void {
  if (typeof window === "undefined") return;
  const merged = [...list];
  for (const existing of cache) {
    if (!merged.some((a) => a.id === existing.id)) merged.push(existing);
  }
  cache = merged;
  loaded = true;
  emit();
}

/* ----------------------- 首次加载 ----------------------- */

export async function fetchArtifacts(): Promise<Artifact[]> {
  loading = true;
  emit();
  const data = await request<{ artifacts: Artifact[] }>("/api/artifacts");
  loading = false;
  if (data?.artifacts) {
    cache = data.artifacts;
    loaded = true;
  }
  emit();
  return cache;
}

export async function fetchArtifact(id: string): Promise<Artifact | null> {
  const data = await request<{ artifact: Artifact }>(`/api/artifacts/${id}`);
  if (data?.artifact) {
    replace(data.artifact);
    loaded = true;
    emit();
    return data.artifact;
  }
  return null;
}

/* ----------------------- 写 ----------------------- */

/** 立即把某个工件的当前状态推给服务端（跳过防抖，用于发布前确保数据已落库）。 */
export async function flushArtifact(id: string): Promise<void> {
  const timer = saveTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    saveTimers.delete(id);
  }
  const artifact = getArtifact(id);
  if (!artifact) return;
  const data = await request<{ artifact: Artifact }>(`/api/artifacts/${id}`, {
    method: "PATCH",
    body: JSON.stringify({
      name: artifact.name,
      description: artifact.description,
      themeId: artifact.themeId,
      blocks: artifact.blocks,
    }),
  });
  if (data?.artifact) {
    lastSavedAt = Date.now();
    emit();
  }
}

function scheduleSave(id: string) {
  const existing = saveTimers.get(id);
  if (existing) clearTimeout(existing);
  saveTimers.set(
    id,
    setTimeout(() => {
      saveTimers.delete(id);
      void flushArtifact(id);
    }, SAVE_DELAY_MS),
  );
}

/**
 * 新建工件并落库。
 * 先本地入缓存并返回 id，调用方可以立刻跳转到工作台；写库在后台完成。
 */
export async function createAndSave(
  partial?: Partial<Artifact>,
): Promise<Artifact> {
  const artifact = createArtifact(partial);
  replace(artifact);
  loaded = true;
  emit();

  const data = await request<{ artifact: Artifact }>("/api/artifacts", {
    method: "POST",
    body: JSON.stringify(artifact),
  });
  // 服务端可能规范化了字段（比如空名字兜底），以它返回的为准。
  if (data?.artifact) {
    replace(data.artifact);
    lastSavedAt = Date.now();
    emit();
  }
  return getArtifact(artifact.id) ?? artifact;
}

/**
 * 以"函数式更新"的方式改写某个工件，避免并发编辑互相覆盖。
 * 返回更新后的对象；如果 id 不存在则返回 null。
 */
export function updateArtifact(
  id: string,
  patch: (prev: Artifact) => Artifact,
): Artifact | null {
  const idx = cache.findIndex((a) => a.id === id);
  if (idx < 0) return null;
  const next: Artifact = { ...patch(cache[idx]), updatedAt: Date.now() };
  cache = cache.map((a, i) => (i === idx ? next : a));
  emit();
  scheduleSave(id);
  return next;
}

export async function deleteArtifact(id: string): Promise<void> {
  const timer = saveTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    saveTimers.delete(id);
  }
  if (!cache.some((a) => a.id === id)) return;
  cache = cache.filter((a) => a.id !== id);
  emit();
  await request(`/api/artifacts/${id}`, { method: "DELETE" });
}

/* ----------------------- 区块级操作 ----------------------- */

export function applyBlocks(
  id: string,
  blocks: ArtifactBlockNode[],
): Artifact | null {
  return updateArtifact(id, (prev) => ({ ...prev, blocks }));
}

export function addBlock(id: string, node: ArtifactBlockNode): Artifact | null {
  return updateArtifact(id, (prev) => ({
    ...prev,
    blocks: [...prev.blocks, node],
  }));
}

export function removeBlock(id: string, nodeId: string): Artifact | null {
  return updateArtifact(id, (prev) => ({
    ...prev,
    blocks: prev.blocks.filter((b) => b.id !== nodeId),
  }));
}

export function moveBlock(
  id: string,
  nodeId: string,
  direction: -1 | 1,
): Artifact | null {
  return updateArtifact(id, (prev) => {
    const idx = prev.blocks.findIndex((b) => b.id === nodeId);
    const target = idx + direction;
    if (idx < 0 || target < 0 || target >= prev.blocks.length) return prev;
    const blocks = [...prev.blocks];
    [blocks[idx], blocks[target]] = [blocks[target], blocks[idx]];
    return { ...prev, blocks };
  });
}

export function patchBlockProps(
  id: string,
  nodeId: string,
  props: Record<string, unknown>,
): Artifact | null {
  return updateArtifact(id, (prev) => ({
    ...prev,
    blocks: prev.blocks.map((b) =>
      b.id === nodeId ? { ...b, props: { ...b.props, ...props } } : b,
    ),
  }));
}

export function replaceBlockKind(
  id: string,
  nodeId: string,
  kind: string,
  props: Record<string, unknown>,
): Artifact | null {
  return updateArtifact(id, (prev) => ({
    ...prev,
    blocks: prev.blocks.map((b) => (b.id === nodeId ? { ...b, kind, props } : b)),
  }));
}

/* ----------------------- Hooks ----------------------- */

export interface ArtifactState {
  artifact: Artifact | null;
  /** 首次拉取尚未结束；用于区分"加载中"与"确实不存在"。 */
  loading: boolean;
}

/**
 * 订阅单个工件。
 *
 * `seed` 是 RSC 已经查好的首屏数据：有它就能立刻渲染真实内容，
 * 不必要先闪一帧"正在载入"。它在浏览器端通过 effect 灌进缓存，
 * 因此不会污染服务端进程的模块状态（见 hydrateArtifacts 的说明）。
 */
export function useArtifact(
  id: string | null,
  seed?: Artifact | null,
): ArtifactState {
  const [state, setState] = useState<ArtifactState>({
    artifact: seed ?? getArtifact(id),
    loading: false,
  });

  // 首屏灌种子 + 订阅后续变化。两件事放在同一个 effect 里，
  // 避免"先订阅到空缓存、再被种子覆盖"的中间态闪动。
  useEffect(() => {
    if (!id) {
      setState({ artifact: null, loading: false });
      return;
    }
    if (seed) hydrateArtifacts([seed]);
    setState({ artifact: getArtifact(id), loading: false });
    return subscribeArtifacts(() =>
      setState({ artifact: getArtifact(id), loading: false }),
    );
  }, [id, seed]);

  return state;
}

export interface ArtifactListState {
  artifacts: Artifact[];
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
}

/** 订阅全部工件（项目列表用）。 */
export function useArtifacts(seed?: Artifact[]): ArtifactListState {
  const [state, setState] = useState<ArtifactListState>(() => ({
    artifacts: seed ?? listArtifacts(),
    loading: false,
    error: null,
    reload: async () => {},
  }));

  useEffect(() => {
    if (seed) hydrateArtifacts(seed);
    const started = isArtifactsLoaded();
    setState((prev) => ({ ...prev, artifacts: listArtifacts(), loading: !started }));

    const unsubscribe = subscribeArtifacts(() =>
      setState((prev) => ({
        ...prev,
        artifacts: listArtifacts(),
        loading: false,
        error: lastError,
      })),
    );

    // 种子只覆盖了当前页面关心的那一部分，列表还需要完整集合，因此补一次全量拉取。
    if (!started) {
      void fetchArtifacts().then(() =>
        setState((prev) => ({ ...prev, loading: false, error: lastError })),
      );
    }

    return unsubscribe;
  }, [seed]);

  const reload = async () => {
    setState((prev) => ({ ...prev, loading: true }));
    await fetchArtifacts();
    setState((prev) => ({ ...prev, loading: false, error: lastError }));
  };

  return { ...state, reload };
}
