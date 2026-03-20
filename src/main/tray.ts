import path from "node:path";
import { type BrowserWindow, Menu, Tray, app, nativeImage } from "electron";
import type { GatewayProcess } from "./gateway-process.js";

export function createTray(
  mainWindow: BrowserWindow,
  gateway: GatewayProcess,
): Tray {
  const iconPath = path.join(__dirname, "../../resources/icon.png");
  const icon = nativeImage.createFromPath(iconPath).resize({ width: 18, height: 18 });
  const tray = new Tray(icon);
  tray.setToolTip("LuClaw Desktop");

  const updateMenu = () => {
    const stateLabel = {
      stopped: "● Stopped",
      starting: "◐ Starting…",
      running: "● Running",
      stopping: "◑ Stopping…",
      crashed: "● Crashed",
    }[gateway.state];

    const menu = Menu.buildFromTemplate([
      { label: "LuClaw Desktop", enabled: false },
      { type: "separator" },
      { label: `Gateway: ${stateLabel}`, enabled: false },
      { label: `Port: ${gateway.port}`, enabled: false },
      { type: "separator" },
      {
        label: "Show Window",
        click: () => {
          mainWindow.show();
          mainWindow.focus();
        },
      },
      {
        label: gateway.isRunning ? "Restart Gateway" : "Start Gateway",
        click: () => {
          if (gateway.isRunning) {
            void gateway.restart();
          } else {
            void gateway.start();
          }
        },
      },
      {
        label: "Stop Gateway",
        enabled: gateway.isRunning,
        click: () => void gateway.stop(),
      },
      { type: "separator" },
      {
        label: "Quit LuClaw",
        click: () => {
          void gateway.stop().then(() => app.quit());
        },
      },
    ]);

    tray.setContextMenu(menu);
  };

  updateMenu();
  gateway.on("state-change", updateMenu);

  tray.on("click", () => {
    mainWindow.show();
    mainWindow.focus();
  });

  return tray;
}
