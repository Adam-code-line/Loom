/**
 * 显式 [[双链]]（智库实施方案 P3，拍板③：自实现词法，几十行，零新依赖）。
 *
 * 语法（边界规则参考 remark-wiki-link，但不整包引入）：
 *   [[页]]            链到标题为「页」的文档
 *   [[页|别名]]       显示别名
 *   [[页#标题]]       锚点到页内小节（v1 只携带不解析，展示时忽略）
 *   [[页#节|别名]]    组合
 *
 * 两条硬规矩：
 *   1. **与块围栏 ``` 共存**：围栏里（含行内代码）的 [[ ]] 是代码不是链接——
 *      正文里贴一段含 [[ ]] 的示例不该被吃进链接图（测试锁死）；
 *   2. 解析产物只认标题不认 id：id 是落库时解析的（links-sync），
 *      渲染时解析（标题→id 映射）——标题是双链的用户语言。
 *
 * 本文件是纯函数（解析 / 渲染预处理），verify 直测；DB 侧在 links-sync.ts。
 */

export interface WikiLinkRef {
  /** 目标标题（已剥 anchor；两侧空白压缩）。 */
  target: string;
  /** `#锚点`（不含 #，无则 undefined）。 */
  anchor?: string;
  /** `|别名`（无则 undefined，渲染时回落 target）。 */
  alias?: string;
}

const FENCE_RE = /^\s{0,3}(```+|~~~+)/;

/**
 * 提取 content 里全部 wiki 链接（围栏与行内代码感知）。
 * 按 target 去重（首次出现位置为准、保序）——派生表与图谱都只要唯一目标。
 */
export function parseWikiLinks(content: string): WikiLinkRef[] {
  const refs: WikiLinkRef[] = [];
  const seen = new Set<string>();

  let inFence = false;
  let fenceMarker = "";
  for (const line of content.split("\n")) {
    if (inFence) {
      // 闭合围栏：同样前缀（``` 对 ```）才算出。
      if (line.trim().startsWith(fenceMarker)) inFence = false;
      continue;
    }
    const open = line.match(FENCE_RE);
    if (open) {
      inFence = true;
      fenceMarker = open[1];
      continue;
    }
    scanLineLinks(line, (ref) => {
      if (ref.target && !seen.has(ref.target)) {
        seen.add(ref.target);
        refs.push(ref);
      }
    });
  }
  return refs;
}

/** 逐字符扫一行（跳过行内代码 span），命中 [[ ]] 就回调。 */
function scanLineLinks(line: string, onMatch: (ref: WikiLinkRef) => void): void {
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === "`") {
      // 行内代码：跳过等长反引号 run 之间的一切。
      let run = 1;
      while (line[i + run] === "`") run += 1;
      const close = line.indexOf("`".repeat(run), i + run);
      if (close === -1) {
        i = line.length; // 未闭合：剩余都当代码
        continue;
      }
      i = close + run;
      continue;
    }
    if (ch === "[" && line[i + 1] === "[") {
      const close = line.indexOf("]]", i + 2);
      if (close !== -1) {
        onMatch(parseLinkInner(line.slice(i + 2, close)));
        i = close + 2;
        continue;
      }
    }
    i += 1;
  }
}

/** `目标#锚|别名` → 结构化。目标空白压缩，空目标无效返回占位（调用方过滤）。 */
function parseLinkInner(inner: string): WikiLinkRef {
  const [rawTarget, alias] = splitOnce(inner, "|");
  const [rawPage, anchor] = splitOnce(rawTarget, "#");
  return {
    target: rawPage.replace(/\s+/g, " ").trim(),
    anchor: anchor?.trim() || undefined,
    alias: alias?.trim() || undefined,
  };
}

function splitOnce(s: string, sep: string): [string, string?] {
  const idx = s.indexOf(sep);
  return idx === -1 ? [s] : [s.slice(0, idx), s.slice(idx + sep.length)];
}

/**
 * 渲染预处理：把 `[[…]]` 换成标准 markdown 链接，交给既有 react-markdown 管线
 * （零新组件、零 XSS 面）。resolve 返回文档 id（已解析）或 null（ghost）：
 *   已解析 → `[别名](/docs/<id> "锚点提示")`（内部链接，a 渲染器识别 /docs/ 前缀上双链样式）
 *   未解析 → `[别名](/docs?q=<标题>)`（点击=去文档区搜这个标题，ghost 样式）
 * 围栏 / 行内代码原样保留。没有映射（对话区）时 resolve 恒 null——chat 里
 * [[ ]] 会变成 ghost 链接而不是原文，这也是诚实的（链接语义可见）。
 */
export function renderWikiLinks(
  content: string,
  resolve: (target: string) => string | null,
): string {
  let inFence = false;
  let fenceMarker = "";
  return content
    .split("\n")
    .map((line) => {
      if (inFence) {
        if (line.trim().startsWith(fenceMarker)) inFence = false;
        return line;
      }
      const open = line.match(FENCE_RE);
      if (open) {
        inFence = true;
        fenceMarker = open[1];
        return line;
      }
      return replaceLineLinks(line, resolve);
    })
    .join("\n");
}

function replaceLineLinks(
  line: string,
  resolve: (target: string) => string | null,
): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === "`") {
      let run = 1;
      while (line[i + run] === "`") run += 1;
      const close = line.indexOf("`".repeat(run), i + run);
      if (close === -1) {
        out += line.slice(i);
        return out;
      }
      out += line.slice(i, close + run);
      i = close + run;
      continue;
    }
    if (ch === "[" && line[i + 1] === "[") {
      const close = line.indexOf("]]", i + 2);
      if (close !== -1) {
        const ref = parseLinkInner(line.slice(i + 2, close));
        out += ref.target ? wikiLinkMarkdown(ref, resolve(ref.target)) : line.slice(i, close + 2);
        i = close + 2;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

function wikiLinkMarkdown(ref: WikiLinkRef, docId: string | null): string {
  const label = escapeMdLink(ref.alias ?? ref.target);
  if (docId) {
    const title = ref.anchor ? `「${ref.target}」的 ${ref.anchor} 节` : ref.target;
    return `[${label}](/docs/${docId} "${escapeMdTitle(title)}")`;
  }
  return `[${label}](/docs/all?q=${encodeURIComponent(ref.target)} "智库里还没有「${escapeMdTitle(ref.target)}」")`;
}

/** 链接标签里的 [ ] 会破坏 md 链接语法，换全角（显示差异可忽略）。 */
function escapeMdLink(label: string): string {
  return label.replace(/\[/g, "［").replace(/\]/g, "］");
}

function escapeMdTitle(title: string): string {
  return title.replace(/"/g, "'");
}
