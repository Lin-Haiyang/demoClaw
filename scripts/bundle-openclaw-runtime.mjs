#!/usr/bin/env node
/**
 * 在独立目录安装 openclaw 生产依赖树，供 electron-builder 打入 App。
 * 从开发用 node_modules 复制会缺 hoist 依赖、断链或平台不一致，导致打包后 gateway 秒退 Crashed。
 */
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const openclawPkgPath = join(root, "node_modules", "openclaw", "package.json");
if (!existsSync(openclawPkgPath)) {
  console.error("[bundle-openclaw] 未找到 node_modules/openclaw，请先 npm install");
  process.exit(1);
}
const { version } = JSON.parse(readFileSync(openclawPkgPath, "utf-8"));
const staging = join(root, "build", "openclaw-runtime");

if (existsSync(staging)) {
  rmSync(staging, { recursive: true });
}
mkdirSync(staging, { recursive: true });

writeFileSync(
  join(staging, "package.json"),
  JSON.stringify(
    {
      name: "luClaw-openclaw-runtime",
      version: "0.0.0",
      private: true,
      dependencies: {
        openclaw: version,
      },
    },
    null,
    2,
  ),
);

console.log(`[bundle-openclaw] npm install openclaw@${version} (omit=dev) → ${staging}`);
execSync("npm install --omit=dev --ignore-scripts --no-audit --no-fund", {
  cwd: staging,
  stdio: "inherit",
  env: process.env,
});

const nm = join(staging, "node_modules", "openclaw");
if (!existsSync(join(nm, "openclaw.mjs"))) {
  console.error("[bundle-openclaw] 安装结果异常：缺少 openclaw.mjs");
  process.exit(1);
}
console.log("[bundle-openclaw] 完成");
