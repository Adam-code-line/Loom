import { getDefaultReactSlashMenuItems } from "@blocknote/react";

import {
  fencePayload,
  LOOM_BLOCK_TYPE,
} from "@/lib/documents/blocknote-serialize";
import { insertableBlocks, type InsertableBlock } from "@/lib/documents/serialize";

import type { LiveEditor } from "./blocknote-schema";

/**
 * BlockNote 菜单候选（从 BlockNoteDocEditor 抽出的纯构建函数）。
 *
 * slash 菜单：默认项（中文标题随 dictionary）+ Loom 块模板。
 * ⚠️ getItems 必须是 (query) => Promise<Item[]>：传数组会让 BN 内部
 * 调用 getItems(query) 时报 "t is not a function"（0.57 压缩变量名）。
 * ⚠️ 菜单项以 title 作 React key：BN 中文字典默认项也有「表格」（原生
 * markdown 表），撞名即报 "Encountered two children with the same key"。
 * 撞名的 Loom 块在这里取显示别名；aliases 保留原词，搜索不受影响。
 */
export function buildSlashItems(editor: LiveEditor) {
  const defaults = getDefaultReactSlashMenuItems(editor as never);
  const TITLE_ALIAS: Partial<Record<string, string>> = {
    table: "数据表格",
  };
  const loomItems = insertableBlocks().map((entry: InsertableBlock) => ({
    title: TITLE_ALIAS[entry.kind] ?? entry.label,
    subtext: `插入「${entry.label}」`,
    group: "Loom 块",
    aliases: [entry.kind, entry.label],
    onItemClick: () => {
      const cursor = editor.getTextCursorPosition();
      editor.insertBlocks(
        [
          {
            type: LOOM_BLOCK_TYPE,
            props: {
              kind: entry.kind,
              data: JSON.stringify(fencePayload(entry.markdown)),
              raw: entry.markdown,
            },
          },
        ] as never,
        cursor.block,
        "after",
      );
    },
  }));
  const items = [...defaults, ...loomItems] as Array<{
    title: string;
    subtext?: string;
    group?: string;
    aliases?: string[];
  }>;
  return async (query: string) => {
    const q = query.toLowerCase().trim();
    if (!q) return items as never;
    return items.filter((item) =>
      [item.title, item.subtext ?? "", item.group ?? "", ...(item.aliases ?? [])]
        .join(" ")
        .toLowerCase()
        .includes(q),
    ) as never;
  };
}

/** [[ 双链补全（P3 功能不回退，方案 §7.4）。 */
export function buildWikiLinkItems(
  editor: LiveEditor,
  linkTargets: Array<{ id: string; title: string }> | undefined,
) {
  const targets = linkTargets ?? [];
  return async (query: string) => {
    const q = query.toLowerCase().replace(/^\[+/, "");
    return targets
      .filter((t) => t.title.toLowerCase().includes(q))
      .slice(0, 8)
      .map((t) => ({
        title: t.title,
        onItemClick: () => {
          editor.insertInlineContent([`[[${t.title}]]`] as never);
        },
      }));
  };
}
