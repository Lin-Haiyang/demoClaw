import { type ChildProcess, fork } from "node:child_process";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app } from "electron";

// ── 状态机 ─────────────────────────────────────────────

type GatewayState = "stopped" | "starting" | "running" | "stopping" | "crashed";

interface GatewayEvent {
  state: GatewayState;
  port: number;
  error?: string;
}

// ── 核心类 ─────────────────────────────────────────────

export class GatewayProcess extends EventEmitter {
  private child: ChildProcess | null = null;
  private nodeChild: ChildProcess | null = null;
  private _state: GatewayState = "stopped";
  private _port = 18790;
  private restartCount = 0;
  private maxAutoRestarts = 5;
  private restartDelay = 2000;

  get state(): GatewayState {
    return this._state;
  }

  get port(): number {
    return this._port;
  }

  get url(): string {
    return `http://localhost:${this._port}`;
  }

  get isRunning(): boolean {
    return this._state === "running";
  }

  async start(port?: number): Promise<void> {
    if (this._state === "running" || this._state === "starting") {
      return;
    }

    if (port) this._port = port;
    this.setState("starting");

    this.ensureAllowedOrigins();

    const entryPath = this.resolveEntryPath();
    if (!entryPath) {
      const msg = app.isPackaged
        ? `Cannot locate openclaw entry point in ${path.join(process.resourcesPath, "openclaw-core")}`
        : "Cannot locate openclaw entry point in node_modules";
      this.emit("log", { level: "error", message: msg });
      this.setState("crashed");
      this.emit("error", msg);
      return;
    }

    const forkEnv = this.buildForkEnv();
    const coreDir = app.isPackaged
      ? path.join(process.resourcesPath, "openclaw-core")
      : this.resolveOpenclawDir() ?? path.dirname(entryPath);

    this.emit("log", { level: "info", message: `[luClaw] entry=${entryPath} cwd=${coreDir}` });
    if (forkEnv.NODE_PATH) {
      this.emit("log", { level: "info", message: `[luClaw] NODE_PATH=${forkEnv.NODE_PATH}` });
    }

    this.child = fork(entryPath, ["gateway", "run", "--bind", "loopback", "--port", String(this._port), "--force"], {
      cwd: coreDir,
      env: forkEnv,
      stdio: ["pipe", "pipe", "pipe", "ipc"],
      silent: true,
    });

    let earlyExitCode: number | null = null;
    let earlyExitSignal: string | null = null;
    const stderrChunks: string[] = [];

    this.child.stdout?.on("data", (data: Buffer) => {
      this.emit("log", { level: "info", message: data.toString().trim() });
    });

    this.child.stderr?.on("data", (data: Buffer) => {
      const text = data.toString().trim();
      stderrChunks.push(text);
      this.emit("log", { level: "error", message: text });
    });

    this.child.on("message", (msg: unknown) => {
      this.emit("message", msg);
    });

    this.child.on("exit", (code, signal) => {
      const prevState = this._state;
      this.child = null;
      earlyExitCode = code;
      earlyExitSignal = signal as string | null;

      if (prevState === "stopping") {
        this.setState("stopped");
        this.restartCount = 0;
        return;
      }

      this.setState("crashed");
      this.emit("log", {
        level: "error",
        message: `Gateway exited: code=${code} signal=${signal}`,
      });

      if (prevState === "running" && this.restartCount < this.maxAutoRestarts) {
        this.restartCount++;
        this.emit("log", {
          level: "info",
          message: `Auto-restart ${this.restartCount}/${this.maxAutoRestarts} in ${this.restartDelay}ms`,
        });
        setTimeout(() => this.start(), this.restartDelay);
      }
    });

    this.child.on("error", (err) => {
      this.emit("log", { level: "error", message: `Gateway process error: ${err.message}` });
      this.setState("crashed");
    });

    try {
      await this.waitForReady();
    } catch (err) {
      const stderrSummary = stderrChunks.length > 0
        ? `\nRecent stderr:\n${stderrChunks.slice(-10).join("\n")}`
        : "\n(no stderr output captured)";
      const detail = earlyExitCode !== null
        ? `child process already exited with code=${earlyExitCode} signal=${earlyExitSignal}`
        : "child process still running but health endpoint not responding";
      this.emit("log", { level: "error", message: `[luClaw] waitForReady failed: ${detail}${stderrSummary}` });

      if (this.child) {
        try { this.child.kill("SIGTERM"); } catch { /* already dead */ }
        this.child = null;
      }
      if (this._state !== "crashed") {
        this.setState("crashed");
      }
      throw err;
    }

    this.restartCount = 0;
    this.setState("running");

    this.startNodeProcess(entryPath, coreDir);
  }

