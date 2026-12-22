"use client";

import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";

/**
 * 设置页「投递方式」区块（docs/05-对话与Agent/外部内容投递入口方案.md §四 / §六）。
 *
 * 把三个入口写在令牌旁边：浏览器扩展、HTTP 脚本、移动端快捷指令。
 * 示例里的域名取当前页面 origin，用户复制后只需替换令牌即可用。
 */

function useOrigin(): string {
  const [origin, setOrigin] = useState("https://<你的域名>");
  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);
  return origin;
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        });
      }}
      className="inline-flex items-center gap-1 rounded-lg border border-foreground/12 px-2 py-1 text-2xs text-muted-foreground transition hover:border-foreground/25 hover:text-foreground"
    >
      {copied ? <Check className="size-3 text-brand" /> : <Copy className="size-3" />}
      {copied ? "已复制" : "复制"}
    </button>
  );
}

function Sample({ title, code }: { title: string; code: string }) {
  return (
    <div className="mt-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-2xs text-muted-foreground">{title}</span>
        <CopyButton text={code} />
      </div>
      <pre className="mt-1.5 overflow-x-auto rounded-lg border border-foreground/[0.08] bg-background/60 p-3 text-xs leading-relaxed text-muted-foreground">
        {code}
      </pre>
    </div>
  );
}

