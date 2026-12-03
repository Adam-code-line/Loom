---
name: loom-mcp
description: 把 Loom 智库接入 AI 工具的标准流程：前置检查、身份解析、Qoder MCP 连接器注册、端到端验证，或为 Cursor/Claude Desktop 生成配置。当用户说"配置 loom mcp""连接智库""让 Qoder/Cursor 能查我的知识库""loom-mcp"或新克隆项目想启用 MCP 出口时使用。
---

# Loom MCP 接入

## Overview

Loom 自带 MCP 只读服务端（`scripts/mcp-server.ts`，三件套 search_docs / read_doc / list_topics）。
本 skill 把接入收敛成一条标准流程，省去手写配置。方案细节见 `docs/MCP服务端方案.md`。

## 流程（按序执行，每步失败先修复再继续）

### 1. 前置检查

```bash
pnpm db:status
```

- 依赖缺失 → `pnpm install && pnpm db:generate`
- 数据库连不上 → `docker compose up -d` 后重查
- 不需要 Web 服务在跑（MCP 直连库）

### 2. 解析身份并生成配置

```bash
node .qoder/skills/loom-mcp/scripts/mcp-config.mjs          # 列出用户
node .qoder/skills/loom-mcp/scripts/mcp-config.mjs <邮箱>   # 生成三客户端配置
```

- 只有一个用户 → 直接用；多个 → 问用户选哪个邮箱（不要猜）
- 没有用户 → 让用户先 `pnpm dev` 并打开 `/login` 登录一次
- 脚本输出即配置原文：Qoder 用 `config` 段，Cursor/Claude 用 `mcpServers` 段

### 3A. Qoder 注册（用户在 Qoder 里时走这条）

1. 先查重：`mcp__qoder-settings__manage_app_mcp` action=`list_servers`。
   已有 `loom` 条目 → 用 `get_server` 拿 sourceRevision 后 `update`，不要重复 add。
2. 注册：action=`add`，name=`loom`，scopeKind=`user`，config=脚本输出的 Qoder 段。
3. 确认：`get_server` 看 status=`ready`；工具清单应出现
   `mcp__loom__search_docs` / `mcp__loom__read_doc` / `mcp__loom__list_topics`。

### 3B. Cursor / Claude Desktop（用户点名这两个客户端时走这条）

把脚本输出的 `mcpServers` 段给用户，说明写入位置：
- Cursor：`mcp.json`（设置 → MCP）
- Claude Desktop：`claude_desktop_config.json`
- Windows 下客户端报找不到 node → command 换 node 绝对路径（`where node` 可查）

### 4. 端到端验证

```bash
pnpm mcp:smoke
```

全过即接入成功。在 Qoder 里可再实测一轮：调 `mcp__loom__list_topics` 与
`mcp__loom__search_docs`（query 用用户库里真实存在的词），确认返回 JSON。

### 5. 告诉用户怎么用

注册完成后直接自然语言提问即可，例如"查一下我智库里关于 X 的文档"。
`list_topics` 为空是正常的——去 Loom 任务台编译并签收主题页后才有编译知识。

## 硬规矩

- 身份邮箱必须来自用户确认或库中唯一用户，**不要编造**
- 连接器是用户级配置，不往仓库写配置文件、不提交任何含邮箱的文件
- 服务端只读：不要尝试通过 MCP 写库；写入需求回 Loom 站内走提案制

## Resources

- `scripts/mcp-config.mjs`：身份解析 + 配置生成（已测：列出/生成/查无此人三条路径）
- 仓库内：`docs/MCP服务端方案.md`（设计与偏差）、`scripts/mcp-smoke.ts`（验收）