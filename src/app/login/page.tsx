import { Suspense } from "react";

import { LoginForm } from "./LoginForm";

/**
 * /login —— 邮箱魔法链接登录页。
 *
 * deliberately 简单：没有密码、没有第三方按钮（将来加 GitHub 登录时
 * 这里加一个按钮位）。链接发出去后的状态是"去邮箱点链接"，
 * 开发环境未配置发信时链接在**服务端终端日志**里（LoginForm 有提示文案）。
 */
export const metadata = { title: "登录 · Loom" };

export default function LoginPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4">
      <Suspense fallback={null}>
        <LoginForm />
      </Suspense>
    </main>
  );
}
