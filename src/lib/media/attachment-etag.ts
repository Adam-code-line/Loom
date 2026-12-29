/**
 * 附件读取的弱 ETag（图片存储与加载策略方案 §3.5）。
 *
 * 为什么用弱校验：`?w=` 的缩略图生成失败时会回退原图，同一个 URL 可能对应
 * 两种字节；只有 `<storageKey>:<档位>` 这一对才是稳定的"内容身份"，所以标 `W/`。
 *
 * 为什么不需要读文件算哈希：`storageKey` 由服务端生成且唯一，文件不可变
 * （改写只会发生在新建附件行时），因此键本身就是内容指纹。
 */

/** 原图形态的档位占位（与 `parseThumbWidth` 的合法值不会撞）。 */
const ORIGIN_KEY = "orig";

export function buildAttachmentEtag(storageKey: string, width: number | null): string {
  return `W/"${storageKey}:${width ?? ORIGIN_KEY}"`;
}

/**
 * `If-None-Match` 判定（GET 用弱比较：两侧都去掉 `W/` 再比）。
 * 支持 `*` 与逗号分隔的多个标签；空头一律不命中。
 */
export function matchesIfNoneMatch(header: string | null, etag: string): boolean {
  if (!header) return false;
  const strip = (value: string) => value.trim().replace(/^W\//, "");
  const target = strip(etag);
  return header
    .split(",")
    .map((part) => part.trim())
    .some((part) => part === "*" || strip(part) === target);
}
