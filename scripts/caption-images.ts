/**
 * 批量生成图片描述（P2，图片画廊方案 §5.5）。
 *
 * 为什么是脚本而不是上传时自动跑：视觉调用按张计费，批量补历史图属于
 * "用户主动决定花这笔钱"的动作。默认 **dry-run 只列候选**；
 * 加 `--apply` 才真正调用模型（写入仍是"只填空、不覆盖人写"的条件更新）。
 *
 * 前置：`.env` 里配 `IMAGE_CAPTION_MODEL=provider/model`（模型须声明
 * supportsVision），否则每张都会 skip（no_model），脚本会提前提示。
 *
 * 用法：
 *   npx tsx scripts/caption-images.ts                 # 看候选（不花钱）
 *   npx tsx scripts/caption-images.ts --apply --limit 20
 *   npx tsx scripts/caption-images.ts --apply --limit 50 --doc <docId>
 */
import "./_env";

import { prisma } from "../src/lib/db";
import { captionEnabled, generateAttachmentCaption } from "../src/lib/media/caption";

const APPLY = process.argv.includes("--apply");
const limitIndex = process.argv.indexOf("--limit");
const docIndex = process.argv.indexOf("--doc");
const LIMIT = Math.min(
  Math.max(limitIndex > 0 ? Number.parseInt(process.argv[limitIndex + 1] ?? "", 10) || 20 : 20, 1),
  200,
);
const DOC_ID = docIndex > 0 ? (process.argv[docIndex + 1] ?? "").trim() : "";

async function main() {
  if (!captionEnabled()) {
    console.log("[loom] LOOM_IMAGE_CAPTION=0：图片描述功能已关闭，退出");
    return;
  }
  if (!process.env.IMAGE_CAPTION_MODEL?.trim()) {
    console.log(
      "[loom] 未配置 IMAGE_CAPTION_MODEL=provider/model：所有图片都会被跳过（设计行为，不回落默认模型）",
    );
  }

  const rows = await prisma.documentAttachment.findMany({
    where: {
      mime: { startsWith: "image/" },
      // 只补"还没有描述且未被人工锁定 / 拒绝"的图。
      caption: null,
      captionEdited: false,
      captionRejected: false,
      documentId: { not: null },
      ...(DOC_ID ? { documentId: DOC_ID } : {}),
    },
    select: { id: true, originalName: true, documentId: true },
    orderBy: { createdAt: "desc" },
    take: LIMIT,
  });

  console.log(`[loom] 待生成描述的图片：${rows.length} 张（上限 ${LIMIT}）`);
  if (!APPLY) {
    for (const row of rows.slice(0, 15)) {
      console.log(`  - ${row.originalName}（${row.id}）`);
    }
    if (rows.length > 15) console.log(`  … 另有 ${rows.length - 15} 张`);
    console.log("[loom] dry-run：未调用模型。确认后加 --apply 生成（会按张计费）");
    return;
  }

  let ok = 0;
  let skipped = 0;
  let failed = 0;
  const reasons = new Map<string, number>();
  for (const [index, row] of rows.entries()) {
    const result = await generateAttachmentCaption(row.id);
    if (result.ok) {
      ok += 1;
      console.log(`  [${index + 1}/${rows.length}] ✓ ${result.caption}`);
    } else if (result.reason === "failed" || result.reason === "empty_output") {
      failed += 1;
      reasons.set(result.reason, (reasons.get(result.reason) ?? 0) + 1);
    } else {
      skipped += 1;
      reasons.set(result.reason, (reasons.get(result.reason) ?? 0) + 1);
      if (result.reason === "no_model" || result.reason === "disabled") break;
    }
  }

  const reasonText =
    reasons.size > 0 ? `（${[...reasons].map(([key, n]) => `${key} ${n}`).join(" / ")}）` : "";
  console.log(`[loom] 完成：成功 ${ok}，跳过 ${skipped}，失败 ${failed}${reasonText}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
