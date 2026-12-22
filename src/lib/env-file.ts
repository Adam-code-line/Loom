/**
 * `.env` 文件的静态格式校验（docs/06-工程与基础设施/部署规范化与自动化方案.md §4.10）。
 *
 * 只做纯文本层检查，不读 process.env、不打印值：
 *   - 每行必须是合法的 `KEY=VALUE`（允许注释与空行，兼容 `export `）；
 *   - 文件最后一行必须有结尾换行（2026-12-22 线上 401 事故的直接原因：
 *     追加 key 时缺换行，两行粘成一行）；
 *   - 一行里疑似粘进下一个变量的 `KEY=`；
 *   - 重复定义同一个 key。
 *
 * 必需项校验由 `scripts/check-env.ts` 复用 `src/lib/env.ts` 的 `assertEnv()`，这里不重复一套口径。
 */

export interface EnvFileCheckOptions {
  /** 模板里出现过的全部变量名：用于识别"值里粘进了下一个变量"（如 CUSTOM_OPENAI_*）。 */
  knownKeys?: ReadonlySet<string>;
}

export interface EnvFileCheckResult {
  /** 解析出的有效键值对（重复 key 保留最后一次，与 dotenv 行为一致）。 */
  entries: Record<string, string>;
  problems: string[];
  warnings: string[];
}

/**
 * 粘行特征：
 *   A. 值里出现已知变量名 + `=`（与模板变量名集合比对的精确判定，base64 结尾的 `=` 不会误报）；
 *   B. 没有模板上下文时退回形态判定：带 ≥2 个下划线的全大写名 + `=`（如 CUSTOM_OPENAI_BASE_URL=）。
 */
function detectGluedKey(value: string, knownKeys?: ReadonlySet<string>): string | null {
  const re = /([A-Z][A-Z0-9_]{2,})=/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(value))) {
    const candidate = m[1];
    if (knownKeys?.has(candidate)) return candidate;
    if (!knownKeys && (candidate.match(/_/g) ?? []).length >= 2) return candidate;
  }
  return null;
}

/** 提取文件里声明的变量名（供 CLI 组装 knownKeys，不做任何值检查）。 */
export function extractEnvKeys(raw: string): string[] {
  const keys: string[] = [];
  for (const line of raw.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/);
    if (m) keys.push(m[1]);
  }
  return keys;
}

export function parseEnvFile(raw: string, options: EnvFileCheckOptions = {}): EnvFileCheckResult {
  const problems: string[] = [];
  const warnings: string[] = [];
  const entries: Record<string, string> = {};
  const seen = new Map<string, number>();
  const normalized = raw.replace(/^\uFEFF/, "");

  if (normalized.length > 0 && !normalized.endsWith("\n")) {
    problems.push(
      "文件最后一行缺少结尾换行：手工追加下一个变量时极易与上一行粘成一行（见 2026-12-22 线上 401 事故）",
    );
  }

  const lines = normalized.split(/\r?\n/);
  // 结尾换行会 split 出一个空尾行，不影响解析
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const line = lines[i];
    if (line.trim() === "" || /^\s*#/.test(line)) continue;

    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m) {
      problems.push(`第 ${lineNo} 行不是合法的 KEY=VALUE（只允许字母/数字/下划线键名，不支持多行值与行尾杂项）`);
      continue;
    }

    const key = m[1];
    const value = m[2];

    if (seen.has(key)) {
      problems.push(`第 ${lineNo} 行重复定义 ${key}（首次出现在第 ${seen.get(key)} 行，后者会覆盖前者）`);
    } else {
      seen.set(key, lineNo);
    }
    entries[key] = value;

    const glued = detectGluedKey(value, options.knownKeys);
    if (glued) {
      problems.push(
        `第 ${lineNo} 行 ${key} 的值里疑似粘进了下一个变量 ${glued}=（检查值末尾是否缺少换行/空格）`,
      );
    }

    if (value.length === 0 && options.knownKeys?.has(key)) {
      warnings.push(`第 ${lineNo} 行 ${key} 的值为空（若为生产必需项，将被启动期校验拒绝）`);
    }
  }

  return { entries, problems, warnings };
}
