import { permanentRedirect } from "next/navigation";

import { publicOrigin } from "@/lib/session";

/**
 * `/docs` → 知识库首页（docs/04-知识区与Wiki/Wiki主界面重构方案.md §5.2）。
 *
 * Wiki 是文档区主界面；原始文档列表迁到 `/docs/all`。
 * 用 308 永久重定向，旧书签与站内旧链接不断。
 */
export default async function DocsIndexPage() {
  permanentRedirect(`${await publicOrigin()}/docs/wiki`);
}
