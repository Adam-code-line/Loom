# Loom 投递扩展（Chrome / Edge，MV3）

把「在哪儿看到内容」和「Loom 在哪儿」接上：右键保存选中文字、整页（服务端抓取）
或在浏览器内提取当前页正文，所有内容先落 Inbox 草稿，签收后才进知识库。

## 构建

```powershell
pnpm ext:build
```

产物在 `extension/dist/`（`manifest.json`、`popup.html`、`Readability.js`、编译后的 `*.js`）。
开发时改完源码重新执行一次即可；`pnpm ext:typecheck` 只做类型检查。

## 安装

1. Chrome / Edge 打开 `chrome://extensions`（Edge 为 `edge://extensions`），开启「开发者模式」；
2. 点「加载已解压的扩展程序」，选择 `extension/dist`；
3. 在 Loom 的「设置 → 令牌」创建一个令牌，勾选 **inbox-write**（建议单独建一个，名字写「浏览器扩展」）；
4. 点扩展图标 → 展开「实例与令牌」→ 填 Loom 地址（如 `https://loom.example.com`）与令牌 →
   「保存并授权」；浏览器会询问该域名的访问权限，允许即可。

> 从旧版升级：改完代码后要在 `chrome://extensions` 点一次「重新加载」，新建的菜单项才会出现。

## 用法

| 动作 | 请求 | 说明 |
| --- | --- | --- |
| 右键选中文字 →「保存选中文字到 Loom」 | `POST /api/external/inbox` | 正文投递；页面 URL 作为出处，同一页面重复保存同一段内容会幂等命中 |
| 右键页面 →「保存当前页面到 Loom」 | `POST /api/external/clip` | 只发 URL，正文由服务端抓取；同一 URL 只生成一份草稿 |
| 右键页面 →「剪藏当前页正文到 Loom」 | `POST /api/external/inbox`（`contentFormat: "html"`） | 在浏览器端用 Readability 提取当前页正文再投递，可剪登录页 / 反爬站点；页面 URL 作为出处与整页幂等键（与服务端剪藏共用）。页内提取为空或失败时自动回退 `/api/external/clip` |
| 点扩展图标 → 填正文/标题/标签 →「存入 Inbox」 | `POST /api/external/inbox` | 手动粘贴与补标题/标签 |
| 弹窗顶部结果卡 | — | 显示最近一次结果；成功时可跳转文档页 |

「剪藏当前页正文到 Loom」限制：只支持 http/https 网页（`chrome://`、`file://`、Chrome 内置 PDF 阅读器直接报错）；
未展开的「阅读更多」与滚动懒加载内容可能缺失；Readability 偶尔误判时可退回「保存选中文字」。

## 权限与安全

- `contextMenus` / `storage` / `activeTab` / `scripting`：右键菜单、配置存储、用户点击时临时访问当前标签页并注入读取脚本；
- **不申请 `<all_urls>`**，不放常驻 content script；只在点「剪藏当前页正文」时用 `activeTab` 临时读取当前页 DOM；
- 注入的 `Readability.js` 与 `extract.js` 都是经典脚本（无 ESM 语法），只把标题与正文 HTML 回传给后台，页面内容当不可信数据；
- 只在保存配置时申请用户填写的那个实例域名（运行时 host permission）；
- 只调用两个投递端点，不调用搜索/读取；令牌建议只带 `inbox-write`；
- 令牌存 `chrome.storage.local`，撤销令牌后请求立即 401；弹窗可「清除配置」。

## 目录

```
extension/
  manifest.json     # MV3 清单（源码，构建时复制到 dist）
  popup.html        # 弹窗（内联样式，无外部资源）
  src/
    background.ts   # 右键菜单与投递（含页内提取与回退）
    extract.ts      # 注入页面的正文提取脚本（经典脚本，无 import/export）
    popup.ts        # 配置、手动投递、结果展示
    config.ts       # 配置存取 / 域名授权 / 请求壳
    chrome.d.ts     # 最小 Chrome API 类型声明
  build.mjs         # 清空 dist 并复制静态文件与 node_modules 的 Readability.js
  tsconfig.json     # 独立于 Next 的编译配置
```
