/**
 * 梭标（ShuttleMark）—— 织机叙事的图形符号（UI 优化与旧功能淘汰方案 §2.5）。
 *
 * 一只俯视角度的梭子：两头尖、中间绕线。用在 eyebrow、分隔线中心、
 * 空状态插画这些"需要一点织机暗示"的位置。fill 走 `hsl(var(--thread))`
 * （金线色，恒不随色板旋转）——与织机三色的语义一致：金线是"正在穿的那根线"。
 *
 * 内联 SVG 而不是图片：与 LogoMark 同一个理由——`<img>` 是隔离文档，
 * CSS 变量进不去，金线换主题时它不会跟随。尺寸默认 16，落在正文行高内。
 */
export function ShuttleMark({
  size = 16,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={className}
      role="img"
      aria-label="梭"
    >
      {/* 梭体：尖头椭圆 */}
      <path
        d="M2.6 12c2.1-3.4 5.3-5.1 9.4-5.1s7.3 1.7 9.4 5.1c-2.1 3.4-5.3 5.1-9.4 5.1S4.7 15.4 2.6 12Z"
        style={{ fill: "hsl(var(--thread))" }}
      />
      {/* 绕线槽：两道深一档的缺口，靠透明度表达"缠线" */}
      <path
        d="M8.4 7.6c.5 2.6.5 6.2 0 8.8M15.6 7.6c-.5 2.6-.5 6.2 0 8.8"
        style={{
          stroke: "hsl(var(--thread) / 0.35)",
          strokeWidth: 1.2,
          fill: "none",
        }}
      />
      {/* 引出的线尾 */}
      <path
        d="M21.2 12c.9 0 1.4.4 1.4 1.2"
        style={{
          stroke: "hsl(var(--thread))",
          strokeWidth: 1.4,
          strokeLinecap: "round",
          fill: "none",
        }}
      />
    </svg>
  );
}
