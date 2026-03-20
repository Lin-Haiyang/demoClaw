import path from "node:path";
import { BrowserWindow, Menu, app, shell } from "electron";
import { GatewayProcess } from "./gateway-process.js";
import { registerIpcHandlers } from "./ipc-handlers.js";
import { createTray } from "./tray.js";
import { pushLog } from "./log-buffer.js";

// ── 单实例锁 ──────────────────────────────────────────

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

// ── 全局引用 ──────────────────────────────────────────

let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
const gateway = new GatewayProcess();

// ── 窗口创建 ──────────────────────────────────────────

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: "LuClaw",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    trafficLightPosition: { x: 16, y: 16 },
    backgroundColor: "#0f0f14",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void win.loadFile(path.join(__dirname, "../renderer/index.html"));
  }

  win.on("ready-to-show", () => win.show());

  win.on("close", (e) => {
    if (process.platform === "darwin" && !isQuitting) {
      e.preventDefault();
      win.hide();
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });

  return win;
}

// ── 应用菜单 ──────────────────────────────────────────

function buildAppMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        {
          label: "Preferences…",
          accelerator: "CmdOrCtrl+,",
          click: () => mainWindow?.webContents.send("navigate", "settings"),
        },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        { type: "separator" },
        { role: "front" },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ── Gateway 日志缓冲 + 转发 ─────────────────────────

function forwardGatewayEvents(): void {
  gateway.on("state-change", (event) => {
    mainWindow?.webContents.send("gateway:state-change", event);
  });

  gateway.on("log", (entry) => {
    const typed = entry as { level: string; message: string };
    pushLog(typed.level, typed.message);
    mainWindow?.webContents.send("gateway:log", entry);
  });
}

// ── 生命周期 ──────────────────────────────────────────

app.whenReady().then(async () => {
  buildAppMenu();
  registerIpcHandlers(gateway);
  forwardGatewayEvents();

  mainWindow = createMainWindow();
  createTray(mainWindow, gateway);

  try {
    await gateway.start();
  } catch (err) {
    console.error("Failed to start gateway:", err);
  }
});

app.on("second-instance", () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.on("activate", () => {
  if (mainWindow) {
    mainWindow.show();
    mainWindow.focus();
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    void gateway.stop().then(() => app.quit());
  }
});

app.on("before-quit", (e) => {
  isQuitting = true;
  if (gateway.isRunning) {
    e.preventDefault();
    void gateway.stop().then(() => app.quit());
  }
});
