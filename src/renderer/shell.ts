/**
 * [INPUT]: 依赖 lit，依赖所有 views/ 和 components/ 组件，依赖 bridge.ts，依赖 gateway-client.ts
 * [OUTPUT]: 对外提供 <oc-shell> 应用外壳
 * [POS]: renderer/ 的根组件，组装侧边栏 + 主内容区 + 会话管理 + GatewayClient 初始化
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

import { LitElement, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { api } from "./bridge.js";
import { getGatewayClient, initGatewayClient } from "./gateway-client.js";
import { t, getPreferences, type Locale } from "./preferences.js";
import type { NavTab } from "./components/sidebar.js";
import type { ChatView } from "./views/chat.js";

import "./components/sidebar.js";
import "./components/splash.js";
import "./views/home.js";
import "./views/chat.js";
import "./views/skills.js";
import "./views/plugins.js";
import "./views/logs.js";
import "./views/settings.js";

// ── 会话行类型（精简版，对齐 sessions.list 返回） ──

export interface SessionRow {
  key: string;
  label?: string;
  displayName?: string;
  derivedTitle?: string;
  updatedAt: number | null;
  abortedLastRun?: boolean;
}

interface ChatHistoryMessage {
  role: string;
  content: Array<{ type: string; text?: string }> | string;
}

const TAB_TITLE_KEYS: Record<NavTab, string> = {
  home: "tab.home",
  chat: "tab.chat",
  skills: "tab.skills",
  plugins: "tab.plugins",
  logs: "tab.logs",
  settings: "tab.settings",
};

const SESSION_PREFIX = "agent:main:";
const TITLE_CACHE_KEY = "oc-session-titles";
const TITLE_MAX_LEN = 60;

function generateSessionKey(): string {
  return `${SESSION_PREFIX}task-${Date.now()}`;
}

/**
 * openclaw 通道消息中已知的元数据前缀，与 openclaw control-ui 保持一致
 */
const METADATA_PREFIXES = new Set([
  "Conversation info (untrusted metadata):",
  "Sender (untrusted metadata):",
  "Thread starter (untrusted, for context):",
  "Replied message (untrusted, for context):",
  "Forwarded message context (untrusted metadata):",
  "Chat history since last reply (untrusted, for context):",
]);

/**
 * 剥离 openclaw 通道消息中注入的元数据块和时间戳前缀，返回用户实际输入文本。
 * 逻辑对齐 openclaw control-ui 的 Qa(no(text)) 处理管道。
 */
function stripMessageMetadata(raw: string): string {
  // 1. 剥离 "Sender (untrusted metadata):\n```json\n{...}\n```\n" 等元数据块
  const lines = raw.split("\n");
  const result: string[] = [];
  let inBlock = false;
  let inJson = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!inBlock && METADATA_PREFIXES.has(line.trim())) {
      if (lines[i + 1]?.trim() === "```json") {
        inBlock = true;
        inJson = false;
        continue;
      }
    }
    if (inBlock) {
      if (!inJson && line.trim() === "```json") { inJson = true; continue; }
      if (inJson) { if (line.trim() === "```") { inBlock = false; inJson = false; } continue; }
      if (line.trim() === "") continue;
      inBlock = false;
    }
    result.push(line);
  }
  let cleaned = result.join("\n").replace(/^\n+/, "").replace(/\n+$/, "");

  // 2. 剥离开头的时间戳前缀，如 "[Wed 2026-03-18 17:00 GMT+8] " 或 "System: [2026-...] ..."
  cleaned = cleaned.replace(/^System:\s*\[.*?\]\s*[^\n]*\n*/i, "");
  cleaned = cleaned.replace(/^\[.*?\]\s*/, "");

  return cleaned.trim();
}

function firstUserText(msg: ChatHistoryMessage): string {
  const raw = typeof msg.content === "string"
    ? msg.content
    : Array.isArray(msg.content)
      ? msg.content.filter((b) => b.type === "text" && b.text).map((b) => b.text!).join("")
      : "";
  if (!raw.trim()) return "";
  const cleaned = stripMessageMetadata(raw);
  // 只取第一行非空内容，避免把后续注入的系统上下文带入标题
  const firstLine = cleaned.split("\n").find((l) => l.trim());
  return firstLine ? firstLine.trim() : cleaned.trim();
}

