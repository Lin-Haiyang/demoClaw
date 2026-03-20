/**
 * [INPUT]: 依赖 lit，依赖 gateway-client.ts 的 WebSocket RPC + chat/agent 事件
 * [OUTPUT]: 对外提供 <oc-chat> 视图
 * [POS]: views/ 的聊天界面，原生 Chat UI 含流式 + 工具执行 + thinking 渲染
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

import { LitElement, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { api } from "../bridge.js";
import { getGatewayClient, type GatewayClient } from "../gateway-client.js";

// ── 类型 ─────────────────────────────────────────────

interface ModelInfo {
  id: string;
  provider: string;
  name?: string;
}

interface ContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  name?: string;
  arguments?: unknown;
  args?: unknown;
}

interface ChatMessage {
  role: "user" | "assistant";
  content: ContentBlock[] | string;
  timestamp?: number;
}

interface ChatEventPayload {
  runId: string;
  sessionKey: string;
  state: "delta" | "final" | "aborted" | "error";
  message?: ChatMessage;
  errorMessage?: string;
}

interface AgentEventPayload {
  runId: string;
  seq: number;
  stream: string;
  ts: number;
  sessionKey?: string;
  data: Record<string, unknown>;
}

// ── 内容提取 ─────────────────────────────────────────

function contentBlocks(msg: unknown): ContentBlock[] {
  const m = msg as ChatMessage | undefined;
  if (!m?.content) return [];
  if (typeof m.content === "string") return [{ type: "text", text: m.content }];
  return m.content;
}

function extractText(msg: unknown): string {
  return contentBlocks(msg)
    .filter((c) => c.type === "text" && c.text)
    .map((c) => c.text!)
    .join("");
}

function extractThinking(msg: unknown): string {
  return contentBlocks(msg)
    .filter((c) => c.type === "thinking" && c.thinking)
    .map((c) => c.thinking!)
    .join("\n");
}

function hasVisibleContent(msg: unknown): boolean {
  const blocks = contentBlocks(msg);
  return blocks.some((c) => {
    if (c.type === "text" && c.text?.trim() && c.text !== "NO_REPLY") return true;
    if (c.type === "thinking" && c.thinking?.trim()) return true;
    if (isToolBlock(c)) return true;
    return false;
  });
}

const TOOL_TYPES = new Set(["tool_use", "tooluse", "tool_call", "toolcall"]);
const TOOL_RESULT_TYPES = new Set(["tool_result", "toolresult", "tool_result_error"]);

function isToolBlock(c: ContentBlock): boolean {
  return TOOL_TYPES.has(c.type) || TOOL_RESULT_TYPES.has(c.type);
}

/**
 * 检测 openclaw 内部的 tool_result 容器消息（AI 读取 SOUL.md、BOOTSTRAP.md 等工作区
 * 文件后产生的原始工具返回消息）。openclaw control-ui 会将这类消息标记为 "toolResult"
 * 角色并在渲染时跳过，我们也应当过滤掉它们，避免暴露提示词内容给用户。
 */
function isToolResultMessage(msg: unknown): boolean {
  const m = msg as Record<string, unknown> | undefined;
  if (!m) return false;
  // 带有 toolCallId / tool_call_id / toolName / tool_name 的消息是工具相关消息
  if (typeof m.toolCallId === "string" || typeof m.tool_call_id === "string") return true;
  if (typeof m.toolName === "string" || typeof m.tool_name === "string") return true;
  // 内容数组含有 tool_result 块
  if (Array.isArray(m.content)) {
    return (m.content as ContentBlock[]).some((c) => {
      const t = (typeof c.type === "string" ? c.type : "").toLowerCase();
      return t === "tool_result" || t === "toolresult" || t === "tool_result_error";
    });
  }
  return false;
}

// ── 组件 ─────────────────────────────────────────────

