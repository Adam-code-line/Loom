import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { WIKI_INDEX_LIMITS } from "../src/lib/wiki/limits";

describe("Wiki 取数上限单一来源", () => {
  it("所有上限都是正数，并由 limits.ts 统一命名", () => {
    for (const value of Object.values(WIKI_INDEX_LIMITS)) {
      expect(value).toBeGreaterThan(0);
    }
  });

  it("wiki 目录不再散落 200/500/1000/2000 的取数上限", () => {
    const offenders: string[] = [];
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return walk(path);
        return /\.tsx?$/.test(entry.name) ? [path] : [];
      });
    for (const file of walk("src/lib/wiki")) {
      if (file.endsWith("limits.ts")) continue;
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (/take:\s*(200|500|1000|2000)\b/.test(line)) {
            offenders.push(`${file}:${index + 1}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });

  it("首页取数返回 truncated，而不是把截断数组当总数", () => {
    const source = readFileSync("src/lib/wiki/load.ts", "utf8");
    expect(source).toContain("const truncated: WikiIndexTruncated");
    expect(source).toContain("docs: docRowsRaw.length");
    expect(source).toContain("truncated,");
  });
});
