# Calculator 配置模板 / Configuration Template

## 中文

### 当前用途

`Calculator.json` 提供两个配置参数示例，供编写 JSON 配置时参考。当前 Calculator 的加减乘除不需要配置：`go.php` 不读取该文件，`module.json` 未声明 `config`。无需部署此文件，也无需加载 `config` 类；缺少该文件不影响当前工具。

| 参数 | 类型 | 示例值 | 示例含义 |
|---|---|---|---|
| `decimal_places` | 整数 | `2` | 计算结果保留的小数位数 |
| `max_operand` | 整数 | `1000000` | 操作数绝对值的最大允许值 |

**这两个参数仅演示配置写法，当前代码未读取或实现对应功能，修改它们不会改变计算行为。** 接入时须实现对应逻辑，并明确必填性、默认值和取值范围；示例值不代表当前工具的限制。模板不含凭据，也无需申请外部服务参数。

### 扩展为需要配置的工具时

1. 根据实际功能定义字段，在实现中加入读取和校验，再同步更新模板与本说明。模板仅放占位值，不放真实密钥、账号或用户数据。
2. 在 `module.json` 添加 `"config": "Calculator.json"`。该值是文件名，不是路径；重命名模块时同步调整文件名、声明和读取代码。
3. 在 AgentBee 已初始化的目标用户上下文中，通过以下方式取得实际配置文件路径：

   ```php
   use modules\agent_core\lib\config;

   $config_file = config::new()->config_path . DIRECTORY_SEPARATOR . 'Calculator.json';
   ```

   `modules/agent_core/lib/config.php` 是类文件，不是配置目录。不得硬编码用户名、根目录 `config/` 或工具目录，也不得回退读取旧目录或其他用户的配置。该表达式只取得路径，不读取文件；`config::get()` 读取的是 Agent 主配置，不能代替工具配置读取。
4. 经用户授权，将填写好的配置部署到上述路径；目标文件已存在时，先确认再覆盖。此处的模板目录不是运行时加载目录。
5. 执行前检查文件存在、可读、JSON 有效，以及必填字段、取值和权限；失败时停止业务操作并返回不含敏感信息的错误。

### 缺失与生效规则

仅在声明非空 `module.json.config` 后，缺少对应用户配置文件才会导致 LLM tools 注册扫描跳过该模块。文件存在不代表内容有效，执行侧仍须校验。入口命令路由不受该字段拦截，必须由工具自行拒绝无效配置。需要更新注册结果时，重启 Agent 或执行已验证的 reload 流程。

## English

### Current purpose

`Calculator.json` contains two sample settings to illustrate how to write JSON configuration. Calculator currently requires no configuration: `go.php` does not read this file, and `module.json` has no `config` field. Neither deployment of this file nor loading the `config` class is required. Its absence does not affect the current tool.

| Setting | Type | Example value | Illustrative meaning |
|---|---|---|---|
| `decimal_places` | Integer | `2` | Number of decimal places retained in calculation results |
| `max_operand` | Integer | `1000000` | Maximum allowed absolute operand value |

**These settings illustrate configuration syntax only. The current code neither reads them nor implements these behaviors; changing them has no effect.** Before enabling them, implement the corresponding logic and define required fields, defaults, and valid ranges. The example values are not current tool limits. No credentials or external service parameters are needed.

### When extending the tool to require configuration

1. Define fields for the actual feature, implement loading and validation, and update both the template and this guide. Use placeholders only; never include real secrets, accounts, or user data.
2. Add `"config": "Calculator.json"` to `module.json`. This is a filename, not a path. If the module is renamed, update the filename, declaration, and loading code together.
3. Resolve the actual file path within the initialized AgentBee context of the target user:

   ```php
   use modules\agent_core\lib\config;

   $config_file = config::new()->config_path . DIRECTORY_SEPARATOR . 'Calculator.json';
   ```

   `modules/agent_core/lib/config.php` is the class file, not the configuration directory. Do not hardcode a username, the project-root `config/` directory, or the tool directory. Never fall back to legacy directories or another user's configuration. This expression only resolves the path; it does not read the file. `config::get()` reads the Agent's main configuration, not arbitrary tool configuration.
4. With user authorization, deploy the completed configuration to that path. Obtain confirmation before overwriting an existing file. This template directory is not the runtime configuration directory.
5. Before business operations, validate file existence, readability, JSON syntax, required fields, values, and permissions. Stop on failure and return an actionable error without sensitive information.

### Missing files and activation

Only after a nonempty `module.json.config` is declared does a missing user configuration file cause LLM tools registration to skip the module. File existence does not guarantee valid contents; runtime validation is still required. The command-entry route is not blocked by this field, so the tool must reject invalid configuration itself. Restart the Agent or use a verified reload procedure when registration needs to be refreshed.
