"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  BookOpen,
  ImageIcon,
  FileText,
  Plus,
  Quote,
  Square,
  RotateCcw,
  X,
  PenLine,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { WhiteboardOverlay } from "./WhiteboardOverlay";
import { ChatDocPicker } from "./ChatDocPicker";
import { ConversationToDocButton } from "./BlockActions";
import { ModelSwitcher } from "./ModelSwitcher";
import { AUTO_MODEL } from "@/lib/chat/model-option";
import { mascotSend } from "@/lib/mascot/store";
import type { MessageImage } from "@/lib/extensions/types";
import {
  messageImageBytes,
  messageImageKey,
  messageImageSrc,
} from "@/lib/media/message-image";
import type { ChatUsage, ModelCatalog, ModelOption } from "@/lib/chat/types";
import { MAX_IMAGES_PER_MESSAGE, MAX_IMAGE_BYTES } from "@/lib/chat/image-context";
import {
  MAX_FILES_PER_MESSAGE,
  MAX_TEXT_FILE_BYTES,
  TEXT_FILE_ACCEPT,
  appendFilesToMessage,
  formatFileSize,
  isTextFile,
  type PendingFile,
} from "@/lib/chat/file-attachments";
import {
  insertTextInto,
  subscribeInputInject,
  type ImageAttachRef,
} from "@/lib/chat/input-inject";
import { compressBlobToImage } from "@/lib/chat/image-compress";
import {
  DOC_REF_MODE_SHORT_LABELS,
  MAX_DOC_REFS_PER_MESSAGE,
  mergeDocRefs,
  type ChatDocRef,
} from "@/lib/chat/doc-refs";

/**
 * 底部输入栏：**一体化 composer**（不再套浅灰横条）。
 *
 *   - 卡片内自上而下三段：附件缩略图行 / 整行 textarea / 底部工具条；
 *     边框、底色、焦点态由卡片统一承担；底栏本身透明，直接坐在页面背景上。
 *   - **输入区独占整行**：工具按钮不再挤在 textarea 左侧（对齐 Qoder composer）。
 *   - 工具条排布对齐 Qoder：左侧是输入工具（添加附件 / 画板 / 清空），
 *     右侧依次是会话级的「存为文档」、**模型选择器**与发送——
 *     模型选择从顶栏搬到这里，跟"这一句话交给谁答"放在同一视觉区。
 *   - **添加附件**：「+」菜单上传图片走既有图片通道；文本类文件读成 chip，
 *     发送时以围栏块附在消息末尾（不改存储与 provider 组装，见 file-attachments.ts）。
 *   - Enter 发送，Shift+Enter 换行（与主流 IM 一致）。
 *   - 流式生成中：发送按钮变成"停止"按钮（红色图标但走次要色，避免主题色滥用）。
 *   - **弹性高度**：随内容自动长高（带过渡动画），到上限（约 8 行）为止；
 *     超过后内部滚动，且滚动条只在那时才出现（globals.css 的 .chat-input-area）。
 *   - 输入受控，父组件拿到 sendMessage / stop / reset。
 *   - `draft`：外部注入的草稿（块的追问走这里，见 ChatPanel 注释）——
 *     到达时填进输入框**等用户确认**，不自动发送；草稿可带图片（画板「发给 AI」）。
 *   - **贴图**：剪贴板粘贴图片直接挂到待发送区（画板方案 §4.2，评审定案进 P0）；
 *     纯图片消息合法（可以不发一个字）。
 *   - **画板入口**：左侧画笔按钮随时打开画板浮层（方案 §4.5），不必等 AI 递块；
 *     浮层导出 PNG 后同样只放进待发送区，发送权仍在用户手里。
 */

/** 弹性上限：约 8 行（text-sm relaxed），超出后内部滚动。 */
const MAX_INPUT_HEIGHT = 192;

/** 工具条图标的统一样式（Qoder 式：无边框、hover 才出浅底）。 */
const TOOL_BUTTON =
  "size-8 shrink-0 rounded-lg p-0 text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground";

/** 独立渲染（组件级测试 / 预览）时的模型切换兜底：没有父级状态可改。 */
const NOOP_MODEL_CHANGE = () => {};

