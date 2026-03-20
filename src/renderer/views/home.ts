/**
 * [INPUT]: 依赖 lit，依赖 bridge.ts 获取 Gateway 状态，依赖 gateway-client.ts 发送消息
 * [OUTPUT]: 对外提供 <oc-home> 首页视图
 * [POS]: views/ 的首页，WorkBuddy 风格的欢迎页 + Ask anything 直连 GatewayClient
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

import { LitElement, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { t, type Locale } from "../preferences.js";
import { getGatewayClient, type GatewayClient } from "../gateway-client.js";

interface ModelInfo {
  id: string;
  provider: string;
  name?: string;
}

const QUICK_ACTIONS = [
  { labelKey: "home.action.chat", tab: "chat" },
  { labelKey: "home.action.skills", tab: "skills" },
  { labelKey: "home.action.plugins", tab: "plugins" },
  { labelKey: "home.action.logs", tab: "logs" },
  { labelKey: "home.action.settings", tab: "settings" },
];

@customElement("oc-home")
export class HomeView extends LitElement {
  @property() gatewayState = "stopped";
  @property() locale: Locale = "zh";
  @state() private chatMessage = "";
  @state() private models: ModelInfo[] = [];
  @state() private selectedModel = "";
  @state() private modelDropdownOpen = false;
  @state() private hasConfiguredModels = false;
  private client: GatewayClient | null = null;
  private onConnChange = (e: Event) => {
    if ((e as CustomEvent).detail === true) void this.loadModels();
  };

  private unsubReset?: () => void;

  createRenderRoot() { return this; }

  connectedCallback() {
    super.connectedCallback();
    this.subscribeClient();

    const resetHandler = () => this.subscribeClient();
    window.addEventListener("oc-gateway-client-reset", resetHandler);
    this.unsubReset = () => window.removeEventListener("oc-gateway-client-reset", resetHandler);
  }

  disconnectedCallback() {
    this.client?.removeEventListener("connection-change", this.onConnChange);
    this.unsubReset?.();
    super.disconnectedCallback();
  }

  private subscribeClient() {
    this.client?.removeEventListener("connection-change", this.onConnChange);
    this.client = getGatewayClient();
    this.client.addEventListener("connection-change", this.onConnChange);
    if (this.client.connected) void this.loadModels();
  }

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
        this.selectedModel = `${first.provider}/${first.id}`;
      }
    } catch (err) {
      console.error("[home] loadModels failed:", err);
    }
  }

  private selectModel(value: string) {
    this.selectedModel = value;
    this.modelDropdownOpen = false;
  }

  private navigateTo(tab: string) {
    this.dispatchEvent(new CustomEvent("nav-change", { detail: tab, bubbles: true, composed: true }));
  }

  private handleSend() {
    const msg = this.chatMessage.trim();
    if (!msg) return;
    this.chatMessage = "";
    this.dispatchEvent(new CustomEvent("quick-chat", {
      detail: { message: msg, model: this.selectedModel || undefined },
      bubbles: true, composed: true,
    }));
    this.navigateTo("chat");
  }

  private handleKeyDown(e: KeyboardEvent) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      this.handleSend();
    }
  }

  render() {
    return html`
      <div class="main-body" style="display:flex; flex-direction:column; align-items:center; justify-content:center; min-height:100%;">
        <div class="empty-state">
          <div class="empty-state-icon">🐾</div>
          <div class="empty-state-title">${t("home.title")}</div>
          <div class="empty-state-desc">${t("home.desc")}</div>
        </div>

        <div style="width:100%; max-width:640px; padding:0 24px;">
          <div class="card" style="padding:16px;">
            ${this.models.length > 0 && this.hasConfiguredModels
              ? this.renderModelSelector()
              : this.models.length > 0 && !this.hasConfiguredModels
                ? html`<div class="model-config-guide" @click=${() => this.navigateTo("settings")} title="${t("home.configModels.tooltip")}">
                    <span style="opacity:0.7;">⚙</span> ${t("home.configModels")}
                  </div>`
                : nothing}
            <div class="chat-input-row">
              <textarea
                class="chat-input-box"
                placeholder="${!this.hasConfiguredModels && this.gatewayState === "running" ? t("home.placeholder.noModel") : t("home.placeholder")}"
                rows="1"
                .value=${this.chatMessage}
                @input=${(e: Event) => { this.chatMessage = (e.target as HTMLTextAreaElement).value; }}
                @keydown=${this.handleKeyDown}
                ?disabled=${this.gatewayState !== "running" || !this.hasConfiguredModels}
              ></textarea>
              <button
                class="chat-send-btn"
                @click=${this.handleSend}
                ?disabled=${!this.chatMessage.trim() || this.gatewayState !== "running" || !this.hasConfiguredModels}
                title="${t("home.send")}"
              >↑</button>
            </div>
          </div>

          <div class="quick-actions">
            ${QUICK_ACTIONS.map(
              (action) => html`
                <div class="quick-action-chip" @click=${() => this.navigateTo(action.tab)}>
                  ${t(action.labelKey)}
                </div>
              `,
            )}
          </div>
        </div>
      </div>
    `;
  }

  private renderModelSelector() {
    const selected = this.models.find((m) => `${m.provider}/${m.id}` === this.selectedModel);
    const display = selected ? (selected.name && selected.name !== selected.id ? selected.name : selected.id) : (this.models[0]?.name ?? this.models[0]?.id ?? "Select model");
    return html`
      <div class="model-selector-wrap" style="margin-bottom:8px;">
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
}