function truncateTitle(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= TITLE_MAX_LEN) return normalized;
  const cut = normalized.slice(0, TITLE_MAX_LEN - 1);
  const sp = cut.lastIndexOf(" ");
  return (sp > TITLE_MAX_LEN * 0.6 ? cut.slice(0, sp) : cut) + "…";
}

@customElement("oc-shell")
export class AppShell extends LitElement {
  @state() private activeTab: NavTab = "home";
  @state() private gatewayState = "stopped";
  @state() private sessionKey = generateSessionKey();
  @state() private sessions: SessionRow[] = [];
  @state() private locale: Locale = getPreferences().locale;
  @state() private splashDismissed = false;
  @state() private splashProgress = 0;
  @state() private splashStatus = "正在启动...";
  /** 会话列表已加载完成（splash 需据此与 gateway 一起判断再跳转） */
  @state() private sessionsLoadedForSplash = false;
  private sessionsLoadRequested = false;
  private titleCache: Record<string, string> = {};
  private unsubStateChange?: () => void;
  private unsubNavigate?: () => void;
  private unsubLocale?: () => void;
  private sessionsTimer?: ReturnType<typeof setInterval>;
  private splashStartTime = 0;
  private splashInterval?: ReturnType<typeof setInterval>;

  createRenderRoot() { return this; }

  async connectedCallback() {
    super.connectedCallback();
    this.loadTitleCache();
    this.splashStartTime = Date.now();
    this.startSplashTicker();

    try {
      const status = await api.gateway.status();
      this.gatewayState = status.state;
      if (status.state === "running") {
        initGatewayClient(status.port, status.authToken);
        void this.loadSessions();
      }
    } catch { /* ignore */ }

    this.unsubStateChange = api.gateway.onStateChange(async (event) => {
      const typed = event as { state: string; port: number };
      this.gatewayState = typed.state;
      if (typed.state === "running") {
        try {
          const fresh = await api.gateway.status();
          initGatewayClient(typed.port, fresh.authToken);
        } catch {
          initGatewayClient(typed.port);
        }
        // 新的 GatewayClient 实例已创建，重置 ticker 的会话请求标志，允许重新加载
        this.sessionsLoadRequested = false;
        this.sessionsLoadedForSplash = false;
        void this.loadSessions();
      }
    });

    this.unsubNavigate = api.onNavigate((tab) => {
      if (tab in TAB_TITLE_KEYS) this.activeTab = tab as NavTab;
    });

    this.sessionsTimer = setInterval(() => void this.loadSessions(), 15_000);

    const onLocale = (e: Event) => { this.locale = (e as CustomEvent<Locale>).detail; };
    window.addEventListener("oc-locale-change", onLocale);
    this.unsubLocale = () => window.removeEventListener("oc-locale-change", onLocale);
  }