export function DeliveryPanel() {
  const origin = useOrigin();

  const inboxCurl = `curl -X POST "${origin}/api/external/inbox" \\
  -H "Authorization: Bearer <令牌>" \\
  -H "Content-Type: application/json" \\
  -d '{"content":"要留存的内容","sourceUrl":"https://example.com/a","source":"shortcut"}'`;

  const clipCurl = `curl -X POST "${origin}/api/external/clip" \\
  -H "Authorization: Bearer <令牌>" \\
  -H "Content-Type: application/json" \\
  -d '{"url":"https://example.com/article"}'`;

  const iosClipBody = `{"url": <快捷指令输入>}`;
  const iosInboxBody = `{"content": <快捷指令输入>, "source": "shortcut"}`;

  const imapEnv = `LOOM_INBOX_IMAP_HOST=imap.example.com
LOOM_INBOX_IMAP_PORT=993
LOOM_INBOX_IMAP_SECURE=1
LOOM_INBOX_IMAP_USER=inbox@example.com
LOOM_INBOX_IMAP_PASS=<邮箱密码或应用专用密码>
LOOM_INBOX_MAILBOX=INBOX
LOOM_INBOX_FOLDER=Loom
LOOM_INBOX_OWNER_EMAIL=you@example.com
LOOM_INBOX_POLL_MS=180000`;

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-foreground/[0.08] bg-card/60 p-4">
        <h2 className="text-sm font-medium text-foreground">投递方式</h2>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          外部内容的写入口只有两个端点，都用上面的 Bearer 令牌（需要 <code className="font-mono">inbox-write</code>）。
          写入一律落 Inbox 草稿，签收后才进知识库；草稿对 AI 永远不可见。
        </p>

        <Sample title="正文投递（Markdown / 纯文本）" code={inboxCurl} />
        <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
          可选字段：<code className="font-mono">title</code>、
          <code className="mx-1 font-mono">tags</code>（最多 10 个）、
          <code className="mx-1 font-mono">idempotencyKey</code>（无 URL 时用于去重）。
          有 <code className="font-mono">sourceUrl</code> 且未传{" "}
          <code className="font-mono">idempotencyKey</code> 时与网页剪藏共用幂等键，同一 URL 只生成一份；
          传了 key 时以 key 为准（例如选中文字不会占用整页的键）。
        </p>

        <Sample title="URL 剪藏（服务端抓取正文）" code={clipCurl} />
        <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
          响应与正文投递同构：新建 <code className="font-mono">201</code>、幂等命中
          <code className="mx-1 font-mono">200</code>，都返回
          <code className="mx-1 font-mono">{"{ docId, title, duplicated }"}</code>；
          抓取失败返回 422 / 502，不会落空壳草稿。
        </p>
      </section>

      <section className="rounded-xl border border-foreground/[0.08] bg-card/60 p-4">
        <h2 className="text-sm font-medium text-foreground">浏览器扩展</h2>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          仓库内 <code className="font-mono">extension/</code>（MV3，无 UI 框架）。执行{" "}
          <code className="font-mono">pnpm ext:build</code> 后，在{" "}
          <code className="font-mono">chrome://extensions</code> 开启开发者模式，
          加载已解压的 <code className="font-mono">extension/dist</code>。
          装好后在弹窗里填本页地址与令牌；右键可保存选中文字、保存整页（服务端抓取），
          或「剪藏当前页正文」在浏览器内提取正文（登录页 / 反爬站点也能剪）。
          权限最小：不申请 <code className="font-mono">&lt;all_urls&gt;</code>、不放常驻脚本，
          只在点「剪藏当前页正文」时经 activeTab 临时读取当前页；只投递不读取库内内容。
        </p>
      </section>

      <section className="rounded-xl border border-foreground/[0.08] bg-card/60 p-4">
        <h2 className="text-sm font-medium text-foreground">移动端快捷指令</h2>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          不需要装 App，用系统分享面板即可。建议单独签发一个「移动端」令牌，丢失可单独撤销。
        </p>

        <div className="mt-3 space-y-2 text-xs leading-relaxed text-muted-foreground">
          <p className="text-foreground">iOS 快捷指令</p>
          <ol className="list-decimal space-y-1 pl-4">
            <li>新建快捷指令，开启「在共享表单中显示」，接收 URL、文本与 Safari 网页。</li>
            <li>
              添加「获取 URL 内容」：地址 <code className="font-mono">/api/external/clip</code>，
              方法 POST，请求头 <code className="font-mono">Authorization: Bearer &lt;令牌&gt;</code>，
              请求体 JSON 用下面的模板。
            </li>
            <li>另建一个「文本」快捷指令指向 <code className="font-mono">/api/external/inbox</code>，用于保存选中文字。</li>
          </ol>
          <Sample title="iOS · URL 请求体" code={iosClipBody} />
          <Sample title="iOS · 文本请求体" code={iosInboxBody} />
        </div>

        <div className="mt-4 space-y-2 text-xs leading-relaxed text-muted-foreground">
          <p className="text-foreground">Android（HTTP Shortcuts）</p>
          <ol className="list-decimal space-y-1 pl-4">
            <li>新建快捷方式：方法 POST，地址填下面两个端点之一。</li>
            <li>
              请求头加 <code className="font-mono">Authorization: Bearer &lt;令牌&gt;</code> 与{" "}
              <code className="font-mono">Content-Type: application/json</code>。
            </li>
            <li>
              请求体选 JSON，正文分别用{" "}
              <code className="font-mono">{`{"url": "<分享的链接>"}`}</code> 或{" "}
              <code className="font-mono">{`{"content": "<分享的文本>", "source": "shortcut"}`}</code>。
            </li>
            <li>在 HTTP Shortcuts 里把它加入分享菜单，分享时选它即可。</li>
          </ol>
        </div>
      </section>

      <section className="rounded-xl border border-foreground/[0.08] bg-card/60 p-4">
        <h2 className="text-sm font-medium text-foreground">邮件转 Inbox</h2>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          独立进程 <code className="font-mono">pnpm inbox:mail</code> 用 IMAP 轮询专用邮箱的未读邮件：
          主题作标题，正文优先 <code className="font-mono">text/plain</code>（只有 HTML 时转 Markdown），
          Message-ID 幂等，自动回复过滤，远程图片转占位。
          成功入库后标记已读（或移入 <code className="font-mono">LOOM_INBOX_FOLDER</code>）；
          附件本期不入库，只在日志里记数量。
        </p>
        <Sample title="服务端环境变量（.env.local）" code={imapEnv} />
        <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
          凭据只放服务端环境变量，不落库、不写日志；建议用 cron / systemd timer 定时执行，
          或与现有 worker 并列常驻。同机多副本有实例锁，跨机部署请只在一台启用。
        </p>
      </section>
    </div>
  );
}
