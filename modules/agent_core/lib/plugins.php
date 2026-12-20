<?php

/**
 * Agent Core module for AgentBee
 *
 * Copyright 2026 秋水之冰 <27206617@qq.com>
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

namespace modules\agent_core\lib;

use Nervsys\Core\Factory;

class plugins extends Factory
{
    const ROOTS = [
        'toolsets' => 'modules' . DIRECTORY_SEPARATOR . 'agent_toolsets',
        'skills'   => 'skills'
    ];

    const CORE_PLUGINS = [
        'toolsets:System',
        'toolsets:Memory'
    ];

    public utils $utils;

    /**
     * @param utils $utils
     */
    public function __construct(utils $utils)
    {
        $this->utils = $utils;
        unset($utils);
    }

    /**
     * @return array
     */
    public function listPlugins(): array
    {
        return $this->scan();
    }

    /**
     * @param string $id
     *
     * @return string
     */
    public function getDoc(string $id): string
    {
        $plugin = $this->find($id);
        $result = [] !== $plugin['skill_meta'] ? (string)file_get_contents($plugin['dir'] . DIRECTORY_SEPARATOR . 'SKILL.md') : '';

        unset($id, $plugin);
        return $result;
    }

    /**
     * @param string $id
     *
     * @return array
     */
    public function getConfig(string $id): array
    {
        [$template, $target] = $this->getConfigPaths($id);

        $result = $this->utils->config->readJson(is_file($target) ? $target : $template);

        unset($id, $template, $target);
        return $result;
    }

    /**
     * @param string $id
     *
     * @return array
     */
    public function getDefaultConfig(string $id): array
    {
        $result = $this->utils->config->readJson($this->getConfigPaths($id)[0]);

        unset($id);
        return $result;
    }

    /**
     * @param string $id
     * @param array  $data
     *
     * @return array
     */
    public function saveConfig(string $id, array $data): array
    {
        if ([] === $data) {
            throw new \RuntimeException('不允许提交空配置信息');
        }

        [$template, $target] = $this->getConfigPaths($id);

        $this->utils->config->writeJson($target, $data);

        unset($id, $data, $template);
        return ['configured' => true, 'path' => $target];
    }

    /**
     * @param string $id
     *
     * @return false[]
     */
    public function deleteConfig(string $id): array
    {
        [$template, $target] = $this->getConfigPaths($id);

        if (is_file($target) && !unlink($target)) {
            throw new \RuntimeException('删除用户配置文件失败');
        }

        unset($id, $template, $target);
        return ['configured' => false];
    }

    /**
     * @return array
     */
    public function scan(): array
    {
        $result   = [];
        $disabled = $this->getDisabledList();

        foreach (self::ROOTS as $source => $relative) {
            $root = $this->utils->app->root_path . DIRECTORY_SEPARATOR . $relative;

            if (!is_dir($root)) {
                continue;
            }

            try {
                $dir_list = scandir($root);

                if (false === $dir_list) {
                    continue;
                }
            } catch (\Throwable) {
                continue;
            }

            foreach ($dir_list as $name) {
                $clean = trim($name, " .\n\r\t\v\0");

                if ('' === $clean) {
                    continue;
                }

                $path = $root . DIRECTORY_SEPARATOR . $name;

                if (!is_dir($path) || is_link($path)) {
                    continue;
                }

                $id    = $source . ':' . $name;
                $entry = $this->inspect($path, $name, $id, !in_array($id, $disabled, true));

                if ([] !== $entry) {
                    $result[$id] = $entry;
                }
            }
        }

        unset($disabled, $source, $relative, $root, $dir_list, $name, $clean, $path, $id, $entry);
        return $result;
    }

    /**
     * @param string $id
     * @param bool   $enabled
     *
     * @return array|string[]
     */
    public function toggle(string $id, bool $enabled): array
    {
        $disable_list = $this->getDisabledList();
        $plugin_item  = $this->find($id, $disable_list);

        if (!$plugin_item['toggleable']) {
            return ['error' => '不允许关闭核心模块'];
        }

        if ($enabled && !$plugin_item['configured']) {
            $this->saveConfig($id, $this->getDefaultConfig($id));
            $plugin_item['configured'] = true;
        }

        if ($enabled !== $plugin_item['enabled']) {
            $disabled = array_values(array_diff($disable_list, [$id]));

            if (!$enabled) {
                $disabled[] = $id;
            }

            $this->utils->config->writeJson($this->utils->config->config_path . DIRECTORY_SEPARATOR . 'Plugins.json', ['disabled' => $disabled]);
        }

        $result = ['enabled' => $enabled, 'configured' => $plugin_item['configured']];

        unset($id, $enabled, $disable_list, $plugin_item, $disabled);
        return $result;
    }

    /**
     * @param string $id
     * @param array  $disabled
     *
     * @return array
     */
    private function find(string $id, array $disabled = []): array
    {
        [$source, $name] = array_pad(explode(':', $id, 2), 2, '');

        if (!isset(self::ROOTS[$source]) || '' === $name) {
            throw new \RuntimeException('插件ID错误');
        }

        $root = $this->utils->app->root_path . DIRECTORY_SEPARATOR . self::ROOTS[$source];
        $dir  = $root . DIRECTORY_SEPARATOR . $name;

        if (!is_dir($dir) || is_link($dir)) {
            throw new \RuntimeException('未知插件');
        }

        if ([] === $disabled) {
            $disabled = $this->getDisabledList();
        }

        $result = $this->inspect($dir, $name, $id, !in_array($id, $disabled, true));

        if ([] === $result) {
            throw new \RuntimeException('未知插件');
        }

        unset($id, $disabled, $source, $name, $root, $dir);
        return $result;
    }

    /**
     * @param string $dir
     * @param string $name
     * @param string $id
     * @param bool   $enabled
     *
     * @return array
     */
    private function inspect(string $dir, string $name, string $id, bool $enabled): array
    {
        $mod_data   = [];
        $tool_class = '';
        $mod_file   = $dir . DIRECTORY_SEPARATOR . 'module.json';
        $meta_file  = $dir . DIRECTORY_SEPARATOR . 'skills.php';
        $skill_file = $dir . DIRECTORY_SEPARATOR . 'SKILL.md';
        $is_tools   = is_file($meta_file) && !is_link($meta_file);
        $skill_meta = is_file($skill_file) && !is_link($skill_file) ? $this->utils->getSkillMeta($skill_file) : [];

        // MUST be Toolset or SKILL, and Toolset MUST have module.json
        if ((!$is_tools && [] === $skill_meta) || ($is_tools && !is_file($mod_file))) {
            return [];
        }

        // Check both module.json and entry_class
        if (is_file($mod_file)) {
            $mod_data = $this->utils->config->readJson($mod_file);

            if (!isset($mod_data['name']) || $mod_data['name'] !== $name) {
                return [];
            }

            if (!isset($mod_data['entry']) || !is_file($dir . DIRECTORY_SEPARATOR . basename($mod_data['entry']))) {
                return [];
            }

            if ($is_tools) {
                // Tools
                $tool_class = $dir . DIRECTORY_SEPARATOR . pathinfo($mod_data['entry'], PATHINFO_FILENAME);
                $tool_class = substr($tool_class, strlen($this->utils->app->root_path) + 1);
                $tool_class = '\\' . strtr($tool_class, ['/' => '\\']);
            }
        }

        // Check SKILL.md
        if ([] !== $skill_meta) {
            // Skills
            if (!isset($skill_meta['skill_name']) || $skill_meta['skill_name'] !== $name) {
                return [];
            }
        }

        $conf_file = $mod_data['config'] ?? '';

        // For optional configurable tools
        if ('' === $conf_file && is_file($dir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . $name . '.json')) {
            $conf_file = $name . '.json';
        }

        $configured  = true;
        $config_data = [];
        $config_mode = 'none';

        if ('' !== $conf_file) {
            // Check config filename
            if (($name . '.json') !== $conf_file || 'plugins.json' === strtolower($conf_file)) {
                return [];
            }

            $configured  = false;
            $config_mode = $mod_data['config'] ?? false ? 'required' : 'optional';
            $user_config = $this->utils->config->config_path . DIRECTORY_SEPARATOR . $conf_file;

            if (is_file($user_config)) {
                $config_data = $this->utils->config->readJson($user_config);
                $configured  = 'required' !== $config_mode || [] !== $config_data;
            }

            unset($user_config);
        }

        $result = [
            'id'          => $id,
            'dir'         => $dir,
            'name'        => $mod_data['name'] ?? $skill_meta['skill_name'] ?? 'unknown',
            'version'     => $mod_data['version'] ?? $skill_meta['version'] ?? 'unknown',
            'author'      => $mod_data['author'] ?? $skill_meta['author'] ?? 'unknown',
            'type'        => $is_tools ? 'toolset' : 'skill',
            'skill_meta'  => $skill_meta,
            'description' => $mod_data['description'] ?? $skill_meta['description'] ?? '',
            'enabled'     => $enabled && ('required' !== $config_mode || $configured),
            'toggleable'  => !in_array($id, self::CORE_PLUGINS, true),
            'tool_class'  => $tool_class,
            'conf_file'   => $conf_file,
            'configured'  => $configured,
            'config_mode' => $config_mode,
            'config_data' => $config_data
        ];

        unset($dir, $name, $id, $enabled, $mod_data, $tool_class, $mod_file, $meta_file, $skill_file, $is_tools, $skill_meta, $conf_file, $configured, $config_data, $config_mode);
        return $result;
    }

    /**
     * @return array
     */
    private function getDisabledList(): array
    {
        $conf_file = $this->utils->config->config_path . DIRECTORY_SEPARATOR . 'Plugins.json';

        if (!is_file($conf_file)) {
            return [];
        }

        $list   = $this->utils->config->readJson($conf_file)['disabled'] ?? [];
        $result = array_values(array_diff($list, self::CORE_PLUGINS));

        unset($conf_file, $list);
        return $result;
    }

    /**
     * @param string $id
     *
     * @return string[]
     */
    private function getConfigPaths(string $id): array
    {
        $plugin = $this->find($id);

        if ('none' === $plugin['config_mode']) {
            throw new \RuntimeException('该插件不需要配置');
        }

        $default_file = $plugin['dir'] . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . $plugin['conf_file'];

        if (!is_file($default_file)) {
            throw new \RuntimeException('默认配置文件丢失，请核实后重试');
        }

        // Protect core toolsets
        $core_root = $this->utils->app->root_path . DIRECTORY_SEPARATOR . self::ROOTS['toolsets'];
        $core_list = scandir($core_root);

        foreach ($core_list as $name) {
            if (str_starts_with($name, '.') || $plugin['dir'] === $core_root . DIRECTORY_SEPARATOR . $name) {
                continue;
            }

            if (is_file($core_root . DIRECTORY_SEPARATOR . $name . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . $plugin['conf_file'])) {
                throw new \RuntimeException('该插件的配置文件与核心组件配置文件冲突');
            }
        }

        $result = [
            $plugin['dir'] . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . $plugin['conf_file'],
            $this->utils->config->config_path . DIRECTORY_SEPARATOR . $plugin['conf_file']
        ];

        unset($id, $plugin, $default_file, $core_root, $core_list, $name);
        return $result;
    }
}