  private startNodeProcess(entryPath: string, coreDir: string): void {
    this.nodeChild = fork(entryPath, ["node", "run", "--host", "127.0.0.1", "--port", String(this._port)], {
      cwd: coreDir,
      env: this.buildForkEnv(),
      stdio: ["pipe", "pipe", "pipe", "ipc"],
      silent: true,
    });

    this.nodeChild.stdout?.on("data", (data: Buffer) => {
      this.emit("log", { level: "info", message: `[node] ${data.toString().trim()}` });
    });

    this.nodeChild.stderr?.on("data", (data: Buffer) => {
      this.emit("log", { level: "error", message: `[node] ${data.toString().trim()}` });
    });

    this.nodeChild.on("exit", (code, signal) => {
      this.nodeChild = null;
      if (this._state === "stopping" || this._state === "stopped") return;
      this.emit("log", {
        level: "error",
        message: `Node process exited unexpectedly: code=${code} signal=${signal}`,
      });
      // gateway 仍在运行时，重启 node 进程
      if (this._state === "running") {
        setTimeout(() => {
          const ep = this.resolveEntryPath();
          if (ep) this.startNodeProcess(ep, coreDir);
        }, this.restartDelay);
      }
    });

    this.nodeChild.on("error", (err) => {
      this.emit("log", { level: "error", message: `Node process error: ${err.message}` });
    });
  }

  async stop(): Promise<void> {
    if (this._state === "stopped" || this._state === "stopping") return;
    if (!this.child && !this.nodeChild) return;

    this.setState("stopping");

    const killWithTimeout = (proc: ChildProcess | null, label: string): Promise<void> => {
      if (!proc) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          try { proc.kill("SIGKILL"); } catch { /* already dead */ }
          resolve();
        }, 5000);

        proc.once("exit", () => {
          clearTimeout(timeout);
          resolve();
        });

