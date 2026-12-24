/**
 * 批 4-B（用户产出偏好注入）回归与守卫：
 *   - `parseAgentPrefs` 对 writing 子键容错（旧数据 / 坏值逐字段回落默认）；
 *   - `describeWritingPrefs` 只输出与当前 kind 相关的条目，全默认返回 null；
 *   - 接线：runner 读偏好并传三参、prompts 注入、设置页保存/回填同一份结构。
 */

import { readFileSync } from "node:fs";

import { check } from "./_harness";

import { describeWritingPrefs } from "../src/lib/agent/prefs-prompt";
import { DEFAULT_WRITING_PREFS, parseWritingPrefs } from "../src/lib/preferences/agent-writing";
import { parseAgentPrefs } from "../src/lib/preferences/server";

check(
  "偏好解析：缺 writing 回落默认；坏值逐字段回落；合法值保留",
  (() => {
    const none = parseAgentPrefs(null);
    const bad = parseAgentPrefs(
      JSON.stringify({ writing: { briefLength: "huge", tone: 42, tagLanguage: null, suggestMoves: "no" } }),
    );
    const good = parseAgentPrefs(
      JSON.stringify({
        writing: { briefLength: "detailed", tone: "warm", tagLanguage: "en", suggestMoves: false },
      }),
    );
    return (
      none.writing.briefLength === "standard" &&
      none.writing.suggestMoves === true &&
      bad.writing.briefLength === "standard" &&
      bad.writing.tone === "concise" &&
      bad.writing.tagLanguage === "zh" &&
      // 只有显式 false 才算关（"no" 这类脏值按默认开）
      bad.writing.suggestMoves === true &&
      good.writing.briefLength === "detailed" &&
      good.writing.tone === "warm" &&
      good.writing.tagLanguage === "en" &&
      good.writing.suggestMoves === false
    );
  })(),
);

check(
  "全默认偏好不注入提示词（不污染提示词与缓存）",
  describeWritingPrefs("daily_brief", DEFAULT_WRITING_PREFS) === null &&
    describeWritingPrefs("inbox_triage", parseWritingPrefs(undefined)) === null,
);

check(
  "简报长度只对简报生效：日简报含「简短」，整理任务不含",
  (() => {
    const prefs = { ...DEFAULT_WRITING_PREFS, briefLength: "short" as const };
    const brief = describeWritingPrefs("daily_brief", prefs);
    const triage = describeWritingPrefs("inbox_triage", prefs);
    return Boolean(brief?.includes("简报长度：简短")) && triage === null;
  })(),
);

check(
  "标签语言只对产标签的任务生效：整理含英文标签要求，简报不含",
  (() => {
    const prefs = { ...DEFAULT_WRITING_PREFS, tagLanguage: "en" as const };
    const triage = describeWritingPrefs("inbox_triage", prefs);
    const brief = describeWritingPrefs("daily_brief", prefs);
    return Boolean(triage?.includes("标签语言：英文")) && brief === null;
  })(),
);

check(
  "关闭移动建议：只在会提移动的 kind 里出现，且措辞明确",
  (() => {
    const prefs = { ...DEFAULT_WRITING_PREFS, suggestMoves: false };
    const triage = describeWritingPrefs("inbox_triage", prefs);
    const lint = describeWritingPrefs("lint_audit", prefs);
    const brief = describeWritingPrefs("daily_brief", prefs);
    return (
      Boolean(triage?.includes("不要提出文件夹移动建议")) &&
      Boolean(lint?.includes("propose_move")) &&
      brief === null
    );
  })(),
);

check(
  "语气偏好对报告类 kind 生效，且与默认（简洁）不同才注入",
  (() => {
    const warm = { ...DEFAULT_WRITING_PREFS, tone: "warm" as const };
    const concise = describeWritingPrefs("daily_brief", { ...DEFAULT_WRITING_PREFS });
    const warmText = describeWritingPrefs("daily_brief", warm);
    return (
      concise === null &&
      Boolean(warmText?.includes("语气：温和")) &&
      describeWritingPrefs("custom", warm) === null
    );
  })(),
);

check(
  "接线：runner 读 getAgentPrefs 并三参调用；设置页回填/保存 writing",
  (() => {
    const runner = readFileSync("src/lib/agent/runner.ts", "utf8");
    const prompts = readFileSync("src/lib/agent/prompts.ts", "utf8");
    const page = readFileSync("src/app/settings/page.tsx", "utf8");
    const panel = readFileSync("src/components/settings/WikiAutomationPanel.tsx", "utf8");
    return (
      runner.includes("getAgentPrefs(ctx.ownerId)") &&
      runner.includes("agentPrefs.writing") &&
      prompts.includes("describeWritingPrefs(task.kind, writing)") &&
      page.includes("initialWriting={agentPrefs.writing}") &&
      panel.includes("saveWriting(") &&
      panel.includes("writing,") &&
      panel.includes('body: JSON.stringify({ json: next })')
    );
  })(),
);
