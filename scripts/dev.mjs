#!/usr/bin/env node

import { spawn, execSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");

const run = (cmd) => execSync(cmd, { stdio: "inherit", cwd: root });

// 1. 构建 main + preload（CJS 产物，不需要 dev server）
console.log("\n[dev] Building Main Process...");
run("npx vite build --config vite.main.config.ts");

console.log("\n[dev] Building Preload...");
run("npx vite build --config vite.preload.config.ts");

// 2. 启动 renderer dev server
console.log("\n[dev] Starting Renderer dev server...");
const viteServer = spawn("npx", ["vite", "--config", "vite.renderer.config.ts", "--port", "5174"], {
  cwd: root,
  stdio: "pipe",
  env: { ...process.env },
});

let rendererUrl = "";

viteServer.stdout.on("data", (data) => {
  const text = data.toString();
  process.stdout.write(text);

  const match = text.match(/Local:\s+(http:\/\/[^\s]+)/);
  if (match && !rendererUrl) {
    rendererUrl = match[1].trim();
    launchElectron();
  }
});

viteServer.stderr.on("data", (data) => process.stderr.write(data));

function launchElectron() {
  console.log(`\n[dev] Launching Electron (renderer: ${rendererUrl})...`);

  const electronBin = resolve(root, "node_modules/.bin/electron");
  const env = { ...process.env, ELECTRON_RENDERER_URL: rendererUrl };
  delete env.ELECTRON_RUN_AS_NODE;
  const electron = spawn(electronBin, ["."], {
    cwd: root,
    stdio: "inherit",
    env,
  });

  electron.on("exit", (code) => {
    viteServer.kill();
    process.exit(code ?? 0);
  });
}

process.on("SIGINT", () => {
  viteServer.kill();
  process.exit(0);
});

process.on("SIGTERM", () => {
  viteServer.kill();
  process.exit(0);
});
