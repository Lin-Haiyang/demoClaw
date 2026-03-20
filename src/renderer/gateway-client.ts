/**
 * [INPUT]: 浏览器原生 WebSocket API，依赖 device-identity.ts 的 Ed25519 认证
 * [OUTPUT]: 对外提供 GatewayClient 类 —— 桌面端 Gateway WebSocket RPC 客户端
 * [POS]: renderer/ 的通信核心，被所有视图消费
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

import {
  loadOrCreateDeviceIdentity,
  signDevicePayload,
  buildDeviceAuthPayload,
  type DeviceIdentity,
} from "./device-identity.js";

// ── 协议帧类型 ─────────────────────────────────────────

type RequestFrame = { type: "req"; id: string; method: string; params?: unknown };
type ResponseFrame = { type: "res"; id: string; ok: boolean; payload?: unknown; error?: { code: string; message: string } };
type EventFrame = { type: "event"; event: string; payload?: unknown; seq?: number };

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };
type EventHandler = (payload: unknown) => void;

// ── 协议常量（对齐 Gateway 白名单） ──────────────────

const CLIENT_ID = "openclaw-control-ui";
const CLIENT_MODE = "webchat";
const ROLE = "operator";
const SCOPES = ["operator.admin"];

// ── 客户端 ─────────────────────────────────────────────

export class GatewayClient extends EventTarget {
  private ws: WebSocket | null = null;
  private pending = new Map<string, Pending>();
  private listeners = new Map<string, Set<EventHandler>>();
  private closed = false;
  private backoffMs = 800;
  private _connected = false;
  private connectNonce: string | null = null;
  private connectSent = false;
  private connectTimer: number | null = null;
  private deviceIdentity: DeviceIdentity | null = null;
  private authToken: string | null = null;

  constructor(private url: string, authToken?: string | null) {
    super();
    this.authToken = authToken ?? null;
  }

  get connected() { return this._connected; }

  // ── 生命周期 ──

  start() {
    this.closed = false;
    this.doConnect();
  }

  stop() {
    console.error("[gw] stop() called (manual close)");
    this.closed = true;
    this.ws?.close();
    this.ws = null;
    this.setConnected(false);
    this.flushPending(new Error("client stopped"));
  }

  reconnect() {
    this.ws?.close();
  }

  // ── RPC ──

  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("gateway not connected"));
    }
    const id = crypto.randomUUID();
    const frame: RequestFrame = { type: "req", id, method, params };
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: (v) => resolve(v as T), reject });
      this.ws!.send(JSON.stringify(frame));
    });
  }

  // ── 事件订阅 ──

  on(event: string, handler: EventHandler): () => void {
    let set = this.listeners.get(event);
    if (!set) { set = new Set(); this.listeners.set(event, set); }
    set.add(handler);
    return () => { set!.delete(handler); };
  }

  // ── 内部：连接 ──

  private doConnect() {
    if (this.closed) return;
    console.log("[gw] connecting to", this.url);
    this.ws = new WebSocket(this.url);
    this.ws.addEventListener("open", () => {
      console.log("[gw] websocket open");
      this.queueConnect();
    });
    this.ws.addEventListener("message", (ev) => this.handleMessage(String(ev.data ?? "")));
    this.ws.addEventListener("close", (ev) => {
      console.info("[gw] websocket closed:", ev.code, ev.reason);
      this.ws = null;
      this.setConnected(false);
      this.flushPending(new Error("gateway closed"));
      this.scheduleReconnect();
    });
    this.ws.addEventListener("error", () => { /* close 会紧随其后 */ });
  }

  private scheduleReconnect() {
    if (this.closed) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 1.7, 15_000);
    window.setTimeout(() => this.doConnect(), delay);
  }

  private flushPending(err: Error) {
    for (const [, p] of this.pending) p.reject(err);
    this.pending.clear();
  }

  private setConnected(v: boolean) {
    if (this._connected === v) return;
    this._connected = v;
    console.info("[gw] connected:", v);
    this.dispatchEvent(new CustomEvent("connection-change", { detail: v }));
  }

  // ── 内部：握手 ──

  private queueConnect() {
    this.connectNonce = null;
    this.connectSent = false;
    if (this.connectTimer !== null) window.clearTimeout(this.connectTimer);
    this.connectTimer = window.setTimeout(() => {
      if (!this.connectSent) {
        console.info("[gw] no connect.challenge received in 5s, reconnecting");
        this.ws?.close();
      }
    }, 5000);
  }

  private async sendConnect() {
    if (this.connectSent || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.connectSent = true;
    if (this.connectTimer !== null) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }

    const nonce = this.connectNonce ?? "";
    console.info("[gw] sending connect (nonce:", nonce ? "yes" : "none", ")");

    // ── 设备身份 ──
    let device: Record<string, unknown> | undefined;
    try {
      if (!this.deviceIdentity) {
        this.deviceIdentity = await loadOrCreateDeviceIdentity();
      }
      const identity = this.deviceIdentity;
      const signedAtMs = Date.now();
      const payload = buildDeviceAuthPayload({
        deviceId: identity.deviceId,
        clientId: CLIENT_ID,
        clientMode: CLIENT_MODE,
        role: ROLE,
        scopes: SCOPES,
        signedAtMs,
        token: this.authToken,
        nonce,
      });
      const signature = await signDevicePayload(identity.privateKey, payload);
      device = {
        id: identity.deviceId,
        publicKey: identity.publicKey,
        signature,
        signedAt: signedAtMs,
        ...(nonce ? { nonce } : {}),
      };
    } catch (err) {
      console.error("[gw] device identity failed:", err);
    }

    const auth = this.authToken ? { token: this.authToken } : undefined;

    const params: Record<string, unknown> = {
      minProtocol: 3,
      maxProtocol: 3,
      client: {
        id: CLIENT_ID,
        version: "1.0.0",
        platform: navigator.platform ?? "desktop",
        mode: CLIENT_MODE,
      },
      role: ROLE,
      scopes: SCOPES,
      caps: ["tool-events"],
      device,
      auth,
    };

    this.request("connect", params)
      .then(() => {
        console.info("[gw] connect handshake OK ✓");
        this.backoffMs = 800;
        this.setConnected(true);
      })
      .catch((err) => {
        console.error("[gw] connect handshake FAILED:", err);
        this.ws?.close();
      });
  }

  // ── 内部：消息分发 ──

  private handleMessage(raw: string) {
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return; }

    const frame = parsed as { type?: string };

    if (frame.type === "event") {
      const evt = parsed as EventFrame;
      if (evt.event === "connect.challenge") {
        const payload = evt.payload as { nonce?: string } | undefined;
        console.info("[gw] got connect.challenge, nonce:", payload?.nonce ? "yes" : "no");
        if (payload?.nonce) {
          this.connectNonce = payload.nonce;
          void this.sendConnect();
        }
        return;
      }
      console.info("[gw] event:", evt.event, "hasListeners:", this.listeners.has(evt.event));
      const handlers = this.listeners.get(evt.event);
      if (handlers) {
        for (const h of handlers) {
          try { h(evt.payload); } catch (e) { console.info("[gw] event handler error:", e); }
        }
      }
      return;
    }

    if (frame.type === "res") {
      const res = parsed as ResponseFrame;
      const p = this.pending.get(res.id);
      if (!p) return;
      this.pending.delete(res.id);
      if (res.ok) p.resolve(res.payload);
      else {
        console.info("[gw] RPC error:", res.error?.code, res.error?.message);
        p.reject(new Error(res.error?.message ?? "request failed"));
      }
    }
  }
}

// ── 全局单例 ─────────────────────────────────────────

let _instance: GatewayClient | null = null;

export function getGatewayClient(): GatewayClient {
  if (!_instance) {
    _instance = new GatewayClient("ws://localhost:18790");
  }
  return _instance;
}

export function initGatewayClient(port: number, authToken?: string | null) {
  console.info("[gw] initGatewayClient called, port:", port, "hasExisting:", !!_instance);
  if (_instance) _instance.stop();
  _instance = new GatewayClient(`ws://localhost:${port}`, authToken);
  _instance.start();
  // 通知所有已挂载的组件：GatewayClient 单例已被替换，需重新订阅
  window.dispatchEvent(new CustomEvent("oc-gateway-client-reset"));
  return _instance;
}
