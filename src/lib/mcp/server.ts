import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { logEvent } from "@/lib/observability";

import { MCP_INSTRUCTIONS, MCP_TOOLS, type McpToolDef } from "./tools";
import { MCP_WRITE_TOOLS, mcpWriteEnabled } from "./write-tools";

/**
 * MCP 服务端构建（stdio 与 HTTP 共用）。
 *
 * 只换传输壳、不换工具层：两份入口都从这里拿同一套 def，
 * 权限由调用方解析身份后传入，工具参数里永远没有 userId。
 */

export interface BuildMcpServerOptions {
  /**
   * 是否允许注册写工具。stdio 传 true（本机身份即所有者），
   * HTTP 传"令牌是否带 inbox-write"；最终还要过 `LOOM_MCP_WRITE=1` 总开关。
   */
  allowWrite?: boolean;
}

export function mcpToolDefs(options: BuildMcpServerOptions = {}): McpToolDef[] {
  const writeAllowed = Boolean(options.allowWrite) && mcpWriteEnabled();
  return [...MCP_TOOLS, ...(writeAllowed ? MCP_WRITE_TOOLS : [])];
}

export function buildMcpServer(userId: string, options: BuildMcpServerOptions = {}): McpServer {
  const server = new McpServer(
    { name: "loom", version: "0.1.0" },
    { capabilities: { tools: {} }, instructions: MCP_INSTRUCTIONS },
  );

  for (const def of mcpToolDefs(options)) {
    server.registerTool(
      def.name,
      {
        description: def.description,
        inputSchema: def.shape,
        outputSchema: def.outputShape,
        annotations: def.annotations,
      },
      async (args) => {
        const started = Date.now();
        try {
          const out = await def.execute(userId, args);
          logEvent("mcp.tool", { tool: def.name, outcome: out.outcome, ms: Date.now() - started });
          return {
            content: [{ type: "text" as const, text: out.text }],
            ...(out.data ? { structuredContent: out.data } : {}),
            isError: out.outcome !== "ok",
          };
        } catch (e) {
          logEvent("mcp.tool", {
            tool: def.name,
            outcome: "error",
            ms: Date.now() - started,
            reason: (e as Error).message.slice(0, 160),
          });
          return {
            content: [{ type: "text" as const, text: "工具执行失败，请稍后重试。" }],
            isError: true,
          };
        }
      },
    );
  }

  return server;
}
