# 块解析缓存

> 范围：`src/lib/chat/blocks-parser.ts` 里的 `BLOCK_CACHE`，以及它和渲染层、`patch`（就地编辑）的协作。
> 相关：`src/lib/artifacts/store.ts`（工件缓存，另一套）、`src/lib/db-mappers.ts`（块索引，派生数据）。

## 0. 一句话

流式输出时 `parseBlocks` 每个 delta 都要跑一遍，但**只有正在增长的那个块会变**。缓存的作用不只是省 CPU——它让已定型的块**保持同一个对象引用**，从而 `React.memo` 能跳过它们，整条消息里只有最后一个块在真正渲染。

---

## 1. 系统里有三层"缓存"，别混为一谈

| 层 | 位置 | 缓存什么 | 失效方式 |
| --- | --- | --- | --- |
| 块解析缓存 | `blocks-parser.ts` 的 `BLOCK_CACHE` | 字符串 → `Block[]`（纯函数结果） | 原文变了就 miss；触顶淘汰 |
| 工件缓存 | `store.ts` 的模块级 `cache` | 工件对象（**用户数据**） | `emit()` 通知订阅者；400ms 防抖写库 |
| 块索引 | 数据库 block 表 | `deriveBlockRows(content)` 的派生行 | 可重建（content 才是事实来源） |

关键区别：第一层装的是**纯函数的计算结果**，第二层装的是**用户数据**。所以第一层可以跨消息、跨 SSR 请求共享（同样的输入必然同样的输出，不会串数据），第二层不行——`store.ts` 开头那条"服务端写入会把 A 用户的工件泄漏给 B 用户"的警告就是讲这个。

---

## 2. 块解析缓存

### 2.1 触发：读时填充（read-through），不是"块完成后回调"

解析器**不知道**块"写完了"。它只知道当前文本里这段围栏长什么样。所以缓存发生在"每帧扫到一个围栏"的时刻：

```
每个 delta 到达
  → setMessages 只替换当前那条 assistant 消息（其余消息对象引用不变）
  → MessageBubble 的 useMemo([content, streaming]) 重跑 parseBlocks
  → 正则扫出所有围栏，逐个调 reuseFence / reuseMarkdown
  → 查 Map：raw 相同？命中返回旧对象 / 否则解析并写入
```

"定型"是**隐含在 raw 不再变化里**的，不是事件驱动的。这样写的好处是天然幂等——写多少次结果都一样，不需要检测"围栏闭合"这个事件。

### 2.2 key：消息 id + 起始偏移 + kind

```
${messageId}|md:${at}          markdown 块
${messageId}|fence:${at}:${kind}  围栏块
```

- **偏移**是块在这条消息 `content` 里的字符下标。用它而不是内容哈希：流式只会追加，偏移天然稳定；且正在增长的块每帧覆盖自己那一项，条目数不会随帧数膨胀。
- **消息 id** 用来分桶，因为**偏移只在单条消息内唯一**——消息 A 和消息 B 都可以有"偏移 0 的 markdown 块"，不分桶它们会互相覆盖。
- 命中闸门是 `hit.raw === body` 逐字比对。所以撞 key 最坏只是 miss、重新解析，**不会拿错块**。

不传 `messageId` 的调用（`db-mappers` 建索引、回归脚本）退化进公共桶 `""`，行为与分桶前一致。

### 2.3 三类块的缓存行为

| 块 | 缓存行为 |
| --- | --- |
| 围栏块，解析成功 | 缓存 `Block` |
| 围栏块，**解析失败** | 缓存 `null`（负缓存，否则每帧对同一段非法 JSON 反复 parse） |
| markdown 块 | 总是缓存（只是包一层，无解析成本） |
| pending（围栏未闭合） | **不缓存**，每帧新建；但 id 用偏移生成所以 key 稳定 |

### 2.4 淘汰：触顶删最旧 60 条，不是全清

上限 300（`BLOCK_CACHE_MAX`），触顶删最旧 60 条（`BLOCK_CACHE_EVICT`）。写入前先 `delete` 再 `set`，让"正在增长的块"始终排在最前、不被淘汰。

