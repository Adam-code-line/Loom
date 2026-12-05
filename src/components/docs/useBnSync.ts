"use client";

import { useEffect, useRef } from "react";
import { BlockNoteEditor } from "@blocknote/core";
// 语法高亮：与只读面/对话流共用同一个 shiki 实例与 token 主题
// （lib/code-highlight.ts），不采用官方包写死的 github 色板。
import { SyntaxHighlightingExtension } from "@blocknote/core/extensions";
// 中文 UI 字典：slash 菜单（一级标题/引用…）、格式工具条 tooltip、占位符、
// 拖拽 handle / 表格 handle 菜单全部中文化（同包同版本，无需额外依赖）。
import { zh } from "@blocknote/core/locales";

import { getHighlighter } from "@/lib/code-highlight";
import {
  blocksFingerprint,
  bnBlocksToDoc,
  contentToBnBlocks,
  getDocEditor,
  type DocBlockNode,
} from "@/lib/documents/blocknote-serialize";

import { liveSchema, type LiveEditor } from "./blocknote-schema";

/**
 * BlockNote 编辑器实例 + 双向同步（从 BlockNoteDocEditor 抽出，行为不变）。
 *
 * 三个关键机制：
 *  - **未编辑透传**：onChange 里先对比 fingerprint，用户没真改就透传原文——
 *    remark 的往返规整（列表符号 / 引用空格 / 表格对齐）不会污染没动过的段落；
 *  - **回环防护**：自己 emit 出去的 content 不能当"外部改写"灌回编辑器，
 *    靠 lastEmitted 判别；程序性变更（回滚/撤销/patch）派发的 onChange 回声
 *    用指纹识别并吞掉（否则规整文本回流 → 无限循环）；
 *  - **差异同步**：外部改写优先逐块 updateBlock 就地更新，整体 replaceBlocks
 *    只留给结构变化——一次性重建全部自定义 React 块会与 ProseMirror 的读取
 *    时序交错，偶发 "Cannot read properties of null (reading 'firstChild')"。
 */
