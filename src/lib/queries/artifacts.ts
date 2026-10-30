import type { Artifact } from "@/lib/artifacts/types";

/** 最近工件的列表缓存。侧边栏里它是次要信息，取不到就当没有。 */
export function artifactsKey(): readonly ["artifacts"] {
  return ["artifacts"] as const;
}

export async function fetchArtifacts(
  signal?: AbortSignal,
): Promise<Artifact[]> {
  const res = await fetch("/api/artifacts", { signal });
  if (!res.ok) {
    throw new Error(`加载工件失败：HTTP ${res.status}`);
  }
  const data = (await res.json()) as { artifacts?: Artifact[] };
  return data.artifacts ?? [];
}
