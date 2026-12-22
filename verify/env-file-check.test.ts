/**
 * `.env` 静态校验契约（docs/06-工程与基础设施/部署规范化与自动化方案.md §4.10）：
 *
 *   npx vitest run verify/env-file-check.test.ts
 *
 * 守两件事：格式问题能被拦住（尤其是缺结尾换行导致的粘行事故），
 * 且正常值（URL 查询串、base64 结尾 =）不被误报。
 */
import { check } from "./_harness";
import { extractEnvKeys, parseEnvFile } from "../src/lib/env-file";

const KNOWN = new Set([
  "BETTER_AUTH_SECRET",
  "CUSTOM_OPENAI_API_KEY",
  "CUSTOM_OPENAI_BASE_URL",
  "SMTP_USER",
  "SMTP_PASS",
]);

// ── 正常文件 ────────────────────────────────────────────────────────
{
  const r = parseEnvFile(
    "# 注释\nBETTER_AUTH_SECRET=abc==\nCUSTOM_OPENAI_BASE_URL=https://x.test/v1?API=v\nSMTP_USER=a@qq.com\n",
    { knownKeys: KNOWN },
  );
  check("正常 .env 解析通过且无问题", r.problems.length === 0, JSON.stringify(r.problems));
  check(
    "正常 .env 键值解析正确（值保留原样，不剥引号/不截断）",
    r.entries.CUSTOM_OPENAI_BASE_URL === "https://x.test/v1?API=v" &&
      r.entries.BETTER_AUTH_SECRET === "abc==",
    JSON.stringify(r.entries),
  );
}

// ── 缺结尾换行 ──────────────────────────────────────────────────────
{
  const r = parseEnvFile("SMTP_USER=a@qq.com", { knownKeys: KNOWN });
  check(
    "最后一行缺结尾换行会被报出",
    r.problems.some((p) => p.includes("结尾换行")),
    JSON.stringify(r.problems),
  );
}

// ── 粘行事故（2026-12-22 线上 401）──────────────────────────────────
{
  const glued = "CUSTOM_OPENAI_API_KEY=sk-abcCUSTOM_OPENAI_BASE_URL=https://dash/api\n";
  const r = parseEnvFile(glued, { knownKeys: KNOWN });
  check(
    "值里粘进下一个已知变量（无换行）被拦住并点名该变量",
    r.problems.some((p) => p.includes("CUSTOM_OPENAI_BASE_URL") && p.includes("CUSTOM_OPENAI_API_KEY")),
    JSON.stringify(r.problems),
  );

  const rNoTemplate = parseEnvFile(glued);
  check(
    "没有模板上下文时仍能用形态规则识别粘行（带多下划线的大写变量名）",
    rNoTemplate.problems.some((p) => p.includes("CUSTOM_OPENAI_BASE_URL")),
    JSON.stringify(rNoTemplate.problems),
  );
}

// ── base64 结尾 = / URL 查询参数不误报 ──────────────────────────────
{
  const r = parseEnvFile(
    "SMTP_PASS=QWEASD123Zsdf==\nCUSTOM_OPENAI_BASE_URL=https://x.test/v1?MODELS=a&FOO=bar\n",
    { knownKeys: KNOWN },
  );
  check(
    "base64 结尾 = 与 URL 查询参数不触发粘行误报",
    r.problems.length === 0,
    JSON.stringify(r.problems),
  );
}

// ── 重复定义 ────────────────────────────────────────────────────────
{
  const r = parseEnvFile("SMTP_USER=a@qq.com\nSMTP_USER=b@qq.com\n", { knownKeys: KNOWN });
  check(
    "重复 key 被拦住并指出首次出现行号",
    r.problems.some((p) => p.includes("重复定义 SMTP_USER") && p.includes("第 1 行")),
    JSON.stringify(r.problems),
  );
  check("重复 key 保留最后一次值（与 dotenv 覆盖行为一致）", r.entries.SMTP_USER === "b@qq.com");
}

// ── 非法行 / 注释 / 空值告警 ────────────────────────────────────────
{
  const r = parseEnvFile("# c\n\nexport SMTP_USER=a@qq.com\nSMTP_PASS=\nnot a pair\n", {
    knownKeys: KNOWN,
  });
  check("export 前缀可解析", r.entries.SMTP_USER === "a@qq.com", JSON.stringify(r.entries));
  check(
    "非法行报错并带行号",
    r.problems.some((p) => p.includes("第 5 行")),
    JSON.stringify(r.problems),
  );
  check(
    "已知变量空值给出告警而非错误",
    r.warnings.some((w) => w.includes("SMTP_PASS")),
    JSON.stringify(r.warnings),
  );
}

// ── 键名提取 / BOM / CRLF ───────────────────────────────────────────
{
  const raw = "\uFEFF# c\r\nSMTP_USER=a@qq.com\r\nSMTP_PASS=bb\r\n";
  const r = parseEnvFile(raw, { knownKeys: KNOWN });
  check("BOM 与 CRLF 换行不影响解析", r.problems.length === 0 && r.entries.SMTP_USER === "a@qq.com", JSON.stringify(r.problems));
  check(
    "extractEnvKeys 提取全部声明键名（含注释与空行跳过）",
    JSON.stringify(extractEnvKeys(raw)) === JSON.stringify(["SMTP_USER", "SMTP_PASS"]),
    JSON.stringify(extractEnvKeys(raw)),
  );
}
