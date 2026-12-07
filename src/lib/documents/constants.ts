/**
 * 文档层的共享常量。
 *
 * 编译知识（主题页 / 索引页）的 docKind 名单在站内注入（chat/context-pack.ts）
 * 与 MCP 出口（mcp/tools.ts）都要用。名单只在这里出现一次：
 * 两处各写一份时，新增一种编译知识类型就会出现"站内认、站外不认"的漂移。
 */
export const COMPILED_DOC_KINDS = ["index", "synthesis"] as const;

export type CompiledDocKind = (typeof COMPILED_DOC_KINDS)[number];
