/**
 * 环境变量的启动期校验（docs/06-工程与基础设施/上线前准备方案.md §3.1）。
 *
 * 设计取向：**手写 zod 校验而不是引 @t3-oss/env-nextjs**——与 db.ts 的
 * fail-fast 哲学一致，不为一层间接多引一个依赖。
 *
 * 语义分两档：
 *   - problems：生产环境缺了直接拒绝启动（错误信息写明"缺哪个、去哪配"）；
 *   - warnings：任何环境都只提示，不拦启动（兜底值可用，或只是体验降级）。
 *
 * 调用点：instrumentation.register()（服务启动即跑）。
 */
const IS_PROD = process.env.NODE_ENV === "production";

/** 内置 Provider 的 key 环境变量（与 src/lib/llm/providers 各文件的声明对齐）。 */
const PROVIDER_KEY_VARS = [
  "OPENAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "CUSTOM_OPENAI_API_KEY",
] as const;

export function assertEnv(): void {
  const problems: string[] = [];
  const warnings: string[] = [];

  // 鉴权（§1.1）：secret 生产必配；发信通道（Resend 或 SMTP 三件套）至少配一个，
  // 否则魔法链接发不出去（通道选择见 src/lib/mail.ts）。
  if (IS_PROD) {
    if (!process.env.BETTER_AUTH_SECRET) {
      problems.push(
        "BETTER_AUTH_SECRET 未配置（生产必需）：用 `openssl rand -base64 32` 生成，配在部署平台的环境变量里",
      );
    }
    const smtpVars = ["SMTP_HOST", "SMTP_USER", "SMTP_PASS"] as const;
    const hasSmtp = smtpVars.every((k) => Boolean(process.env[k]));
    if (!process.env.RESEND_API_KEY && !hasSmtp) {
      const missing = smtpVars.filter((k) => !process.env[k]);
      const partial =
        missing.length < smtpVars.length ? `（SMTP 配置不完整，缺 ${missing.join(" / ")}）` : "";
      if (process.env.MAGIC_LINK_LOG === "1") {
        // 演示模式（§八）：显式声明魔法链接走日志，由演示者转发给观众。
        // 这是有人知情选择的降级，不该拦启动——但必须在日志里喊出来。
        warnings.push(
          `未配置发信通道${partial} + MAGIC_LINK_LOG=1：魔法链接将打到日志，由演示者手动转发（任何人拿到服务端日志都能登录，仅限临时演示）`,
        );
      } else {
        problems.push(
          `未配置发信通道${partial}（生产必需）：魔法链接邮件需要 RESEND_API_KEY，或 SMTP_HOST/SMTP_USER/SMTP_PASS 三件套（如 QQ 邮箱 smtp.qq.com + 授权码）；临时演示可设 MAGIC_LINK_LOG=1 走日志转发，本地开发不配也会打日志`,
        );
      }
    }
  }

  if (!process.env.DATABASE_URL) {
    warnings.push("DATABASE_URL 未配置，使用 db.ts 的本地兜底串（生产环境这样等于连不上库）");
  }

  if (!PROVIDER_KEY_VARS.some((k) => process.env[k])) {
    warnings.push(
      "未配置任何 LLM Provider Key，内置 Provider 全部不可用（只剩演示 Provider）——聊天功能会降级",
    );
  }

  for (const w of warnings) {
    // eslint-disable-next-line no-console
    console.warn(`[loom][env] ${w}`);
  }

  if (problems.length > 0) {
    throw new Error(
      `[loom][env] 环境变量缺失，拒绝启动：\n  - ${problems.join("\n  - ")}`,
    );
  }
}
