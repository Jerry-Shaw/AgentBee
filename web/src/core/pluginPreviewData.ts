import type { PluginItem } from '../protocol/types';

/**
 * 后端尚未实现 `process_plugin` 时的预览目录数据。
 *
 * 严格对应当前 AgentBee 仓库里真实的 `modules/agent_toolsets/*` 与 `skills/*` 清单
 * （所有敏感字段均留空），用于在前端演示与交互验收；一旦后端返回 `type: 'plugin'` 响应，
 * `pluginStore` 会自动切换为 `live` 模式并用服务端实时数据替换。
 */
export function createPreviewPlugins(): PluginItem[] {
  return [
    {
      id: 'toolset:System',
      name: 'System',
      kind: 'toolset',
      version: '4.0.2',
      description: 'System-level tools: execute commands, file/dir operations (read/edit/copy/delete/directory), clean context, load skill, etc.',
      author: '秋水之冰',
      enabled: true,
      toggleable: false, config: 'none', configured: true,
    },
    {
      id: 'toolset:Memory',
      name: 'Memory',
      kind: 'toolset',
      version: '2.0.0',
      description: 'SQLite-based four-layer memory management: system, important, daily, misc (with TTL), plus task scheduling and full-text search (FTS5).',
      author: 'agent self-developed',
      enabled: true,
      toggleable: false, config: 'none', configured: true,
    },
    {
      id: 'toolset:Browser',
      name: 'Browser',
      kind: 'toolset',
      version: '2.1.0',
      description: 'Browser automation via Chrome/Edge DevTools Protocol.',
      author: '秋水之冰',
      enabled: true,
      toggleable: true, config: 'optional', configured: true,
    },
    {
      id: 'toolset:ImageMaker',
      name: 'ImageMaker',
      kind: 'toolset',
      version: '1.0.0',
      description: 'ImageMaker - Generate images. Supports text-to-image, image-to-image, and automatic image saving.',
      author: '秋水之冰',
      enabled: true,
      toggleable: true, config: 'required', configured: false,
    },
    {
      id: 'toolset:Collaborator',
      name: 'Collaborator',
      kind: 'toolset',
      version: '2.0.0',
      description: 'Collaborator tool placeholders. Methods are intercepted by procWorker and forwarded to the main process for actual execution.',
      author: '秋水之冰',
      enabled: true,
      toggleable: false, config: 'none', configured: true,
    },
    {
      id: 'toolset:HttpFetcher',
      name: 'HttpFetcher',
      kind: 'toolset',
      version: '3.0.0',
      description: 'Http fetcher tool based on libHttp - extract HTML, text, content, links, assets, JSON, and download files.',
      author: 'agent self-developed',
      enabled: true,
      toggleable: true, config: 'none', configured: true,
    },
    {
      id: 'toolset:OfficeSuite',
      name: 'OfficeSuite',
      kind: 'toolset',
      version: '2.0.0',
      description: 'Document processing module for reading and writing DOCX, XLSX, and PPTX files using native PHP (no external dependencies).',
      author: 'agent self-developed',
      enabled: true,
      toggleable: true, config: 'none', configured: true,
    },
    {
      id: 'skill:SkillCreator',
      name: 'SkillCreator',
      kind: 'skill',
      version: '2.2.2',
      description: '将业务目标整理为可执行、可验证的技能或内部工具，并负责创建、检查、修正和优化相关文件。',
      enabled: true,
      toggleable: true, config: 'none', configured: true,
    },
    {
      id: 'skill:DemoDataTextToMd',
      name: 'DemoDataTextToMd',
      kind: 'skill',
      version: '1.0.0',
      description: '将工作区 demoData 目录中的纯文本文件转换为 Markdown，默认保留原文件并在同名输出冲突时添加日期时间后缀。',
      enabled: true,
      toggleable: true, config: 'none', configured: true,
    },
    {
      id: 'skill:Migration',
      name: 'Migration',
      kind: 'skill',
      version: '1.0',
      description: 'Migration memory data to chat table',
      author: '秋水之冰',
      enabled: false,
      toggleable: false, config: 'none', configured: true,
    },
  ];
}

export const PREVIEW_DEFAULT_CONFIGS: Record<string, Record<string, unknown>> = {
  'toolset:Browser': {
    chrome_path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    chrome_timeout: 30,
  },
  'toolset:Collaborator': {
    org_id: '',
    api_url: 'https://127.0.0.1',
    api_key: '',
    model_id: '',
    timeout: 3600,
  },
  'toolset:ImageMaker': {
    org_id: '',
    api_url: 'https://api.openai.com',
    api_key: '',
    model_id: 'gpt-image-2',
    type: 'base64',
  },
};

export const PREVIEW_SKILL_DOCS: Record<string, string> = {
  'skill:SkillCreator': [
    '# SkillCreator – 技能与工具开发',
    '',
    '将业务目标整理为可执行、可验证的技能（`SKILL.md`）或内部工具模块（`module.json` + `skills.php` + `go.php`），并负责创建、检查、修正和优化相关文件。',
    '',
    '## 常用触发词',
    '- `创建技能` / `检查技能` / `编写 SKILL.md`',
    '- `创建工具模块` / `优化工具模块`',
    '',
    '> 接入后端 `plugin/getDoc` 接口后，此处会直接展示服务端 `skills/SkillCreator/SKILL.md` 全文。',
  ].join('\n'),
  'skill:DemoDataTextToMd': [
    '# DemoDataTextToMd – demoData 纯文本转 Markdown',
    '',
    '## 定位',
    '将 AgentBee 工作区 `workspace/demoData` 目录中的纯文本文件转换为 Markdown（`.md`）文件，默认保留原文件并在同名输出冲突时添加日期时间后缀。',
    '',
    '## 适用场景',
    '- 将 `demoData` 下的 `.txt`、无扩展名纯文本或指定文本文件批量转换为 Markdown。',
    '',
    '> 接入后端 `plugin/getDoc` 接口后，此处会直接展示服务端 `skills/DemoDataTextToMd/SKILL.md` 全文。',
  ].join('\n'),
};
