/**
 * [INPUT]: 依赖 lit，接收 sessions/activeSessionKey/locale 属性，依赖 preferences.ts 的 t()
 * [OUTPUT]: 对外提供 <oc-sidebar> 组件，派发 nav-change / session-select / session-delete 事件
 * [POS]: components/ 的导航 + 任务列表，被 shell.ts 消费
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

import { LitElement, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type { SessionRow } from "../shell.js";
import { t } from "../preferences.js";
import logoUrl from "../assets/logo.svg?url";

export type NavTab = "home" | "chat" | "skills" | "plugins" | "settings" | "logs";

interface NavItem {
  id: NavTab;
  labelKey: string;
  icon: string;
  sectionKey?: string;
}

const NAV_ITEMS: NavItem[] = [
  { sectionKey: "section.workspace", id: "skills", labelKey: "nav.skills", icon: "✧" },
  { id: "plugins", labelKey: "nav.plugins", icon: "⧉" },
  { sectionKey: "section.system", id: "logs", labelKey: "nav.logs", icon: "⎋" },
  { id: "settings", labelKey: "nav.settings", icon: "⚙" },
];

function timeAgo(ts: number | null): string {
  if (!ts) return "";
  const diff = Math.floor((Date.now() - ts) / 1000);
  if (diff < 60) return t("time.justNow");
  if (diff < 3600) return t("time.minutesAgo").replace("{n}", String(Math.floor(diff / 60)));
  if (diff < 86400) return t("time.hoursAgo").replace("{n}", String(Math.floor(diff / 3600)));
  return t("time.daysAgo").replace("{n}", String(Math.floor(diff / 86400)));
}

@customElement("oc-sidebar")
export class Sidebar extends LitElement {
  @property() activeTab: NavTab = "home";
  @property() gatewayState = "stopped";
  @property({ type: Array }) sessions: SessionRow[] = [];
  @property() activeSessionKey = "";
  @property() locale = "zh";

  @state() private ctxMenuKey: string | null = null;
  @state() private ctxMenuPos = { x: 0, y: 0 };
  @state() private confirmDeleteKey: string | null = null;

  createRenderRoot() { return this; }

  connectedCallback() {
    super.connectedCallback();
    this._dismissCtx = this._dismissCtx.bind(this);
    document.addEventListener("click", this._dismissCtx);
  }

  disconnectedCallback() {
    document.removeEventListener("click", this._dismissCtx);
    super.disconnectedCallback();
  }

  private _dismissCtx() {
    if (this.ctxMenuKey) this.ctxMenuKey = null;
  }

  // ── 导航 ──

  private handleNav(tab: NavTab) {
    this.dispatchEvent(new CustomEvent("nav-change", { detail: tab, bubbles: true, composed: true }));
  }

  private handleSessionClick(key: string) {
    this.dispatchEvent(new CustomEvent("session-select", { detail: key, bubbles: true, composed: true }));
  }

  // ── 右键菜单 ──

  private handleContextMenu(e: MouseEvent, key: string) {
    e.preventDefault();
    e.stopPropagation();
    this.ctxMenuKey = key;
    this.ctxMenuPos = { x: e.clientX, y: e.clientY };
  }

  private requestDelete() {
    if (!this.ctxMenuKey) return;
    this.confirmDeleteKey = this.ctxMenuKey;
    this.ctxMenuKey = null;
  }

  private confirmDelete() {
    if (!this.confirmDeleteKey) return;
    this.dispatchEvent(new CustomEvent("session-delete", {
      detail: this.confirmDeleteKey,
      bubbles: true,
      composed: true,
    }));
    this.confirmDeleteKey = null;
  }

  private cancelDelete() {
    this.confirmDeleteKey = null;
  }

  // ── 渲染 ──

  render() {
    let lastSection: string | undefined;

    return html`
      <aside class="sidebar">
        <div class="sidebar-header drag-region">
          <img class="sidebar-logo no-drag" src=${logoUrl} alt="LuClaw" />
          <span class="sidebar-title">LuClaw</span>
        </div>

        <nav class="sidebar-nav">
          <div
            class="sidebar-item ${this.activeTab === "home" ? "active" : ""}"
            @click=${() => this.handleNav("home")}
          >
            <span class="sidebar-icon">✦</span>
            ${t("nav.newTask")}
          </div>

          ${NAV_ITEMS.map((item) => {
            const sectionHeader = item.sectionKey && item.sectionKey !== lastSection
              ? html`<div class="sidebar-section-label">${t(item.sectionKey)}</div>`
              : null;
            if (item.sectionKey) lastSection = item.sectionKey;

            return html`
              ${sectionHeader}
              <div
                class="sidebar-item ${this.activeTab === item.id ? "active" : ""}"
                @click=${() => this.handleNav(item.id)}
              >
                <span class="sidebar-icon">${item.icon}</span>
                ${t(item.labelKey)}
              </div>
            `;
          })}

          ${this.sessions.length > 0 ? html`
            <div class="sidebar-section-label">${t("section.tasks")}</div>
            ${this.sessions.map((s) => {
              const isActive = this.activeTab === "chat" && this.activeSessionKey === s.key;
              const label = s.derivedTitle || s.displayName || s.label || this.formatTaskId(s.key);
              return html`
                <div
                  class="sidebar-item ${isActive ? "active" : ""}"
                  @click=${() => this.handleSessionClick(s.key)}
                  @contextmenu=${(e: MouseEvent) => this.handleContextMenu(e, s.key)}
                  title=${s.key}
                >
                  <span class="sidebar-icon">${s.abortedLastRun ? "△" : "◇"}</span>
                  <span class="sidebar-task-label">${label}</span>
                  <span class="sidebar-task-time">${timeAgo(s.updatedAt)}</span>
                </div>`;
            })}
          ` : nothing}
        </nav>

        <div class="sidebar-footer">
          <div class="sidebar-status">
            <span class="status-dot ${this.gatewayState}"></span>
            Gateway: ${this.gatewayState}
          </div>
        </div>
      </aside>

      ${this.ctxMenuKey ? this.renderContextMenu() : nothing}
      ${this.confirmDeleteKey ? this.renderConfirmDialog() : nothing}
    `;
  }

  private renderContextMenu() {
    return html`
      <div
        class="oc-ctx-menu"
        style="left:${this.ctxMenuPos.x}px; top:${this.ctxMenuPos.y}px;"
        @click=${(e: Event) => e.stopPropagation()}
      >
        <div class="oc-ctx-menu-item danger" @click=${() => this.requestDelete()}>
          ${t("session.delete")}
        </div>
      </div>
    `;
  }

  private renderConfirmDialog() {
    const session = this.sessions.find((s) => s.key === this.confirmDeleteKey);
    const label = session
      ? session.derivedTitle || session.displayName || session.label || this.formatTaskId(session.key)
      : this.confirmDeleteKey;

    return html`
      <div class="oc-overlay" @click=${() => this.cancelDelete()}>
        <div class="oc-confirm-dialog" @click=${(e: Event) => e.stopPropagation()}>
          <div class="oc-confirm-title">${t("session.delete.confirm")}</div>
          <div class="oc-confirm-desc">
            ${t("session.delete.desc")}
            <strong style="display:block; margin-top:6px; word-break:break-all;">${label}</strong>
          </div>
          <div class="oc-confirm-actions">
            <button class="btn" @click=${() => this.cancelDelete()}>${t("btn.cancel")}</button>
            <button class="btn danger" @click=${() => this.confirmDelete()}>${t("session.delete")}</button>
          </div>
        </div>
      </div>
    `;
  }

  private formatTaskId(key: string): string {
    const match = key.match(/task-(\d+)/);
    if (!match) return key;
    const ts = parseInt(match[1], 10);
    if (isNaN(ts)) return key;
    const d = new Date(ts);
    return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}`;
  }
}