  /** 启动页进度与状态轮询：openclaw/node/网关进程就绪且会话加载完后才跳转，兜底 60000ms 后弹窗提示 */
  private startSplashTicker() {
    const minSplashMs = 800;
    const doneHoldMs = 400;
    const warnSplashMs = 15000;   // 15s 后显示"正在努力加载"提示
    const maxSplashMs = 60000;    // 60s 后弹系统对话框兜底
    let lastProgress100At = 0;
    let timeoutDialogShown = false;

    this.splashInterval = setInterval(() => {
      if (this.splashDismissed) return;
      const elapsed = Date.now() - this.splashStartTime;
      const running = this.gatewayState === "running";
      const sessionsLoaded = this.sessionsLoadedForSplash;

      if (elapsed >= maxSplashMs && !timeoutDialogShown) {
        timeoutDialogShown = true;
        this.splashDismissed = true;
        if (this.splashInterval) clearInterval(this.splashInterval);
        this.splashInterval = undefined;
        // 弹出系统对话框，提示用户启动超时
        void api.dialog.showStartupError();
        return;
      }

      const ready = running && sessionsLoaded && this.splashProgress >= 100 && elapsed >= minSplashMs;
      if (ready) {
        if (lastProgress100At === 0) lastProgress100At = Date.now();
        if (Date.now() - lastProgress100At >= doneHoldMs) {
          this.splashDismissed = true;
          if (this.splashInterval) clearInterval(this.splashInterval);
          this.splashInterval = undefined;
        }
        return;
      }

      if (elapsed < 300) {
        this.splashProgress = Math.min(25, (elapsed / 300) * 25);
        this.splashStatus = "正在启动...";
      } else if (!running) {
        if (elapsed >= warnSplashMs) {
          this.splashStatus = "服务进程启动时间较长，请稍候...";
        } else {
          this.splashStatus = "服务进程已启动，正在等待就绪...";
        }
        const t = Math.min(1, (elapsed - 300) / (maxSplashMs - 300));
        this.splashProgress = 25 + t * 50;
      } else if (!sessionsLoaded) {
        if (!this.sessionsLoadRequested && getGatewayClient().connected) {
          this.sessionsLoadRequested = true;
          void this.loadSessions();
        }
        if (elapsed >= warnSplashMs) {
          this.splashStatus = "正在连接服务，请稍候...";
        } else {
          this.splashStatus = "正在加载会话...";
        }
        const t = Math.min(1, (elapsed - 300) / (maxSplashMs - 300));
        this.splashProgress = 25 + t * 50;
      } else {
        this.splashStatus = "即将就绪...";
        this.splashProgress = 100;
      }
    }, 80);
  }

  disconnectedCallback() {
    this.unsubStateChange?.();
    this.unsubNavigate?.();
    this.unsubLocale?.();
    if (this.sessionsTimer) clearInterval(this.sessionsTimer);
    if (this.splashInterval) clearInterval(this.splashInterval);
    super.disconnectedCallback();
  }

  // ── 会话标题缓存 ──

  private loadTitleCache() {
    try {
      const raw = localStorage.getItem(TITLE_CACHE_KEY);
      const parsed: Record<string, string> = raw ? JSON.parse(raw) : {};
      // 清除旧版本中错误缓存的含元数据前缀的标题
      for (const key of Object.keys(parsed)) {
        const val = parsed[key];
        if (typeof val !== "string" || val.startsWith("Sender (") || val.startsWith("Conversation info (") || val.startsWith("System: [")) {
          delete parsed[key];
        }
      }
      this.titleCache = parsed;
    } catch {
      this.titleCache = {};
    }
  }

  private saveTitleCache() {
    localStorage.setItem(TITLE_CACHE_KEY, JSON.stringify(this.titleCache));
  }

  private cacheTitle(key: string, text: string) {
    const title = truncateTitle(text);
    if (title) {
      this.titleCache[key] = title;
      this.saveTitleCache();
    }
  }

  private enrichWithTitles(sessions: SessionRow[]): SessionRow[] {
    return sessions.map((s) => {
      const cached = this.titleCache[s.key];
      return cached ? { ...s, derivedTitle: cached } : s;
    });
  }

  // ── 会话列表 ──

  private async loadSessions() {
    const client = getGatewayClient();
    if (!client.connected) return;
    try {
      const res = await client.request<{ sessions?: SessionRow[] }>(
        "sessions.list", { activeMinutes: 1440, limit: 30 },
      );
      const all = res?.sessions ?? [];
      const filtered = all
        .filter((s) => s.key.includes("task-"))
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
      this.sessions = this.enrichWithTitles(filtered);
      void this.fetchMissingTitles(filtered);
    } catch (err) {
      console.error("[shell] loadSessions FAILED:", err);
    } finally {
      this.sessionsLoadedForSplash = true;
    }
  }

  private async fetchMissingTitles(sessions: SessionRow[]) {
    const client = getGatewayClient();
    if (!client.connected) return;
    const missing = sessions.filter((s) => !this.titleCache[s.key]);
    if (missing.length === 0) return;
    let updated = false;
    await Promise.all(
      missing.map(async (s) => {
        try {
          const res = await client.request<{ messages?: ChatHistoryMessage[] }>(
            "chat.history", { sessionKey: s.key, limit: 10 },
          );
          const first = res?.messages?.find((m) => m.role === "user");
          if (first) {
            const text = firstUserText(first);
            if (text) { this.cacheTitle(s.key, text); updated = true; }
          }
        } catch { /* ignore */ }
      }),
    );
    if (updated) this.sessions = this.enrichWithTitles(this.sessions);
  }

