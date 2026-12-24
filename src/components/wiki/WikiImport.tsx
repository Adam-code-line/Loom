"use client";

import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, FileUp, Loader2, Network, X } from "lucide-react";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { mascotSend } from "@/lib/mascot/store";
import { cn } from "@/lib/utils";
import {
  IMPORT_BATCH_SIZE,
  IMPORT_FILE_MAX,
  IMPORT_MAX_FILES,
  chunkForUpload,
  isMarkdownFilename,
  selectImportable,
  type ImportReject,
} from "@/lib/wiki/import-md-pure";

/**
 * 「导入」入口 + 弹窗（智库可感知方案 阶段四 G）。
 *
 * 动线：/docs 页头「导入」→ 拖拽文件夹/多选 .md（也可点选）→ 预览（收 N 篇、
 * 跳过 M 篇及原因）→ 分批 POST（进度条刻度 = 已入库/总数，**真实进度**）→
 * 「入库 N 篇」+ 直达 /docs/graph——图谱批量亮起就是这次导入的奖励画面；
 * 鲁姆同步庆祝一次（DOC_SAVED 既有庆祝态，零新动画）。
 *
 * 拖文件夹用 DataTransferItem.webkitGetAsEntry() 递归（浏览器只让 File API
 * 拿到内容，目录结构本身不落库——导入是"一篇文件一篇文档"，不分目录）。
 * AI 建议标签不做勾选：语义管线本来就后台把标签并入有效 tags，勾选是重复开关。
 */

/** 拖拽目录递归收集 .md 文件（webkitGetAsEntry 无标准类型，局部收窄）。 */
async function collectMarkdownFiles(dt: DataTransfer): Promise<File[]> {
  const entries: Array<FileSystemEntry | null> = [];
  for (const item of Array.from(dt.items)) {
    const entry = (
      item as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }
    ).webkitGetAsEntry?.();
    if (entry) entries.push(entry);
  }
  // 注意：webkitGetAsEntry 必须在首次事件循环内同步取完（items 会失效），
  // 所以先收集 entry 列表，再异步递归。
  const out: File[] = [];
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File | null>((resolve) =>
        (entry as FileSystemFileEntry).file(resolve, () => resolve(null)),
      );
      if (file && isMarkdownFilename(file.name)) out.push(file);
      return;
    }
    if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      // readEntries 每次最多返回 100 条，读完为止。
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((resolve) =>
          reader.readEntries(
            (e) => resolve(e as FileSystemEntry[]),
            () => resolve([]),
          ),
        );
        if (batch.length === 0) break;
        for (const child of batch) await walk(child);
      }
    }
  };
  for (const entry of entries) {
    if (entry) await walk(entry);
  }
  return out;
}

/** File → 导入候选（读文本 + 去掉超大的）；读失败静默丢（数量对不上时用户看得到）。 */
async function toCandidate(file: File): Promise<{ name: string; content: string } | null> {
  if (file.size > IMPORT_FILE_MAX * 4) return null; // 明显超限的别浪费读取
  try {
    return { name: file.name, content: await file.text() };
  } catch {
    return null;
  }
}

type Phase = "pick" | "uploading" | "done" | "failed";

