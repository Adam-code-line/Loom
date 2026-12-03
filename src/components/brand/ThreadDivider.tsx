/**
 * 织线分隔（ThreadDivider）—— 章节之间的"缝合线"（方案 §2.5）。
 *
 * 一根金线细线，中间穿一只小梭标；两侧线头用 `thread-draw` 从左向右
 * "拉"出来（globals.css 里已进 reduced-motion 清单，动画只是节奏不是信息）。
 * 用在设置分组、任务台分区、首页 section 之间——替代普通的 `<hr>`，
 * 让"织"的意象在页面里低频但持续地出现。
 *
 * 颜色只引用 --thread（tokens.ts），不写色值。
 */
import { ShuttleMark } from "./ShuttleMark";

export function ThreadDivider({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={`flex items-center gap-3 ${className ?? ""}`}
    >
      <span className="thread-draw h-px flex-1 bg-gradient-to-r from-transparent to-thread/60" />
      <ShuttleMark size={14} />
      <span className="thread-draw h-px flex-1 bg-gradient-to-l from-transparent to-thread/60" />
    </div>
  );
}
