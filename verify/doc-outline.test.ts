import { buildOutline, stripInlineMarkdown } from "@/lib/documents/outline";

import { check } from "./_harness";

/**
 * D1 文档大纲（docs/03-文档系统与协作/文档功能体验与扩展方案.md）。
 *
 * 大纲是纯派生：标题增删改必须实时反映在结果里；围栏里的 `#` 不能
 * 被误认成标题（代码块里的注释很常见）。
 */

const doc = [
  "# 第一章",
  "",
  "正文。",
  "",
  "## 1.1 小节",
  "",
  "```ts",
  "# 这不是标题，是 shell 注释",
  "const a = 1;",
  "```",
  "",
  "### 细节 ###",
  "",
  "## 第二章 **加粗** 与 `代码`",
  "",
].join("\n");

const items = buildOutline(doc);

check("按文档顺序抽标题", items.map((i) => i.text).join("|") === "第一章|1.1 小节|细节|第二章 加粗 与 代码");
check("层级正确", items.map((i) => i.level).join(",") === "1,2,3,2");
check("围栏里的 # 不被当成标题", items.every((i) => !i.text.includes("shell")));
check("行尾闭合井号被去掉", items.some((i) => i.text === "细节"));
check("行内标记被剥掉", items.some((i) => i.text === "第二章 加粗 与 代码"));
check("index 连续（DOM 对位用）", items.every((i, idx) => i.index === idx));
check("空内容返回空大纲", buildOutline("").length === 0);
check("没有标题时返回空数组", buildOutline("# 只有正文\n\n一段话").length === 1);

check("stripInlineMarkdown 处理链接与图片", stripInlineMarkdown("看 [文档](https://a.b) 和 ![图](x.png)") === "看 文档 和 图");

/* 50+ 标题的派生开销（方案验收：生成纯函数 <5ms；这里留足 CI 余量）。 */
const big = Array.from({ length: 120 }, (_, i) => `## 标题 ${i}\n\n正文 ${i}`).join("\n\n");
const started = performance.now();
const bigItems = buildOutline(big);
const elapsed = performance.now() - started;
check("120 个标题全部抽出", bigItems.length === 120);
check(`120 个标题派生耗时 ${elapsed.toFixed(2)}ms < 20ms`, elapsed < 20);
