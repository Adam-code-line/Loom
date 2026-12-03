/**
 * 经线背景（WarpBackdrop）—— 织机壳的"底纹"（方案 §2.5）。
 *
 * 一层绝对定位的装饰层：竖排经线纹理（.weave-field）+ 顶部径向遮罩，
 * 让页面背景"像一块绷在织机上的布"。放在应用壳的主内容区与应用首页，
 * 不拦截事件（pointer-events-none），层级靠父级 isolate 收敛。
 *
 * 为什么不做成 body 背景：织机壳是统一管理的布局组件（P4），
 * 只有壳内的区域该有布面纹理；登录页 / 分享页保持干净的纸面。
 */
export function WarpBackdrop({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={`pointer-events-none absolute inset-0 overflow-hidden ${className ?? ""}`}
    >
      <div className="weave-field absolute inset-0 [mask-image:radial-gradient(ellipse_85%_65%_at_50%_0%,black_25%,transparent_78%)]" />
    </div>
  );
}
