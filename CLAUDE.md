# LuClaw Desktop

Electron 桌面应用 — 基于 openclaw npm 包的子进程 Gateway 架构。跨平台 AI 工作站，管理 Skills、Plugins、Chat。

## 架构

```
luClaw/
├── src/
│   ├── main/                    # Electron Main Process
│   │   ├── index.ts             # 入口：组装窗口 + Gateway + IPC + 托盘
│   │   ├── gateway-process.ts   # Gateway 子进程生命周期管理器（从 node_modules/openclaw 定位入口）
│   │   ├── ipc-handlers.ts      # IPC 通道注册（Gateway 生命周期 + Shell + Dialog）
│   │   └── tray.ts              # 系统托盘 + 上下文菜单
│   ├── preload/
│   │   └── index.ts             # contextBridge 安全桥接（Gateway 生命周期 + Shell + Dialog）
│   └── renderer/                # Electron Renderer Process
│       ├── index.html           # 入口 HTML
│       ├── main.ts              # 渲染进程入口
│       ├── bridge.ts            # preload API 类型定义（Gateway 生命周期 + Shell + Dialog）
│       ├── preferences.ts      # 用户偏好 + i18n（主题/语言/翻译函数 t()）
│       ├── device-identity.ts   # Ed25519 设备身份认证（密钥生成/存储/签名）
│       ├── gateway-client.ts    # WebSocket RPC 客户端 — 直连 Gateway（握手/RPC/事件/重连）
│       ├── shell.ts             # 应用外壳（侧边栏 + 路由 + GatewayClient 初始化）
│       ├── styles/
│       │   ├── theme.css        # 深色主题变量
│       │   └── layout.css       # 布局 + 通用组件样式
│       ├── components/
│       │   └── sidebar.ts       # 侧边栏导航（右键菜单/确认删除/事件派发）
│       └── views/
│           ├── home.ts          # 首页（欢迎 + Ask anything 发送到 Chat）
│           ├── chat.ts          # 原生 Chat UI（历史加载 + 流式接收 + 发送 + 中止）
│           ├── skills.ts        # 原生 Skills 管理（列表/开关/API Key/安装/本地导入）
│           ├── plugins.ts       # 通道插件管理（channels.status RPC/账号状态/连接状态）
│           ├── logs.ts          # Gateway 日志查看器（通过 IPC 接收）
│           └── settings.ts      # 原生配置面板（API Key 管理 + Gateway 生命周期）
├── resources/                   # 打包资源（图标、entitlements）
├── scripts/
│   ├── build.mjs               # 自定义构建脚本（替代 electron-vite）
│   └── dev.mjs                  # 自定义开发脚本（修复 ELECTRON_RUN_AS_NODE）
├── vite.main.config.ts          # Main Process Vite 配置
├── vite.preload.config.ts       # Preload Vite 配置
├── vite.renderer.config.ts      # Renderer Vite 配置（含 SWC 装饰器转换）
├── electron-builder.yml         # electron-builder 打包配置
├── tsconfig.json                # Main/Preload TypeScript 配置
└── tsconfig.renderer.json       # Renderer TypeScript 配置（experimentalDecorators）
```

## 通信架构

```
Renderer Process                     Main Process
┌─────────────────────┐             ┌─────────────────────┐
│ GatewayClient       │─── ws ────→ │ GatewayProcess      │
│ (WebSocket RPC)     │             │ (fork subprocess)   │
│                     │             │                     │
│ Chat / Skills /     │             │                     │
│ Plugins / Settings  │             │                     │
│                     │             │                     │
│ bridge.ts ─── IPC ──│────────────→│ ipc-handlers.ts     │
│ (lifecycle + shell) │             │ (start/stop/restart) │
└─────────────────────┘             └─────────────────────┘
```

- **数据通信**：Renderer 通过浏览器原生 WebSocket 直连 Gateway 的 ws://localhost:PORT
- **生命周期**：Gateway start/stop/restart 通过 IPC → Main Process → fork()
- **事件流**：Gateway `chat` 事件实时推送到 Renderer，实现流式打字效果

