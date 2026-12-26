/**
 * 对话模型选项（docs/05-对话与Agent/对话输入栏工具条方案.md §十四）自检。
 *
 * 覆盖纯函数（Auto 哨兵、静态兜底、Auto → 具体模型的解析顺序与 fallback 优先级）
 * 与跨层接线（服务端算默认模型、ChatPanel 带上 fallback）。
 * 组件级接线（选择器在工具条里、默认显示 Auto）在 whiteboard-overlay.ui.test.tsx 里断言。
 */
import { readFileSync } from "node:fs";

import {
  AUTO_MODEL,
  AUTO_MODEL_ID,
  defaultModelOption,
  isAutoModel,
  resolveChatModel,
} from "../src/lib/chat/model-option";
import type { ModelCatalog, ModelOption } from "../src/lib/chat/types";
import { deepseekProvider } from "../src/lib/llm/providers/deepseek";

import { check } from "./_harness";

const deepseekFlash = defaultModelOption();

/** 公网部署的典型配置：只配了 qwen（CUSTOM_OPENAI_*），没有任何 DeepSeek Key。 */
const qwenFlash: ModelOption = {
  providerId: "custom-openai-compatible",
  providerDisplayName: "自定义 OpenAI-兼容",
  modelId: "qwen-flash",
  modelDisplayName: "qwen-flash",
};

function catalogOf(providers: ModelCatalog["providers"]): ModelCatalog {
  return { providers };
}

check("Auto 哨兵：providerId / modelId 都用 auto", AUTO_MODEL_ID === "auto");
check(
  "Auto 被 isAutoModel 认出，具体模型不被误判",
  isAutoModel(AUTO_MODEL) && !isAutoModel(deepseekFlash),
);

check(
  "既没有服务端默认值、也没有目录时，退回静态兜底（DeepSeek Flash）",
  resolveChatModel(AUTO_MODEL, null).modelId === deepseekFlash.modelId,
);

check(
  "目录未到时用服务端给的默认模型（公网只配 qwen → qwen-flash）",
  resolveChatModel(AUTO_MODEL, null, qwenFlash).modelId === "qwen-flash",
);

check(
  "目录到达后仍以服务端默认值的供应商优先（不在客户端写死 DeepSeek）",
  resolveChatModel(
    AUTO_MODEL,
    catalogOf([
      {
        id: "deepseek",
        displayName: "DeepSeek",
        configured: true,
        models: [{ id: "deepseek-flash" }, { id: "deepseek-pro" }],
      },
      {
        id: "custom-openai-compatible",
        displayName: "自定义 OpenAI-兼容",
        configured: true,
        models: [{ id: "qwen-flash" }],
      },
    ]),
    qwenFlash,
  ).modelId === "qwen-flash",
);

check(
  "目录到达后 Auto 优先默认供应商",
  resolveChatModel(
    AUTO_MODEL,
    catalogOf([
      {
        id: "openai",
        displayName: "OpenAI",
        configured: true,
        models: [{ id: "gpt-x" }],
      },
      {
        id: "deepseek",
        displayName: "DeepSeek",
        configured: true,
        models: [{ id: "deepseek-flash" }, { id: "deepseek-pro" }],
      },
    ]),
  ).modelId === "deepseek-flash",
);

check(
  "默认供应商没配 Key 时退到第一个可用供应商",
  resolveChatModel(
    AUTO_MODEL,
    catalogOf([
      {
        id: "deepseek",
        displayName: "DeepSeek",
        configured: false,
        models: [{ id: "deepseek-flash" }],
      },
      {
        id: "openai",
        displayName: "OpenAI",
        configured: true,
        models: [{ id: "gpt-x", displayName: "GPT-X" }],
      },
    ]),
  ).modelId === "gpt-x",
);

check(
  "服务端默认值的供应商不可用（没配 Key）时，同样退到第一个可用供应商",
  resolveChatModel(
    AUTO_MODEL,
    catalogOf([
      {
        id: "custom-openai-compatible",
        displayName: "自定义 OpenAI-兼容",
        configured: false,
        models: [{ id: "qwen-flash" }],
      },
      {
        id: "deepseek",
        displayName: "DeepSeek",
        configured: true,
        models: [{ id: "deepseek-flash" }],
      },
    ]),
    qwenFlash,
  ).modelId === "deepseek-flash",
);

const explicit: ModelOption = {
  providerId: "openai",
  providerDisplayName: "OpenAI",
  modelId: "gpt-x",
  modelDisplayName: "GPT-X",
};
check(
  "用户显式选的模型原样透传（不被 Auto 逻辑改写）",
  resolveChatModel(
    explicit,
    catalogOf([
      {
        id: "deepseek",
        displayName: "DeepSeek",
        configured: true,
        models: [{ id: "deepseek-flash" }],
      },
    ]),
  ) === explicit,
);

// ---- 模型说明的归属（对齐 Qoder）：列表只放名字，定位说明走悬停卡片 ----

const listedModels = deepseekProvider.listModels();
// 工厂是同步实现；这里用 Array.isArray 收窄联合类型，顺带守住"别偷偷改成异步"。
const deepseekModels = Array.isArray(listedModels) ? listedModels : [];
check(
  "模型 displayName 只放名字，定位说明放 description",
  deepseekModels.every(
    (model) =>
      typeof model.displayName === "string" &&
      !model.displayName.includes("（") &&
      typeof model.description === "string",
  ),
);

const switcherSource = readFileSync(
  new URL("../src/components/chat/ModelSwitcher.tsx", import.meta.url),
  "utf8",
);
check(
  "选择器清单行内只渲染模型名，长说明经悬停卡片展示",
  switcherSource.includes("HoverCardContent") &&
    switcherSource.includes("{model.displayName ?? model.id}") &&
    // 列表行里不许直接铺 description（它只该出现在详情卡片里）
    !switcherSource.includes("{model.description}"),
);
check(
  "面板打开时不把焦点推给第一项（否则 Auto 详情卡会随 focus 立即弹出）",
  switcherSource.includes("onOpenAutoFocus={(event) => event.preventDefault()}"),
);

// ---- 跨层接线：Auto 的默认落点由服务端算（不能写死某一家供应商） ----

const newPage = readFileSync(
  new URL("../src/app/c/new/page.tsx", import.meta.url),
  "utf8",
);
const convPage = readFileSync(
  new URL("../src/app/c/[conversationId]/page.tsx", import.meta.url),
  "utf8",
);
const panelSource = readFileSync(
  new URL("../src/components/chat/ChatPanel.tsx", import.meta.url),
  "utf8",
);
const serverSource = readFileSync(
  new URL("../src/lib/chat/model-option.server.ts", import.meta.url),
  "utf8",
);

check(
  "两个对话入口都把服务端默认模型传给 ChatPanel",
  newPage.includes("fallbackModel={await resolveDefaultChatModel()}") &&
    convPage.includes("fallbackModel={await resolveDefaultChatModel()}"),
);
check(
  "ChatPanel 解析 Auto 时带上服务端默认值（目录到达前也不落到没配 Key 的供应商）",
  panelSource.includes("resolveChatModel(model, catalog, fallbackModel"),
);
check(
  "服务端默认模型与后台派生任务同口径（复用 resolveDefaultModel）",
  serverSource.includes("resolveDefaultModel"),
);
