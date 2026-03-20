/**
 * [INPUT]: 依赖 lit，依赖 gateway-client.ts 进行 WebSocket RPC，依赖 bridge.ts 控制 Gateway 生命周期，依赖 preferences.ts
 * [OUTPUT]: 对外提供 <oc-settings> 视图
 * [POS]: views/ 的设置面板，管理偏好设置、API Key、模型配置和 Gateway 生命周期
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

import { LitElement, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { api } from "../bridge.js";
import { getGatewayClient, type GatewayClient } from "../gateway-client.js";
import {
  getPreferences, setTheme, setLocale, refreshLocale, t,
  type Theme, type Locale,
} from "../preferences.js";

// ── 常量 ─────────────────────────────────────────────

const REDACTED = "__OPENCLAW_REDACTED__";

const PROVIDER_LABELS: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google AI",
  deepseek: "DeepSeek",
  kimi: "Kimi",
  minimax: "MiniMax",
  glm: "GLM",
};

/** 各 provider 对应的 OpenClaw 请求适配器，未列出的用 openai-completions */
const PROVIDER_API: Record<string, string> = {
  openai: "openai-completions",
  anthropic: "anthropic-messages",
  google: "google-generative-ai",
  deepseek: "openai-completions",
  kimi: "openai-completions",
  minimax: "openai-completions",
  glm: "openai-completions",
};

// ── 类型 ─────────────────────────────────────────────

interface ConfigSnapshot {
  raw?: string | null;
  hash?: string | null;
  config?: Record<string, unknown> | null;
  valid?: boolean | null;
  issues?: Array<{ path: string; message: string }> | null;
}

function parseConfigRaw(raw: string): Record<string, unknown> | null {
  try {
    return JSON.parse(raw);
  } catch {
    // raw 可能是 JS 对象字面量格式（单引号、尾逗号、无引号属性名），用 Function 构造器解析
    try {
      return new Function(`return (${raw})`)() as Record<string, unknown>;
    } catch {
      return null;
    }
  }
}

interface ProviderConfig {
  apiKey?: string;
  baseUrl?: string;
  [k: string]: unknown;
}

/** 弹窗表单状态 */
interface ModelFormData {
  provider: string;
  apiKey: string;
  baseUrl: string;
  modelName: string;
}

/** 扁平化的已配置模型条目 */
interface ConfiguredModel {
  provider: string;
  providerLabel: string;
  modelId: string;
  hasApiKey: boolean;
  baseUrl: string;
}

// ── 组件 ─────────────────────────────────────────────

@customElement("oc-settings")
export class SettingsView extends LitElement {
  @property() gatewayState = "stopped";
  @state() private gatewayPort = 18789;
  @state() private configLoading = false;
  @state() private configSaving = false;
  @state() private configError: string | null = null;
  @state() private configSuccess: string | null = null;
  @state() private providers: Record<string, ProviderConfig> = {};
  @state() private currentTheme: Theme = "light";
  @state() private currentLocale: Locale = "zh";

  /* ── 弹窗状态 ── */
  @state() private showAddModal = false;
  @state() private formData: ModelFormData = { provider: "openai", apiKey: "", baseUrl: "", modelName: "" };
  @state() private showDeleteConfirm: ConfiguredModel | null = null;

  private baseHash: string | null = null;
  private rawConfig: string | null = null;
  private client: GatewayClient | null = null;
  private unsubConn?: () => void;
  private unsubReset?: () => void;

  createRenderRoot() { return this; }

  async connectedCallback() {
    super.connectedCallback();
    const prefs = getPreferences();
    this.currentTheme = prefs.theme;
    this.currentLocale = prefs.locale;

    try {
      const status = await api.gateway.status();
      this.gatewayPort = status.port;
    } catch { /* ignore */ }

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
    const handler = (e: Event) => { if ((e as CustomEvent).detail === true) void this.loadConfig(); };
    this.client.addEventListener("connection-change", handler);
    this.unsubConn = () => this.client!.removeEventListener("connection-change", handler);
    if (this.client.connected) void this.loadConfig();
  }

  // ── 配置加载/保存 ──

  private parsedConfig: Record<string, unknown> | null = null;

