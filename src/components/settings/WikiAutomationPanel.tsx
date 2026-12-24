"use client";

import { useState } from "react";
import { toast } from "sonner";

import type { CompileAutomation } from "@/lib/preferences/server";
import {
  AGENT_TONE_LABELS,
  AGENT_TONES,
  BRIEF_LENGTH_LABELS,
  BRIEF_LENGTHS,
  TAG_LANGUAGE_LABELS,
  TAG_LANGUAGES,
  type AgentTone,
  type AgentWritingPrefs,
  type BriefLength,
  type TagLanguage,
} from "@/lib/preferences/agent-writing";
import { cn } from "@/lib/utils";

/**
 * Agent 自动化设置（Wiki 能力补强 P3-1 + 主题页编译一致性 §5.6 + 提案简化方案 §3）。
 *
 * 四个开关：
 *   - 每周自动体检（默认关）：只产报告与修复提案，不自动改文档；
 *   - 低风险建议自动生效（默认开）：标签追加与移动目录直接落库，不再产提案；
 *     关闭后一切回到待签收提案；
 *   - 简报与体检报告自动入库（默认开）：内置任务的固定报告直接落正式文档，
 *     修复提案与其它新文档照旧签收；
 *   - 主题页自动整理档位：关闭 / 只提示 / 自动整理（默认，产品拍板）。
 *     自动整理 = 唯一命中直接补来源声明（元数据，不调模型）；多候选才产提案。
 *
 * 自动整理**不受** `LOOM_AGENT_AUTO` 约束：它是用户写操作（转正 / 导入 /
 * 改标签）的延续，开关就是这里的档位。`LOOM_AGENT_AUTO` 只管定时体检与简报。
 * 偏好是整份覆盖写（/api/prefs/[scope] 的语义），所以每次都要带上其余几项。
 */

const COMPILE_OPTIONS: Array<{
  value: CompileAutomation;
  label: string;
  hint: string;
}> = [
  { value: "off", label: "关闭", hint: "只记事件，不做任何提示" },
  { value: "suggest", label: "只提示", hint: "显示待并入，不自动建任务" },
  { value: "propose", label: "自动整理", hint: "唯一命中直接补来源；多候选产出待签收提案" },
];

