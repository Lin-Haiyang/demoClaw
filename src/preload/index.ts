import { contextBridge, ipcRenderer } from "electron";

const openclawApi = {
  gateway: {
    status: () => ipcRenderer.invoke("gateway:status"),
    start: () => ipcRenderer.invoke("gateway:start"),
    stop: () => ipcRenderer.invoke("gateway:stop"),
    restart: () => ipcRenderer.invoke("gateway:restart"),
    bufferedLogs: () => ipcRenderer.invoke("gateway:buffered-logs"),
    onStateChange: (callback: (event: unknown) => void) => {
      const listener = (_e: unknown, data: unknown) => callback(data);
      ipcRenderer.on("gateway:state-change", listener);
      return () => ipcRenderer.removeListener("gateway:state-change", listener);
    },
    onLog: (callback: (entry: unknown) => void) => {
      const listener = (_e: unknown, data: unknown) => callback(data);
      ipcRenderer.on("gateway:log", listener);
      return () => ipcRenderer.removeListener("gateway:log", listener);
    },
  },
  shell: {
    openExternal: (url: string) => ipcRenderer.invoke("shell:open-external", url),
  },
  dialog: {
    openDirectory: () => ipcRenderer.invoke("dialog:open-directory") as Promise<string | null>,
    showStartupError: () => ipcRenderer.invoke("dialog:startup-error") as Promise<number>,
  },
  config: {
    deleteModel: (provider: string, modelId: string) =>
      ipcRenderer.invoke("config:delete-model", provider, modelId) as Promise<{ ok: boolean; error?: string }>,
  },
  skills: {
    importLocal: (sourcePath: string) =>
      ipcRenderer.invoke("skills:import-local", sourcePath) as Promise<{ ok: boolean; imported?: string[]; error?: string }>,
  },
  onNavigate: (callback: (tab: string) => void) => {
    const listener = (_e: unknown, tab: string) => callback(tab);
    ipcRenderer.on("navigate", listener);
    return () => ipcRenderer.removeListener("navigate", listener);
  },
  platform: process.platform,
} as const;

contextBridge.exposeInMainWorld("openclaw", openclawApi);

export type OpenClawDesktopApi = typeof openclawApi;
