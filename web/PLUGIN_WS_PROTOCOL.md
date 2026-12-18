# AgentBee 插件管理 WebSocket 协议

PHP 服务端已在 [message.php](../modules/agent_core/lib/message.php) 与 [plugins.php](../modules/agent_core/lib/plugins.php) 中实现 `process_plugin`。连接建立后，浏览器自动请求插件列表并进入实时模式；若列表加载失败或超时（默认 12 秒），界面展示错误提示与重试按钮，不再提供本地预览回退。

每次新建 WebSocket 连接或重新登录后，浏览器会清空插件列表、配置草稿与文档缓存，并在连上后重新拉取实时列表。

## 1. 请求与响应信封

- 插件请求使用顶层 `type: "plugin"`，省略顶层 `sessionId`。
- `content` 包含操作 `act`、每次请求独立生成的 `requestId` 以及操作参数。
- 服务端通过 [go.php](../modules/agent_core/go.php) 展平返回包，成功或失败均在顶层回传相同的 `type: "plugin"`、`act`、`requestId` 和 `id`（`list` 的 `id` 为空字符串或目标列表）。
- 成功响应在 `content`（兼容旧测试中的 `data`）下返回业务载荷；失败响应设置 `status: "error"` 与 `error`。
- **路由与业务字段隔离**：前端仅从响应外层信封（顶层或 `msg.content`）读取 `requestId` / `id`，不会把 `content.config` 内部的业务字段（如配置对象自身的 `id` 或 nested `config`）误当成协议路由字段或二次解包。
- **保存前置约束**：在当前连接上，只有针对该插件成功收到过 `getConfig` 回包后，前端才开放编辑和 `saveConfig`；`getConfig` 失败后再调用 `getDefaultConfig` 只展示只读模板，不会授权覆盖保存。

```json
{
  "type": "plugin",
  "act": "getConfig",
  "requestId": "p-config-1",
  "id": "toolsets:ImageMaker",
  "status": "error",
  "error": "读取插件配置失败"
}
```

## 2. 操作

### 2.1 `list`

扫描 `modules/agent_toolsets/*` 和 `skills/*`，返回插件元数据数组（空列表为 `[]`）。PHP 返回 `id` 为 `toolsets:<Name>` / `skills:<Name>`。

```json
{ "type": "plugin", "content": { "act": "list", "requestId": "p-list-1" } }
```

```json
{
  "type": "plugin",
  "act": "list",
  "requestId": "p-list-1",
  "id": "",
  "status": "success",
  "content": [
    {
      "id": "toolsets:ImageMaker",
      "name": "ImageMaker",
      "kind": "toolset",
      "version": "1.0.0",
      "description": "生成与编辑图片",
      "author": "秋水之冰",
      "enabled": false,
      "toggleable": true,
      "config": "required",
      "configured": false
    },
    {
      "id": "skills:SkillCreator",
      "name": "SkillCreator",
      "kind": "skill",
      "version": "2.2.2",
      "description": "创建和检查技能",
      "author": "",
      "enabled": true,
      "toggleable": true,
      "config": "none",
      "configured": true
    }
  ]
}
```

关键字段说明：
- `kind`：`"toolset" | "skill"`（PHP `plugins::scan` 输出 `"toolsets"` 对应 `"toolset"`，`"skills"` 对应 `"skill"`）。
- `config`：`"none" | "optional" | "required"`。
- `configured`：`boolean`；当 `config === "required"` 且 `!configured` 时，服务端 [plugins.php](../modules/agent_core/lib/plugins.php) 也会返回 `enabled: false`。前端优先判断 `config === "required" && !configured`，状态展示为 `needs_config`（需先配置后开启），并在 `saveConfig` 成功保存之前阻止直接开启插件；`saveConfig` 成功后若插件原先处于未启用状态，会自动刷新列表以同步服务端 `enabled`。其余情况下 `!enabled` 展示为 `disabled`（已禁用），否则为 `active`（已启用）。