@customElement("oc-chat")
export class ChatView extends LitElement {
  @property() gatewayState = "stopped";
  @property() sessionKey = "main";
  @state() private messages: ChatMessage[] = [];
  @state() private inputText = "";
  @state() private stream = "";
  @state() private streaming = false;
  @state() private loading = false;
  @state() private error: string | null = null;
  @state() private activeTools: string[] = [];
  @state() private models: ModelInfo[] = [];
  @state() private selectedModel = "";
  @state() private modelDropdownOpen = false;
  @state() private hasConfiguredModels = false;
  private runId: string | null = null;
  private hadToolEvents = false;
  private prevSessionKey = "";
  private client: GatewayClient | null = null;
  private unsubChat?: () => void;
  private unsubAgent?: () => void;
  private unsubReset?: () => void;
  private readyPromise: Promise<void> = Promise.resolve();
  private resolveConnection!: () => void;
  private connectionReady = new Promise<void>(r => { this.resolveConnection = r; });

  createRenderRoot() { return this; }

  connectedCallback() {
    super.connectedCallback();
    this.prevSessionKey = this.sessionKey;
    this.subscribeClient();

    const resetHandler = () => this.subscribeClient();
    window.addEventListener("oc-gateway-client-reset", resetHandler);
    this.unsubReset = () => window.removeEventListener("oc-gateway-client-reset", resetHandler);
  }

  updated(changed: Map<string, unknown>) {
    if (changed.has("sessionKey") && this.sessionKey !== this.prevSessionKey) {
      this.prevSessionKey = this.sessionKey;
      this.messages = [];
      this.stream = "";
      this.streaming = false;
      this.activeTools = [];
      this.error = null;
      this.runId = null;
      this.hadToolEvents = false;
      if (this.client?.connected) this.readyPromise = this.loadHistory();
    }
  }

  disconnectedCallback() {
    this.unsubChat?.();
    this.unsubAgent?.();
    this.client?.removeEventListener("connection-change", this.onConnectionChange);
    this.unsubReset?.();
    super.disconnectedCallback();
  }

  private subscribeClient() {
    this.unsubChat?.();
    this.unsubAgent?.();
    this.client?.removeEventListener("connection-change", this.onConnectionChange);
    this.client = getGatewayClient();
    this.unsubChat = this.client.on("chat", (p) => this.handleChatEvent(p as ChatEventPayload));
    this.unsubAgent = this.client.on("agent", (p) => this.handleAgentEvent(p as AgentEventPayload));
    this.client.addEventListener("connection-change", this.onConnectionChange);
    console.info("[chat] subscribeClient, sessionKey:", this.sessionKey, "client.connected:", this.client.connected);
    if (this.client.connected) {
      this.readyPromise = this.loadHistory();
      void this.loadModels();
      this.resolveConnection();
    }
  }

  private onConnectionChange = (e: Event) => {
    if ((e as CustomEvent).detail === true) {
      this.readyPromise = this.loadHistory();
      void this.loadModels();
      this.resolveConnection();
    }
  };

  // ── 模型加载 ──

  private async loadModels() {
    if (!this.client?.connected) return;
    try {
      const [modelsRes, configRes] = await Promise.all([
        this.client.request<{ models?: ModelInfo[] }>("models.list"),
        this.client.request<{ config?: { models?: { providers?: Record<string, { apiKey?: string }> } } }>("config.get", {}),
      ]);
      this.models = Array.isArray(modelsRes?.models) ? modelsRes.models : [];
      const providers = configRes?.config?.models?.providers ?? {};
      this.hasConfiguredModels = Object.values(providers).some(
        (p) => typeof p.apiKey === "string" && p.apiKey.trim() !== "",
      );
      if (!this.selectedModel && this.models.length > 0) {
        const first = this.models[0];
        void this.selectModel(`${first.provider}/${first.id}`);
      }
    } catch (err) {
      console.error("[chat] loadModels failed:", err);
    }
  }

  setModelFromHome(model: string) {
    this.selectedModel = model;
  }

  private async selectModel(modelValue: string) {
    if (!this.client?.connected || modelValue === this.selectedModel) return;
    this.selectedModel = modelValue;
    this.modelDropdownOpen = false;
    if (!modelValue) return;
    try {
      await this.client.request("sessions.patch", {
        key: this.sessionKey,
        model: modelValue,
      });
    } catch (err) {
      console.error("[chat] sessions.patch model failed:", err);
      this.error = `Failed to set model: ${err}`;
    }
  }

  // ── 历史加载 ──

