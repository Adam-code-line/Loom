/**
 * 对话页文档侧栏的纯函数契约：
 *
 *   - input-inject：注入总线（订阅/触发/退订、nonce 递增）与
 *     insertTextInto（按光标插入、边界补行、光标落点）；
 *   - doc-cite：引用草稿构造（整份 / 段落引用 / 围栏块原文）。
 *
 * 组件层（侧栏接线、拖拽把手）行为由这些纯函数 + 既有 draft 通道共同
 * 保证；这里锁的是照不到 DOM 的那部分逻辑。
 */
import { check } from "./_harness";
import {
  emitDocRefAttach,
  emitInputInject,
  insertTextInto,
  subscribeInputInject,
} from "@/lib/chat/input-inject";
import { buildDocCiteDraft } from "@/lib/chat/doc-cite";

/* ---------- 注入总线 ---------- */

{
  const received: Array<{ text: string; nonce: number }> = [];
  const unsubscribe = subscribeInputInject((inject) => received.push(inject));
  emitInputInject("第一条");
  emitInputInject("第二条");
  unsubscribe();
  emitInputInject("退订后不应收到");
  check(
    "注入总线：订阅期间每条事件都送达",
    received.length === 2 &&
      received[0].text === "第一条" &&
      received[1].text === "第二条",
    `实际收到 ${received.length} 条：${received.map((r) => r.text).join(",")}`,
  );
  check(
    "注入总线：nonce 单调递增（同文案连点两次也各注入一次）",
    received[1].nonce > received[0].nonce,
    `nonce：${received[0].nonce} → ${received[1].nonce}`,
  );
}

{
  const received: number[] = [];
  const unsubscribe = subscribeInputInject((inject) => received.push(inject.nonce));
  unsubscribe();
  emitInputInject("退订后");
  check("注入总线：退订后不再收到事件", received.length === 0);
}

{
  const received: Array<{ text: string; docRef?: { id: string; title: string; mode: string }; nonce: number }> = [];
  const unsubscribe = subscribeInputInject((inject) => received.push(inject));
  emitDocRefAttach({ id: "d1", title: "部署手册", mode: "full" });
  emitDocRefAttach({ id: "d2", title: "架构说明", mode: "reference" });
  unsubscribe();
  check(
    "注入总线：文档引用事件带 docRef 且文本为空",
    received.length === 2 &&
      received[0].text === "" &&
      received[0].docRef?.id === "d1" &&
      received[0].docRef.mode === "full" &&
      received[1].docRef?.mode === "reference",
    JSON.stringify(received),
  );
  check(
    "注入总线：文档引用事件同样递增 nonce",
    received[1].nonce > received[0].nonce,
    `${received[0].nonce} → ${received[1].nonce}`,
  );
}

/* ---------- insertTextInto ---------- */

{
  const { value, caret } = insertTextInto("", "插入内容", 0);
  check(
    "insertTextInto：空输入框插入，光标落在插入文本末尾",
    value === "插入内容" && caret === "插入内容".length,
    `value=${JSON.stringify(value)}, caret=${caret}`,
  );
}

{
  // 正文贴着正文：中间补空行，别挤成一行。
  const { value } = insertTextInto("我的问题", "（引用文档《X》）", 3);
  check(
    "insertTextInto：插在正文中间时两侧补空行",
    value === `我的问\n\n（引用文档《X》）\n\n题`,
    `value=${JSON.stringify(value)}`,
  );
}

{
  // 前面已有换行：只补齐到空行，不重复堆换行。
  const { value } = insertTextInto("前文\n", "引用段", 4);
  check(
    "insertTextInto：前方紧邻单个换行时补成空行",
    value === `前文\n\n引用段`,
    `value=${JSON.stringify(value)}`,
  );
}

{
  // 前面已是空行：不补。
  const { value } = insertTextInto("前文\n\n", "引用段", 5);
  check(
    "insertTextInto：前方已是空行则原样插入",
    value === `前文\n\n引用段`,
    `value=${JSON.stringify(value)}`,
  );
}

{
  // 末尾插入：光标应停在插入文本之后（继续打字不撕裂内容）。
  const insertion = "请结合文档《X》回答我的问题：";
  const { value, caret } = insertTextInto("已有草稿", insertion, 4);
  check(
    "insertTextInto：末尾插入时光标在插入文本末尾",
    value === `已有草稿\n\n${insertion}` && caret === value.length,
    `value=${JSON.stringify(value)}, caret=${caret}`,
  );
}

/* ---------- 引用草稿 ---------- */

check(
  "引用草稿：不选块时只给文档级引用语",
  buildDocCiteDraft("部署手册") === "请结合文档《部署手册》回答我的问题：",
  buildDocCiteDraft("部署手册"),
);

check(
  "引用草稿：空标题兜底为未命名文档",
  buildDocCiteDraft("  ") === "请结合文档《未命名文档》回答我的问题：",
  buildDocCiteDraft("  "),
);

{
  const draft = buildDocCiteDraft("部署手册", "第一步：装依赖\n第二步：起服务");
  check(
    "引用草稿：普通段落逐行加引用前缀，留问题位",
    draft ===
      "请结合文档《部署手册》中的这段内容回答：\n\n> 第一步：装依赖\n> 第二步：起服务\n\n我的问题：",
    JSON.stringify(draft),
  );
}

{
  // 含围栏的块不进引用块（> ``` 不是合法 markdown），原文整段保真。
  const block = "```chart\n{\"type\":\"bar\"}\n```";
  const draft = buildDocCiteDraft("部署手册", block);
  check(
    "引用草稿：围栏块原文整段引用，不做 > 前缀",
    draft.includes("```chart") && !draft.includes("> ```"),
    JSON.stringify(draft),
  );
}
