import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BrowserWindow, dialog, ipcMain, shell } from "electron";
import type { GatewayProcess } from "./gateway-process.js";
import { getLogBuffer, getRecentErrors } from "./log-buffer.js";

export function registerIpcHandlers(gateway: GatewayProcess): void {
  // ── Gateway 生命周期 ──
  ipcMain.handle("gateway:status", () => ({
    state: gateway.state,
    port: gateway.port,
    url: gateway.url,
    authToken: gateway.readAuthToken(),
  }));

  ipcMain.handle("gateway:start", async () => {
    await gateway.start();
    return { state: gateway.state };
  });

  ipcMain.handle("gateway:stop", async () => {
    await gateway.stop();
    return { state: gateway.state };
  });

  ipcMain.handle("gateway:restart", async () => {
    await gateway.restart();
    return { state: gateway.state };
  });

  ipcMain.handle("gateway:buffered-logs", () => getLogBuffer());

  // ── Shell 集成 ──
  ipcMain.handle("shell:open-external", async (_e, url: string) => {
    await shell.openExternal(url);
  });

  // ── 启动超时弹窗：0=继续, 1=退出 ──
  ipcMain.handle("dialog:startup-error", async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const errors = getRecentErrors(5);
    const errorSummary = errors.length > 0
      ? "\n\n最近错误日志：\n" + errors.map((m) => `• ${m}`).join("\n")
      : "\n\n未捕获到错误日志，请检查日志标签页获取更多信息。";
    const result = await dialog.showMessageBox(win ?? BrowserWindow.getAllWindows()[0], {
      type: "warning",
      title: "LuClaw 启动超时",
      message: "服务进程启动超时（已等待 60 秒）",
      detail:
        "可能原因：系统资源不足、端口 18790 被占用，或服务进程异常。" +
        errorSummary,
      buttons: ["继续使用", "退出 LuClaw"],
      defaultId: 0,
      cancelId: 0,
    });
    if (result.response === 1) {
      win?.webContents.session.clearCache();
      BrowserWindow.getAllWindows().forEach((w) => w.destroy());
    }
    return result.response;
  });

  // ── 文件对话框 ──
  ipcMain.handle("dialog:open-directory", async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const opts: Electron.OpenDialogOptions = { properties: ["openDirectory"] };
    const result = win
      ? await dialog.showOpenDialog(win, opts)
      : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  // ── Config 本地编辑（删除模型；config.patch 按 id 合并会保留未提及项，无法真正删除） ──
  ipcMain.handle(
    "config:delete-model",
    async (
      _e,
      provider: string,
      modelId: string,
    ): Promise<{ ok: boolean; error?: string }> => {
      const cfgPath = gateway.getConfigPath();
      if (!cfgPath) {
        return { ok: false, error: "Config file not found" };
      }
      try {
        const raw = fs.readFileSync(cfgPath, "utf-8");
        const cfg = JSON.parse(raw) as {
          models?: { providers?: Record<string, { models?: Array<{ id?: string; name?: string }> }> };
          agents?: { defaults?: { models?: Record<string, unknown> } };
        };
        const prov = cfg.models?.providers?.[provider];
        if (prov && Array.isArray(prov.models)) {
          prov.models = prov.models.filter((m) => (m.id ?? m.name) !== modelId);
          if (prov.models.length === 0 && cfg.models?.providers) {
            delete cfg.models.providers[provider];
          }
        }
        const fullId = `${provider}/${modelId}`;
        if (cfg.agents?.defaults?.models && fullId in cfg.agents.defaults.models) {
          delete cfg.agents.defaults.models[fullId];
        }
        fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), "utf-8");

        // 同步删除 agents/*/agent/models.json 里该 provider（或该 model）
        const stateDir = path.dirname(cfgPath);
        const agentsDir = path.join(stateDir, "agents");
        if (fs.existsSync(agentsDir) && fs.statSync(agentsDir).isDirectory()) {
          const agentDirs = fs.readdirSync(agentsDir, { withFileTypes: true });
          for (const ent of agentDirs) {
            if (!ent.isDirectory()) continue;
            const modelsPath = path.join(agentsDir, ent.name, "agent", "models.json");
            if (!fs.existsSync(modelsPath)) continue;
            try {
              const agentRaw = fs.readFileSync(modelsPath, "utf-8");
              const agentCfg = JSON.parse(agentRaw) as {
                providers?: Record<string, { models?: Array<{ id?: string; name?: string }> }>;
              };
              const ap = agentCfg.providers?.[provider];
              if (ap && Array.isArray(ap.models)) {
                ap.models = ap.models.filter((m) => (m.id ?? m.name) !== modelId);
                if (ap.models.length === 0 && agentCfg.providers) {
                  delete agentCfg.providers[provider];
                }
                fs.writeFileSync(modelsPath, JSON.stringify(agentCfg, null, 2), "utf-8");
              }
            } catch { /* 单文件失败不阻断 */ }
          }
        }

        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── Skills 本地导入 ──
  ipcMain.handle("skills:import-local", async (_e, sourcePath: string) => {
    const stateDir = process.env.OPENCLAW_STATE_DIR?.trim()
      || path.join(os.homedir(), ".openclaw");
    const skillsDir = path.join(stateDir, "skills");
    fs.mkdirSync(skillsDir, { recursive: true });

    const hasSkillMd = (dir: string) => fs.existsSync(path.join(dir, "SKILL.md"));

    const imported: string[] = [];

    if (hasSkillMd(sourcePath)) {
      const name = path.basename(sourcePath);
      const dest = path.join(skillsDir, name);
      fs.cpSync(sourcePath, dest, { recursive: true, force: true });
      imported.push(name);
    } else {
      const entries = fs.readdirSync(sourcePath, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const sub = path.join(sourcePath, entry.name);
        if (!hasSkillMd(sub)) continue;
        const dest = path.join(skillsDir, entry.name);
        fs.cpSync(sub, dest, { recursive: true, force: true });
        imported.push(entry.name);
      }
    }

    if (imported.length === 0) {
      return { ok: false, error: "no_skill_found" };
    }
    return { ok: true, imported };
  });
}