  private async loadHistory() {
    if (!this.client?.connected) return;
    this.loading = true;
    try {
      const res = await this.client.request<{ messages?: ChatMessage[] }>(
        "chat.history", { sessionKey: this.sessionKey, limit: 200 },
      );
      this.messages = (res?.messages ?? []).filter(
        (m) => hasVisibleContent(m) && !isToolResultMessage(m),
      );
      this.scrollToBottom();
    } catch (err) {
      this.error = String(err);
    } finally {
      this.loading = false;
    }
  }

  // ── 发送消息 ──

  async sendMessage(text?: string) {
    console.info("[chat] sendMessage called, sessionKey:", this.sessionKey, "text:", (text ?? this.inputText).slice(0, 30));
    const timeout = new Promise<never>((_, rej) =>
      setTimeout(() => rej(new Error("Gateway connection timeout (10s)")), 10_000),
    );
    try {
      await Promise.race([this.connectionReady, timeout]);
    } catch (err) {
      console.error("[chat] sendMessage: connection timeout!", err);
      this.error = String(err);
      return;
    }
    await this.readyPromise;

    const msg = (text ?? this.inputText).trim();
    if (!msg || !this.client?.connected) {
      console.info("[chat] sendMessage: bailed — msg empty:", !msg, "connected:", this.client?.connected);
      return;
    }
    this.inputText = "";
    this.error = null;

    const userMsg: ChatMessage = {
      role: "user",
      content: [{ type: "text", text: msg }],
      timestamp: Date.now(),
    };
    this.messages = [...this.messages, userMsg];
    this.scrollToBottom();

    const id = crypto.randomUUID();
    this.runId = id;
    this.stream = "";
    this.streaming = true;
    this.hadToolEvents = false;
    this.activeTools = [];

    try {
      console.info("[chat] sending chat.send, sessionKey:", this.sessionKey, "msg:", msg.slice(0, 30));
      await this.client.request("chat.send", {
        sessionKey: this.sessionKey,
        message: msg,
        deliver: false,
        idempotencyKey: id,
      });
      console.info("[chat] chat.send OK");
    } catch (err) {
      console.error("[chat] chat.send FAILED:", err);
      this.streaming = false;
      this.runId = null;
      this.error = String(err);
      this.messages = [...this.messages, {
        role: "assistant",
        content: [{ type: "text", text: `Error: ${this.error}` }],
        timestamp: Date.now(),
      }];
    }
  }

  // ── 中止 ──

  private async handleAbort() {
    if (!this.client?.connected || !this.runId) return;
    try {
      await this.client.request("chat.abort", { sessionKey: this.sessionKey, runId: this.runId });
    } catch { /* best-effort */ }
  }

  // ── Agent 事件：追踪工具执行 ──

  private handleAgentEvent(payload: AgentEventPayload) {
    if (payload.sessionKey && payload.sessionKey !== this.sessionKey) return;
    if (payload.stream !== "tool") return;

    this.hadToolEvents = true;
    const data = payload.data ?? {};
    const name = typeof data.name === "string" ? data.name : "tool";
    const phase = typeof data.phase === "string" ? data.phase : "";
    const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : "";

    if (phase === "start") {
      this.activeTools = [...this.activeTools, `${name}@@${toolCallId}`];
    } else if (phase === "result") {
      this.activeTools = this.activeTools.filter((t) => !t.endsWith(`@@${toolCallId}`));
    }
    this.scrollToBottom();
  }

  // ── Chat 事件：流式文本 + 终态 ──

