/**
 * API 路由的公共外壳。
 *
 * 存在的意义只有一个：让每个 route.ts 不必重复写 try/catch，
 * 同时保证**任何**异常都以 JSON 形式返回。
 *
 * 为什么强调 JSON：Next 在 route handler 抛出未捕获异常时会返回一个 HTML 错误页，
 * 而前端是用 `res.ok` + `res.json()` 消费的——拿到 HTML 会在 `res.json()` 处再抛一次，
 * 报错信息变成 "Unexpected token '<'"，完全掩盖真实原因。统一兜在这里可以避免。
 */

/** 带 status 的业务异常：route() 外壳映射成对应状态码。定义挪到 session.ts（鉴权链主用）。 */
export { HttpError } from "@/lib/session";
import { HttpError } from "@/lib/session";

export function jsonError(message: string, status = 400): Response {
  return Response.json({ error: message }, { status });
}

/** 读取并校验 JSON 请求体；不是合法 JSON 时返回 null，由调用方决定报什么错。 */
export async function readJson(req: Request): Promise<unknown | null> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

/**
 * 包装 route handler：捕获异常 → 打日志 → 返回 JSON 错误。
 * 泛型只约束"参数原样透传"，不改变 Next 对导出签名的推断。
 */
export function route<A extends unknown[]>(
  handler: (...args: A) => Promise<Response>,
): (...args: A) => Promise<Response> {
  return async (...args: A): Promise<Response> => {
    try {
      return await handler(...args);
    } catch (e) {
      // 带 status 的业务异常（未登录 401 / 归属不存在 404 / 限流 429……）
      // 直接映射状态码，不落 500——500 会误导调用方去查"服务端坏了"。
      if (e instanceof HttpError) {
        return Response.json({ error: e.message }, { status: e.status });
      }
      const message = e instanceof Error ? e.message : String(e);
      /**
       * 除了 message 还要打 code / meta。
       *
       * Prisma 的错误把最关键的信息放在这两个字段里：P2002（唯一约束冲突）
       * 的**冲突字段**在 meta.target，错误码在 code。而 message 常常只是一句
       * "Unique constraint failed on the (not available)"——不知道是哪个表、
       * 哪个约束，根本没法定位。
       *
       * 只打 message 的那版让我们在一次 P2002 上查了很久：翻遍并发、StrictMode、
       * 残留唯一约束，全都靠猜，因为日志里就是没有那两个字段。
       */
      const { code, meta } = (e ?? {}) as { code?: string; meta?: unknown };
      // eslint-disable-next-line no-console
      console.error(
        "[loom] API 错误：",
        code ? `[${code}]` : "[无 code]",
        meta ? JSON.stringify(meta) : "[无 meta]",
        "\n",
        message,
      );
      return Response.json({ error: message }, { status: 500 });
    }
  };
}
