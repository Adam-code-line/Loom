/**
 * 动态路由段解码回归（docs/04-知识区与Wiki/知识库左栏与搜索优化方案.md §四 P0）。
 *
 *   npx vitest run verify/wiki-route-param.test.ts
 *
 * 这里锁的是分类门户 / 种子页的入口口径：Next 传入的二次编码值要能还原，
 * 已解码值要幂等，字面 `%` 不能把页面打崩。
 */
import { describe, expect, it } from "vitest";

import { decodeRouteSegment } from "../src/lib/wiki/route-param";

describe("decodeRouteSegment", () => {
  it("已解码的中文分类 key 原样返回（幂等）", () => {
    expect(decodeRouteSegment("tag:前端")).toBe("tag:前端");
  });

  it("还原 Next 传入的 percent-encoded 参数", () => {
    expect(decodeRouteSegment("tag%3A%E5%89%8D%E7%AB%AF")).toBe("tag:前端");
  });

  it("目录分类 key 同样可还原", () => {
    expect(decodeRouteSegment("folder%3Aabc")).toBe("folder:abc");
  });

  it("字面百分号解码失败时原样返回，不抛错", () => {
    expect(decodeRouteSegment("100%")).toBe("100%");
  });

  it("普通 ASCII 段保持不变", () => {
    expect(decodeRouteSegment("plain-slug")).toBe("plain-slug");
  });
});
