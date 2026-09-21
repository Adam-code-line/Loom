import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,

  // D:\code 下还有一个 pnpm-lock.yaml，Next 会据此把 workspace root 推断成 D:\code，
  // 导致 outputFileTracing 从错误的根开始扫描（产物里可能夹带无关文件、也可能漏掉依赖）。
  // 显式锚定到本工程目录，顺便消掉构建时的 warning。
  outputFileTracingRoot: projectRoot,

  images: {
    remotePatterns: [
      { protocol: "https", hostname: "placehold.co" },
      { protocol: "https", hostname: "images.unsplash.com" },
    ],
  },
};

export default nextConfig;
