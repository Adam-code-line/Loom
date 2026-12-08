# Loom 投递扩展（Chrome / Edge，MV3）

把「在哪儿看到内容」和「Loom 在哪儿」接上：右键保存选中文字或整页，
所有内容先落 Inbox 草稿，签收后才进知识库。

## 构建

```powershell
pnpm ext:build
```

产物在 `extension/dist/`（`manifest.json`、`popup.html`、编译后的 `*.js`）。
开发时改完源码重新执行一次即可；`pnpm ext:typecheck` 只做类型检查。

## 安装

1. Chrome / Edge 打开 `chrome://extensions`（Edge 为 `edge://extensions`），开启「开发者模式」；
2. 点「加载已解压的扩展程序」，选择 `extension/dist`；
3. 在 Loom 的「设置 → 令牌」创建一个令牌，勾选 **inbox-write**（建议单独建一个，名字写「浏览器扩展」）；
4. 点扩展图标 → 展开「实例与令牌」→ 填 Loom 地址（如 `https://loom.example.com`）与令牌 →
   「保存并授权」；浏览器会询问该域名的访问权限，允许即可。

## 用法

| 动作 | 请求 | 说明 |
| --- | --- | --- |
| 右键选中文字 →「保存选中文字到 Loom」 | `POST /api/external/inbox` | 正文投递；页面 URL 作为出处，同一页面重复保存同一段内容会幂等命中 |
| 右键页面 →「保存当前页面到 Loom」 | `POST /api/external/clip` | 只发 URL，正文由服务端抓取；同一 URL 只生成一份草稿 |
| 点扩展图标 → 填正文/标题/标签 →「存入 Inbox」 | `POST /api/external/inbox` | 手动粘贴与补标题/标签 |
| 弹窗顶部结果卡 | — | 显示最近一次结果；成功时可跳转文档页 |

## 权限与安全

- `contextMenus` / `storage` / `activeTab`：右键菜单、配置存储、读取当前标签页地址；
- **不申请 `<all_urls>`**，不注入 content script，不读页面正文；
- 只在保存配置时申请用户填写的那个实例域名（运行时 host permission）；
- 只调用两个投递端点，不调用搜索/读取；令牌建议只带 `inbox-write`；
- 令牌存 `chrome.storage.local`，撤销令牌后请求立即 401；弹窗可「清除配置」。

## 目录

```
extension/
  manifest.json     # MV3 清单（源码，构建时复制到 dist）
  popup.html        # 弹窗（内联样式，无外部资源）
  src/
    background.ts   # 右键菜单与投递
    popup.ts        # 配置、手动投递、结果展示
    config.ts       # 配置存取 / 域名授权 / 请求壳
    chrome.d.ts     # 最小 Chrome API 类型声明
  build.mjs         # 清空 dist 并复制静态文件
  tsconfig.json     # 独立于 Next 的编译配置
```