### 2.5 一个固有代价

用偏移做 key 是"用偏移换 id 跨帧稳定"的另一面：**就地编辑若改变了 JSON 长度，后面所有块的偏移都会平移** → 它们的 key 全变 → 全部 miss 重新解析一次。这是设计上已接受的成本（`patchBlockContent` 就是按偏移换段的）。

---

## 3. 缓存与渲染如何协作

引用稳定是整条链的枢纽：

```
BLOCK_CACHE 命中 → Block 对象引用不变
  → MessageBubble 的 blocks 数组里该项引用不变
  → <ChatBlock key={b.id}> 传给 BlockScheduler 的 block prop 不变
  → BlockScheduler 的 memo 命中 → 跳过渲染
```

配套的两个稳定性保证：
- 块 id 由偏移生成（`blk_<kind>_<offset>`），不尊重 LLM 自带的 id——否则每帧解析都可能产生新 id，React key 漂移、块被反复卸载重挂。
- pending 块的 id 同样用偏移生成，骨架屏不会每帧重挂。

---

## 4. 就地编辑（patch）：缓存唯一真正的主战场

流式期间其实**不会**发生跨消息撞 key（同时只有一条消息在解析，历史消息的 `useMemo` 直接命中）。缓存真正被依赖的场景是**就地编辑**：改一个块 → 整条消息重解析，此时其余块能否命中缓存，决定了它们是"完全不重渲染"还是"全部重新 JSON.parse + Zod + 重渲染"。

完整链路：

```
1. ChatPanel 建 blockCtx：{ ask, canAsk, patch: no-op, canPatch: false }
       ↑ 它不知道消息，所以 patch 在这里是空的

2. MessageBubble 包 MessageBlockContext，把 messageId 绑进闭包
       patch: (blockId, props) => onPatchBlock?.(messageId, blockId, props)
       ↑ 块 id 的偏移是消息内的，两条消息可能有同样的 blk_chart_0
         只有气泡知道自己在哪条消息里，所以由这一层补

3. ChatBlock 渲染块 + 操作条（有 schema 才给编辑入口）

4. BlockEditor：表单从 BlockSpec 的 Zod schema 派生（zodToFields + FieldControl）
   草稿 state + 显式保存（逐字保存 = 每敲一键一次 POST + 半截 JSON 进历史）
   保存时提交整份草稿而非增量字段（块是整体，部分更新会留下错位）

5. ctx.patch(block.id, draft) → onPatchBlock(messageId, blockId, props)

6. ChatPanel.patchBlock：
   ref 读消息 → parseBlocks(content, { messageId }) 找到块
   → patchBlockContent 按偏移替换那一段（props 合并、保留空行、JSON 坏了原样返回）
   → editMessageContent(messageId, next)

7. content 变 → MessageBubble 的 useMemo 重跑 parseBlocks
   → 被改的块 miss 重解析；其余块命中缓存、引用不变 → 只有那一个块重渲染

8. content 变 → 自动保存 POST → 下一轮模型看到的也是改后的值
```

第 7 步是缓存价值的具体体现：**改一个块不应该让同消息的其它块重新渲染**。

---

## 5. 这次改了什么、为什么

### 5.1 淘汰策略：`clear()` 全清 → 删最旧 60 条

**理由**：注意偏移不同的块**不会**互相覆盖，所以缓存条目数约等于"已解析过的块总数"，不是"当前消息的块数"。长对话滚到几百个块就会触顶——那一刻正在流式的那条消息里，所有已定型块会在**同一帧集体 miss**，一帧之内把整条消息的围栏全部重新 `JSON.parse` + Zod。这是流式过程中唯一可能造成可感知卡顿的点。

改为淘汰一批，只让最老的（多半已滚出视口的历史消息）让位，正在用的不受影响。同时写入前先删再插，保证正在增长的块不被淘汰。

### 5.2 `onPatchBlock` 引用稳定

**理由**：这是一处**已声明但未实现的意图**。原代码：

