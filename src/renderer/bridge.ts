interface GatewayStatus {
  state: "stopped" | "starting" | "running" | "stopping" | "crashed";
  port: number;
  url: string;
  authToken?: string | null;
}

interface GatewayLogEntry {
  level: "info" | "error";
  message: string;
}

interface GatewayStateEvent {
  state: string;
  port: number;
  error?: string;
}

interface BufferedLog {
  level: string;
  message: string;
  ts: number;
}

interface OpenClawBridge {
  gateway: {
    status(): Promise<GatewayStatus>;
    start(): Promise<{ state: string }>;
    stop(): Promise<{ state: string }>;
    restart(): Promise<{ state: string }>;
    bufferedLogs(): Promise<BufferedLog[]>;
    onStateChange(cb: (event: GatewayStateEvent) => void): () => void;
    onLog(cb: (entry: GatewayLogEntry) => void): () => void;
  };
  shell: {
    openExternal(url: string): Promise<void>;
  };
  dialog: {
    openDirectory(): Promise<string | null>;
    showStartupError(): Promise<number>;
  };
  config: {
    deleteModel(provider: string, modelId: string): Promise<{ ok: boolean; error?: string }>;
  };
  skills: {
    importLocal(sourcePath: string): Promise<{ ok: boolean; imported?: string[]; error?: string }>;
  };
  onNavigate(cb: (tab: string) => void): () => void;
  platform: string;
}

declare global {
  interface Window {
    openclaw: OpenClawBridge;
  }
}

export type {
  OpenClawBridge,
  BufferedLog,
  GatewayStatus,
  GatewayLogEntry,
  GatewayStateEvent,
};

export const api: OpenClawBridge = window.openclaw;
