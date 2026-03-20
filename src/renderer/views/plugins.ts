/**
 * [INPUT]: 依赖 lit，依赖 gateway-client.ts 的 channels.status RPC
 * [OUTPUT]: 对外提供 <oc-plugins> 视图（通道插件管理）
 * [POS]: views/ 的通道插件面板，展示 Telegram/Slack/Discord/WhatsApp 等通道状态
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

import { LitElement, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { api } from "../bridge.js";
import { getGatewayClient, type GatewayClient } from "../gateway-client.js";
import { t, type Locale } from "../preferences.js";

// ── 类型 ─────────────────────────────────────────────

interface ChannelAccountSnapshot {
  accountId: string;
  enabled?: boolean;
  configured?: boolean;
  connected?: boolean;
  lastInboundAt?: number | null;
  lastOutboundAt?: number | null;
}

interface ChannelSummary {
  configured?: boolean;
  connected?: boolean;
  [key: string]: unknown;
}

interface ChannelsStatusResponse {
  ts: number;
  channelOrder: string[];
  channelLabels: Record<string, string>;
  channelDetailLabels?: Record<string, string>;
  channelSystemImages?: Record<string, string>;
  channels: Record<string, ChannelSummary>;
  channelAccounts: Record<string, ChannelAccountSnapshot[]>;
  channelDefaultAccountId: Record<string, string>;
}

// ── 组件 ─────────────────────────────────────────────

@customElement("oc-plugins")
export class PluginsView extends LitElement {
  @property() gatewayState = "stopped";
  @property() locale: Locale = "zh";
  @state() private loading = false;
  @state() private error: string | null = null;
  @state() private stale = false;
  @state() private channelOrder: string[] = [];
  @state() private channelLabels: Record<string, string> = {};
  @state() private channels: Record<string, ChannelSummary> = {};
  @state() private channelAccounts: Record<string, ChannelAccountSnapshot[]> = {};
  private client: GatewayClient | null = null;
  private unsubConn?: () => void;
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
    this.unsubConn?.();
    this.unsubReset?.();
    super.disconnectedCallback();
  }

  private subscribeClient() {
    this.unsubConn?.();
    this.client = getGatewayClient();
    const handler = (e: Event) => { if ((e as CustomEvent).detail === true) void this.loadChannels(); };
    this.client.addEventListener("connection-change", handler);
    this.unsubConn = () => this.client!.removeEventListener("connection-change", handler);
    if (this.client.connected) void this.loadChannels();
  }

  // ── 数据加载（出错保留旧数据降级展示）──

  private async loadChannels() {
    if (!this.client?.connected) return;
    this.loading = true;
    try {
      const res = await this.client.request<ChannelsStatusResponse>(
        "channels.status", { probe: false },
      );
      this.channelOrder = res?.channelOrder ?? [];
      this.channelLabels = res?.channelLabels ?? {};
      this.channels = res?.channels ?? {};
      this.channelAccounts = res?.channelAccounts ?? {};
      this.error = null;
      this.stale = false;
    } catch (err) {
      const hasCache = this.channelOrder.length > 0;
      this.error = String(err);
      this.stale = hasCache;
    } finally {
      this.loading = false;
    }
  }

  // ── 渲染 ──

  render() {
    if (this.gatewayState !== "running") {
      return html`
        <div class="empty-state" style="height:100%;">
          <div class="empty-state-icon">⧉</div>
          <div class="empty-state-title">${t("plugins.gatewayRequired")}</div>
          <div class="empty-state-desc">${t("plugins.gatewayRequired.desc")}</div>
          <button class="btn primary" @click=${() => api.gateway.start().catch(() => {})}>${t("btn.start")}</button>
        </div>
      `;
    }

    return html`
      <div class="main-body">
        <div class="card">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:16px; flex-wrap:wrap;">
            <div>
              <div class="card-title">${t("tab.plugins")}</div>
              <div class="card-sub">${t("plugins.desc")}</div>
            </div>
            <button class="btn" ?disabled=${this.loading} @click=${() => this.loadChannels()}>
              ${this.loading ? t("btn.loading") : t("btn.refresh")}
            </button>
          </div>

          ${this.error ? html`
            <div style="margin-top:12px; padding:10px 14px; background:rgba(239,68,68,0.08); border:1px solid rgba(239,68,68,0.2); border-radius:var(--oc-radius-sm);">
              <div style="font-size:13px; color:var(--oc-error); margin-bottom:6px;">
                ${this.stale ? t("plugins.staleWarning") : this.error}
              </div>
              <div style="display:flex; gap:8px;">
                <button class="btn" style="font-size:12px;" @click=${() => this.loadChannels()}>${t("btn.refresh")}</button>
                <button class="btn" style="font-size:12px;" @click=${() => { void api.gateway.restart(); }}>${t("btn.restart")} Gateway</button>
              </div>
            </div>
          ` : nothing}

          <div style="margin-top:8px; font-size:12px; color:var(--oc-text-muted);">
            ${t("plugins.count").replace("{n}", String(this.channelOrder.length))}
          </div>
        </div>

        ${this.channelOrder.length === 0 && !this.loading
          ? html`<div class="empty-state"><div class="empty-state-desc">${t("plugins.empty")}</div></div>`
          : nothing}

        ${this.channelOrder.map((id) => this.renderChannelCard(id))}
      </div>
    `;
  }

  private renderChannelCard(channelId: string) {
    const label = this.channelLabels[channelId] ?? channelId;
    const summary = this.channels[channelId];
    const accounts = this.channelAccounts[channelId] ?? [];
    const configured = summary?.configured === true;
    const hasActiveAccount = accounts.some((a) => a.enabled !== false && a.configured !== false);

    return html`
      <div class="list-item" style="border-radius:var(--oc-radius-sm); margin-bottom:4px; background:var(--oc-bg-card); border:1px solid var(--oc-border); flex-direction:column; align-items:stretch;">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <div class="list-item-info">
            <div class="list-item-name">
              ${label}
              ${configured
                ? html`<span class="badge success" style="margin-left:6px;">${t("plugins.configured")}</span>`
                : html`<span class="badge warning" style="margin-left:6px;">${t("plugins.notConfigured")}</span>`}
              ${hasActiveAccount
                ? html`<span class="badge success" style="margin-left:6px;">${t("plugins.active")}</span>`
                : nothing}
            </div>
            <div class="list-item-desc" style="font-family:var(--oc-font-mono); font-size:11px;">
              ${channelId}
            </div>
          </div>
        </div>

        ${accounts.length > 0 ? html`
          <div style="margin-top:8px; padding-top:8px; border-top:1px solid var(--oc-border);">
            <div style="font-size:11px; color:var(--oc-text-muted); margin-bottom:4px;">
              ${t("plugins.accounts")} (${accounts.length})
            </div>
            ${accounts.map((acct) => this.renderAccount(acct))}
          </div>
        ` : nothing}
      </div>
    `;
  }

  private renderAccount(acct: ChannelAccountSnapshot) {
    const enabled = acct.enabled !== false;
    const configured = acct.configured !== false;

    return html`
      <div style="display:flex; align-items:center; gap:8px; padding:4px 0; font-size:12px;">
        <span style="width:6px; height:6px; border-radius:50%; background:${enabled && configured ? "var(--oc-success)" : "var(--oc-text-muted)"}; flex-shrink:0;"></span>
        <span style="flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
          ${acct.accountId}
        </span>
        ${!configured
          ? html`<span class="badge warning" style="font-size:10px;">${t("plugins.notConfigured")}</span>`
          : !enabled
            ? html`<span class="badge warning" style="font-size:10px;">${t("plugins.accountDisabled")}</span>`
            : nothing}
        ${acct.lastInboundAt ? html`<span style="color:var(--oc-text-muted); font-size:10px;">↓ ${this.formatTime(acct.lastInboundAt)}</span>` : nothing}
        ${acct.lastOutboundAt ? html`<span style="color:var(--oc-text-muted); font-size:10px;">↑ ${this.formatTime(acct.lastOutboundAt)}</span>` : nothing}
      </div>
    `;
  }

  private formatTime(ts: number | null | undefined): string {
    if (!ts) return "";
    const diff = Math.floor((Date.now() - ts) / 1000);
    if (diff < 60) return t("time.justNow");
    if (diff < 3600) return t("time.minutesAgo").replace("{n}", String(Math.floor(diff / 60)));
    if (diff < 86400) return t("time.hoursAgo").replace("{n}", String(Math.floor(diff / 3600)));
    return t("time.daysAgo").replace("{n}", String(Math.floor(diff / 86400)));
  }
}
