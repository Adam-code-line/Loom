import { prisma } from "@/lib/db";
import { ensureExtensions } from "./loader";
import {
  extensionSource,
  listBlocks,
  listProviders,
  listThemes,
} from "./registry";

/**
 * 扩展元数据的读写。
 *
 * 抽出来是因为有两个消费方：`/api/extensions`（客户端拉取）与
 * `/settings/extensions` 页面（服务端渲染）。两边都要"先同步再读取"，
 * 逻辑留一份，避免出现"接口里同步了、页面里没同步"导致两个入口显示不同结果。
 *
 * 同步方向是单向的：Registry → 数据库。
 * 因为"某个扩展是否真的存在"由代码决定；数据库只保存它的可编辑元信息
 * （来源、启用状态、备注）。反过来从数据库驱动注册会出现
 * "文件删了但记录还在"的幽灵扩展，排查起来非常费劲。
 */

export interface ExtensionMetadata {
  kind: string;
  name: string;
  description: string | null;
  source: string;
  enabled: boolean;
}

const globalForSync = globalThis as unknown as { __loomExtSynced?: boolean };

/** 把 Registry 里当前的扩展 upsert 进元数据表。进程内只做一次。 */
export async function syncExtensionMetadata(): Promise<void> {
  ensureExtensions();
  if (globalForSync.__loomExtSynced) return;
  globalForSync.__loomExtSynced = true;

  const entries = [
    ...listBlocks().map((b) => ({
      kind: "block",
      name: b.kind,
      description: `${b.label}${b.category ? ` · ${b.category}` : ""}`,
    })),
    ...listProviders().map((p) => ({
      kind: "provider",
      name: p.id,
      description: p.displayName,
    })),
    ...listThemes().map((t) => ({
      kind: "theme",
      name: t.id,
      description: t.displayName,
    })),
  ].map((entry) => ({
    ...entry,
    // 来源由注册表登记决定（内置 vs 用户扩展），不是猜的。
    source: extensionSource(entry.kind, entry.name),
  }));

  for (const entry of entries) {
    await prisma.extension.upsert({
      where: { kind_name: { kind: entry.kind, name: entry.name } },
      create: entry,
      // description 与 source 都是"由代码决定的事实"，每次同步都刷新到最新；
      // enabled 则是用户可能改过的状态，不能被同步覆盖回去。
      update: { description: entry.description, source: entry.source },
    });
  }
}

export async function listExtensionMetadata(): Promise<ExtensionMetadata[]> {
  await syncExtensionMetadata();
  const rows = await prisma.extension.findMany({
    orderBy: [{ kind: "asc" }, { name: "asc" }],
  });
  return rows.map((row) => ({
    kind: row.kind,
    name: row.name,
    description: row.description,
    source: row.source,
    enabled: row.enabled,
  }));
}

/** Registry 里的实时数量；与元数据表相比，它才是"当前真的加载了多少"。 */
export function registryCounts(): {
  block: number;
  provider: number;
  theme: number;
} {
  ensureExtensions();
  return {
    block: listBlocks().length,
    provider: listProviders().length,
    theme: listThemes().length,
  };
}
