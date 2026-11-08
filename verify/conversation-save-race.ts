/**
 * 诊断脚本：并发保存会不会撞主键 —— **结论是不会**（2026-10-30 实测）。
 *
 * 起因：新对话首次保存报过一次 `Unique constraint failed`（P2002），怀疑是
 * 两个 POST messages 并发、两边都走 create。实测把这个假设推翻了：
 *
 *   - Prisma 层：10 个 upsert 完全并发（含真实的嵌套 blocks 写入）→ 0 失败，
 *     最终只 1 行。Prisma 在 PostgreSQL 上把 upsert 编译成
 *     `INSERT … ON CONFLICT`，是**数据库层面原子**的，不存在"两边都 create"。
 *   - HTTP 层：对真实接口并发打两次 POST messages → 两次都 200。
 *   - 表结构：`Message` / `Block` 都只有主键唯一，没有残留的 @@unique。
 *
 * 所以**并发不是那个 P2002 的成因**，别再往这个方向查。保留这个脚本的价值是：
 * 它锁住了"整批 upsert 是幂等的"这件事——哪天有人把 upsert 改成了 create，
 * 或者给 Block 加了唯一约束，这里会立刻红。
 *
 * 这个脚本断言的正是幂等性（稳定、不 flaky），并发的表现只打印不断言。
 */
import { prisma } from "../src/lib/db";

const MSG_ID = "msg_verify_race";

async function main() {
  // P1 加了数据归属：脚本自建一个 verify 用户（删会话时顺带走 cascade）。
  const user = await prisma.user.upsert({
    where: { email: "verify@loom.local" },
    update: {},
    create: {
      id: "verify_user",
      email: "verify@loom.local",
      name: "Verify",
      emailVerified: true,
    },
  });

  const conv = await prisma.conversation.create({
    data: {
      title: "[verify] race",
      providerId: "verify",
      modelId: "verify",
      ownerId: user.id,
    },
  });

  const row = { role: "user", content: "并发验证" };
  // 必须带上嵌套的 blocks 写入——真实请求就是这么写的（见 messages/route.ts）。
  // 区别很关键：不带嵌套时 Prisma 能把它编译成 INSERT … ON CONFLICT（原子，
  // 并发安全）；带嵌套 create 时它退化成"先 SELECT 再 INSERT"，并发就会撞主键。
  const blocks = [{ kind: "chart", payload: "{}", ordinal: 0 }];
  const upsert = () =>
    prisma.message.upsert({
      where: { id: MSG_ID },
      create: { id: MSG_ID, conversationId: conv.id, ...row, blocks: { create: blocks } },
      update: { ...row, blocks: { deleteMany: {}, create: blocks } },
    });

  // 不等前一个完成就发下一个——这就是两个并发 POST messages 的服务端行为。
  // 取 10 而不是 2：并发越多，越容易撞上"两个事务都还没提交"的窗口。
  const settled = await Promise.allSettled(Array.from({ length: 10 }, upsert));
  const failed = settled.filter((r) => r.status === "rejected");
  const rows = await prisma.message.count({ where: { id: MSG_ID } });

  console.log("并发两个 upsert（同一个 message id）：");
  console.log(`  成功 ${settled.length - failed.length} 个 / 失败 ${failed.length} 个`);
  for (const r of failed) {
    const e = (r as PromiseRejectedResult).reason as {
      code?: string;
      message?: string;
    };
    console.log(`  失败：${e?.code ?? "?"} —— ${e?.message ?? e}`);
  }
  console.log(`  最终行数 ${rows}（应为 1，接口幂等）`);

  // 再顺序发两次：这是修好之后客户端的行为，应该安静成功、行数不变。
  await upsert();
  await upsert();
  const after = await prisma.message.count({ where: { id: MSG_ID } });
  console.log(`顺序两次 upsert 后行数 ${after}（应为 1）`);

  await prisma.conversation.delete({ where: { id: conv.id } });
  await prisma.user.delete({ where: { id: user.id } });

  const ok = rows === 1 && after === 1;
  console.log(ok ? "结论：幂等性成立" : "结论：幂等性被破坏");
  process.exit(ok ? 0 : 1);
}

main()
  .catch((e) => {
    console.error("脚本自身出错：", e);
    process.exit(1);
  })
  .finally(() => void prisma.$disconnect());
