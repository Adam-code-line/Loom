/**
 * 品牌 Logo。
 *
 * 图形是**真矢量 SVG**（`public/brand/logo-icon.svg`，7.5KB）：
 * 单条 path + `fill="#3E69EA"`，正是 `--brand`，所以颜色和主题同源、缩放不失真。
 * 深色场景用同目录的 `logo-icon-white.svg`（只换了 fill）。
 * favicon 走 Next 约定：`src/app/icon.svg`（同一份文件）。
 *
 * 这里用 `<img>` 而不是 `next/image`：next/image 默认拒绝 SVG
 * （`dangerouslyAllowSVG` 默认 false），而 SVG 本来也不需要位图优化。
 *
 * 换新 logo 时覆盖那两个 SVG 即可，这里不用改。
 */
export function LogoMark({
  size = 28,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src="/brand/logo-icon.svg"
      alt="Loom"
      width={size}
      height={size}
      className={className}
    />
  );
}