  // ── 导航 + 会话切换 ──

  private handleNavChange(e: CustomEvent<NavTab>) {
    if (e.detail === "home") {
      this.sessionKey = generateSessionKey();
    }
    this.activeTab = e.detail;
  }

  private handleSessionSelect(e: CustomEvent<string>) {
    this.sessionKey = e.detail;
    this.activeTab = "chat";
  }

  private async handleSessionDelete(e: CustomEvent<string>) {
    const key = e.detail;
    const client = getGatewayClient();
    if (!client.connected) return;
    try {
      const res = await client.request<{ ok?: boolean; deleted?: boolean; key?: string }>(
        "sessions.delete", { key, deleteTranscript: true },
      );
      console.info("[shell] session delete response:", JSON.stringify(res));
      delete this.titleCache[key];
      this.saveTitleCache();
      if (this.sessionKey === key) {
        this.sessionKey = generateSessionKey();
        this.activeTab = "home";
      }
      void this.loadSessions();
    } catch (err) {
      console.error("[shell] session delete FAILED:", err);
      alert(`${t("session.delete.failed")}\n${err}`);
    }
  }

  private async handleQuickChat(e: CustomEvent<{ message: string; model?: string }>) {
    const { message, model } = e.detail;
    const newKey = generateSessionKey();
    this.cacheTitle(newKey, message);
    this.sessionKey = newKey;
    this.activeTab = "chat";
    await this.updateComplete;
    const chatEl = this.querySelector("oc-chat") as ChatView | null;
    console.info("[shell] chatEl found:", !!chatEl);
    if (chatEl) {
      await chatEl.updateComplete;
      if (model) {
        chatEl.setModelFromHome(model);
        const client = getGatewayClient();
        if (client.connected) {
          try {
            await client.request("sessions.patch", { key: newKey, model });
          } catch (err) {
            console.error("[shell] sessions.patch model failed:", err);
          }
        }
      }
      void chatEl.sendMessage(message);
    }
    setTimeout(() => void this.loadSessions(), 3000);
  }

  // ── 渲染 ──

  private renderView() {
    switch (this.activeTab) {
      case "home":
        return html`<oc-home .gatewayState=${this.gatewayState} .locale=${this.locale} @nav-change=${this.handleNavChange} @quick-chat=${this.handleQuickChat}></oc-home>`;
      case "chat":
        return html`<oc-chat .gatewayState=${this.gatewayState} .sessionKey=${this.sessionKey}></oc-chat>`;
      case "skills":
        return html`<oc-skills .gatewayState=${this.gatewayState} .locale=${this.locale}></oc-skills>`;
      case "plugins":
        return html`<oc-plugins .gatewayState=${this.gatewayState} .locale=${this.locale}></oc-plugins>`;
      case "logs":
        return html`<oc-logs .gatewayState=${this.gatewayState}></oc-logs>`;
      case "settings":
        return html`<oc-settings .gatewayState=${this.gatewayState}></oc-settings>`;
    }
  }

  render() {
    if (!this.splashDismissed) {
      return html`
        <oc-splash .progress=${this.splashProgress} .statusText=${this.splashStatus}></oc-splash>
      `;
    }
    return html`
      <div class="app-shell">
        <oc-sidebar
          .activeTab=${this.activeTab}
          .gatewayState=${this.gatewayState}
          .sessions=${this.sessions}
          .activeSessionKey=${this.sessionKey}
          .locale=${this.locale}
          @nav-change=${this.handleNavChange}
          @session-select=${this.handleSessionSelect}
          @session-delete=${this.handleSessionDelete}
        ></oc-sidebar>

        <div class="main-content">
          <div class="main-topbar drag-region">
            <span class="topbar-title no-drag">${t(TAB_TITLE_KEYS[this.activeTab])}</span>
          </div>
          <div style="flex:1; overflow:hidden; display:flex; flex-direction:column;">
            ${this.renderView()}
          </div>
        </div>
      </div>
    `;
  }
}