export function useBnSync(
  content: string,
  onChange: (next: string) => void,
  docId?: string,
): LiveEditor {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  /** 附件上传要带 docId（服务端按 edit 档过闸）；ref 保证编辑器实例只建一次。 */
  const docIdRef = useRef(docId);
  docIdRef.current = docId;

  /**
   * BlockNote 的图片上传通路（D3）：粘贴/拖拽/插入三条入口最终都调它。
   * 返回相对 URL，markdown 存 `/api/attachments/<id>`；读取时由附件路由
   * 做权限校验（私有存储 + 鉴权路由）。
   */
  const uploadFile = async (file: File): Promise<string> => {
    const form = new FormData();
    form.append("file", file);
    if (docIdRef.current) form.append("docId", docIdRef.current);
    const res = await fetch("/api/uploads", { method: "POST", body: form });
    const payload = (await res.json().catch(() => null)) as { url?: string; error?: string } | null;
    if (!res.ok || !payload?.url) {
      throw new Error(payload?.error ?? `图片上传失败（HTTP ${res.status}）`);
    }
    return payload.url;
  };

  const editorRef = useRef<LiveEditor | null>(null);
  if (!editorRef.current) {
    editorRef.current = BlockNoteEditor.create({
      schema: liveSchema,
      // 中文 UI（slash 菜单/格式工具条/占位符/handle 菜单），0.57 同包字典。
      dictionary: zh,
      // 转换走 headless 单例（serialize 层），初始文档一次成型。
      initialContent: contentToBnBlocks(getDocEditor(), content) as never,
      // 图片/附件上传（D3）：粘贴、拖拽、插入共用一条通路。
      uploadFile,
      // 语法高亮插件（shiki 语言 chunk 按需加载，不放首屏）。
      extensions: [
        SyntaxHighlightingExtension({ createHighlighter: getHighlighter as never }),
      ],
    }) as LiveEditor;
  }
  const editor = editorRef.current;

  /** 挂载时的文档指纹：onChange 对比它决定透传还是序列化。 */
  const initialFpRef = useRef("");
  if (initialFpRef.current === "") {
    initialFpRef.current = blocksFingerprint(editor.document as never);
  }
  /** 挂载时的原文：透传时发它（逐字节），不是序列化产物。 */
  const originalRef = useRef(content);
  /** 自己 emit 出去的最新内容：区别"外部改写"与"回流"。 */
  const lastEmittedRef = useRef<string | null>(null);
  /** 当前事实来源（父组件 content）的 ref 镜像，给 onChange 做等价判断。 */
  const contentRef = useRef(content);
  contentRef.current = content;
  /**
   * 程序性整体替换后的文档指纹。replaceBlocks 会（同步或异步）派发一次
   * onChange——那是"回声"，不是用户编辑：emit 会把规整后的文本回流成新
   * content，进而再次触发 replaceBlocks，形成无限循环（点击插入块时报
   * Maximum update depth exceeded）。用指纹识别并吞掉这次回声。
   */
  const echoFpRef = useRef<string | null>(null);

  useEffect(() => {
    const unsub = editor.onChange((e) => {
      const blocks = e.document;
      const fp = blocksFingerprint(blocks as never);

      if (echoFpRef.current !== null && fp === echoFpRef.current) {
        // 文档没被用户再改动：只对齐判据，不回流。
        echoFpRef.current = null;
        lastEmittedRef.current = contentRef.current;
        return;
      }
      if (fp === initialFpRef.current) {
        // 没真改（含改了又改回原样）：透传原文，remark 规整不落地。
        lastEmittedRef.current = originalRef.current;
        onChangeRef.current(originalRef.current);
        return;
      }
      // 序列化也走 headless 转换器（serialize 层口径统一，live 只管交互）。
      const next = bnBlocksToDoc(getDocEditor(), blocks as never);
      if (next === contentRef.current) return; // 已一致，不必 emit
      lastEmittedRef.current = next;
      onChangeRef.current(next);
    });
    return unsub;
  }, [editor]);

  // 外部 content 改写（版本回滚 / 撤销 / 多标签同步 / AI patch）→ 同步编辑器文档。
  // 挂载首跑必须跳过：初始文档已在 create 时灌好，lastEmitted 为 null
  // 不代表"外部改写过"。
  //
  // ⚠️ 优先**差异更新**而不是整体 replaceBlocks：整体替换会一次性卸载全部
  // loomBlock（content:"none" 的自定义 React 块），ProseMirror 读取块信息与
  // React 卸载时序交错，偶发 "Cannot read properties of null (reading
  // 'firstChild')"。节点数与类型序列一致时逐块 updateBlock（就地），只有
  // 结构变化（插/删块）才整体替换。
  const mountedRef = useRef(false);
  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    if (content === lastEmittedRef.current) return;

    const nextBlocks = contentToBnBlocks(getDocEditor(), content) as never as DocBlockNode[];
    // 在 replace/update **之前**登记回声指纹：两者都会（同步）派发一次
    // onChange——那是"回声"不是用户编辑，emit 会把规整文本回流成新 content
    // → 再触发同步 → 无限循环。同步派发的回声只能靠提前登记来识别。
    echoFpRef.current = blocksFingerprint(nextBlocks as never);
    const current = [...(editor.document as never as DocBlockNode[])];
    const sameShape =
      current.length > 0 &&
      current.length === nextBlocks.length &&
      current.every((b, i) => (b.type as string) === (nextBlocks[i].type as string));

    if (sameShape) {
      // 逐块就地更新（fingerprint 剥 id：重解析生成的新 id 不算差异）。
      current.forEach((b, i) => {
        const nb = nextBlocks[i];
        if (blocksFingerprint([b]) === blocksFingerprint([nb])) return;
        editor.updateBlock(b.id, { ...nb, id: b.id } as never);
      });
    } else {
      editor.replaceBlocks(editor.document, nextBlocks as never);
    }

    originalRef.current = content;
    initialFpRef.current = blocksFingerprint(editor.document as never);
    // 标记这个 content 已消化（不能置 null，否则同一次改写会被反复灌回）。
    lastEmittedRef.current = content;
  }, [content, editor]);

  return editor;
}
