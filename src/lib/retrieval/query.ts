import { uniqueTokens } from "@/lib/search/tokenize";

/**
 * 查询归一：把用户输入压成检索用的 token 串。
 *
 * 切词规则只认 `lib/search/tokenize.ts`（全项目唯一分词），这里只做"去重 + 空白拼接"——
 * 因为 `tsvector` 的 `simple` 配置按空白切（中文靠应用侧先切好，见 `recall.ts` 文件头）。
 *
 * 单独成文件是给 A2（查询改写）留位置：改写逻辑必须发生在"归一之后、召回之前"，
 * 而不能散进 `recall` 的 SQL 拼装里。
 */

/** 无意义的查询（全是单字/标点）返回空串，调用方据此直接返回空、不发 SQL。 */
export function searchTokens(query: string): string {
  return uniqueTokens(query).join(" ");
}
