/**
 * [INPUT]: 依赖 lit，依赖 bridge.ts 监听 Gateway 日志
 * [OUTPUT]: 对外提供 <oc-logs> 视图
 * [POS]: views/ 的 Gateway 日志面板
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

import { LitElement, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { api } from "../bridge.js";

interface LogLine {
  level: "info" | "error";
  message: string;
  ts: number;
}

@customElement("oc-logs")
export class LogsView extends LitElement {
  @property() gatewayState = "stopped";
  @state() private logs: LogLine[] = [];
  @state() private autoScroll = true;
  private unsubscribe?: () => void;

  createRenderRoot() { return this; }

  connectedCallback() {
    super.connectedCallback();

    void api.gateway.bufferedLogs().then((buffered) => {
      if (Array.isArray(buffered) && buffered.length > 0) {
        const existing = new Set(this.logs.map((l) => `${l.ts}:${l.message}`));
        const newLogs = buffered
          .filter((b) => !existing.has(`${b.ts}:${b.message}`))
          .map((b) => ({
            level: (b.level === "error" ? "error" : "info") as "info" | "error",
            message: b.message,
            ts: b.ts,
          }));
        if (newLogs.length > 0) {
          this.logs = [...newLogs, ...this.logs];
          if (this.autoScroll) this.scrollToBottom();
        }
      }
    }).catch(() => {});

    this.unsubscribe = api.gateway.onLog((entry) => {
      const typed = entry as { level: string; message: string };
      this.logs = [...this.logs, {
        level: typed.level === "error" ? "error" : "info",
        message: typed.message,
        ts: Date.now(),
      }];
      if (this.logs.length > 2000) {
        this.logs = this.logs.slice(-1500);
      }
      if (this.autoScroll) this.scrollToBottom();
    });
  }

  disconnectedCallback() {
    this.unsubscribe?.();
    super.disconnectedCallback();
  }

  private scrollToBottom() {
    requestAnimationFrame(() => {
      const el = this.querySelector(".log-container");
      if (el) el.scrollTop = el.scrollHeight;
    });
  }

  private clearLogs() {
    this.logs = [];
  }

  private formatTime(ts: number): string {
    return new Date(ts).toLocaleTimeString("en-US", { hour12: false });
  }

  render() {
    return html`
      <div class="main-body">
        <div class="card">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <div>
              <div class="card-title">Gateway Logs</div>
              <div class="card-sub">Live output from the Gateway subprocess.</div>
            </div>
            <div style="display:flex; gap:8px; align-items:center;">
              <label style="display:flex; align-items:center; gap:6px; font-size:12px; color:var(--oc-text-muted); cursor:pointer;">
                <input type="checkbox" .checked=${this.autoScroll} @change=${() => { this.autoScroll = !this.autoScroll; }} />
                Auto-scroll
              </label>
              <button class="btn" @click=${() => this.clearLogs()}>Clear</button>
            </div>
          </div>
        </div>

        <div class="log-container" style="height:calc(100vh - 200px);">
          ${this.logs.length === 0
            ? html`<div style="color:var(--oc-text-muted); padding:20px; text-align:center;">No logs yet. Gateway output will appear here.</div>`
            : this.logs.map((log) => html`
                <div class="log-entry ${log.level}">
                  <span style="color:var(--oc-text-muted);">[${this.formatTime(log.ts)}]</span>
                  ${log.message}
                </div>
              `)}
        </div>
      </div>
    `;
  }
}
