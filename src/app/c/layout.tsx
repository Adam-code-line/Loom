import { AppShell } from "@/components/layout/AppShell";
import { ChatWorkspace } from "@/components/chat/ChatWorkspace";

/**
 * 对话路由的共享布局（`/c/new` 与 `/c/<id>` 共用）。
 *
 * 侧栏必须挂在这一层：切换会话是动态段参数变化，Next 会重建页面组件；
 * 只有 layout 的 state 不随参数变化重置（见 ChatWorkspace 注释）。
 */
export default function ChatLayout({ children }: { children: React.ReactNode }) {
  return (
    <AppShell>
      <ChatWorkspace>{children}</ChatWorkspace>
    </AppShell>
  );
}
