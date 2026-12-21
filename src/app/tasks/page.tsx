import { redirect } from "next/navigation";

import { publicOrigin } from "@/lib/session";

/**
 * 旧入口 /tasks（B5）：任务台已并入工作台。
 *
 * 保留这个路由只为兼容历史链接与书签；内容统一在 /today?view=all。
 * 任务详情 /tasks/[id] 不受影响。
 */
export default async function TasksRedirectPage() {
  redirect(`${await publicOrigin()}/today?view=all`);
}
