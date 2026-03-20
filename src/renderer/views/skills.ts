/**
 * [INPUT]: 依赖 lit，依赖 gateway-client.ts 进行 WebSocket RPC，依赖 bridge.ts 的 dialog API
 * [OUTPUT]: 对外提供 <oc-skills> 视图（含本地导入）
 * [POS]: views/ 的 Skills 管理面板，通过 WebSocket RPC 直连 Gateway
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

import { LitElement, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { api } from "../bridge.js";
import { getGatewayClient, type GatewayClient } from "../gateway-client.js";
import { t, type Locale } from "../preferences.js";

// ── 类型 ─────────────────────────────────────────────

interface SkillConfigCheck { path: string; satisfied: boolean }
interface SkillInstallOption { id: string; kind: string; label: string; bins: string[] }

interface SkillEntry {
  name: string;
  description: string;
  source: string;
  skillKey: string;
  emoji?: string;
  always: boolean;
  disabled: boolean;
  eligible: boolean;
  missing: { bins: string[]; env: string[]; config: string[]; os: string[] };
  configChecks: SkillConfigCheck[];
  install: SkillInstallOption[];
}

interface SkillsReport {
  skills: SkillEntry[];
  workspaceDir: string;
  managedSkillsDir: string;
}

const SOURCE_PRIORITY: Record<string, number> = {
  "openclaw-managed": 0,
  "openclaw-workspace": 1,
  "openclaw-bundled": 2,
  "openclaw-extra": 3,
};

function dedupeSkills(skills: SkillEntry[]): SkillEntry[] {
  const map = new Map<string, SkillEntry>();
  for (const s of skills) {
    const existing = map.get(s.name);
    if (!existing || (SOURCE_PRIORITY[s.source] ?? 9) < (SOURCE_PRIORITY[existing.source] ?? 9)) {
      map.set(s.name, s);
    }
  }
  return [...map.values()];
}

// ── 组件 ─────────────────────────────────────────────

@customElement("oc-skills")
export class SkillsView extends LitElement {
  @property() gatewayState = "stopped";
  @property() locale: Locale = "zh";
  @state() private loading = false;
  @state() private skills: SkillEntry[] = [];
  @state() private error: string | null = null;
  @state() private filter = "";
  @state() private busyKey: string | null = null;
  @state() private importing = false;
  @state() private apiKeyEdits: Record<string, string> = {};
  @state() private installResult: { skillKey: string; ok: boolean; message: string } | null = null;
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
    const handler = (e: Event) => { if ((e as CustomEvent).detail === true) void this.loadSkills(); };
    this.client.addEventListener("connection-change", handler);
    this.unsubConn = () => this.client!.removeEventListener("connection-change", handler);
    if (this.client.connected) void this.loadSkills();
  }

  // ── 数据加载 ──

  private async loadSkills() {
    if (!this.client?.connected) return;
    this.loading = true;
    this.error = null;
    try {
      const res = await this.client.request<SkillsReport>("skills.status", {});
      this.skills = dedupeSkills(res?.skills ?? []);
    } catch (err) {
      this.error = String(err);
    } finally {
      this.loading = false;
    }
  }

  // ── 本地导入（复制到 ~/.openclaw/skills/）──

  private async handleImportLocal() {
    const dir = await api.dialog.openDirectory();
    if (!dir) return;
    this.importing = true;
    this.error = null;
    try {
      const res = await api.skills.importLocal(dir);
      if (!res.ok) {
        this.error = res.error === "no_skill_found" ? t("skills.import.noSkill") : (res.error ?? "import failed");
        return;
      }
      // Gateway 文件监听器会自动检测 SKILL.md 变更，延迟刷新等其生效
      setTimeout(() => void this.loadSkills(), 2000);
    } catch (err) {
      this.error = String(err);
    } finally {
      this.importing = false;
    }
  }

  // ── 操作 ──

  private async handleToggle(skill: SkillEntry) {
    this.busyKey = skill.skillKey;
    try {
      await this.client!.request("skills.update", { skillKey: skill.skillKey, enabled: !skill.disabled });
      await this.loadSkills();
    } catch (err) {
      this.error = String(err);
    } finally {
      this.busyKey = null;
    }
  }

  private async handleSaveApiKey(skill: SkillEntry) {
    const value = this.apiKeyEdits[skill.skillKey]?.trim();
    if (!value) return;
    this.busyKey = skill.skillKey;
    try {
      await this.client!.request("skills.update", { skillKey: skill.skillKey, apiKey: value });
      this.apiKeyEdits = { ...this.apiKeyEdits, [skill.skillKey]: "" };
      await this.loadSkills();
    } catch (err) {
      this.error = String(err);
    } finally {
      this.busyKey = null;
    }
  }

  private static readonly INSTALL_HINTS: Array<[RegExp, string]> = [
    [/Command Line Tools are too outdated/i, "请在终端运行: xcode-select --install"],
    [/No available formula or cask/i, "该 brew formula 不存在或已下线，可尝试手动安装"],
    [/brew not installed/i, "请先安装 Homebrew: https://brew.sh"],
    [/uv not installed/i, "请先安装 uv: https://docs.astral.sh/uv/getting-started/installation/"],
    [/go not installed/i, "请先安装 Go: https://go.dev/doc/install"],
    [/EACCES|permission denied/i, "权限不足，请检查目录权限或使用管理员权限安装"],
    [/network|ETIMEDOUT|ECONNREFUSED|fetch failed/i, "网络连接失败，请检查网络后重试"],
  ];

  private resolveInstallMessage(raw: string): string {
    for (const [pattern, hint] of SkillsView.INSTALL_HINTS) {
      if (pattern.test(raw)) return `${raw}\n💡 ${hint}`;
    }
    return raw;
  }

  private async handleInstall(skill: SkillEntry) {
    const opt = skill.install[0];
    if (!opt) return;
    if (!this.client?.connected) {
      this.error = "Gateway not connected";
      return;
    }
    console.info("[skills] install start:", skill.name, "installId:", opt.id, "kind:", opt.kind);
    this.busyKey = skill.skillKey;
    this.installResult = null;
    this.error = null;
    try {
      const timeout = 5 * 60_000;
      const result = await Promise.race([
        this.client.request<{ ok: boolean; message?: string }>(
          "skills.install",
          { name: skill.name, installId: opt.id },
        ),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("INSTALL_TIMEOUT")), timeout),
        ),
      ]);
      console.info("[skills] install result:", skill.name, result);
      this.installResult = { skillKey: skill.skillKey, ok: true, message: t("skills.install.success") };
      await this.loadSkills();
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      console.error("[skills] install failed:", skill.name, raw);
      const isTimeout = raw.includes("INSTALL_TIMEOUT");
      const message = isTimeout ? t("skills.install.timeout") : this.resolveInstallMessage(raw);
      this.installResult = { skillKey: skill.skillKey, ok: false, message };
    } finally {
      this.busyKey = null;
    }
  }

  private get filteredSkills(): SkillEntry[] {
    const q = this.filter.trim().toLowerCase();
    if (!q) return this.skills;
    return this.skills.filter((s) =>
      [s.name, s.description, s.source].join(" ").toLowerCase().includes(q),
    );
  }

  // ── 渲染 ──

  render() {
    if (this.gatewayState !== "running") {
      return html`
        <div class="empty-state" style="height:100%;">
          <div class="empty-state-icon">✧</div>
          <div class="empty-state-title">Gateway Required</div>
          <div class="empty-state-desc">Start the Gateway to manage skills.</div>
          <button class="btn primary" @click=${() => api.gateway.start().catch(() => {})}>Start Gateway</button>
        </div>
      `;
    }

    const skills = this.filteredSkills;

    return html`
      <div class="main-body">
        <div class="card">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:16px; flex-wrap:wrap;">
            <div>
              <div class="card-title">${t("tab.skills")}</div>
              <div class="card-sub">${t("skills.desc")}</div>
            </div>
            <div style="display:flex; gap:8px;">
              <button class="btn" ?disabled=${this.importing}
                @click=${() => this.handleImportLocal()}>
                ${this.importing ? t("btn.loading") : t("skills.import")}
              </button>
              <a class="btn" href="https://clawhub.com" target="_blank" rel="noreferrer"
                @click=${(e: Event) => { e.preventDefault(); void api.shell.openExternal("https://clawhub.com"); }}>
                ${t("skills.store")}
              </a>
              <button class="btn" ?disabled=${this.loading} @click=${() => this.loadSkills()}>
                ${this.loading ? t("btn.loading") : t("btn.refresh")}
              </button>
            </div>
          </div>

          <div style="margin-top:14px;">
            <input
              class="input"
              placeholder="${t("skills.search")}…"
              .value=${this.filter}
              @input=${(e: Event) => { this.filter = (e.target as HTMLInputElement).value; }}
            />
          </div>

          ${this.error ? html`<div class="badge error" style="margin-top:12px; padding:8px 12px;">${this.error}</div>` : nothing}

          <div style="margin-top:8px; font-size:12px; color:var(--oc-text-muted);">
            ${t("skills.count").replace("{n}", String(skills.length))}
          </div>
        </div>

        ${skills.length === 0 && !this.loading
          ? html`<div class="empty-state"><div class="empty-state-desc">${t("skills.empty")}</div></div>`
          : nothing}

        ${skills.map((skill) => this.renderSkillCard(skill))}
      </div>
    `;
  }

  private renderSkillCard(skill: SkillEntry) {
    const enabled = !skill.disabled;
    const hasMissingBins = skill.missing.bins.length > 0;
    const hasMissingEnv = skill.missing.env.length > 0;
    const hasMissingConfig = skill.missing.config.length > 0;
    const hasMissing = hasMissingBins || hasMissingEnv || hasMissingConfig;
    const canInstall = skill.install.length > 0 && hasMissingBins;
    const isBusy = this.busyKey === skill.skillKey;
    const result = this.installResult?.skillKey === skill.skillKey ? this.installResult : null;

    return html`
      <div class="list-item" style="border-radius:var(--oc-radius-sm); margin-bottom:4px; background:var(--oc-bg-card); border:1px solid var(--oc-border); flex-direction:column; align-items:stretch;">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <div class="list-item-info">
            <div class="list-item-name">
              ${skill.emoji ? html`<span style="margin-right:4px;">${skill.emoji}</span>` : nothing}
              ${skill.name}
              ${enabled
                ? html`<span class="badge success" style="margin-left:6px;">${t("skills.enabled")}</span>`
                : html`<span class="badge warning" style="margin-left:6px;">${t("skills.disabled")}</span>`}
              ${hasMissing ? html`<span class="badge error" style="margin-left:6px;">${t("skills.missingDeps")}</span>` : nothing}
            </div>
            ${skill.description ? html`<div class="list-item-desc">${skill.description}</div>` : nothing}
            ${skill.source ? html`<div class="list-item-desc" style="font-family:var(--oc-font-mono); font-size:11px;">📂 ${skill.source}</div>` : nothing}
          </div>
          <div class="list-item-actions">
            ${canInstall
              ? html`<button class="btn" ?disabled=${isBusy} @click=${() => this.handleInstall(skill)}>
                  ${isBusy ? t("skills.installing") : t("skills.install")}
                </button>`
              : nothing}
            <label class="toggle">
              <input type="checkbox" .checked=${enabled} @change=${() => this.handleToggle(skill)} ?disabled=${isBusy} />
              <span class="toggle-track"></span>
            </label>
          </div>
        </div>

        ${hasMissingBins ? html`
          <div style="margin-top:6px; font-size:11px; color:var(--oc-text-muted);">
            ${t("skills.missingBins")}: <code style="font-size:11px;">${skill.missing.bins.join(", ")}</code>
            ${canInstall ? html` — <span style="font-size:11px;">${skill.install[0].label}</span>` : nothing}
          </div>
        ` : nothing}

        ${hasMissingEnv ? html`
          <div style="margin-top:4px; font-size:11px; color:var(--oc-text-muted);">
            ${t("skills.missingEnv")}: <code style="font-size:11px;">${skill.missing.env.join(", ")}</code>
          </div>
        ` : nothing}

        ${result ? html`
          <div class="badge ${result.ok ? "success" : "error"}" style="margin-top:8px; padding:6px 10px; font-size:12px; word-break:break-word; white-space:pre-line;">
            ${result.message}
          </div>
        ` : nothing}

        ${hasMissingConfig ? html`
          <div style="margin-top:8px; padding-top:8px; border-top:1px solid var(--oc-border); display:flex; gap:8px; align-items:center;">
            <input
              class="input"
              type="password"
              style="flex:1; font-size:12px;"
              placeholder="API Key for ${skill.missing.config[0] ?? 'config'}…"
              .value=${this.apiKeyEdits[skill.skillKey] ?? ""}
              @input=${(e: Event) => {
                this.apiKeyEdits = { ...this.apiKeyEdits, [skill.skillKey]: (e.target as HTMLInputElement).value };
              }}
            />
            <button class="btn primary" style="font-size:12px;"
              ?disabled=${!this.apiKeyEdits[skill.skillKey]?.trim() || isBusy}
              @click=${() => this.handleSaveApiKey(skill)}>
              Save Key
            </button>
          </div>
        ` : nothing}
      </div>
    `;
  }
}
