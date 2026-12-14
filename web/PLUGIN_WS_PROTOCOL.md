# AgentBee 插件管理 WebSocket 协议

当前 PHP 缺少 `process_plugin`，浏览器会在探测超时后展示内置插件预览。服务端按下述契约返回有效列表后，浏览器进入实时模式。预览编辑只保留在演示范围内。每次 WebSocket 建立后，浏览器重新探测曾打开过的插件目录，并重新读取当前选择的配置和文档。

## 1. 请求与响应

插件请求使用顶层 `type: "plugin"`。`content` 包含操作 `act`、每次请求独立生成的 `requestId` 以及操作参数。插件请求按连接处理，省略顶层 `sessionId`。

成功与失败响应都在顶层回传相同的 `act`、`requestId`。除 `list` 外，各操作还需在顶层回传目录中的插件 `id`。`status` 表示本次请求的结果，`data.status` 表示插件状态。请求编号用于关联回复，权限由请求 WebSocket 的认证身份和服务器规则判断。

```json
{
  "type": "plugin",
  "act": "getConfig",
  "requestId": "p-config-1",
  "id": "toolset:ImageMaker",
  "status": "error",
  "error": "读取插件配置失败"
}
```

浏览器仅在回包对应当前连接中同一操作、请求编号和插件时更新详情。当前连接成功完成 `getConfig` 后，配置才可写入。为兼容旧式探测样例，浏览器在同一连接只发出过一次列表请求时仍识别无编号的 `list` 回复。新接入端统一回传编号。

## 2. 操作

### 2.1 `list`

扫描 `modules/agent_toolsets/*` 和 `skills/*`，以工具集和技能的清单声明为准。返回插件元数据，空列表使用 `[]`。

```json
{ "type": "plugin", "content": { "act": "list", "requestId": "p-list-1" } }
```

```json
{
  "type": "plugin",
  "act": "list",
  "requestId": "p-list-1",
  "status": "success",
  "data": [
    {
      "id": "toolset:ImageMaker",
      "name": "ImageMaker",
      "kind": "toolset",
      "version": "1.0.0",
      "description": "生成与编辑图片",
      "path": "modules/agent_toolsets/ImageMaker",
      "requiresPhp": ">=8.1",
      "enabled": true,
      "toggleable": true,
      "status": "needs_config",
      "statusDetail": "config/ImageMaker.json",
      "config_file": "ImageMaker.json",
      "configConfigured": false,
      "tools": [{ "name": "ImageMaker-create", "description": "生成图片" }]
    },
    {
      "id": "skill:SkillCreator",
      "name": "SkillCreator",
      "kind": "skill",
      "version": "2.2.2",
      "description": "创建和检查技能",
      "path": "skills/SkillCreator",
      "enabled": true,
      "toggleable": true,
      "status": "active",
      "hasDoc": true,
      "triggers": ["创建技能"]
    }
  ]
}
```

| 插件状态 | 含义 |
|---|---|
| `active` | 已启用且配置就绪 |
| `needs_config` | 已启用，缺少配置文件或必填配置 |
| `disabled` | 已禁用 |
| `error` | 加载失败，细节见 `statusDetail` |

浏览器兼容 `configFile` / `config_file`，以及 `configConfigured` / `config_configured`、`requiresPhp` / `requires_php`、`hasDoc` / `has_doc`。

### 2.2 `toggle`

更新已登记插件的启用状态，由服务端按权限及插件可启停属性校验。

```json
{
  "type": "plugin",
  "content": {
    "act": "toggle",
    "requestId": "p-toggle-1",
    "id": "toolset:Browser",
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
  "id": "toolset:Browser",
  "status": "success",
  "data": { "enabled": false, "status": "disabled" }
}
```

### 2.3 `getConfig` 和 `getDefaultConfig`

`getConfig` 读取 `config/<configFile>`。插件尚未配置时，可以返回清单中的初始配置或空对象 `{}`，供用户首次编辑。`getDefaultConfig` 读取插件自带的默认模板，使用同样的请求及响应结构，`act` 换为 `getDefaultConfig`。默认模板应去除凭据。

