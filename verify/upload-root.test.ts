/**
 * 附件根目录契约（docs/06-工程与基础设施/部署规范化与自动化方案.md §4.3）：
 *
 *   npx vitest run verify/upload-root.test.ts
 *
 * LOOM_DATA_DIR 指向跨 release 共享的数据目录；未配置时退回 `<cwd>/data`。
 * 部署切换 release 时附件不丢靠这一条。
 */
import path from "node:path";

import { check, withEnv } from "./_harness";
import { uploadRoot } from "../src/lib/documents/attachments";

check(
  "未配置 LOOM_DATA_DIR 时附件目录为 <cwd>/data/uploads",
  withEnv({ LOOM_DATA_DIR: undefined }, () =>
    uploadRoot() === path.join(process.cwd(), "data", "uploads"),
  ),
  uploadRoot(),
);

check(
  "配置 LOOM_DATA_DIR 时附件目录为 <LOOM_DATA_DIR>/uploads",
  withEnv({ LOOM_DATA_DIR: "/opt/loom/shared/data" }, () =>
    uploadRoot() === path.join(path.resolve("/opt/loom/shared/data"), "uploads"),
  ),
  withEnv({ LOOM_DATA_DIR: "/opt/loom/shared/data" }, () => uploadRoot()),
);

check(
  "LOOM_DATA_DIR 为空串时退回默认目录",
  withEnv({ LOOM_DATA_DIR: "  " }, () =>
    uploadRoot() === path.join(process.cwd(), "data", "uploads"),
  ),
  withEnv({ LOOM_DATA_DIR: "  " }, () => uploadRoot()),
);