export function WikiAutomationPanel({
  initialAutoLint,
  initialAutoCompile,
  initialAutoApplyLowRisk,
  initialAutoFileReports,
  initialWriting,
  deployEnabled,
}: {
  initialAutoLint: boolean;
  initialAutoCompile: CompileAutomation;
  initialAutoApplyLowRisk: boolean;
  initialAutoFileReports: boolean;
  initialWriting: AgentWritingPrefs;
  deployEnabled: boolean;
}) {
  const [lint, setLint] = useState(initialAutoLint);
  const [compile, setCompile] = useState<CompileAutomation>(initialAutoCompile);
  const [autoApply, setAutoApply] = useState(initialAutoApplyLowRisk);
  const [fileReports, setFileReports] = useState(initialAutoFileReports);
  const [writing, setWriting] = useState<AgentWritingPrefs>(initialWriting);
  const [busy, setBusy] = useState(false);

  async function save(next: {
    autoLintWeekly: boolean;
    autoCompile: CompileAutomation;
    autoApplyLowRisk: boolean;
    autoFileReports: boolean;
    writing: AgentWritingPrefs;
  }): Promise<void> {
    setBusy(true);
    const previous = { lint, compile, autoApply, fileReports, writing };
    setLint(next.autoLintWeekly);
    setCompile(next.autoCompile);
    setAutoApply(next.autoApplyLowRisk);
    setFileReports(next.autoFileReports);
    setWriting(next.writing);
    try {
      const res = await fetch("/api/prefs/agent", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ json: next }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(data?.error ?? "保存失败");
      }
      toast.success("自动化设置已保存");
    } catch (error) {
      setLint(previous.lint);
      setCompile(previous.compile);
      setAutoApply(previous.autoApply);
      setFileReports(previous.fileReports);
      setWriting(previous.writing);
      toast.error(error instanceof Error ? error.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  /** 只改一项产出偏好（其余沿用当前 state，避免覆盖写丢字段）。 */
  function saveWriting(patch: Partial<AgentWritingPrefs>): void {
    void save({
      autoLintWeekly: lint,
      autoCompile: compile,
      autoApplyLowRisk: autoApply,
      autoFileReports: fileReports,
      writing: { ...writing, ...patch },
    });
  }

  return (
    <section className="rounded-xl border border-foreground/[0.08] bg-card/60 p-4">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">Agent 自动化</p>
          <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
            每周一自动体检：检查孤立页面、疑似矛盾、缺失互链与结构缺失，
            只产出报告与修复提案，不会自动改文档。
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={lint}
          aria-label="每周自动体检"
          disabled={busy}
          onClick={() =>
            void save({
              autoLintWeekly: !lint,
              autoCompile: compile,
              autoApplyLowRisk: autoApply,
              autoFileReports: fileReports,
              writing,
            })
          }
          className={cn(
            "relative h-6 w-11 shrink-0 rounded-full border transition disabled:opacity-50",
            lint ? "border-brand/50 bg-brand/80" : "border-foreground/15 bg-muted",
          )}
        >
          <span
            className={cn(
              "absolute top-0.5 size-5 rounded-full bg-background shadow-sm transition",
              lint ? "left-[22px]" : "left-0.5",
            )}
          />
        </button>
      </div>

      <div className="mt-4 border-t border-foreground/[0.06] pt-3">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">低风险建议自动生效</p>
            <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
              整理任务给出的标签追加与文件夹移动直接生效，不再占待签收列表；只增标签、不删标签、不碰正文。
              关闭后一切回到提案模式，逐条签收。
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoApply}
            aria-label="低风险建议自动生效"
            disabled={busy}
            onClick={() =>
              void save({
                autoLintWeekly: lint,
                autoCompile: compile,
                autoApplyLowRisk: !autoApply,
                autoFileReports: fileReports,
                writing,
              })
            }
            className={cn(
              "relative h-6 w-11 shrink-0 rounded-full border transition disabled:opacity-50",
              autoApply ? "border-brand/50 bg-brand/80" : "border-foreground/15 bg-muted",
            )}
          >
            <span
              className={cn(
                "absolute top-0.5 size-5 rounded-full bg-background shadow-sm transition",
                autoApply ? "left-[22px]" : "left-0.5",
              )}
            />
          </button>
        </div>
      </div>

      <div className="mt-4 border-t border-foreground/[0.06] pt-3">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">简报与体检报告自动入库</p>
            <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
              每日简报与体检报告这两类固定产物直接落成正式文档（仍写版本、仍可删），不再占待签收列表；
              修复提案与其它新文档照旧逐条签收。
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={fileReports}
            aria-label="简报与体检报告自动入库"
            disabled={busy}
            onClick={() =>
              void save({
                autoLintWeekly: lint,
                autoCompile: compile,
                autoApplyLowRisk: autoApply,
                autoFileReports: !fileReports,
                writing,
              })
            }
            className={cn(
              "relative h-6 w-11 shrink-0 rounded-full border transition disabled:opacity-50",
              fileReports ? "border-brand/50 bg-brand/80" : "border-foreground/15 bg-muted",
            )}
          >
            <span
              className={cn(
                "absolute top-0.5 size-5 rounded-full bg-background shadow-sm transition",
                fileReports ? "left-[22px]" : "left-0.5",
              )}
            />
          </button>
        </div>
      </div>

      <div className="mt-4 border-t border-foreground/[0.06] pt-3">
        <p className="text-sm font-medium text-foreground">主题页自动整理</p>
        <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
          文档转正 / 导入 / 改标签后先做确定性归属判定：唯一命中某个主题页的直接补进来源声明；
          多个主题并列时交给 Agent 整理，产物是待签收提案（正文变更永远要人工签收）。
          新建主题页仍由你手动触发。
        </p>
        <div className="mt-2.5 grid gap-1.5 sm:grid-cols-3">
          {COMPILE_OPTIONS.map((option) => {
            const active = compile === option.value;
            return (
              <button
                key={option.value}
                type="button"
                disabled={busy}
                aria-pressed={active}
                onClick={() =>
                  void save({
                    autoLintWeekly: lint,
                    autoCompile: option.value,
                    autoApplyLowRisk: autoApply,
                    autoFileReports: fileReports,
                    writing,
                  })
                }
                className={cn(
                  "rounded-lg border px-2.5 py-2 text-left transition disabled:opacity-50",
                  active
                    ? "border-brand/45 bg-brand/[0.06]"
                    : "border-foreground/10 bg-background/40 hover:border-foreground/20",
                )}
              >
                <span
                  className={cn(
                    "block text-2xs font-medium",
                    active ? "text-brand" : "text-foreground",
                  )}
                >
                  {option.label}
                </span>
                <span className="mt-0.5 block text-3xs leading-snug text-muted-foreground">
                  {option.hint}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-4 border-t border-foreground/[0.06] pt-3">
        <p className="text-sm font-medium text-foreground">产出偏好</p>
        <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
          只影响 Agent 写出来的内容（简报、体检建议、标签），不改变任务是否执行；
          注入提示词后立即生效。
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <label className="block">
            <span className="text-2xs text-muted-foreground">简报长度</span>
            <select
              value={writing.briefLength}
              disabled={busy}
              onChange={(e) => saveWriting({ briefLength: e.target.value as BriefLength })}
              className="mt-1 w-full rounded-lg border border-foreground/10 bg-background/40 px-2.5 py-1.5 text-2xs text-foreground"
            >
              {BRIEF_LENGTHS.map((value) => (
                <option key={value} value={value}>
                  {BRIEF_LENGTH_LABELS[value]}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-2xs text-muted-foreground">语气</span>
            <select
              value={writing.tone}
              disabled={busy}
              onChange={(e) => saveWriting({ tone: e.target.value as AgentTone })}
              className="mt-1 w-full rounded-lg border border-foreground/10 bg-background/40 px-2.5 py-1.5 text-2xs text-foreground"
            >
              {AGENT_TONES.map((value) => (
                <option key={value} value={value}>
                  {AGENT_TONE_LABELS[value]}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-2xs text-muted-foreground">标签语言</span>
            <select
              value={writing.tagLanguage}
              disabled={busy}
              onChange={(e) => saveWriting({ tagLanguage: e.target.value as TagLanguage })}
              className="mt-1 w-full rounded-lg border border-foreground/10 bg-background/40 px-2.5 py-1.5 text-2xs text-foreground"
            >
              {TAG_LANGUAGES.map((value) => (
                <option key={value} value={value}>
                  {TAG_LANGUAGE_LABELS[value]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="mt-3 flex items-center justify-between gap-4 border-t border-foreground/[0.06] pt-3">
          <div className="min-w-0">
            <p className="text-2xs font-medium text-foreground">建议移动文件夹</p>
            <p className="mt-0.5 text-3xs leading-relaxed text-muted-foreground">
              关闭后整理类任务不再提移动建议，只在总结里说明归类想法。
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={writing.suggestMoves}
            aria-label="建议移动文件夹"
            disabled={busy}
            onClick={() => saveWriting({ suggestMoves: !writing.suggestMoves })}
            className={cn(
              "relative h-6 w-11 shrink-0 rounded-full border transition disabled:opacity-50",
              writing.suggestMoves ? "border-brand/50 bg-brand/80" : "border-foreground/15 bg-muted",
            )}
          >
            <span
              className={cn(
                "absolute top-0.5 size-5 rounded-full bg-background shadow-sm transition",
                writing.suggestMoves ? "left-[22px]" : "left-0.5",
              )}
            />
          </button>
        </div>
      </div>

      {!deployEnabled ? (
        <p className="mt-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-2xs text-amber-700 dark:text-amber-300">
          部署环境未开启定时任务（LOOM_AGENT_AUTO=1），每周自动体检暂不生效；低风险自动生效、报告自动入库与主题页自动整理不受影响。
        </p>
      ) : null}
    </section>
  );
}
