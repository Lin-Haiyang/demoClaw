/**
 * [OUTPUT]: 对外提供 <oc-splash> 启动加载页
 * [POS]: 应用启动时全屏展示，含 logo、标题、进度条、状态文案，支持浅色/深色主题
 */

import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";
import logoUrl from "../assets/logo.svg?url";

@customElement("oc-splash")
export class SplashView extends LitElement {
  @property({ type: Number }) progress = 0;
  @property({ type: String }) statusText = "正在启动...";

  static override styles = css`
    :host {
      display: block;
      width: 100%;
      height: 100%;
      min-height: 100vh;
    }
    .splash {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      padding: 48px 24px;
      background: var(--oc-splash-bg, var(--oc-bg-primary));
      box-sizing: border-box;
    }
    .splash-logo {
      width: 72px;
      height: 72px;
      border-radius: 16px;
      box-shadow: var(--oc-splash-logo-shadow, var(--oc-shadow-md));
      margin-bottom: 28px;
      flex-shrink: 0;
      object-fit: contain;
    }
    .splash-title {
      font-size: 18px;
      font-weight: 600;
      color: var(--oc-text-primary);
      margin-bottom: 24px;
      letter-spacing: -0.2px;
    }
    .splash-progress-wrap {
      width: 100%;
      max-width: 320px;
      height: 6px;
      background: var(--oc-splash-track-bg, var(--oc-bg-input));
      border-radius: 3px;
      overflow: hidden;
      margin-bottom: 12px;
    }
    .splash-progress-fill {
      height: 100%;
      width: var(--splash-progress-pct, 0%);
      background: var(--oc-splash-fill-bg, var(--oc-text-primary));
      border-radius: 3px;
      transition: width 0.25s ease;
    }
    .splash-status {
      font-size: 12px;
      color: var(--oc-text-muted);
    }
  `;

  override render() {
    return html`
      <div class="splash">
        <img class="splash-logo" src=${logoUrl} width="72" height="72" alt="" />
        <div class="splash-title">LuClaw 正在启动中...</div>
        <div class="splash-progress-wrap">
          <div
            class="splash-progress-fill"
            style="--splash-progress-pct: ${Math.min(100, Math.max(0, this.progress))}%"
          ></div>
        </div>
        <div class="splash-status">${this.statusText}</div>
      </div>
    `;
  }
}