        try { proc.kill("SIGTERM"); } catch { clearTimeout(timeout); resolve(); }
      });
    };

    await Promise.all([
      killWithTimeout(this.nodeChild, "node"),
      killWithTimeout(this.child, "gateway"),
    ]);

    this.nodeChild = null;
    this.child = null;
    this.setState("stopped");
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }

  // ── 私有方法 ──────────────────────────────────────────

  /** 打包后把 Resources/node_modules 加入 NODE_PATH，保证 openclaw 能解析 hoist 依赖 */
  private buildForkEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
    if (app.isPackaged) {
      const resourcesNm = path.join(process.resourcesPath, "node_modules");
      if (fs.existsSync(resourcesNm)) {
        const prev = process.env.NODE_PATH ?? "";
        env.NODE_PATH = prev ? `${resourcesNm}${path.delimiter}${prev}` : resourcesNm;
      }
    }
    return env;
  }

  private setState(next: GatewayState): void {
    this._state = next;
    const event: GatewayEvent = { state: next, port: this._port };
    this.emit("state-change", event);
  }

  private async waitForReady(): Promise<void> {
    const maxWait = this.isFirstRun() ? 45000 : 20000;
    const interval = 400;
    const start = Date.now();

    while (Date.now() - start < maxWait) {
      if (!this.child) {
        throw new Error("Gateway process exited before becoming ready");
      }
      try {
        const res = await fetch(`${this.url}/__openclaw/health`);
        if (res.ok) return;
      } catch {
        // Gateway 还没起来，继续轮询
      }
      await new Promise((r) => setTimeout(r, interval));
    }

    throw new Error(`Gateway failed to become ready within ${maxWait}ms`);
  }

  private isFirstRun(): boolean {
    try {
      const stateDir = process.env.OPENCLAW_STATE_DIR?.trim()
        || path.join(os.homedir(), ".openclaw");
      return !fs.existsSync(path.join(stateDir, "gateway.db"))
        && !fs.existsSync(path.join(stateDir, "state.db"));
    } catch {
      return true;
    }
  }

  /**
   * 启动前确保 openclaw.json 中必要的 gateway 配置已就绪。
   * 1. gateway.mode=local — 新版 openclaw 要求显式声明 mode，否则拒绝启动。
   * 2. gateway.controlUi.allowedOrigins=["*"] — Electron file:// origin 需要放行。
   * 仅在字段未配置时自动补全，不覆盖用户已有设置。
   */
  private ensureAllowedOrigins(): void {
    try {
      const cfgPath = this.getConfigPathCandidates()[0]
        ?? path.join(os.homedir(), ".openclaw", "openclaw.json");

      let cfg: Record<string, unknown> = {};
      try {
        cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8")) as Record<string, unknown>;
      } catch { /* 首次运行，从空对象开始 */ }

      const gateway = ((cfg.gateway ?? {}) as Record<string, unknown>);
      const controlUi = ((gateway.controlUi ?? {}) as Record<string, unknown>);
      let changed = false;

      if (gateway.mode === undefined || gateway.mode === null) {
        gateway.mode = "local";
        changed = true;
        this.emit("log", { level: "info", message: "[luClaw] gateway.mode 已自动设置为 \"local\"" });
      }

      if (controlUi.allowedOrigins === undefined || controlUi.allowedOrigins === null) {
        controlUi.allowedOrigins = ["*"];
        gateway.controlUi = controlUi;
        changed = true;
        this.emit("log", { level: "info", message: "[luClaw] gateway.controlUi.allowedOrigins 已自动设置为 [\"*\"]" });
      }

      if (changed) {
        cfg.gateway = gateway;
        fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
        fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n", "utf-8");
      }
    } catch (err) {
      this.emit("log", { level: "error", message: `[luClaw] 配置初始化失败: ${err}` });
    }
  }

  /** 返回当前使用的 openclaw.json 路径（存在且可读时），供 config 读写使用 */
  getConfigPath(): string | null {
    const candidates = this.getConfigPathCandidates();
    for (const cfgPath of candidates) {
      try {
        if (fs.existsSync(cfgPath)) return cfgPath;
      } catch { /* continue */ }
    }
    return null;
  }

  private getConfigPathCandidates(): string[] {
    return [
      process.env.OPENCLAW_STATE_DIR
        ? path.join(process.env.OPENCLAW_STATE_DIR, "openclaw.json")
        : null,
      path.join(os.homedir(), ".openclaw", "openclaw.json"),
    ].filter(Boolean) as string[];
  }

  readAuthToken(): string | null {
    for (const cfgPath of this.getConfigPathCandidates()) {
      try {
        const raw = fs.readFileSync(cfgPath, "utf-8");
        const cfg = JSON.parse(raw) as { gateway?: { auth?: { token?: string } } };
        const token = cfg?.gateway?.auth?.token;
        if (typeof token === "string" && token.trim()) return token.trim();
      } catch { /* continue */ }
    }
    return null;
  }

  /**
   * 定位 openclaw CLI 入口脚本（bin 入口 openclaw.mjs，而非 main 库入口）。
   * 打包模式：从 extraResources 中的 openclaw-core 目录查找。
   * 开发模式：从 node_modules/openclaw 包中查找 bin 入口。
   */
  private resolveEntryPath(): string | null {
    if (app.isPackaged) {
      const resourceDir = path.join(process.resourcesPath, "openclaw-core");
      const candidates = [
        path.join(resourceDir, "openclaw.mjs"),
        path.join(resourceDir, "dist", "entry.js"),
        path.join(resourceDir, "dist", "entry.mjs"),
      ];
      for (const p of candidates) {
        if (fs.existsSync(p)) return p;
      }
      return null;
    }

    // 开发模式：定位 node_modules/openclaw 包目录，优先使用 bin 入口
    const nmDir = this.resolveOpenclawDir();
    if (!nmDir) return null;

    const candidates = [
      path.join(nmDir, "openclaw.mjs"),
      path.join(nmDir, "dist", "entry.js"),
      path.join(nmDir, "dist", "entry.mjs"),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) return p;
    }

    return null;
  }

  private resolveOpenclawDir(): string | null {
    // 通过 require.resolve 定位 openclaw 包目录
    try {
      const req = createRequire(path.join(__dirname, "../../package.json"));
      const resolved = req.resolve("openclaw");
      // resolved 是 dist/index.js，向上找到包根目录
      let dir = path.dirname(resolved);
      while (dir !== path.dirname(dir)) {
        if (fs.existsSync(path.join(dir, "package.json"))) {
          try {
            const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf-8"));
            if (pkg.name === "openclaw") return dir;
          } catch { /* continue */ }
        }
        dir = path.dirname(dir);
      }
    } catch { /* fall through */ }

    // 回退：直接路径
    const fallback = path.resolve(__dirname, "../../node_modules/openclaw");
    if (fs.existsSync(fallback)) return fallback;

    return null;
  }
}
