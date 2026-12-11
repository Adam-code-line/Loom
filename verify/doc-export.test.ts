import { readFileSync } from "node:fs";

import { check } from "./_harness";

/**
 * D7 导出 / 打印（docs/03-文档系统与协作/文档功能体验与扩展方案.md）。
 *
 * 导出 markdown 的事实来源必须是 content 原文（不做二次序列化）；打印走
 * 浏览器原生，项目层只负责分页、链接展开与暗色代码面转浅。
 */

const css = readFileSync("src/app/globals.css", "utf8");
check("打印：标题不与正文分离", css.includes("break-after: avoid-page"));
check("打印：代码/表格/引用不跨页腰斩", css.includes("break-inside: avoid"));
check("打印：图片不超宽", /img,\s*svg,\s*canvas/.test(css) && css.includes("max-width: 100% !important"));
check("打印：外部链接展开 URL", css.includes('a[href^="http"]::after'));
check("打印：暗色代码面转浅底黑字", css.includes("background: #fff !important") && css.includes("color: #111 !important"));
check("打印：保留页边距", css.includes("@page"));

const menu = readFileSync("src/components/docs/DocMoreMenu.tsx", "utf8");
check("文档菜单提供打印 / PDF", menu.includes("打印 / PDF") && menu.includes("window.print()"));

const exportRoute = readFileSync("src/app/api/documents/[id]/export/route.ts", "utf8");
check("导出 markdown 原样下发 content（不二次序列化）", exportRoute.includes("return new Response(doc.content"));
check("导出沿用可见性谓词（能读就能导出）", exportRoute.includes("docVisibleWhere(vis)"));
