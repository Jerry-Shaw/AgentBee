# AgentBee

## 中文

AgentBee 是一个基于 `React 19 + TypeScript + Vite` 的 WebSocket Agent 聊天前端。

界面使用 Tailwind CSS v4，状态由 Zustand 管理。聊天、模型设置和工作区通过 WebSocket 与独立运行的 AgentBee 服务通信。

完整运行需要配合核心支援项目：

- [AgentBee](https://github.com/Jerry-Shaw/AgentBee)

当前默认 WebSocket 后端地址：

```text
ws://127.0.0.1:8686
```

### 使用方式

环境要求：

- Node.js `>= 20.19.0`
- npm `>= 10.0.0`

安装依赖并启动开发服务器：

```bash
npm install
npm run dev
```

构建生产版本：

```bash
npm run build
```

构建同时兼容双击打开的单文件版本：

```bash
npm run build:standalone
```

### 构建与打开

在 `web/` 目录运行以上命令。`npm run build:standalone` 会先递增 Web 补丁版本。要保留现有版本号进行复测，可运行以下命令。

```bash
npm test
npm run build
node scripts/build-standalone.mjs
```

- 直接双击 `dist/AgentBee-standalone.html` 打开单文件版。
- 部署到静态服务器时，发布完整的 `dist/` 目录，通过 HTTP 或 HTTPS 访问 `index.html`。

### 连接、历史与插件

- 启动时尝试自动连接。连接成功后，浏览器在本机一起保存地址和 Token。更换地址或升级时无法确认旧凭据归属，需要重新输入 Token。
- 会话与历史从服务端读取。当前页面在内存中保留消息，刷新后重新获取。首批读取 30 条，向上翻页每次读取 15 条。纯工具页会继续向前读取后整批显示。
- 服务端插件接口加载失败或超时时，页面展示错误信息与重试按钮。实时读写要求见[插件协议](./PLUGIN_WS_PROTOCOL.md)。

### 文件结构

- `src/`: React 应用源码。
- `src/components/`: 聊天消息、确认弹窗、输入框、折叠块、连接面板等组件。
- `src/core/` 管理会话、WebSocket、历史分页和插件状态。
- `src/protocol/`: WebSocket 事件类型和 normalizer。
- `WS_BACKEND_TEMPLATE.md`: WebSocket 请求/响应模板。
- `BACKEND_REFERENCE_DEMO.md`: 后端事件流参考。
- `docs.md`: 当前协议实现说明。
- `UPGRADE_PLAN.md`: Vue/Vite 升级记录。

### 前端功能

- 可编辑 WebSocket URL。
- 连接和断开控制。
- 异常断线自动重连，并在移动设备恢复前台时检查连接。
- JSON 消息发送。
- 文件上传随消息发送。
- 基于 `messageId` 的流式响应匹配。
- 聊天时间线向上分页读取和删除服务端历史记录。
- 多会话切换、后台流式回复和工作区预览。
- 流式 assistant 消息渲染。
- 用户不在底部时不强制自动滚动。
- Markdown 渲染和内容清理。
- thinking/status 折叠渲染。
- tool call 和 tool result 聚合折叠渲染。
- 错误消息渲染。
- 停止生成请求。
- 非 JSON 后端响应兜底显示。
- 桌面端 Enter 发送，Ctrl / ⌘ / Shift + Enter 换行。移动端 Enter 换行，点发送按钮提交。
- **子Agent对话独立显示**：支持将 `isSubTalk=1` 的消息在右侧独立面板显示，不干扰主聊天区。

### 后端协议

见 `WS_BACKEND_TEMPLATE.md`。

所有用户消息都统一发送为 `type: "chat"`。纯文本消息也放入 `content` 数组：

```json
{
  "type": "chat",
  "content": [
    { "type": "text", "text": "用户输入" }
  ]
}
```

当消息包含附件时，前端会将每个附件读取为纯 Base64，并统一追加为 `file` 内容：

```json
{
  "type": "chat",
  "content": [
    { "type": "text", "text": "用户输入" },
    { "type": "file", "file": { "filename": "notes.md", "mimeType": "text/markdown", "content": "IyBOb3Rlcy4uLg==" } },
    { "type": "file", "file": { "filename": "R.png", "mimeType": "image/png", "content": "iVBORw0KGgo..." } }
  ]
}
```

**子Agent支持**: 后端可以在响应中添加 `isSubTalk: 1`、`subAgentId` 和 `subAgentName` 字段，将消息标记为子Agent对话。详见 `SUB_AGENT_FEATURE.md`。

## English

AgentBee is a `React 19 + TypeScript + Vite` WebSocket Agent chat frontend.

The UI uses Tailwind CSS v4 and Zustand. Chat, model settings, and the workspace communicate with a separately running AgentBee server over WebSocket.

To run the full system, use it together with the core supporting project:

- [AgentBee](https://github.com/Jerry-Shaw/AgentBee)

Current default WebSocket backend:

```text
ws://127.0.0.1:8686
```

### Usage

Requirements:

- Node.js `>= 20.19.0`
- npm `>= 10.0.0`

Install dependencies and start the dev server:

```bash
npm install
npm run dev
```

Build for production:

```bash
npm run build
```

Build a standalone single-file version that can also be opened directly:

```bash
npm run build:standalone
```

### Opening the build

Run these commands from `web/`. The `build:standalone` script increments the Web patch version. To test and rebuild the same version, run the following commands.

```bash
npm test
npm run build
node scripts/build-standalone.mjs
```

- Open `dist/AgentBee-standalone.html` directly for the single-file build.
- For static hosting, deploy all of `dist/` and serve `index.html` over HTTP or HTTPS.

### Connections, history and plugins

- The app tries to connect at startup. After a successful connection, the browser stores the URL and token together. Re-enter the token after changing the URL or when an upgrade cannot establish which URL owns the saved token.
- The page keeps messages in memory and reloads sessions and history from the server on refresh. It requests 30 records initially and 15 per older page. Tool-only pages are fetched together and displayed as one batch.
- When the server plugin list fails to load or times out, the Plugins view shows an error with a retry action. See the [plugin protocol](./PLUGIN_WS_PROTOCOL.md) for live operations.

### Files

- `src/`: React application source.
- `src/components/`: chat message, confirmation dialog, composer, fold block, and connection panel components.
- `src/core/` manages sessions, WebSocket connections, history and plugin state.
- `src/protocol/`: WebSocket event types and normalizers.
- `WS_BACKEND_TEMPLATE.md`: WebSocket request/response templates.
- `BACKEND_REFERENCE_DEMO.md`: backend event-flow reference.
- `docs.md`: current protocol implementation notes.
- `UPGRADE_PLAN.md`: Vue/Vite upgrade notes.

### Frontend Features

- Editable WebSocket URL.
- Connect and disconnect controls.
- Automatic recovery after unexpected disconnects and mobile foreground resume.
- JSON-only message sending.
- File uploads sent with messages.
- `messageId` based streaming response matching.
- Upward pagination and deletion of server history in the chat timeline.
- Session switching, background streaming and workspace previews.
- Streaming assistant rendering.
- Stream output only auto-scrolls while the user is near the bottom.
- Markdown rendering with sanitization.
- Thinking/status fold rendering.
- Aggregated fold rendering for tool calls and tool results.
- Error rendering.
- Stop request button.
- Non-JSON backend response fallback.
- On desktop, Enter sends and Ctrl, Command or Shift with Enter inserts a newline. On mobile, Enter inserts a newline and the send button submits the message.

### Backend Contract

See `WS_BACKEND_TEMPLATE.md`.

All user messages are sent as `type: "chat"`. Plain text is also placed in the `content` array:

```json
{
  "type": "chat",
  "content": [
    { "type": "text", "text": "User input" }
  ]
}
```

When a message includes attachments, the frontend reads every attachment as raw Base64 and appends file content parts:

```json
{
  "type": "chat",
  "content": [
    { "type": "text", "text": "User input" },
    { "type": "file", "file": { "filename": "notes.md", "mimeType": "text/markdown", "content": "IyBOb3Rlcy4uLg==" } },
    { "type": "file", "file": { "filename": "R.png", "mimeType": "image/png", "content": "iVBORw0KGgo..." } }
  ]
}
```