```ts
// 只依赖 messages 与稳定的 setter：若依赖整个 stream 对象，
// 它每次渲染都是新引用，会让 MessageBubble 的 memo 全部失效。
[stream.messages, stream.editMessageContent],
```

注释防住了"依赖整个 stream 对象"，却没防住 `stream.messages` 本身——**每个 delta 都产生新数组**，于是 `patchBlock` 每次渲染都是新引用，而它正是传给 `MessageBubble` 的 `onPatchBlock`。结果是 `MessageBubble` 的 memo 全部失效，几十条历史气泡每帧都要重新渲染一遍。

改法：messages 走 ref 读取，依赖只剩稳定的 setter。memo 这才按注释的意图生效。

（影响层级有限：内部 `useMemo` 仍会拦住 `parseBlocks`，`ChatBlock` / `BlockScheduler` 的 memo 也会拦住富组件渲染。所以不是灾难，只是每帧对每条历史气泡做一次浅层 diff，消息越多越明显。）

### 5.3 key 加 messageId 分桶

**理由**：语义修正，收益是三条里最小的。

它只影响"重新解析一条已解析过的消息"的时机：就地编辑历史消息、切换对话再切回来、`done` 翻转。这些都是**一次性**的重解析，几毫秒。

之所以顺带做：改动只有几行，且"偏移只在消息内唯一"这个事实让分桶才是语义正确的写法——不传时退化成公共桶，不破坏任何现有调用点。

### 5.4 收益排序（诚实版）

| 改动 | 收益 |
| --- | --- |
| 淘汰策略 | **最大**：消除长对话里的一次性卡顿 |
| `onPatchBlock` 引用 | **中等**：让已写的 memo 真正生效 |
| key 分桶 | **最小**：只省几毫秒的一次性重解析 |

不要把分桶当成主要收益——它解决的是正确性语义，不是性能瓶颈。

---

## 6. 明确不做的事

- **不引入 TanStack Query。** 它管的是异步服务端状态（失效、重取、去重、竞态），而块解析是同步纯函数——没有网络、没有失效、"同样的输入必然同样的输出"。硬套有两个后果：`parseBlocks` 得变成 hook，而它有三个非 React 调用点（`db-mappers` 建索引、`patchBlock` 回调、回归脚本）会全部崩；更糟的是 Query 的 key 粒度只能取 `[messageId, content]`，**流式时 content 每帧都变 → 每帧一条新缓存**，既完全失效又内存膨胀，还把"引用稳定 → memo 命中"这条链彻底打断。

  它是**负收益**，不是"没必要"。Query 在这个项目里真正对口的是对话列表 `/api/conversations` 的重复拉取，不是块解析。

- **不做增量解析**（只扫新增 delta）。理论最优，但围栏可能横跨多个 delta，还要处理 pending 与不支持 kind 的回退，复杂度陡增。现在是"每帧重扫（正则，O(n) 常数极小）+ 缓存解析（贵的那部分）"，这个取舍是对的。

- **不给工具块下发结构化帧**来省掉序列化/反序列化。工具产出的块在服务端已用 `tool.parameters.safeParse` 校验过，前端又 `JSON.parse` + Zod 一遍，看着像重复劳动。但缓存已让定型块**只解析一次**，省下的只是一次性开销，却要把 NDJSON 协议从纯文本扩成"文本 + 结构化"。收益 < 风险。

- **不引入 LRU 库。** `Map` 有插入顺序，淘汰最旧 N 条几行就够；为 300 条上限的缓存加依赖不划算。

---

## 7. 什么时候该再改

| 信号 | 该做什么 |
| --- | --- |
| 需要跨会话保留解析结果（刷新后不想重解析历史） | 上 IndexedDB + 真正的 LRU 库，那时值得加依赖 |
| 300 上限频繁触顶（长对话实测） | 调大上限，或按**对话 id** 再分一层桶 |
| 出现多用户 / 服务端渲染压力 | 重新评估模块级缓存——现在是纯函数所以共享安全，若哪天缓存里装了用户数据，性质就变了（参照 `store.ts` 的警告） |