  private async loadConfig() {
    if (!this.client?.connected) return;
    this.configLoading = true;
    this.configError = null;
    try {
      const res = await this.client.request<ConfigSnapshot>("config.get", {});
      this.baseHash = res?.hash ?? null;
      this.rawConfig = res?.raw ?? null;
      // config 字段是 Gateway 已解析的对象，raw 是原始文本（可能非标准 JSON）
      this.parsedConfig = (res?.config as Record<string, unknown>) ?? null;
      if (!this.parsedConfig && this.rawConfig) {
        this.parsedConfig = parseConfigRaw(this.rawConfig);
      }
      const models = this.parsedConfig?.models as Record<string, unknown> | undefined;
      const provs = (models?.providers ?? {}) as Record<string, ProviderConfig>;
      this.providers = provs;
    } catch (err) {
      this.configError = String(err);
    } finally {
      this.configLoading = false;
    }
  }

  /** 通过弹窗表单保存新模型 */
  private async saveModelFromForm() {
    if (!this.client?.connected) return;
    const { provider, apiKey, baseUrl, modelName } = this.formData;
    if (!apiKey.trim() || !modelName.trim()) return;

    this.configSaving = true;
    this.configError = null;
    this.configSuccess = null;

    try {
      const existingProvider = this.providers[provider];
      const existingModels = Array.isArray(existingProvider?.models)
        ? (existingProvider!.models as Record<string, unknown>[])
        : [];

      const providerPatch: Record<string, unknown> = {
        api: (existingProvider as { api?: string } | undefined)?.api ?? PROVIDER_API[provider] ?? "openai-completions",
        apiKey: apiKey.trim(),
      };
      if (baseUrl.trim()) providerPatch.baseUrl = baseUrl.trim();

      const modelId = modelName.trim();
      const alreadyExists = existingModels.some((m) => m.id === modelId);
      if (!alreadyExists) {
        providerPatch.models = [
          ...existingModels,
          {
            id: modelId,
            name: `${modelId} (${PROVIDER_LABELS[provider] ?? provider})`,
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128000,
            maxTokens: 8192,
          },
        ];
      }

      const fullModelId = `${provider}/${modelId}`;
      const patch: Record<string, unknown> = {
        models: { providers: { [provider]: providerPatch } },
        agents: { defaults: { models: { [fullModelId]: { alias: modelId } } } },
      };

      const raw = JSON.stringify(patch, null, 2);
      await this.client.request("config.patch", { raw, baseHash: this.baseHash });
      this.configSuccess = "Configuration saved successfully.";
      this.showAddModal = false;
      this.formData = { provider: "openai", apiKey: "", baseUrl: "", modelName: "" };
      await this.loadConfig();
    } catch (err) {
      this.configError = String(err);
    } finally {
      this.configSaving = false;
    }
  }

  /** 删除某个模型（保留 provider 的 apiKey）；直接写配置文件，因 config.patch 按 id 合并会保留未提及项 */
  private async deleteModel(model: ConfiguredModel) {
    if (!api.config?.deleteModel) {
      this.configError = "删除功能不可用，请重启应用后重试";
      return;
    }
    this.configSaving = true;
    this.configError = null;

    try {
      const res = await api.config.deleteModel(model.provider, model.modelId);
      if (!res.ok) {
        this.configError = res.error ?? "Delete failed";
        return;
      }
      this.showDeleteConfirm = null;
      if (this.client?.connected) {
        await this.loadConfig();
      } else {
        const prov = this.providers[model.provider];
        if (prov && Array.isArray(prov.models)) {
          const models = prov.models as Array<{ id?: string; name?: string }>;
          this.providers = {
            ...this.providers,
            [model.provider]: {
              ...prov,
              models: models.filter((m) => (m.id ?? m.name) !== model.modelId),
            },
          };
        }
      }
    } catch (err) {
      this.configError = String(err);
    } finally {
      this.configSaving = false;
    }
  }

  /** 收集所有已配置模型的扁平列表 */
  private getConfiguredModels(): ConfiguredModel[] {
    const result: ConfiguredModel[] = [];
    for (const [key, provider] of Object.entries(this.providers)) {
      const label = PROVIDER_LABELS[key] ?? key;
      const hasApiKey = provider.apiKey === REDACTED || (!!provider.apiKey && provider.apiKey.trim() !== "");
      const models = Array.isArray(provider.models) ? (provider.models as Array<{ id?: string; name?: string }>) : [];
      for (const m of models) {
        const modelId = m.id ?? m.name ?? "";
        if (!modelId) continue;
        result.push({ provider: key, providerLabel: label, modelId, hasApiKey, baseUrl: provider.baseUrl ?? "" });
      }
    }
    return result;
  }

  // ── 偏好操作 ──

  private handleThemeChange(theme: Theme) {
    this.currentTheme = theme;
    setTheme(theme);
  }

  private handleLocaleChange(locale: Locale) {
    this.currentLocale = locale;
    setLocale(locale);
    refreshLocale();
    this.requestUpdate();
  }