export function WikiImportButton({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="批量导入 Markdown 笔记（支持拖入文件夹）"
        className={cn(
          "inline-flex items-center gap-1 rounded-lg border border-foreground/12 bg-background/60 px-2 py-1.5 text-xs text-foreground transition hover:border-foreground/25",
          className,
        )}
      >
        <FileUp className="size-3.5" aria-hidden />
        导入
      </button>
      {open ? <WikiImportDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function WikiImportDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("pick");
  const [dragging, setDragging] = useState(false);
  const [candidates, setCandidates] = useState<Array<{ name: string; content: string }>>([]);
  const [rejected, setRejected] = useState<ImportReject[]>([]);
  const [imported, setImported] = useState(0);
  const [docIds, setDocIds] = useState<string[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // 文件入库（批 4 A5）：PDF / Word 原文进收件箱草稿，与 Markdown 批量导入两条动线。
  const [fileNote, setFileNote] = useState<string | null>(null);
  const [fileBusy, setFileBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dirInputRef = useRef<HTMLInputElement>(null);
  const officeInputRef = useRef<HTMLInputElement>(null);

  const ingest = useCallback(async (files: File[]) => {
    const loaded = (await Promise.all(files.map(toCandidate))).filter(
      (f): f is { name: string; content: string } => f !== null,
    );
    const { accepted, rejected: rej } = selectImportable(loaded);
    setRejected((prev) => [...prev, ...rej]);
    setCandidates((prev) => {
      // 追加选择时同名去重（selectImportable 只看单批，跨批在这里补）。
      const seen = new Set(prev.map((p) => p.name));
      return [...prev, ...accepted.filter((a) => !seen.has(a.name))];
    });
  }, []);

  const startImport = useCallback(async () => {
    setPhase("uploading");
    setErrorMsg(null);
    const collected: string[] = [];
    try {
      for (const batch of chunkForUpload(candidates, IMPORT_BATCH_SIZE)) {
        const res = await fetch("/api/wiki/import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ files: batch }),
        });
        if (!res.ok) {
          const detail = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(detail?.error ?? `导入失败（HTTP ${res.status}）`);
        }
        const data = (await res.json()) as { imported: number; docIds: string[] };
        collected.push(...data.docIds);
        setImported(collected.length);
      }
      setDocIds(collected);
      setPhase("done");
      mascotSend("DOC_SAVED"); // 鲁姆庆祝：导入完成的仪式感（阶段四奖励画面的一半）
      router.refresh(); // /docs 列表即时补上新文档
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "导入失败");
      setPhase("failed");
    }
  }, [candidates, router]);

  /** PDF / Word 原文上传：解析成 Markdown 存进收件箱草稿（不转正，人审后再动）。 */
  const uploadFile = useCallback(
    async (file: File) => {
      setFileBusy(true);
      setFileNote(null);
      try {
        const form = new FormData();
        form.append("file", file);
        const res = await fetch("/api/inbox/upload", { method: "POST", body: form });
        const data = (await res.json().catch(() => null)) as
          | { title?: string; degraded?: boolean; error?: string }
          | null;
        if (!res.ok) {
          setFileNote(data?.error ?? `上传失败（HTTP ${res.status}）`);
          return;
        }
        setFileNote(
          data?.degraded
            ? `《${data.title ?? file.name}》已存入收件箱草稿，但没能提取出正文（原文已附在草稿里）`
            : `《${data?.title ?? file.name}》已解析并存入收件箱草稿`,
        );
        router.refresh();
      } catch {
        setFileNote("上传失败，请稍后再试");
      } finally {
        setFileBusy(false);
      }
    },
    [router],
  );

  const close = () => {
    if (phase === "uploading") return; // 上传中不许关（进度是真实的，中断会造成半批）
    onClose();
  };

  return (
    // 遮罩弹窗：Esc / 点遮罩关闭（上传中除外——close() 在上传阶段是空操作，
    // 于是 Radix 的关闭请求被拒绝，面板保持打开）。
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent hideClose className="max-w-lg" aria-label="批量导入 Markdown">
        <div className="flex items-center justify-between">
          <DialogTitle className="text-sm font-semibold">导入 Markdown 笔记</DialogTitle>
          <button
            type="button"
            onClick={close}
            className="rounded p-1 text-muted-foreground transition hover:text-foreground"
            aria-label="关闭"
          >
            <X className="size-4" />
          </button>
        </div>

        {phase === "pick" ? (
          <>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={async (e) => {
                e.preventDefault();
                setDragging(false);
                await ingest(Array.from(e.dataTransfer.files));
                // 拖的是文件夹：entries 递归收（files 为空时才走这条路）。
                if (e.dataTransfer.files.length === 0) {
                  await ingest(await collectMarkdownFiles(e.dataTransfer));
                }
              }}
              className={`mt-3 rounded-xl border-2 border-dashed px-4 py-8 text-center transition ${
                dragging ? "border-primary/60 bg-primary/5" : "border-foreground/15"
              }`}
            >
              <FileUp className="mx-auto size-6 text-muted-foreground" aria-hidden />
              <p className="mt-2 text-xs text-muted-foreground">
                把 <b className="text-foreground">.md 文件或整个文件夹</b> 拖到这里
                <br />
                一个文件一篇文档 · 最多 {IMPORT_MAX_FILES} 篇 · 单篇 ≤{" "}
                {Math.round(IMPORT_FILE_MAX / 1024)}KB
              </p>
              <div className="mt-3 flex justify-center gap-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="rounded-lg border border-foreground/12 px-2.5 py-1 text-xs text-foreground transition hover:border-foreground/25"
                >
                  选文件
                </button>
                <button
                  type="button"
                  onClick={() => dirInputRef.current?.click()}
                  className="rounded-lg border border-foreground/12 px-2.5 py-1 text-xs text-foreground transition hover:border-foreground/25"
                >
                  选文件夹
                </button>
              </div>
              {/* file 系 input 的 change 不重触发同批文件，每次打开前清空。 */}
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".md,.markdown"
                className="hidden"
                onChange={async (e) => {
                  await ingest(Array.from(e.target.files ?? []));
                  e.target.value = "";
                }}
              />
              {/* webkitdirectory 非标准属性，React 需要小写前缀写法。 */}
              <input
                ref={dirInputRef}
                type="file"
                className="hidden"
                // @ts-expect-error -- webkitdirectory 是非标准但全支持的属性
                webkitdirectory=""
                directory=""
                onChange={async (e) => {
                  await ingest(Array.from(e.target.files ?? []));
                  e.target.value = "";
                }}
              />
            </div>

            {/* 文件入库（批 4 A5）：PDF / Word 解析成草稿，原文附件留档。 */}
            <div className="mt-3 rounded-xl border border-dashed border-foreground/15 px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs text-foreground">PDF / Word 原文</p>
                  <p className="mt-0.5 text-2xs text-muted-foreground">
                    解析成 Markdown 存进收件箱草稿，原文作为附件留档
                  </p>
                </div>
                <button
                  type="button"
                  disabled={fileBusy}
                  onClick={() => officeInputRef.current?.click()}
                  className="shrink-0 rounded-lg border border-foreground/12 px-2.5 py-1 text-xs text-foreground transition hover:border-foreground/25 disabled:opacity-40"
                >
                  {fileBusy ? "解析中…" : "选文件"}
                </button>
              </div>
              <input
                ref={officeInputRef}
                type="file"
                accept=".pdf,.docx"
                className="hidden"
                onChange={async (e) => {
                  const picked = e.target.files?.[0];
                  if (picked) await uploadFile(picked);
                  e.target.value = "";
                }}
              />
              {fileNote ? <p className="mt-2 text-2xs text-muted-foreground">{fileNote}</p> : null}
            </div>

            {candidates.length > 0 || rejected.length > 0 ? (
              <div className="mt-3 max-h-44 overflow-y-auto text-xs">
                {candidates.length > 0 ? (
                  <p className="text-foreground">
                    将导入 <b>{candidates.length}</b> 篇
                    {candidates.slice(0, 5).map((c) => `《${c.name.replace(/\.(md|markdown)$/i, "")}》`).join("")}
                    {candidates.length > 5 ? ` 等 ${candidates.length} 篇` : ""}
                  </p>
                ) : null}
                {rejected.length > 0 ? (
                  <p className="mt-1 text-muted-foreground">
                    跳过 {rejected.length} 个（{describeRejects(rejected)}）
                  </p>
                ) : null}
              </div>
            ) : null}

            <button
              type="button"
              disabled={candidates.length === 0}
              onClick={startImport}
              className="mt-4 w-full rounded-xl bg-primary py-2 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {candidates.length > 0 ? `导入 ${candidates.length} 篇` : "先添加文件"}
            </button>
          </>
        ) : null}

        {phase === "uploading" ? (
          <div className="mt-6 pb-2">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
              正在入库 {imported}/{candidates.length}
            </div>
            {/* 真实进度：宽度 = 已入库/总数，每批 POST 成功才涨。 */}
            <div
              className="mt-2 h-1.5 overflow-hidden rounded-full bg-secondary"
              role="progressbar"
              aria-valuenow={imported}
              aria-valuemin={0}
              aria-valuemax={candidates.length}
            >
              <div
                className="h-full bg-primary transition-[width] duration-300"
                style={{ width: `${candidates.length ? (imported / candidates.length) * 100 : 0}%` }}
              />
            </div>
          </div>
        ) : null}

        {phase === "done" ? (
          <div className="mt-5 text-center">
            <CheckCircle2 className="mx-auto size-8 text-brand" aria-hidden />
            <p className="mt-2 text-sm font-medium text-foreground">
              入库 {docIds.length} 篇，已进入你的文档列表
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              语义摘要与标签正在后台生成，图谱马上就能连出边
            </p>
            <div className="mt-4 flex justify-center gap-2">
              <Link
                href="/docs/graph"
                className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground transition hover:opacity-90"
                onClick={onClose}
              >
                <Network className="size-3.5" aria-hidden />
                看知识图谱
              </Link>
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-foreground/12 px-3.5 py-2 text-sm text-foreground transition hover:border-foreground/25"
              >
                留在列表
              </button>
            </div>
          </div>
        ) : null}

        {phase === "failed" ? (
          <div className="mt-5 text-center">
            <p className="text-sm text-foreground">{errorMsg ?? "导入失败，已入库的部分保留"}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              已入库 {imported} 篇；再点导入可从剩余文件继续
            </p>
            <button
              type="button"
              onClick={() => {
                setPhase("pick");
                setCandidates([]);
                setRejected([]);
                setImported(0);
              }}
              className="mt-4 rounded-xl border border-foreground/12 px-3.5 py-2 text-sm text-foreground transition hover:border-foreground/25"
            >
              重新选择
            </button>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** 跳过原因压成一句人话（理念①：不出现 "reason code"）。 */
function describeRejects(rejected: ImportReject[]): string {
  const counts = {
    "not-markdown": 0,
    "too-large": 0,
    duplicate: 0,
    "over-limit": 0,
  } as Record<ImportReject["reason"], number>;
  for (const r of rejected) counts[r.reason] += 1;
  const parts: string[] = [];
  if (counts["not-markdown"]) parts.push(`${counts["not-markdown"]} 个不是 Markdown`);
  if (counts["too-large"]) parts.push(`${counts["too-large"]} 个超过大小限制`);
  if (counts.duplicate) parts.push(`${counts.duplicate} 个重名`);
  if (counts["over-limit"]) parts.push(`${counts["over-limit"]} 个超出单次上限`);
  return parts.join("、") || "格式不符";
}