  private handleChatEvent(payload: ChatEventPayload) {
    console.info("[chat] event:", payload.state, "sessionKey:", payload.sessionKey, "mine:", this.sessionKey);
    if (payload.sessionKey !== this.sessionKey) return;

    if (payload.state === "delta") {
      const text = extractText(payload.message);
      if (text && text !== "NO_REPLY") {
        this.stream = text.length >= this.stream.length ? text : this.stream;
        this.scrollToBottom();
      }
    } else if (payload.state === "final") {
      const savedStream = this.stream;
      const hadTools = this.hadToolEvents;
      this.resetStreamState();
      if (hadTools) {
        void this.loadHistory();
      } else {
        const finalMsg = payload.message as ChatMessage | undefined;
        if (finalMsg && hasVisibleContent(finalMsg)) {
          this.messages = [...this.messages, finalMsg];
        } else if (savedStream.trim()) {
          this.messages = [...this.messages, {
            role: "assistant",
            content: [{ type: "text", text: savedStream }],
            timestamp: Date.now(),
          }];
        } else {
          void this.loadHistory();
        }
      }
    } else if (payload.state === "aborted") {
      const savedStream = this.stream;
      const hadTools = this.hadToolEvents;
      this.resetStreamState();
      if (savedStream.trim()) {
        this.messages = [...this.messages, {
          role: "assistant",
          content: [{ type: "text", text: savedStream + "\n\n_(aborted)_" }],
          timestamp: Date.now(),
        }];
      }
      if (hadTools) void this.loadHistory();
    } else if (payload.state === "error") {
      this.error = payload.errorMessage ?? "chat error";
      this.resetStreamState();
    }
  }

  private resetStreamState() {
    this.stream = "";
    this.streaming = false;
    this.runId = null;
    this.hadToolEvents = false;
    this.activeTools = [];
    this.scrollToBottom();
  }

  private scrollToBottom() {
    void this.updateComplete.then(() => {
      requestAnimationFrame(() => {
        const el = this.querySelector(".chat-messages");
        if (el) el.scrollTop = el.scrollHeight;
      });
    });
  }

  // ── 输入处理 ──