  // ── 渲染 ──

  render() {
    return html`
      <div class="main-body">
        ${this.renderPreferencesCard()}
        ${this.renderGatewayCard()}
        ${this.gatewayState === "running" ? this.renderModelsCard() : nothing}
        ${this.renderAboutCard()}
      </div>
      ${this.showAddModal ? this.renderAddModelModal() : nothing}
      ${this.showDeleteConfirm ? this.renderDeleteConfirmModal() : nothing}
    `;
  }

  private renderPreferencesCard() {
    return html`
      <div class="card">
        <div class="card-title">${t("settings.preferences")}</div>
        <div class="card-sub">${t("settings.preferences.desc")}</div>

        <div style="margin-top:16px; display:flex; flex-direction:column; gap:16px;">
          <!-- 主题 -->
          <div class="settings-row">
            <span class="settings-label">${t("settings.theme")}</span>
            <div class="settings-segmented">
              <button
                class="settings-seg-btn ${this.currentTheme === "light" ? "active" : ""}"
                @click=${() => this.handleThemeChange("light")}
              >☀ ${t("settings.theme.light")}</button>
              <button
                class="settings-seg-btn ${this.currentTheme === "dark" ? "active" : ""}"
                @click=${() => this.handleThemeChange("dark")}
              >☾ ${t("settings.theme.dark")}</button>
            </div>
          </div>

          <!-- 语言 -->
          <div class="settings-row">
            <span class="settings-label">${t("settings.language")}</span>
            <div class="settings-segmented">
              <button
                class="settings-seg-btn ${this.currentLocale === "zh" ? "active" : ""}"
                @click=${() => this.handleLocaleChange("zh")}
              >${t("settings.language.zh")}</button>
              <button
                class="settings-seg-btn ${this.currentLocale === "en" ? "active" : ""}"
                @click=${() => this.handleLocaleChange("en")}
              >${t("settings.language.en")}</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  private renderGatewayCard() {
    return html`
      <div class="card">
        <div class="card-title">${t("settings.gateway")}</div>
        <div class="card-sub">${t("settings.gateway.desc")}</div>

        <div style="margin-top:16px; display:flex; gap:12px; align-items:center;">
          <span class="status-dot ${this.gatewayState}" style="width:10px; height:10px;"></span>
          <span style="font-size:14px; font-weight:500;">
            ${this.gatewayState.charAt(0).toUpperCase() + this.gatewayState.slice(1)}
          </span>
          <span style="font-size:12px; color:var(--oc-text-muted);">
            Port ${this.gatewayPort}
          </span>
        </div>

        <div style="margin-top:16px; display:flex; gap:8px;">
          ${this.gatewayState === "running"
            ? html`
              <button class="btn" @click=${() => api.gateway.restart().catch(() => {})}>${t("btn.restart")}</button>
              <button class="btn" @click=${() => api.gateway.stop().catch(() => {})}>${t("btn.stop")}</button>
            `
            : html`<button class="btn primary" @click=${() => api.gateway.start().catch(() => {})}>${t("btn.start")}</button>`}
        </div>
      </div>
    `;
  }

  private renderModelsCard() {
    const models = this.getConfiguredModels();

    return html`
      <div class="card">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px; flex-wrap:wrap;">
          <div>
            <div class="card-title">${t("settings.models")}</div>
            <div class="card-sub">${t("settings.models.desc")}</div>
          </div>
          <div style="display:flex; gap:8px;">
            <button class="btn" ?disabled=${this.configLoading} @click=${() => this.loadConfig()}>
              ${this.configLoading ? t("btn.loading") : t("btn.refresh")}
            </button>
            <button class="btn primary" @click=${() => { this.showAddModal = true; }}>
              + ${t("settings.models.add")}
            </button>
          </div>
        </div>

        ${this.configError ? html`<div class="badge error" style="margin-top:12px; padding:8px 12px;">${this.configError}</div>` : nothing}
        ${this.configSuccess ? html`<div class="badge success" style="margin-top:12px; padding:8px 12px;">${this.configSuccess}</div>` : nothing}

        <div style="margin-top:16px;">
          ${models.length === 0
            ? html`<div style="padding:24px; text-align:center; color:var(--oc-text-muted); font-size:13px;">${t("settings.models.empty")}</div>`
            : models.map((m) => this.renderModelRow(m))}
        </div>
      </div>
    `;
  }

  private renderModelRow(model: ConfiguredModel) {
    return html`
      <div class="list-item">
        <div class="list-item-info">
          <div class="list-item-name" style="font-family:var(--oc-font-mono); font-size:13px;">${model.modelId}</div>
          <div class="list-item-desc">
            ${model.providerLabel}
            ${model.baseUrl ? html` · <span style="font-family:var(--oc-font-mono);">${model.baseUrl}</span>` : nothing}
          </div>
        </div>
        <div class="list-item-actions">
          ${model.hasApiKey
            ? html`<span class="badge success">${t("label.configured")}</span>`
            : html`<span class="badge warning">${t("label.notset")}</span>`}
          <button class="btn" style="font-size:11px; padding:4px 10px; color:var(--oc-error);"
            @click=${() => { this.showDeleteConfirm = model; }}>
            ${t("settings.models.delete")}
          </button>
        </div>
      </div>
    `;
  }

  private renderAddModelModal() {
    const form = this.formData;
    const canSave = form.apiKey.trim() && form.modelName.trim();

    return html`
      <div class="oc-overlay" @click=${(e: Event) => { if (e.target === e.currentTarget) this.showAddModal = false; }}>
        <div class="oc-confirm-dialog" style="min-width:400px; max-width:480px;">
          <div class="oc-confirm-title">${t("settings.models.add")}</div>

          <div style="display:flex; flex-direction:column; gap:14px; margin-bottom:20px;">
            <!-- 供应商选择 -->
            <div>
              <div style="font-size:12px; font-weight:500; color:var(--oc-text-secondary); margin-bottom:4px;">${t("settings.models.provider")}</div>
              <select class="input" style="cursor:pointer;"
                .value=${form.provider}
                @change=${(e: Event) => { this.formData = { ...form, provider: (e.target as HTMLSelectElement).value }; }}>
                ${Object.entries(PROVIDER_LABELS).map(([key, label]) => html`
                  <option value=${key} ?selected=${key === form.provider}>${label}</option>
                `)}
              </select>
            </div>

            <!-- API Key -->
            <div>
              <div style="font-size:12px; font-weight:500; color:var(--oc-text-secondary); margin-bottom:4px;">${t("settings.models.apikey")}</div>
              <input class="input" type="password" placeholder="sk-..."
                .value=${form.apiKey}
                @input=${(e: Event) => { this.formData = { ...form, apiKey: (e.target as HTMLInputElement).value }; }}
              />
            </div>

            <!-- Base URL -->
            <div>
              <div style="font-size:12px; font-weight:500; color:var(--oc-text-secondary); margin-bottom:4px;">${t("settings.models.baseurl")}</div>
              <input class="input" type="text" placeholder="https://api.example.com/v1"
                .value=${form.baseUrl}
                @input=${(e: Event) => { this.formData = { ...form, baseUrl: (e.target as HTMLInputElement).value }; }}
              />
            </div>

            <!-- 模型名称 -->
            <div>
              <div style="font-size:12px; font-weight:500; color:var(--oc-text-secondary); margin-bottom:4px;">${t("settings.models.modelname")}</div>
              <input class="input" type="text" placeholder="gpt-4o / claude-3.5-sonnet"
                .value=${form.modelName}
                @input=${(e: Event) => { this.formData = { ...form, modelName: (e.target as HTMLInputElement).value }; }}
              />
            </div>
          </div>

          <div class="oc-confirm-actions">
            <button class="btn" @click=${() => { this.showAddModal = false; }}>${t("btn.cancel")}</button>
            <button class="btn primary" ?disabled=${!canSave || this.configSaving}
              @click=${() => this.saveModelFromForm()}>
              ${this.configSaving ? t("btn.saving") : t("btn.save")}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  private renderDeleteConfirmModal() {
    const model = this.showDeleteConfirm!;
    return html`
      <div class="oc-overlay" @click=${(e: Event) => { if (e.target === e.currentTarget) this.showDeleteConfirm = null; }}>
        <div class="oc-confirm-dialog">
          <div class="oc-confirm-title">${t("settings.models.delete.confirm")}</div>
          <div class="oc-confirm-desc">
            <strong>${model.providerLabel} / ${model.modelId}</strong><br/>
            ${t("settings.models.delete.desc")}
          </div>
          <div class="oc-confirm-actions">
            <button class="btn" @click=${() => { this.showDeleteConfirm = null; }}>${t("btn.cancel")}</button>
            <button class="btn danger" ?disabled=${this.configSaving}
              @click=${() => this.deleteModel(model)}>
              ${t("settings.models.delete")}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  private renderAboutCard() {
    return html`
      <div class="card">
        <div class="card-title">${t("settings.about")}</div>
        <div class="card-sub" style="margin-top:8px; line-height:1.6;">
          ${t("settings.about.desc")}
        </div>
      </div>
    `;
  }
}
