"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";

/**
 * 数据导出（第二大脑能力补全方案 F4）：一键全量导出 ZIP。
 *
 * 包内容：按目录树组织的 .md 原文 + manifest.json 元数据清单 + 图片附件。
 * 默认只导「我创建的」；勾选后带上共享给我的可见文档（落「共享文档/」目录）。
 * 下载走浏览器原生（location 触发 attachment 响应），不占前端内存。
 */
export function DataExportPanel() {
  const [includeShared, setIncludeShared] = useState(false);

  function download() {
    const scope = includeShared ? "visible" : "mine";
    window.location.href = `/api/documents/export?scope=${scope}`;
    toast.success("已开始导出，请查看浏览器下载");
  }

  return (
    <section className="rounded-xl border border-foreground/[0.08] bg-card/60 p-4">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">数据导出</p>
          <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
            把文档打包成 ZIP 带走：Markdown 原文（按你的目录组织）+ manifest.json
            元数据清单 + 图片附件，含草稿。知识资产永远是你的。
          </p>
        </div>
        <Button size="sm" onClick={download}>
          <Download className="size-3.5" />
          导出 ZIP
        </Button>
      </div>
      <label className="mt-3 flex cursor-pointer items-center gap-2 border-t border-foreground/[0.06] pt-3 text-xs text-muted-foreground">
        <input
          type="checkbox"
          checked={includeShared}
          onChange={(event) => setIncludeShared(event.target.checked)}
          className="size-3.5 accent-primary"
        />
        包含共享给我的可见文档
      </label>
    </section>
  );
}