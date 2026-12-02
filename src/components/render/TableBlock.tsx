"use client";

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";

import type { TableBlockT } from "@/lib/chat/blocks-schema";
import { useBlockContext } from "./block-context";

/**
 * 表格块渲染器。
 *
 * 与 Markdown 表格的区别就在"它是活的"：
 *   - **点表头排序**：三态循环（原序 → 升 → 降 → 原序）。纯客户端 state，
 *     不写回消息——排序是"看的方式"，不是"改数据"，写回去只会污染对话历史。
 *   - **点某一行追问**：走 `useBlockContext().ask`，把整行内容拼成一句话发回去。
 *     和图表点数据点是同一条回路，于是"这一行为什么是这个值"从打字变成一次点击。
 *   - 数值列自动右对齐 + 按数值排序（而不是字符串排序，否则 100 会排在 20 前面）。
 *
 * 列多时横向滚动而不是把卡片撑破：表格的列数由数据决定，不能假设它永远很窄。
 */
export function TableBlock({ block }: { block: TableBlockT }) {
  const { title, caption, columns, data } = block;
  const ctx = useBlockContext();
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" } | null>(
    null,
  );

  // 没给 columns 时从 data 里推导：按出现顺序收集所有 key，保证同一列在同一位置。
  const cols = useMemo(() => {
    if (columns && columns.length > 0) return columns;
    const seen = new Set<string>();
    for (const row of data ?? []) {
      for (const key of Object.keys(row ?? {})) seen.add(key);
    }
    return [...seen];
  }, [columns, data]);

  // 排序只在前端做：展示顺序不该改动消息里的原始数据。
  // ⚠️ 必须在下方条件 return 之前调用：data 空与非空切换时 hook 数量
  // 一旦变化，React 直接报 "Rendered fewer hooks than expected"（实测故障：
  // 表单把表格数据改成空再改回来就崩）。
  const rows = useMemo(() => {
    const list = [...(data ?? [])];
    if (!sort) return list;
    const { key, dir } = sort;
    return list.sort((a, b) => {
      const av = a?.[key];
      const bv = b?.[key];
      // 两边都是数字才按数值比，否则退回字符串比较（避免 "100" < "20"）
      const cmp =
        typeof av === "number" && typeof bv === "number"
          ? av - bv
          : String(av ?? "").localeCompare(String(bv ?? ""), "zh");
      return dir === "asc" ? cmp : -cmp;
    });
  }, [data, sort]);

  if (!Array.isArray(data) || data.length === 0) {
    return (
      <div className="my-3 rounded-xl border border-dashed border-foreground/15 bg-card p-6 text-sm text-muted-foreground">
        {title && <div className="mb-1 font-medium text-foreground">{title}</div>}
        表格没有数据
      </div>
    );
  }

  /** 点表头：同一列在 升 → 降 → 取消 之间循环。 */
  function toggleSort(key: string) {
    setSort((prev) => {
      if (!prev || prev.key !== key) return { key, dir: "asc" };
      if (prev.dir === "asc") return { key, dir: "desc" };
      return null;
    });
  }

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-foreground/10 bg-card shadow-panel">
      {title ? (
        <div className="border-b border-foreground/[0.07] px-4 py-2.5 text-sm font-medium text-foreground">
          {title}
        </div>
      ) : null}

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-foreground/[0.07]">
              {cols.map((key) => {
                const active = sort?.key === key;
                return (
                  <th
                    key={key}
                    // 表头可点：排序是全表最便宜的一个交互，先看它能不能帮上忙。
                    onClick={() => toggleSort(key)}
                    title={`按「${key}」排序`}
                    className="cursor-pointer select-none whitespace-nowrap px-3 py-2 text-left text-xs font-medium text-muted-foreground transition hover:text-foreground"
                  >
                    <span className="inline-flex items-center gap-1">
                      {key}
                      {active ? (
                        sort?.dir === "asc" ? (
                          <ArrowUp className="size-3" />
                        ) : (
                          <ArrowDown className="size-3" />
                        )
                      ) : null}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody>
            {rows.map((row, i) => (
              <tr
                key={`row-${i}`}
                onClick={() => {
                  if (ctx.canAsk) ctx.ask(askAboutRow(block, row, cols));
                }}
                className={`border-b border-foreground/[0.05] last:border-b-0 transition ${
                  ctx.canAsk ? "cursor-pointer hover:bg-foreground/[0.03]" : ""
                }`}
              >
                {cols.map((key) => {
                  const value = row?.[key];
                  const numeric = typeof value === "number";
                  return (
                    <td
                      key={key}
                      className={`whitespace-nowrap px-3 py-2 text-foreground ${
                        numeric ? "text-right font-mono text-[13px]" : ""
                      }`}
                    >
                      {formatCell(value)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {caption ? (
        <div className="border-t border-foreground/[0.07] px-4 py-2 text-xs text-muted-foreground">
          {caption}
        </div>
      ) : null}
    </div>
  );
}

/** 单元格取值：null / undefined 显示占位，布尔转中文，其余原样。 */
function formatCell(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}

/**
 * 点某一行时要问的那句话。
 *
 * 和图表一样把**整行的值**都写进去：只说"讲讲第一行"，模型并不知道用户指的是
 * 哪张表、哪一行。带上表名与行内容，追问才有落点。
 */
function askAboutRow(
  block: TableBlockT,
  row: Record<string, unknown>,
  cols: string[],
): string {
  const head = block.title ? `表格「${block.title}」` : "这张表格";
  const values = cols
    .map((k) => `${k} ${formatCell(row?.[k])}`)
    .join("、");
  return `${head}中这一行（${values}）展开讲讲：这些值是怎么来的，有哪些需要注意的地方？`;
}