  private handleKeyDown(e: KeyboardEvent) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void this.sendMessage();
    }
  }

  // ── 渲染 ──

  render() {
    if (this.gatewayState !== "running") {
      return html`
        <div class="empty-state" style="height:100%;">
          <div class="empty-state-icon">⚡</div>
          <div class="empty-state-title">Gateway Not Running</div>
          <div class="empty-state-desc">Start the Gateway to access the chat interface.</div>
          <button class="btn primary" @click=${() => api.gateway.start().catch(() => {})}>Start Gateway</button>
        </div>
      `;
    }

    return html`
      <div style="display:flex; flex-direction:column; flex:1; min-height:0;">
        <div class="chat-messages" style="flex:1; overflow-y:auto; padding:16px 24px;">
          ${this.loading ? html`<div style="text-align:center; color:var(--oc-text-muted); padding:40px;">Loading history…</div>` : nothing}
          ${this.messages.map((msg) => this.renderMessage(msg))}
          ${this.streaming ? this.renderStreamArea() : nothing}
          ${this.error ? html`<div class="badge error" style="margin:8px 0; padding:8px 12px;">${this.error}</div>` : nothing}
        </div>

        <div style="padding:12px 24px; border-top:1px solid var(--oc-border);">
          ${this.models.length > 0 && this.hasConfiguredModels
            ? this.renderModelSelector()
            : this.models.length > 0 && !this.hasConfiguredModels
              ? html`<div class="model-config-guide" @click=${() => this.dispatchEvent(new CustomEvent("nav-change", { detail: "settings", bubbles: true, composed: true }))}>
                  <span style="opacity:0.7;">⚙</span> 未配置模型，点击前往设置
                </div>`
              : nothing}
          <div class="chat-input-row">
            <textarea
              class="chat-input-box"
              placeholder="${!this.hasConfiguredModels && this.client?.connected ? "请先在设置中配置模型…" : "Type a message…"}"
              rows="1"
              .value=${this.inputText}
              @input=${(e: Event) => { this.inputText = (e.target as HTMLTextAreaElement).value; }}
              @keydown=${this.handleKeyDown}
              ?disabled=${!this.client?.connected || !this.hasConfiguredModels}
            ></textarea>
            ${this.streaming
              ? html`<button class="chat-send-btn" @click=${this.handleAbort} title="Stop" style="background:var(--oc-danger);">■</button>`
              : html`<button class="chat-send-btn" @click=${() => this.sendMessage()} ?disabled=${!this.inputText.trim() || !this.hasConfiguredModels} title="Send">↑</button>`}
          </div>
        </div>
      </div>
    `;
  }

  // ── 消息渲染：支持 thinking / tool / text ──

  private renderMessage(msg: ChatMessage) {
    const isUser = msg.role === "user";
    if (isUser) {
      return html`
        <div style="display:flex; margin-bottom:12px; justify-content:flex-end;">
          <div class="chat-bubble chat-bubble-user">${extractText(msg)}</div>
        </div>`;
    }

    const blocks = contentBlocks(msg);
    const thinking = extractThinking(msg);
    const text = extractText(msg);
    const tools = blocks.filter(isToolBlock);

    return html`
      <div style="display:flex; flex-direction:column; gap:6px; margin-bottom:12px;">
        ${thinking ? this.renderThinking(thinking) : nothing}
        ${tools.map((t) => this.renderToolBlock(t))}
        ${text.trim() && text !== "NO_REPLY"
          ? html`<div class="chat-bubble chat-bubble-assistant">${text}</div>`
          : nothing}
      </div>`;
  }

  private renderThinking(thinking: string) {
    return html`
      <details class="chat-thinking-details">
        <summary>Thinking…</summary>
        <div class="chat-thinking-body">${thinking}</div>
      </details>`;
  }

  private renderToolBlock(block: ContentBlock) {
    const name = block.name ?? "tool";
    if (TOOL_RESULT_TYPES.has(block.type)) {
      const output = block.text ?? (block as unknown as Record<string, unknown>).output as string ?? "";
      const preview = output.length > 300 ? output.slice(0, 300) + "…" : output;
      return html`
        <div class="chat-tool-card result">
          <span class="chat-tool-icon">✓</span>
          <span class="chat-tool-name">${name}</span>
          ${preview ? html`<pre class="chat-tool-output">${preview}</pre>` : nothing}
        </div>`;
    }
    return html`
      <div class="chat-tool-card">
        <span class="chat-tool-icon">⚙</span>
        <span class="chat-tool-name">${name}</span>
      </div>`;
  }

  // ── 模型选择器 ──

  private renderModelSelector() {
    const selected = this.models.find((m) => `${m.provider}/${m.id}` === this.selectedModel);
    const display = selected ? (selected.name && selected.name !== selected.id ? selected.name : selected.id) : (this.models[0]?.name ?? this.models[0]?.id ?? "Select model");
    return html`
      <div class="model-selector-wrap">
        <button
          class="model-selector-trigger"
          @click=${() => { this.modelDropdownOpen = !this.modelDropdownOpen; }}
          title="Select model"
        >
          <span class="model-selector-icon">⚡</span>
          <span class="model-selector-label">${display}</span>
          <span class="model-selector-arrow">${this.modelDropdownOpen ? "▲" : "▼"}</span>
        </button>
        ${this.modelDropdownOpen ? html`
          <div class="model-dropdown-backdrop" @click=${() => { this.modelDropdownOpen = false; }}></div>
          <div class="model-dropdown">
            ${this.models.map((m) => {
              const value = `${m.provider}/${m.id}`;
              const label = m.name && m.name !== m.id ? `${m.name}` : m.id;
              return html`
                <div
                  class="model-dropdown-item ${this.selectedModel === value ? "active" : ""}"
                  @click=${() => this.selectModel(value)}
                  title=${value}
                >
                  <span class="model-item-name">${label}</span>
                  <span class="model-item-provider">${m.provider}</span>
                </div>`;
            })}
          </div>
        ` : nothing}
      </div>`;
  }

  // ── 流式区域：文本 + 工具活动 ──

  private renderStreamArea() {
    const toolNames = this.activeTools.map((t) => t.split("@@")[0]);
    const hasText = this.stream.trim().length > 0;
    const hasTools = toolNames.length > 0;
    const idle = !hasText && !hasTools;

    return html`
      <div style="display:flex; flex-direction:column; gap:6px; margin-bottom:12px;">
        ${hasTools ? toolNames.map((n) => html`
          <div class="chat-tool-card running">
            <span class="chat-tool-icon spin">⚙</span>
            <span class="chat-tool-name">${n}</span>
            <span class="chat-tool-status">running…</span>
          </div>`) : nothing}
        ${hasText ? html`
          <div class="chat-bubble chat-bubble-assistant">
            ${this.stream}<span class="stream-cursor">▊</span>
          </div>` : nothing}
        ${idle ? html`
          <div class="chat-bubble chat-bubble-assistant" style="color:var(--oc-text-muted);">
            <span class="stream-cursor">▊</span> Thinking…
          </div>` : nothing}
      </div>`;
  }
}