```json
{
  "type": "plugin",
  "content": {
    "act": "getConfig",
    "requestId": "p-config-1",
    "id": "toolset:ImageMaker",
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
  "id": "toolset:ImageMaker",
  "status": "success",
  "data": {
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

请求的 `data` 是 JSON 对象。根据服务器插件清单解析目标配置文件，在允许的目录内完成写入。采用脱敏占位符时，写入端应识别占位符并保留已有凭据，收到显式的新值时才更新凭据。回执只包含配置结果和插件状态。

```json
{
  "type": "plugin",
  "content": {
    "act": "saveConfig",
    "requestId": "p-save-1",
    "id": "toolset:ImageMaker",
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
  "id": "toolset:ImageMaker",
  "status": "success",
  "data": { "status": "active", "configConfigured": true }
}
```

### 2.5 `getDoc`

读取已登记技能的 `SKILL.md`，并校验解析后的路径属于 `skills/`。空文档用 `data.doc: ""` 表示成功。文件读取失败使用错误回包。

```json
{
  "type": "plugin",
  "content": {
    "act": "getDoc",
    "requestId": "p-doc-1",
    "id": "skill:SkillCreator",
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
  "id": "skill:SkillCreator",
  "status": "success",
  "data": { "doc": "# SkillCreator\n..." }
}
```

## 3. PHP 接入

[go.php](../modules/agent_core/go.php) 根据 `type` 构造 `process_<type>` 方法名，传入请求的 `content` 与顶层 `sessionId`。非模型操作返回 `need_llm => false`，将 WebSocket 回包的其余字段放进 PHP 返回值的 `content`。派发器通过 `['type' => $result['type'] ?? $data['type']] + $result['content']` 展平响应。

以下骨架放在 [message.php](../modules/agent_core/lib/message.php) 中。目录、权限、路径和写入校验由相应处理函数实现。

```php
public function process_plugin(array $data_content, string $session_id = ''): array
{
    $act = (string) ($data_content['act'] ?? '');
    $id = (string) ($data_content['id'] ?? '');
    $content = [
        'act' => $act,
        'requestId' => (string) ($data_content['requestId'] ?? ''),
    ];

    if ('list' !== $act) {
        $content['id'] = $id;
    }

    try {
        $payload = match ($act) {
            'list' => $this->listPlugins(),
            'toggle' => $this->togglePlugin($data_content),
            'getConfig' => ['config' => (object) $this->getPluginConfig($id, false)],
            'getDefaultConfig' => ['config' => (object) $this->getPluginConfig($id, true)],
            'saveConfig' => $this->savePluginConfig($data_content),
            'getDoc' => ['doc' => $this->getPluginDoc($id)],
            default => throw new \InvalidArgumentException('Unsupported plugin action'),
        };
        $content += ['status' => 'success', 'data' => $payload];
    } catch (\Throwable $error) {
        $content += ['status' => 'error', 'error' => 'Plugin request failed'];
    }

    return ['need_llm' => false, 'type' => 'plugin', 'content' => $content];
}
```

接入时将 `plugin` 从 [go.php](../modules/agent_core/go.php) 中带 `sessionId` 的请求广播中排除，包括客户端意外携带 `sessionId` 的情况。派发前按当前 `$socket_id` 校验插件操作权限，处理函数根据服务器清单校验目标和路径。回复只发往发起请求的 WebSocket。[core.php](../modules/agent_core/core.php) 的 `sendMessage($response)` 会向所有就绪客户端广播。

对 `plugin` 的单客户端分支放在展平 `$response` 后、现有广播及按 `act` 进入全局命令分支前。处理完插件响应即返回。原有 `setting/saveConfig` 继续负责全局模型重载。

```php
$response = ['type' => $result['type'] ?? $data['type']] + $result['content'];

if ('plugin' === $response['type']) {
    $this->core->sendMessage($response, [$socket_id => 'ready']);
    return;
}
```
