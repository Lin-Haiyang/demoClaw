#!/usr/bin/env node

import { execSync } from "node:child_process";

const run = (cmd) => execSync(cmd, { stdio: "inherit", cwd: new URL("..", import.meta.url).pathname });

console.log("\n[build] Main Process...");
run("npx vite build --config vite.main.config.ts");

console.log("\n[build] Preload...");
run("npx vite build --config vite.preload.config.ts");

console.log("\n[build] Renderer...");
run("npx vite build --config vite.renderer.config.ts");

console.log("\n[build] Done.");
