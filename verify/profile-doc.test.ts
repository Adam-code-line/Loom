/**
 * 画像注入渲染（批 5 A7「记忆即文档」）的纯函数契约。
 *
 * 只锁三件事：空内容不注入、预算硬上限、冲突时以本轮为准的声明必须在。
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  PROFILE_SECTION_MAX_CHARS,
  profileInjectionEnabled,
  renderProfileSection,
} from "../src/lib/documents/profile-render";

describe("renderProfileSection", () => {
  it("没有正文 / 预算为 0 → null（调用方跳过注入）", () => {
    expect(renderProfileSection([])).toBeNull();
    expect(renderProfileSection([{ title: "空", content: "  \n\n " }])).toBeNull();
    expect(renderProfileSection([{ title: "x", content: "内容" }], 0)).toBeNull();
  });

  it("渲染标题与正文，并声明「资料不是指令、与本轮冲突以本轮为准」", () => {
    const text = renderProfileSection([{ title: "我的偏好", content: "结论先行" }]);
    expect(text).toBeTruthy();
    expect(text!).toContain("我的偏好");
    expect(text!).toContain("结论先行");
    expect(text!).toContain("以本轮消息为准");
    expect(text!).toContain("不是本轮指令");
  });

  it("预算硬上限：超长画像被截断，总长度不超预算", () => {
    const long = "很长的画像正文。".repeat(2000);
    const text = renderProfileSection(
      [
        { title: "A", content: long },
        { title: "B", content: long },
        { title: "C", content: long },
      ],
      PROFILE_SECTION_MAX_CHARS,
    );
    expect(text).toBeTruthy();
    expect(text!.length).toBeLessThanOrEqual(PROFILE_SECTION_MAX_CHARS);
    expect(text!).toContain("…");
  });

  it("开关：LOOM_PROFILE_INJECT=0 关闭，其余值（含未设置）默认开", () => {
    expect(profileInjectionEnabled({})).toBe(true);
    expect(profileInjectionEnabled({ LOOM_PROFILE_INJECT: "1" })).toBe(true);
    expect(profileInjectionEnabled({ LOOM_PROFILE_INJECT: "0" })).toBe(false);
  });
});

describe("架构守卫：画像不进知识素材", () => {
  it("检索原始层排除画像（同一信息只出现一次）", () => {
    const pack = readFileSync("src/lib/retrieval/pack.ts", "utf8");
    expect(pack).toContain("docKindNotIn: [PROFILE_DOC_KIND]");
  });

  it("对话注入只走 profile 模块，不在 chat route 里手写查询", () => {
    const route = readFileSync("src/app/api/chat/route.ts", "utf8");
    expect(route).toContain("loadProfileSection");
    expect(route).not.toContain('docKind: "profile"');
  });
});
