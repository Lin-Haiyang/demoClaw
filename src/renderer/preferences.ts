/**
 * [INPUT]: 依赖 localStorage
 * [OUTPUT]: 对外提供 getPreferences, setTheme, setLocale, applyTheme, t()
 * [POS]: renderer/ 的用户偏好基础设施，被 settings.ts / shell.ts / index.html 消费
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

// ── 类型 ──────────────────────────────────────────────

export type Theme = "light" | "dark";
export type Locale = "zh" | "en";

export interface Preferences {
  theme: Theme;
  locale: Locale;
}

const STORAGE_KEY = "oc-preferences";

const DEFAULTS: Preferences = { theme: "dark", locale: "zh" };

// ── 持久化 ────────────────────────────────────────────

export function getPreferences(): Preferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<Preferences>;
    return {
      theme: parsed.theme === "dark" ? "dark" : "light",
      locale: parsed.locale === "en" ? "en" : "zh",
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function save(prefs: Preferences) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
}

export function setTheme(theme: Theme) {
  const prefs = getPreferences();
  prefs.theme = theme;
  save(prefs);
  applyTheme(theme);
}

export function setLocale(locale: Locale) {
  const prefs = getPreferences();
  prefs.locale = locale;
  save(prefs);
  window.dispatchEvent(new CustomEvent("oc-locale-change", { detail: locale }));
}

// ── 主题应用 ──────────────────────────────────────────

export function applyTheme(theme?: Theme) {
  const t = theme ?? getPreferences().theme;
  if (t === "dark") {
    document.documentElement.setAttribute("data-theme", "dark");
    document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", "dark");
  } else {
    document.documentElement.removeAttribute("data-theme");
    document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", "light");
  }
}

// ── i18n ──────────────────────────────────────────────

const STRINGS: Record<string, Record<Locale, string>> = {
  "settings.preferences": { zh: "偏好设置", en: "Preferences" },
  "settings.preferences.desc": { zh: "自定义应用外观与语言。", en: "Customize appearance and language." },
  "settings.theme": { zh: "主题", en: "Theme" },
  "settings.theme.light": { zh: "浅色", en: "Light" },
  "settings.theme.dark": { zh: "深色", en: "Dark" },
  "settings.language": { zh: "语言", en: "Language" },
  "settings.language.zh": { zh: "中文", en: "中文" },
  "settings.language.en": { zh: "English", en: "English" },
  "settings.gateway": { zh: "Gateway 服务", en: "Gateway" },
  "settings.gateway.desc": { zh: "管理内嵌 Gateway 进程。", en: "Manage the embedded Gateway process." },
  "settings.apikeys": { zh: "API 密钥 & 模型", en: "API Keys & Models" },
  "settings.apikeys.desc": { zh: "配置 AI 模型提供商的 API 密钥。", en: "Configure provider API keys for AI model access." },
  "settings.about": { zh: "关于 LuClaw Desktop", en: "About LuClaw Desktop" },
  "settings.about.desc": {
    zh: "LuClaw 是基于 OpenClaw 的多通道 AI 网关桌面端，支持可扩展的消息集成、技能、插件和 AI 对话管理。",
    en: "LuClaw is a desktop client powered by OpenClaw, a multi-channel AI gateway with extensible messaging integrations for managing skills, plugins, and AI conversations.",
  },
  "btn.start": { zh: "启动", en: "Start" },
  "btn.stop": { zh: "停止", en: "Stop" },
  "btn.restart": { zh: "重启", en: "Restart" },
  "btn.refresh": { zh: "刷新", en: "Refresh" },
  "btn.save": { zh: "保存更改", en: "Save Changes" },
  "btn.saving": { zh: "保存中…", en: "Saving…" },
  "btn.loading": { zh: "加载中…", en: "Loading…" },
  "label.configured": { zh: "已配置", en: "configured" },
  "label.notset": { zh: "未设置", en: "not set" },

  "settings.models": { zh: "模型管理", en: "Model Management" },
  "settings.models.desc": { zh: "管理 AI 模型提供商配置。", en: "Manage AI model provider configurations." },
  "settings.models.add": { zh: "添加模型", en: "Add Model" },
  "settings.models.empty": { zh: "暂无已配置的模型，点击「添加模型」开始。", en: "No models configured yet. Click \"Add Model\" to get started." },
  "settings.models.provider": { zh: "模型供应商", en: "Provider" },
  "settings.models.apikey": { zh: "API Key", en: "API Key" },
  "settings.models.baseurl": { zh: "Base URL（可选）", en: "Base URL (optional)" },
  "settings.models.modelname": { zh: "模型名称", en: "Model Name" },
  "settings.models.delete": { zh: "删除", en: "Delete" },
  "settings.models.delete.confirm": { zh: "确认删除模型", en: "Delete Model" },
  "settings.models.delete.desc": { zh: "将从配置中移除该模型，API Key 不受影响。", en: "This will remove the model from config. API Key is not affected." },

  "nav.newTask": { zh: "新任务", en: "New Task" },
  "nav.skills": { zh: "技能", en: "Skills" },
  "nav.plugins": { zh: "插件", en: "Plugins" },
  "nav.logs": { zh: "日志", en: "Logs" },
  "nav.settings": { zh: "设置", en: "Settings" },
  "section.workspace": { zh: "工作区", en: "Workspace" },
  "section.system": { zh: "系统", en: "System" },
  "section.tasks": { zh: "任务", en: "Tasks" },

  "tab.home": { zh: "首页", en: "Home" },
  "tab.chat": { zh: "对话", en: "Chat" },
  "tab.skills": { zh: "技能", en: "Skills" },
  "tab.plugins": { zh: "插件", en: "Plugins" },
  "tab.logs": { zh: "日志", en: "Logs" },
  "tab.settings": { zh: "设置", en: "Settings" },

  "home.title": { zh: "让想法变成现实", en: "Claw Your Ideas Into Reality" },
  "home.desc": { zh: "多通道 AI 助手，支持可扩展的技能与插件。对话、自动化、用 OpenClaw 构建一切。", en: "Multi-channel AI assistant with extensible skills and plugins. Chat, automate, and build with OpenClaw." },
  "home.placeholder": { zh: "问点什么…", en: "Ask anything…" },
  "home.send": { zh: "发送", en: "Send" },
  "home.action.chat": { zh: "AI 对话", en: "Chat with AI" },
  "home.action.skills": { zh: "管理技能", en: "Manage Skills" },
  "home.action.plugins": { zh: "管理插件", en: "Manage Plugins" },
  "home.action.logs": { zh: "查看日志", en: "View Logs" },
  "home.action.settings": { zh: "设置", en: "Settings" },
  "home.configModels": { zh: "未配置模型，点击前往设置", en: "No models configured. Click to set up" },
  "home.configModels.tooltip": { zh: "前往设置页配置 AI 模型", en: "Go to Settings to configure AI models" },
  "home.placeholder.noModel": { zh: "请先在设置中配置模型…", en: "Configure a model in Settings first…" },

  "plugins.desc": { zh: "管理消息通道插件及其连接状态。", en: "Manage messaging channel plugins and their connection status." },
  "plugins.gatewayRequired": { zh: "需要 Gateway", en: "Gateway Required" },
  "plugins.gatewayRequired.desc": { zh: "启动 Gateway 以管理通道插件。", en: "Start the Gateway to manage channel plugins." },
  "plugins.count": { zh: "共 {n} 个通道", en: "{n} channel(s)" },
  "plugins.empty": { zh: "未发现通道插件。", en: "No channel plugins found." },
  "plugins.configured": { zh: "已配置", en: "configured" },
  "plugins.notConfigured": { zh: "未配置", en: "not configured" },
  "plugins.active": { zh: "已激活", en: "active" },
  "plugins.accounts": { zh: "账号", en: "Accounts" },
  "plugins.accountDisabled": { zh: "已禁用", en: "disabled" },
  "plugins.staleWarning": { zh: "刷新失败（Gateway 内部错误），当前展示缓存数据。重启 Gateway 可修复此问题。", en: "Refresh failed (Gateway internal error). Showing cached data. Restart Gateway to fix." },

  "skills.desc": { zh: "管理已安装的技能及其状态。", en: "Manage installed skills and their status." },
  "skills.import": { zh: "导入本地", en: "Import Local" },
  "skills.import.noSkill": { zh: "未找到 SKILL.md，请选择包含技能定义的目录", en: "No SKILL.md found. Please select a directory containing a skill definition." },
  "skills.store": { zh: "浏览商店", en: "Browse Store" },
  "skills.search": { zh: "搜索技能", en: "Search skills" },
  "skills.count": { zh: "共 {n} 个技能", en: "{n} skill(s) shown" },
  "skills.empty": { zh: "未找到技能。", en: "No skills found." },
  "skills.import.success": { zh: "导入成功", en: "Import successful" },
  "skills.enabled": { zh: "已启用", en: "enabled" },
  "skills.disabled": { zh: "已禁用", en: "disabled" },
  "skills.missingDeps": { zh: "缺少依赖", en: "missing deps" },
  "skills.install": { zh: "安装", en: "Install" },
  "skills.missingBins": { zh: "缺少命令", en: "Missing" },
  "skills.missingEnv": { zh: "缺少环境变量", en: "Missing env" },
  "skills.installing": { zh: "安装中…", en: "Installing…" },
  "skills.install.success": { zh: "✓ 安装成功", en: "✓ Installed" },
  "skills.install.failed": { zh: "安装失败", en: "Install failed" },
  "skills.install.timeout": { zh: "安装超时，请稍后重试", en: "Install timed out, please retry" },

  "session.delete": { zh: "删除", en: "Delete" },
  "session.delete.confirm": { zh: "确认删除会话", en: "Delete Session" },
  "session.delete.desc": { zh: "此操作将永久删除该会话及其所有聊天记录，不可恢复。", en: "This will permanently delete the session and all its chat history. This cannot be undone." },
  "session.delete.failed": { zh: "删除会话失败", en: "Failed to delete session" },
  "btn.cancel": { zh: "取消", en: "Cancel" },

  "time.justNow": { zh: "刚刚", en: "just now" },
  "time.minutesAgo": { zh: "{n}分钟前", en: "{n}m ago" },
  "time.hoursAgo": { zh: "{n}小时前", en: "{n}h ago" },
  "time.daysAgo": { zh: "{n}天前", en: "{n}d ago" },
};

let currentLocale: Locale = getPreferences().locale;

export function t(key: string): string {
  const entry = STRINGS[key];
  if (!entry) return key;
  return entry[currentLocale] ?? entry.zh ?? key;
}

export function refreshLocale() {
  currentLocale = getPreferences().locale;
}