## 设计决策

- **openclaw 依赖方式**：通过 `npm install openclaw@latest` 安装到 node_modules，开发模式下 `gateway-process.ts` 使用 `createRequire` 从 node_modules/openclaw 解析入口；打包时通过 electron-builder extraResources 将 openclaw 复制到应用资源目录
- **子进程 Gateway**：Main Process 通过 `fork()` 启动 Gateway 子进程，进程隔离保证稳定性
- **原生 UI 组件**：所有视图均为 Lit 3 原生组件，通过 WebSocket RPC 直连 Gateway，不使用 iframe
- **Renderer WebSocket**：WebSocket 客户端放在 Renderer 层（浏览器原生 API），Main Process 仅负责子进程生命周期
- **协议兼容**：WebSocket 握手遵循 Gateway protocol v3（connect.challenge → connect → hello-ok）
- **设备身份认证**：Ed25519 密钥对（@noble/ed25519），localStorage 持久化，v2 签名载荷
- **Auth Token**：Main Process 从 ~/.openclaw/openclaw.json 读取 gateway.auth.token，通过 IPC 传给 Renderer
- **client.id**：使用 `openclaw-control-ui`（Gateway 白名单校验），mode 为 `webchat`
- **自动重连**：指数退避 800ms ~ 15s，Gateway 重启后自动恢复连接
- **自动重启**：Gateway 崩溃后最多 5 次自动重启
- **SWC 装饰器**：Vite 8 的 Rolldown/Oxc 不支持 legacy decorators，通过 vite-plugin-swc-transform 转换
- **Renderer `base: "./"`**：打包后 Main 使用 `loadFile`（`file://`），若 `index.html` 里资源为绝对路径 `/assets/...` 会指向磁盘根目录，JS/CSS 加载失败表现为**黑屏**；必须在 `vite.renderer.config.ts` 中设置相对 `base`
- **ELECTRON_RUN_AS_NODE 修复**：dev.mjs 中显式清除此环境变量，避免 Cursor IDE 污染

## 打包后 Gateway（openclaw）

- **勿**把开发时的根目录 `node_modules` 打进包：过滤/断链/hoist 组合极易导致子进程 **MODULE_NOT_FOUND** 秒退（UI **Crashed**）。
- 打 DMG/安装包前必须执行 **`npm run bundle:openclaw`**（已并入 `npm run package*`）：在 `build/openclaw-runtime` 内 **`npm install openclaw@<与 lock 一致的版本> --omit=dev`**，得到完整生产依赖树；`electron-builder` 从该目录复制 **`openclaw-core`** + 同级 **`node_modules`**（排除 `openclaw` 重复包与 `**/.bin/**`）。
- Main 在打包模式下为 fork 设置 **`NODE_PATH=Contents/Resources/node_modules`**，与从 `openclaw-core` 向上解析互补。

## macOS 打包与签名

- `electron-builder` 依赖的 `@electron/osx-sign` 曾嵌套 **isbinaryfile 4.x**：对 `extraResources` 中某些文件做二进制探测时，误解析出超大长度会触发 `RangeError: Invalid array length`。
- 根目录 `package.json` 使用 **`overrides` 将 `isbinaryfile` 固定为 ^5.0.7**（5.x 在 `reader.next` 中遇读错误会提前返回）。修改后请执行 `npm install` 再 `npm run package`。
- **`vite-plugin-swc-transform` 的 peer 未声明 Vite 8**，直接 `npm install` 会 ERESOLVE。项目根目录 **`.npmrc` 已设置 `legacy-peer-deps=true`**，与手动加 `--legacy-peer-deps` 等价；CI/新克隆仓库无需额外参数。

## 命令

```bash
npm run dev        # 开发模式
npm run build      # 构建
npm run package    # 打包分发
```
