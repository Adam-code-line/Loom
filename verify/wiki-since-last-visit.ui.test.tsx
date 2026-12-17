// @vitest-environment jsdom
/**
 * 知识库首页「自你上次来」顶部一次性弹层展示守卫（F1 批 3 → 2026-12-17 改为顶部居中弹层）：
 *   - 有更新：顶部居中 `role="status"` 浮层（520px 强化卡片）显示三层计数、最近时间与
 *     「查看全部更新 → /docs/wiki/updates」实心主按钮；
 *   - 零更新：显示「没有新更新 · 上次来过 <相对时间>」；首次访问（无旧游标）：显示「已开始记录」；
 *   - 扫描截断时复用 describeWikiUpdateCounts 的「至少」口径；
 *   - 每次完整刷新只弹一次（window 标记）：同一窗口会话内重新挂载不再显示，
 *     但 POST `/api/wiki/updates/seen` 推进游标与刷新通知缓存照常执行；
 *   - 可手动关闭，也会自动收起（收起动画播完再卸载）。
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/link", async () => {
  const React = await import("react");
  return {
    default: ({
      children,
      href,
      ...props
    }: {
      children: React.ReactNode;
      href: string;
    }) => React.createElement("a", { href, ...props }, children),
  };
});

import { WikiSinceLastVisitToast } from "../src/components/wiki/WikiSinceLastVisit";
import { groupSinceLastVisit, type WikiUpdateEntry } from "../src/lib/wiki/updates-pure";

function entry(overrides: Partial<WikiUpdateEntry> & { id: string }): WikiUpdateEntry {
  return {
    level: "topic",
    kind: "topic_compiled",
    kindLabel: "编译更新",
    documentId: `doc_${overrides.id}`,
    title: `条目 ${overrides.id}`,
    topicId: null,
    topicTitle: null,
    sectionId: null,
    sectionTitle: null,
    categoryKey: "folder:p",
    categoryName: "产品",
    detail: {},
    summary: "结论 有改动",
    actorId: null,
    createdAt: 1000,
    available: true,
    sourceStale: false,
    ...overrides,
  };
}

const SHOWN_FLAG = "__loomWikiSinceLastVisitShown";

function toastEl() {
  return container.querySelector("[data-wiki-since-toast]");
}

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
let queryClient: QueryClient;
let invalidateSpy: ReturnType<typeof vi.spyOn>;

function renderToast(node: ReactNode) {
  return root.render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  delete (window as Window & { [SHOWN_FLAG]?: boolean })[SHOWN_FLAG];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
  queryClient = new QueryClient();
  invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete (window as Window & { [SHOWN_FLAG]?: boolean })[SHOWN_FLAG];
});

describe("WikiSinceLastVisitToast", () => {
  test("有更新：顶部居中弹层显示计数、最近时间与「查看全部更新」，并推进游标刷新通知", async () => {
    const entries: WikiUpdateEntry[] = [
      entry({ id: "i1", level: "index", kind: "index_created", kindLabel: "新建索引", title: "产品索引" }),
      ...Array.from({ length: 7 }, (_, i) => entry({ id: `t${i}`, createdAt: 900 - i })),
      entry({ id: "d1", level: "doc", kind: "doc_added", kindLabel: "新增文档", title: "规格说明" }),
      entry({ id: "d2", level: "doc", kind: "doc_edited", kindLabel: "更新文档", title: "会议记录" }),
    ];
    const summary = groupSinceLastVisit(entries);

    await act(async () => {
      renderToast(<WikiSinceLastVisitToast summary={summary} lastSeenAt={1000} />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    const toast = toastEl();
    expect(toast).not.toBeNull();
    expect(toast?.getAttribute("role")).toBe("status");
    // 顶部居中固定定位（与右上角铃铛区分）
    const wrapper = toast?.parentElement;
    expect(wrapper?.className).toContain("fixed");
    expect(wrapper?.className).toContain("top-[72px]");
    expect(wrapper?.className).toContain("justify-center");
    // 强化浮层：加宽卡片、图标品牌圆徽、主文案前景色、实心主按钮、更实边框阴影
    expect(toast?.className).toContain("max-w-[520px]");
    expect(toast?.className).toContain("border-brand/35");
    expect(toast?.className).toContain("shadow-panel-lg");
    expect(toast?.querySelector(".bg-brand\\/10")).not.toBeNull();
    expect(toast?.textContent).toContain("自你上次来");
    expect(toast?.textContent).toContain("1 项索引变动、7 个主题页更新、2 篇文档更新");
    expect(toast?.textContent).toContain("最近");
    const link = toast?.querySelector('a[href="/docs/wiki/updates"]');
    expect(link?.textContent).toContain("查看全部更新");
    expect(link?.className).toContain("bg-primary");
    expect(toast?.querySelector("details")).toBeNull();
    expect(toast?.querySelector('button[aria-label="关闭提示"]')).not.toBeNull();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/wiki/updates/seen",
      expect.objectContaining({ method: "POST", keepalive: true }),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["notifications"] });
  });

  test("零更新：显示「没有新更新」与上次来过时间，不渲染更新链接", async () => {
    const lastSeen = Date.now() - 3 * 60 * 60 * 1000;
    await act(async () => {
      renderToast(<WikiSinceLastVisitToast summary={null} lastSeenAt={lastSeen} />);
    });
    const toast = toastEl();
    expect(toast?.textContent).toContain("自你上次来");
    expect(toast?.textContent).toContain("没有新更新");
    expect(toast?.textContent).toContain("上次来过 3 小时前");
    expect(toast?.querySelector("a")).toBeNull();
  });

  test("首次访问（无旧游标）：显示「已开始记录」，仍静默 POST 建立游标并刷新通知", async () => {
    await act(async () => {
      renderToast(<WikiSinceLastVisitToast summary={null} lastSeenAt={null} />);
    });
    await act(async () => {
      await Promise.resolve();
    });
    const toast = toastEl();
    expect(toast?.textContent).toContain("自你上次来");
    expect(toast?.textContent).toContain("已开始记录");
    expect(toast?.querySelector("a")).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/wiki/updates/seen",
      expect.objectContaining({ method: "POST", keepalive: true }),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["notifications"] });
  });

  test("扫描截断时计数带「至少」", async () => {
    const base = groupSinceLastVisit([entry({ id: "t1" })]);
    const summary = {
      ...base,
      truncated: true,
      counts: { ...base.counts, truncated: true },
    };
    await act(async () => {
      renderToast(<WikiSinceLastVisitToast summary={summary} lastSeenAt={1000} />);
    });
    expect(toastEl()?.textContent).toContain("至少");
  });

  test("同一页面加载只弹一次：重新挂载不再显示，但游标推进照常执行", async () => {
    await act(async () => {
      renderToast(<WikiSinceLastVisitToast summary={null} lastSeenAt={null} />);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(toastEl()).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      renderToast(<WikiSinceLastVisitToast summary={null} lastSeenAt={null} />);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(toastEl()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("手动关闭：先淡出再卸载；自动收起也会在时长后消失", async () => {
    vi.useFakeTimers();
    await act(async () => {
      renderToast(<WikiSinceLastVisitToast summary={null} lastSeenAt={null} />);
    });
    const button = toastEl()?.querySelector('button[aria-label="关闭提示"]') as HTMLButtonElement;
    expect(button).toBeTruthy();
    await act(async () => {
      button.click();
    });
    expect(toastEl()?.className).toContain("opacity-0");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(320);
    });
    expect(toastEl()).toBeNull();

    // 重新完整加载（清 window 标记 + 重新挂载）后验证自动收起：4000ms（无更新）+ 收起 280ms
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    delete (window as Window & { [SHOWN_FLAG]?: boolean })[SHOWN_FLAG];
    await act(async () => {
      renderToast(<WikiSinceLastVisitToast summary={null} lastSeenAt={null} />);
    });
    expect(toastEl()).not.toBeNull();
    // 进态 20ms → open 后挂自动收起计时（4000ms）→ closing 后 280ms 卸载；
    // 假时钟跨 act 分段推进，让每个 phase 的 effect 先提交并挂上下一个计时器。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(toastEl()?.className).toContain("opacity-0");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(320);
    });
    expect(toastEl()).toBeNull();
  });
});
