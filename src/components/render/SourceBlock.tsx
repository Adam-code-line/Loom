import type { SourceBlockT } from "@/lib/chat/blocks-schema";

/**
 * 引用来源块（P2 §5.3）：一行"来自《标题》"的可点卡片。
 *
 * 设计立场：来源声明是**元信息**，不是内容——所以它必须长得不像内容：
 * 无边框卡片、小字、弱化到不影响正文阅读流。模型可能在一个回复里引用多篇，
 * 每个来源一个小卡片，垂直排开即可（不需要合并展示——合并是前端猜测，
 * 模型发几块就显示几块，协议保持傻瓜）。
 *
 * docId 链到文档阅读页：来源不能只是"被声明"，必须**能被验证**——点进去
 * 看到原文，引用才是可信的。文档不存在（已删除）时链接 404，可接受：
 * 伪造的 docId 本来就该点出"查无此文"。
 */
export function SourceBlock({ block }: { block: SourceBlockT }) {
  const { title, docId, level, chunkSeq } = block;
  // 引用到片段（A3）：带 seq 时链到阅读页的 ?chunk=，落地就高亮那一段；
  // 没带（或文档已改）时仍链到整篇——引用不能因为定位失败而变成死链。
  const href = typeof chunkSeq === "number" ? `/docs/${docId}?chunk=${chunkSeq}` : `/docs/${docId}`;
  return (
    <a
      href={href}
      className="my-2 flex max-w-md items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
      title={`查看来源文档：${title}`}
    >
      <span aria-hidden className="text-muted-foreground/70">
        ↗
      </span>
      {/* 编译知识徽标（智库实施方案 任务 0.2）：这页结论已被整理过，与原始节选区分。 */}
      {level === "wiki" ? (
        <span className="shrink-0 rounded border border-brand/40 bg-brand/10 px-1 py-px text-3xs text-brand">
          主题页
        </span>
      ) : null}
      <span className="truncate">
        来自《{title}》
      </span>
    </a>
  );
}
