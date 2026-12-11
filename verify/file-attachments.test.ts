/**
 * 文本文件附件（docs/05-对话与Agent/对话输入栏工具条方案.md §5.2）自检。
 *
 * 只覆盖纯函数：类型白名单、大小文案、发送时的围栏拼接。
 * 组件级接线（chip 渲染 / 移除 / 发送）在 whiteboard-overlay.ui.test.tsx 里断言。
 */
import {
  MAX_FILES_PER_MESSAGE,
  MAX_TEXT_FILE_BYTES,
  appendFilesToMessage,
  formatFileSize,
  isTextFile,
  languageForFile,
  type PendingFile,
} from "../src/lib/chat/file-attachments";

import { check } from "./_harness";

function fakeFile(name: string, type = ""): File {
  return { name, type } as File;
}

check("上限：单文件 200KB、单条最多 4 个", MAX_TEXT_FILE_BYTES === 200 * 1024);
check("上限：文件数与图片分开计数", MAX_FILES_PER_MESSAGE === 4);

check("类型：markdown / 代码文件按扩展名放行", isTextFile(fakeFile("note.md")) && isTextFile(fakeFile("app.ts")));
check("类型：无扩展名时用 text/* MIME 兜底", isTextFile(fakeFile("README", "text/plain")));
check("类型：PDF / 二进制明确拒绝", !isTextFile(fakeFile("spec.pdf", "application/pdf")));
check("类型：图片不当作文本文件", !isTextFile(fakeFile("shot.png", "image/png")));

check("大小文案：字节 / KB / MB 三档", [
  formatFileSize(512),
  formatFileSize(2048),
  formatFileSize(1.5 * 1024 * 1024),
].join("|") === "512 B|2.0 KB|1.5 MB");

check("围栏语言：按扩展名映射，未知留空", languageForFile("a.md") === "markdown" && languageForFile("a.unknownext") === "");

const mdFile: PendingFile = {
  name: "report.md",
  size: 32,
  content: "# 标题\r\n\r\n正文  \r\n",
};

check("拼接：没有文件时原文不动", appendFilesToMessage("你好", []) === "你好");

const composed = appendFilesToMessage("帮我看看这个文件", [mdFile]);
check("拼接：用户文字在前", composed.startsWith("帮我看看这个文件\n\n"), composed);
check("拼接：包含文件名标题", composed.includes("【文件：report.md】"), composed);
check("拼接：包含 markdown 围栏", composed.includes("```markdown\n# 标题\n\n正文"), composed);
check("拼接：CRLF 归一且去掉末尾空白", !composed.includes("\r") && composed.endsWith("正文\n```"), JSON.stringify(composed));

check(
  "拼接：纯文件消息也非空（可以不发文字）",
  appendFilesToMessage("   ", [mdFile]).startsWith("【文件：report.md】"),
);