### 2.2 `toggle`

更新已登记插件的启用状态。核心插件（`toolsets:System`、`toolsets:Memory`）不可禁用。若启用一个未配置的插件，后端会先用默认模板初始化其配置。

```json
{
  "type": "plugin",
  "content": {
    "act": "toggle",
    "requestId": "p-toggle-1",
    "id": "toolsets:Browser",
    "name": "Browser",
    "kind": "toolset",
    "enabled": false
  }
}
```

```json
{
  "type": "plugin",
  "act": "toggle",
  "requestId": "p-toggle-1",
  "id": "toolsets:Browser",
  "status": "success",
  "content": { "enabled": false, "configured": false }
}
```

### 2.3 `getConfig` 与 `getDefaultConfig`

- `getConfig` 读取目标配置文件（已保存的 `config/<Name>.json` 或插件目录默认模板）；`getDefaultConfig` 读取插件自带默认模板。
- 返回载荷放在 `content.config` 中（必须是 JSON 对象）。

```json
{
  "type": "plugin",
  "content": {
    "act": "getConfig",
    "requestId": "p-config-1",
    "id": "toolsets:ImageMaker",
    "name": "ImageMaker",
    "kind": "toolset"
  }
}
```

```json
{
  "type": "plugin",
  "act": "getConfig",
  "requestId": "p-config-1",
  "id": "toolsets:ImageMaker",
  "status": "success",
  "content": {
    "config": {
      "org_id": "",
      "api_url": "https://api.openai.com",
      "api_key": "",
      "model_id": "gpt-image-2",
      "type": "base64"
    }
  }
}
```

### 2.4 `saveConfig`

请求的 `data` 必须是非空 JSON 对象。后端校验并写入目标配置文件，随后热重载 OpenAI / 工具集配置。

```json
{
  "type": "plugin",
  "content": {
    "act": "saveConfig",
    "requestId": "p-save-1",
    "id": "toolsets:ImageMaker",
    "name": "ImageMaker",
    "kind": "toolset",
    "data": { "api_url": "https://api.openai.com", "api_key": "<new-key>" }
  }
}
```

```json
{
  "type": "plugin",
  "act": "saveConfig",
  "requestId": "p-save-1",
  "id": "toolsets:ImageMaker",
  "status": "success",
  "content": { "configured": true }
}
```

### 2.5 `getDoc`

读取插件或技能目录中的 `SKILL.md`。无文档时返回 `{ "doc": "" }`，读取失败返回错误包。

```json
{
  "type": "plugin",
  "content": {
    "act": "getDoc",
    "requestId": "p-doc-1",
    "id": "skills:SkillCreator",
    "name": "SkillCreator",
    "kind": "skill"
  }
}
```

```json
{
  "type": "plugin",
  "act": "getDoc",
  "requestId": "p-doc-1",
  "id": "skills:SkillCreator",
  "status": "success",
  "content": { "doc": "# SkillCreator\n..." }
}
```

## 3. 服务端实现参考与已知待核对事项

- 当前服务端入口在 [message.php](../modules/agent_core/lib/message.php) 的 `process_plugin()` 与 [plugins.php](../modules/agent_core/lib/plugins.php)，由 [go.php](../modules/agent_core/go.php) 展平并调用 `$this->core->sendMessage($response)`。
- **单播建议（待服务端核对）**：当前 `go.php` 第 553 行对非 LLM 非流式回复默认调用 `$this->core->sendMessage($response)`（会发给所有就绪客户端），建议服务端针对 `type === 'plugin'` 限定仅向当前发起请求的 `[$socket_id => 'ready']` 发送，避免将配置回包广播给其他在线客户端。
- **写盘失败反馈（待服务端核对）**：`config::writeJson()` 失败时若返回错误或 `-1`，`plugins::saveConfig()` / `plugins::toggle()` 当前仍直接返回成功结构，建议服务端校验写盘字节数并在失败时抛出异常返回错误。
