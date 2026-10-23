/**
 * Loom 用户扩展汇总入口。
 *
 * 在下方取消注释即可启用对应的扩展模块（路径相对当前文件）。
 *
 * 工作流程：
 *   1. 在 src/extensions/blocks/ 下新建你的块文件
 *   2. 在文件顶部 import { registerBlock } from "@/lib/extensions/registry"
 *   3. 在模块顶层调用 registerBlock({...})
 *   4. 在本文件加上 `import "./blocks/your-file";`
 *   5. Next.js HMR 会重新载入 → 调用 loadExtensions() → 生效
 *
 * 注意：主题、Provider、工具的注册方式相同，详见各自 README。
 *
 * 重要：dev server 启动时由 instrumentation.ts 调用 loadExtensions()，
 * 故本文件被导入才会激活用户扩展。如果新增了入口但未重新触发导入，
 * 可在 /c 页右上角点击"刷新扩展"（后续里程碑）。
 */

// --- blocks ---
// 启用用户扩展块示例：三档定价卡。在 AI 输出里用 ```component blockKind=pricing-card ...``` 即可触发。
import "./blocks/pricing-card";

// --- providers ---
// 离线演示 Provider：未配置任何真实供应商 Key 时自动注册，用于开箱演示块协议全链路。
import "./providers/demo";
// import "./providers/my-provider";

// --- themes ---
// import "./themes/my-theme";

// --- tools ---
// import "./tools/my-tool";

// --- packs ---
// 扩展包：一组扩展 + 一份能力声明。示例包默认降级（需要 vision 能力），
// 用来演示"缺能力时不静默失效，而是说明原因"。
import "./packs/example-vision-pack";

export {};
