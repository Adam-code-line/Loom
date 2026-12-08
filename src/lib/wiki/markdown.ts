import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";

/**
 * HTML → Markdown 的唯一实现（剪藏与邮件共用）。
 *
 * 从 `wiki/clip.ts` 抽出来放在纯模块里：邮件解析是离线纯函数，
 * 不该为了一个转换器把 prisma / dns 拖进单测。
 */
export function htmlToMarkdown(html: string): string {
  const td = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
  });
  td.use(gfm);
  return td.turndown(html).replace(/\n{3,}/g, "\n\n").trim();
}
