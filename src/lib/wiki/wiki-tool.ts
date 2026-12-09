import { z } from "zod";

import { registerTool } from "@/lib/extensions/registry";
import type { ToolSpec } from "@/lib/extensions/types";
import { wikiUpsert } from "./upsert";

/**
 * wiki_upsert 工具（智库实施方案 任务 1.1）：AI 整理归档的服务端写库工具。
 *
 * 为什么不放进 builtin-tools.ts：那条 import 链会被渲染组件（SharedDoc /
 * ExtensionsBootstrap → loader → builtins）拉进**客户端 bundle**，而本工具的
 * execute 依赖 prisma——服务端模块混进浏览器包是构建事故。所以独立成模块、
 * 只在服务端入口（/api/chat、/api/extensions）显式注册，模块级布尔守卫幂等。
 *
 * 落点与话术见 lib/wiki/upsert.ts（整理先进 Inbox 草稿，防幻觉沉淀）。
 */
const wikiUpsertTool: ToolSpec<{
  page: string;
  content: string;
  summary: string;
  sourceDocIds: string[];
}> = {
  name: "wiki_upsert",
  description:
    "把整理好的知识存进用户的主题页（Wiki）。当【用户上下文】里多篇文档片段指向同一主题、" +
    "或用户让你\"整理 / 归档 / 存进主题页\"时调用。内容进收件箱草稿、由用户确认后转正，" +
    "不会直接改正式文档。已有近似标题的主题页时不会新建，会返回候选清单——先问用户并入哪篇，" +
    "不要擅自选标题或重复调用。矛盾内容会保留并标「待确认」。" +
    "content 里可以写围栏（表格/图表块），整理产物是给人看的页面。" +
    "调用后把结果转告用户即可，不要复述整理全文。",
  parameters: z.object({
    page: z
      .string()
      .min(1)
      .max(60)
      .describe("目标主题页标题（同名页存在则并入，不存在则新建）"),
    content: z
      .string()
      .min(1)
      .max(20_000)
      .describe("整理后的 markdown 正文：说人话、结论先行，可用围栏块（表格/图表），不确定的内容标「待确认」"),
    summary: z
      .string()
      .min(1)
      .max(200)
      .describe("一句话说明本次整理做了什么（给收件箱卡片与事件留痕用）"),
    sourceDocIds: z
      .array(z.string().max(64))
      .max(20)
      .default([])
      .describe("整理引用了哪些文档：从【用户上下文】的 docId= 里原样抄"),
  }),
  execute: async (args, ctx) => {
    if (!ctx?.ownerId) {
      // 预览 / 分享 / 测试环境没有调用方身份：不写库，也不让模型误以为存上了。
      return { text: "当前环境无法整理入库（缺少用户身份），请不要再次调用。" };
    }
    // meta（outcome/docId/kept/dropped）随 ToolResult 附言通道上交 /api/chat，
    // 状态帧据此写整理完成卡（阶段三 E）；text 照旧给模型转述。
    const { text, meta } = await wikiUpsert(args, ctx);
    return { text, meta };
  },
};

let registered = false;

/** 服务端入口调用（幂等：Registry 同名重复注册会有覆盖告警，这里挡掉）。 */
export function registerWikiTool(): void {
  if (registered) return;
  registered = true;
  registerTool(wikiUpsertTool);
}