/** 文件 → MessageImage（data URL）。读失败返回 null，调用方静默丢弃。 */
function fileToImage(file: File): Promise<MessageImage | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(
        typeof reader.result === "string"
          ? { mimeType: file.type || "image/png", dataUrl: reader.result }
          : null,
      );
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

export function InputBar({
  disabled,
  isStreaming,
  onSend,
  onStop,
  onReset,
  draft,
  conversationId,
  model,
  onModelChange,
  fallbackModel,
  catalog,
  catalogLoading,
  usage,
  initialImage,
}: {
  disabled?: boolean;
  isStreaming: boolean;
  onSend: (text: string, images?: MessageImage[], docRefs?: ChatDocRef[]) => void;
  onStop: () => void;
  onReset: () => void;
  /** 块追问注入的草稿；nonce 变化即注入一次（同文案重复点击也能生效）。 */
  draft?: { text: string; images?: MessageImage[]; nonce: number };
  /** 已落库的会话 id；有值时工具条才出现「存为文档」（/c/new 首轮前为 null）。 */
  conversationId?: string | null;
  /** 当前模型选择（缺省 Auto）：选择器按它显示，切换后下一轮生效。 */
  model?: ModelOption;
  onModelChange?: (next: ModelOption) => void;
  /** Auto 在目录到达前的服务端默认值（选择器 Auto 行显示它解析到哪个模型）。 */
  fallbackModel?: ModelOption | null;
  /** 模型目录（选择器面板用）；由 ChatPanel 统一拉取。 */
  catalog?: ModelCatalog | null;
  catalogLoading?: boolean;
  /** 本会话累计 token（选择器面板顶部展示）。 */
  usage?: ChatUsage | null;
  /** `/c/new?image=` 预挂的库内图片：挂载时引入一次，不自动发送。 */
  initialImage?: ImageAttachRef;
}) {
  const [text, setText] = useState("");
  /** 待发送的图片：粘贴 / 草稿注入 / 画板浮层导出，发送后清空。 */
  const [pendingImages, setPendingImages] = useState<MessageImage[]>([]);
  /** 待发送的文本文件：发送时把内容以围栏块附到消息末尾。 */
  const [pendingFiles, setPendingFiles] = useState<PendingFile[]>([]);
  /** 待发送的文档引用（整篇带入 / 引用检索）。 */
  const [pendingDocRefs, setPendingDocRefs] = useState<ChatDocRef[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  /** 手动打开的画板浮层（画板方案 §4.5）。 */
  const [showWhiteboard, setShowWhiteboard] = useState(false);
  /** 「+ → 引用文档」选择器。 */
  const [showDocPicker, setShowDocPicker] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  /** 「+」菜单的两个隐藏文件选择器：图片 / 文本文件。 */
  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  /** 内容是否已经顶到弹性上限（该内部滚动了）——滚动条只在此时出现。 */
  const [scrollable, setScrollable] = useState(false);

  // 每次流式状态切换后自动聚焦，方便连续追问。
  useEffect(() => {
    if (!isStreaming) taRef.current?.focus();
  }, [isStreaming]);

  // 提示是瞬时的：3.2 秒后自动收起，不让一句警告长期占着附件行。
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 3200);
    return () => clearTimeout(timer);
  }, [notice]);

  // 弹性量高：先放开到 auto 拿内容的真实高度，再收在弹性上限内。
  // 高度变化走 CSS transition（150ms）——长高/收回都是动画而不是跳变。
  // 超过上限才算"可滚动"，滚动条由 is-scrollable 类放出来。
  const resize = useCallback(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    const target = Math.min(ta.scrollHeight, MAX_INPUT_HEIGHT);
    ta.style.height = `${target}px`;
    setScrollable(ta.scrollHeight > target + 1);
  }, []);

  useEffect(() => {
    resize();
  }, [text, resize]);

  // 块追问到达：填入输入框而非发送。用户已经打了字就追加（换行隔开），
  // 不覆盖——草稿是替用户拟好的话，不是抢走正在写的话。
  // 草稿带的图片（画板快照）直接进入待发送区（覆盖而非追加：一张画板一个快照）。
  useEffect(() => {
    if (!draft) return;
    setText((prev) => {
      const base = prev.trim();
      return base ? `${base}\n\n${draft.text}` : draft.text;
    });
    if (draft.images && draft.images.length > 0) {
      setPendingImages(draft.images);
    }
    taRef.current?.focus();
  }, [draft]);

  /** 把文档引用挂进待发送区：同 id 更新模式，最多 MAX_DOC_REFS_PER_MESSAGE 篇。 */
  const addDocRefs = useCallback((incoming: ChatDocRef[]) => {
    if (incoming.length === 0) return;
    setPendingDocRefs((prev) => {
      const { refs, overflow } = mergeDocRefs(prev, incoming);
      if (overflow > 0) {
        setNotice(`最多引用 ${MAX_DOC_REFS_PER_MESSAGE} 篇文档`);
      }
      return refs;
    });
    taRef.current?.focus();
  }, []);

  /** 拖放：接收 text/plain（文档侧栏拖拽的块原文），插到光标处。 */
  const onDragOverText = useCallback(
    (e: React.DragEvent<HTMLTextAreaElement>) => {
      if (e.dataTransfer.types.includes("text/plain")) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }
    },
    [],
  );

  const onDropText = useCallback(
    (e: React.DragEvent<HTMLTextAreaElement>) => {
      const dropped = e.dataTransfer.getData("text/plain");
      if (!dropped) return;
      e.preventDefault();
      const ta = e.currentTarget;
      const caret = ta.selectionStart ?? ta.value.length;
      setText((prev) => insertTextInto(prev, dropped, caret).value);
      taRef.current?.focus();
    },
    [],
  );

  /** 把新图片挂进待发送区；超限的丢弃并给一句提示。 */
  const addImages = useCallback((incoming: MessageImage[]) => {
    if (incoming.length === 0) return;
    setPendingImages((prev) => {
      const room = MAX_IMAGES_PER_MESSAGE - prev.length;
      if (room <= 0) {
        setNotice(`最多附 ${MAX_IMAGES_PER_MESSAGE} 张图片`);
        return prev;
      }
      const accepted = incoming.slice(0, room).filter((img) => {
        if (messageImageBytes(img) <= MAX_IMAGE_BYTES) return true;
        setNotice("有图片超过 2MB，已忽略");
        return false;
      });
      return [...prev, ...accepted];
    });
  }, []);

  /**
   * 右栏「图片」Tab 的引入：回源拉原图（同一鉴权出口）→ 浏览器端压到 2MB 内
   * → 进待发送区，并默认附带来源文档的 `reference` 引用（用户可手动摘除）。
   */
  const attachImageRef = useCallback(
    async (ref: ImageAttachRef) => {
      try {
        const res = await fetch(`/api/attachments/${ref.attachmentId}`);
        if (!res.ok) {
          setNotice("这张图片暂时读不到（可能没有权限）");
          return;
        }
        const image = await compressBlobToImage(await res.blob());
        if (!image) {
          setNotice("图片过大，压缩后仍超过 2MB");
          return;
        }
        const caption = ref.caption?.trim();
        addImages([caption ? { ...image, caption } : image]);
        if (ref.docId && ref.docTitle) {
          addDocRefs([{ id: ref.docId, title: ref.docTitle, mode: "reference" }]);
        }
      } catch {
        setNotice("图片读取失败");
      }
    },
    [addDocRefs, addImages],
  );

  // 文档侧栏等的「引用」注入（不在 ChatStream 子树的组件走事件总线，
  // 见 input-inject.ts）：文本填进输入框、文档引用挂到待发送区，不自动发送。
  // 图片注入（右栏「图片」Tab）：见 attachImageRef，同样不自动发送。
  useEffect(() => {
    const unsubscribe = subscribeInputInject((inject) => {
      if (inject.docRef) addDocRefs([inject.docRef]);
      if (inject.imageRef) void attachImageRef(inject.imageRef);
      if (inject.text) {
        setText((prev) => {
          const base = prev.trim();
          return base ? `${base}\n\n${inject.text}` : inject.text;
        });
      }
      taRef.current?.focus();
    });
    return unsubscribe;
  }, [addDocRefs, attachImageRef]);

  // `/c/new?image=`：挂载后引入一次。ref 守卫——dev 的 StrictMode 会双跑挂载 effect。
  const initialImageAttached = useRef(false);
  useEffect(() => {
    if (!initialImage || initialImageAttached.current) return;
    initialImageAttached.current = true;
    void attachImageRef(initialImage);
  }, [attachImageRef, initialImage]);

  // 剪贴板粘贴：截图（Ctrl+V）直接进待发送区，与画板共用同一条图片通道。
  const onPaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const files = Array.from(e.clipboardData?.files ?? []).filter((f) =>
        f.type.startsWith("image/"),
      );
      if (files.length === 0) return;
      e.preventDefault();
      void Promise.all(files.map(fileToImage)).then((images) => {
        addImages(images.filter((img): img is MessageImage => img !== null));
      });
    },
    [addImages],
  );

  /** 「+ → 上传图片」：与粘贴 / 画板共用同一条图片通道。 */
  const onPickImages = useCallback(
    (files: FileList | null) => {
      if (!files || files.length === 0) return;
      const picked = Array.from(files).filter((f) => f.type.startsWith("image/"));
      void Promise.all(picked.map(fileToImage)).then((images) => {
        addImages(images.filter((img): img is MessageImage => img !== null));
      });
    },
    [addImages],
  );

  /** 「+ → 添加文件」：只收文本类，读成 chip 等发送时再拼进正文。 */
  const onPickFiles = useCallback((files: FileList | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files);
    void (async () => {
      const accepted: PendingFile[] = [];
      for (const file of list) {
        if (!isTextFile(file)) {
          setNotice(`「${file.name}」不是支持的文本文件`);
          continue;
        }
        if (file.size > MAX_TEXT_FILE_BYTES) {
          setNotice(`「${file.name}」超过 200KB，未添加`);
          continue;
        }
        try {
          accepted.push({
            name: file.name,
            size: file.size,
            content: await file.text(),
          });
        } catch {
          setNotice(`「${file.name}」读取失败`);
        }
      }
      if (accepted.length === 0) return;
      setPendingFiles((prev) => {
        const room = MAX_FILES_PER_MESSAGE - prev.length;
        if (room <= 0) {
          setNotice(`最多附 ${MAX_FILES_PER_MESSAGE} 个文件`);
          return prev;
        }
        if (accepted.length > room) {
          setNotice(`最多附 ${MAX_FILES_PER_MESSAGE} 个文件`);
        }
        return [...prev, ...accepted.slice(0, room)];
      });
    })();
  }, []);

  function submit() {
    const trimmed = text.trim();
    if (
      (!trimmed &&
        pendingImages.length === 0 &&
        pendingFiles.length === 0 &&
        pendingDocRefs.length === 0) ||
      isStreaming
    ) {
      return;
    }
    onSend(
      appendFilesToMessage(trimmed, pendingFiles),
      pendingImages.length > 0 ? pendingImages : undefined,
      pendingDocRefs.length > 0 ? pendingDocRefs : undefined,
    );
    setText("");
    setPendingImages([]);
    setPendingFiles([]);
    setPendingDocRefs([]);
    setNotice(null);
  }

  return (
    <>
      {/*
        底栏透明：不再套一层浅灰横条（用户反馈：框条里的图片和按钮太零散）。
        现在只有一张一体化 composer 卡片——附件缩略图、整行输入区、底部工具条
        全在卡片内部，边框与焦点态也由卡片统一承担（对齐 Qoder composer）。
      */}
      <div className="px-3 pb-4 pt-2 sm:px-4">
        <div
          data-testid="input-composer"
          className="mx-auto flex w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-foreground/12 bg-card shadow-panel transition-colors focus-within:border-primary/50"
        >
          {/* 附件区：只留缩略图，贴在输入区左上角；不再有分隔线与"已附 N 张"文案。
              提示只在异常时出现（超限 / 文件过大），不占正常状态的视觉。 */}
          {(pendingDocRefs.length > 0 ||
            pendingImages.length > 0 ||
            pendingFiles.length > 0 ||
            notice) && (
            <div className="flex flex-wrap items-center gap-2 px-3 pt-3">
              {pendingDocRefs.map((docRef) => (
                <div
                  key={docRef.id}
                  title={`${docRef.title || "未命名文档"} · ${DOC_REF_MODE_SHORT_LABELS[docRef.mode]}`}
                  className="flex h-11 max-w-[220px] shrink-0 items-center gap-2 rounded-xl border border-foreground/10 bg-muted/60 pl-2 pr-1 shadow-panel"
                >
                  {docRef.mode === "full" ? (
                    <BookOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  ) : (
                    <Quote className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  )}
                  <div className="min-w-0">
                    <p className="truncate text-xs text-foreground">
                      {docRef.title || "未命名文档"}
                    </p>
                    <p className="text-2xs text-muted-foreground">
                      {DOC_REF_MODE_SHORT_LABELS[docRef.mode]}
                    </p>
                  </div>
                  <button
                    type="button"
                    title="移除引用的文档"
                    aria-label={`移除引用文档 ${docRef.title || "未命名文档"}`}
                    onClick={() =>
                      setPendingDocRefs((prev) =>
                        prev.filter((item) => item.id !== docRef.id),
                      )
                    }
                    className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground transition hover:bg-foreground/[0.06] hover:text-foreground"
                  >
                    <X className="size-2.5" />
                  </button>
                </div>
              ))}
              {pendingImages.map((img, i) => (
                <div key={messageImageKey(img, i)} className="relative size-11 shrink-0">
                  <div className="size-full overflow-hidden rounded-xl border border-foreground/10 bg-muted shadow-panel">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={messageImageSrc(img)} alt={`附件图 ${i + 1}`} className="size-full object-cover" />
                  </div>
                  <button
                    type="button"
                    title="移除这张图"
                    aria-label={`移除附件图 ${i + 1}`}
                    onClick={() => setPendingImages((prev) => prev.filter((_, j) => j !== i))}
                    className="absolute -right-1.5 -top-1.5 inline-flex size-4 items-center justify-center rounded-full border border-foreground/10 bg-card text-muted-foreground shadow-panel transition hover:text-foreground"
                  >
                    <X className="size-2.5" />
                  </button>
                </div>
              ))}
              {pendingFiles.map((file, i) => (
                <div
                  key={`${file.name}:${i}`}
                  title={file.name}
                  className="flex h-11 max-w-[190px] shrink-0 items-center gap-2 rounded-xl border border-foreground/10 bg-muted/60 pl-2 pr-1 shadow-panel"
                >
                  <FileText className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0">
                    <p className="truncate text-xs text-foreground">{file.name}</p>
                    <p className="text-2xs text-muted-foreground">
                      {formatFileSize(file.size)}
                    </p>
                  </div>
                  <button
                    type="button"
                    title="移除这个文件"
                    aria-label={`移除文件 ${file.name}`}
                    onClick={() => setPendingFiles((prev) => prev.filter((_, j) => j !== i))}
                    className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground transition hover:bg-foreground/[0.06] hover:text-foreground"
                  >
                    <X className="size-2.5" />
                  </button>
                </div>
              ))}
              {notice ? (
                <span className="text-2xs text-muted-foreground">{notice}</span>
              ) : null}
            </div>
          )}

          <textarea
            ref={taRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={onPaste}
            onDragOver={onDragOverText}
            onDrop={onDropText}
            onFocus={() => mascotSend("INPUT_FOCUS")}
            onBlur={() => mascotSend("INPUT_BLUR")}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            rows={1}
            placeholder="发消息…"
            disabled={disabled}
            className={`chat-input-area block min-h-[64px] w-full flex-none resize-none overflow-y-auto border-0 bg-transparent px-3.5 pb-1 pt-3 text-sm leading-relaxed text-foreground outline-none transition-[height] duration-150 ease-out placeholder:text-muted-foreground focus:outline-none motion-reduce:transition-none ${
              scrollable ? "is-scrollable" : ""
            }`}
          />

          {/* 工具条：贴卡片底部，排布对齐 Qoder——
              左「+ / 画板 / 清空」，右「存为文档 / 模型 / 发送」；
              32px 控件同一水平中线，不再与文本基线纠缠。 */}
          <div
            data-testid="input-toolbar"
            className="flex items-center gap-1 border-t border-dashed border-foreground/[0.06] px-2 pb-2 pt-2"
          >
            <div className="flex min-w-0 items-center gap-1">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    type="button"
                    title="添加图片或文件"
                    aria-label="添加图片或文件"
                    className="size-8 shrink-0 rounded-lg border border-foreground/12 p-0 text-muted-foreground hover:border-foreground/25 hover:bg-foreground/[0.06] hover:text-foreground data-[state=open]:border-foreground/25 data-[state=open]:bg-foreground/[0.06] data-[state=open]:text-foreground"
                  >
                    <Plus className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" side="top" className="w-52">
                  <DropdownMenuItem onSelect={() => setShowDocPicker(true)}>
                    <BookOpen className="size-3.5" />
                    <span className="flex-1">引用文档</span>
                    <span className="text-2xs text-muted-foreground">整篇 / 检索</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => imageInputRef.current?.click()}>
                    <ImageIcon className="size-3.5" />
                    <span className="flex-1">上传图片</span>
                    <span className="text-2xs text-muted-foreground">≤2MB</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => fileInputRef.current?.click()}>
                    <FileText className="size-3.5" />
                    <span className="flex-1">添加文件</span>
                    <span className="text-2xs text-muted-foreground">文本</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                variant="ghost"
                size="icon"
                type="button"
                onClick={() => setShowWhiteboard(true)}
                title="打开画板（画草图发给 AI）"
                aria-label="打开画板（画草图发给 AI）"
                className={TOOL_BUTTON}
              >
                <PenLine className="size-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                type="button"
                onClick={onReset}
                title="清空当前对话"
                aria-label="清空当前对话"
                className={TOOL_BUTTON}
              >
                <RotateCcw className="size-4" />
              </Button>
            </div>
            <div className="ml-auto flex min-w-0 items-center gap-1">
              {/* 会话级动作：只有会话落库后才出现（新会话首轮前没有 id 可指）。 */}
              {conversationId ? (
                <ConversationToDocButton conversationId={conversationId} />
              ) : null}
              {/* 模型选择：默认 Auto（用默认模型），点开可切具体供应商 / 模型。 */}
              <ModelSwitcher
                value={model ?? AUTO_MODEL}
                onChange={onModelChange ?? NOOP_MODEL_CHANGE}
                fallbackModel={fallbackModel}
                catalog={catalog ?? null}
                loading={catalogLoading}
                usage={usage}
              />
              {isStreaming ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={onStop}
                  title="停止生成"
                  aria-label="停止生成"
                  className="size-8 shrink-0 rounded-full p-0"
                >
                  <Square className="size-3.5 fill-current" />
                  <span className="sr-only">停止</span>
                </Button>
              ) : (
                <Button
                  type="button"
                  onClick={submit}
                  disabled={
                    (!text.trim() &&
                      pendingImages.length === 0 &&
                      pendingFiles.length === 0 &&
                      pendingDocRefs.length === 0) ||
                    disabled
                  }
                  title="发送"
                  aria-label="发送"
                  className="size-8 shrink-0 rounded-full p-0"
                >
                  <ArrowUp className="size-4" />
                  <span className="sr-only">发送</span>
                </Button>
              )}
            </div>
          </div>

          {/* 隐藏的文件选择器：由「+」菜单触发，不给卡片增加可见控件。 */}
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              onPickImages(e.target.files);
              e.target.value = "";
            }}
          />
          <input
            ref={fileInputRef}
            type="file"
            accept={TEXT_FILE_ACCEPT}
            multiple
            className="hidden"
            onChange={(e) => {
              onPickFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </div>
      </div>

      {showDocPicker && (
        <ChatDocPicker
          open={showDocPicker}
          onOpenChange={setShowDocPicker}
          onPick={(docRef) => addDocRefs([docRef])}
        />
      )}

      {/* 浮层用 portal 挂到 body：祖先一旦带 transform/filter/backdrop-filter，
          fixed 会被困在那一小条里；挂 body 还能避开被 overflow 裁切。 */}
      {showWhiteboard && (
        <WhiteboardOverlay
          onClose={() => setShowWhiteboard(false)}
          onSendImage={(image) => {
            addImages([image]);
            // 不抢用户已经打的字；空输入框时替他拟一句，纯图也允许直接发。
            setText((prev) => (prev.trim() ? prev : "帮我看看我画的这个："));
            setShowWhiteboard(false);
            taRef.current?.focus();
          }}
        />
      )}
    </>
  );
}