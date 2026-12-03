/**
 * 评论输入框的 @ 提及解析（§十一-3 的第二步：从"表单 pill 选人"升级成
 * "正文里打 @ 弹选人"，pill 保留为已选通知对象的可见化）。
 *
 * 纯函数抽出是为了可测：textarea 的 onChange/onKeyDown 都走这两个函数，
 * 触发与替换的语义只写一份。候选人口径不变——服务端 mentionOptions 只含
 * owner 与被单独授权的协作者（没被邀请进协作的人不在列表里）。
 */

/** 触发词的最长匹配长度：防止一个失控的长串拖着一个弹层不放。 */
const MENTION_QUERY_MAX = 20;

export interface MentionQuery {
  /** `@` 字符在全文中的下标（替换时从这里截）。 */
  start: number;
  /** 光标前紧跟 `@` 的未闭合查询词。 */
  query: string;
  /** 光标位置（= start + 1 + query.length）。 */
  end: number;
}

/**
 * 检测光标处是否正在打 @ 触发词：`@` 前必须是行首/空白/任何非英文字母
 * 数字 @ 的字符（`\w` 只含 ASCII，中文与中文标点天然放行——中文没有
 * 空格，"请@张三"必须能触发）；字母数字后不触发（邮箱 `foo@bar` 误伤），
 * 连续 @@ 也不触发。
 */
export function detectMentionQuery(
  text: string,
  caret: number,
): MentionQuery | null {
  const before = text.slice(0, caret);
  const match = new RegExp(`(?:^|[^\\w@])@([^\\s@]{0,${MENTION_QUERY_MAX}})$`).exec(
    before,
  );
  if (!match) return null;
  const start = caret - 1 - match[1].length;
  return { start, query: match[1], end: caret };
}

/**
 * 选中候选人后写回正文：把 `@query` 整段替换成 `@名字`，其后没有空白
 * 才补一个尾随空格（下一个字不贴着名字；原文 `@王 确认` 这种 @ 后已有
 * 空格的不能补出双空格）。
 */
export function applyMentionPick(
  text: string,
  hit: MentionQuery,
  label: string,
): { value: string; caret: number } {
  const rest = text.slice(hit.end);
  const hadSpace = rest.startsWith(" ") || rest.startsWith("\n");
  const sep = hadSpace ? "" : " ";
  const value = text.slice(0, hit.start) + `@${label}` + sep + rest;
  return {
    value,
    // 光标落在名字之后（原文已有空格时落到那个空格之后），下一个字不贴名。
    caret: hit.start + 1 + label.length + (hadSpace && rest.startsWith(" ") ? 1 : sep.length),
  };
}
