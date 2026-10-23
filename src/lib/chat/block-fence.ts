import { nid } from "@/lib/utils";

/**
 * 把一个块序列化成"对话里的围栏原文"。
 *
 * 这是任务 3（块由工具产出）的最后一环：工具执行完交给服务端一个
 * `{ kind, payload }`，服务端把它变成规范的围栏文本写进回复流，
 * 客户端照旧按块协议解析——**渲染层完全不知道这个块是模型手写的还是工具产出的**。
 *
 * 由服务端生成而不是模型手写，换来三件事：
 *   - JSON 一定合法、kind / id 一定齐全（手写时这两类错误最多）
 *   - 格式稳定（固定 2 空格缩进），后续"就地编辑按偏移回写"也更好定位
 *   - 模型不必再背 JSON 语法，它只填结构化参数
 *
 * 前后各留一个空行：围栏必须独立成段才会被切成一个块，
 * 否则它会黏在上一行文字里，被当成 markdown 的一部分。
 */
export function serializeBlockFence(
  kind: string,
  payload: Record<string, unknown>,
): string {
  // id 只是协议要求的一个短标识：解析器随后会把它换成带偏移的 blk_<kind>_<offset>。
  const body = JSON.stringify({ kind, id: nid(kind), ...payload }, null, 2);
  return `\n\n\`\`\`${kind}\n${body}\n\`\`\`\n\n`;
}
