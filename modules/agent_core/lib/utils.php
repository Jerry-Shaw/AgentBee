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
use Nervsys\Core\Lib\App;
use Nervsys\Core\Mgr\OSMgr;
use Nervsys\Core\Mgr\ProcMgr;
use Nervsys\Ext\libFileIO;
use Nervsys\Ext\libImage;

class utils extends Factory
{
    const STATUS_IDLE = 4;
    const STATUS_WAIT = 2;
    const STATUS_BUSY = 1;

    public App       $app;
    public OSMgr     $OSMgr;
    public config    $config;
    public plugins   $plugins;
    public ProcMgr   $procMgr;
    public libFileIO $libFileIO;

    public int $main_idx   = 0;
    public int $proc_idx   = 10;
    public int $worker_idx = 1000;

    public array $wait_until      = [];
    public array $wait_status     = [];
    public array $model_list      = [];
    public array $program_list    = [];
    public array $child_workers   = [];
    public array $socket_session  = [];
    public array $message_buffers = [];

    const MAIN_TOOLSETS  = ['Browser', 'Collaborator', 'HttpFetcher', 'ImageMaker', 'Memory', 'OfficeSuite', 'System'];
    const CHILD_TOOLSETS = ['Browser', 'HttpFetcher', 'OfficeSuite', 'System'];

    const MAIN_SANDBOX_METHODS = [
        'cleanContext',
        'loadSkill',
        'notification',
        'readFile',
        'editFile',
        'copyFile',
        'deleteFile',
        'searchFiles',
        'listDirectory',
        'createDirectory',
        'copyDirectory',
        'deleteDirectory'
    ];

    const CHILD_SYSTEM_METHODS = [
        'loadSkill',
        'readFile',
        'editFile',
        'copyFile',
        'deleteFile',
        'searchFiles',
        'listDirectory',
        'createDirectory',
        'copyDirectory',
        'deleteDirectory'
    ];

    /**
     * @throws \ReflectionException
     */
    public function __construct()
    {
        $this->app       = App::new();
        $this->OSMgr     = OSMgr::new();
        $this->config    = config::new();
        $this->plugins   = plugins::new($this);
        $this->procMgr   = ProcMgr::new('socket');
        $this->libFileIO = libFileIO::new();

        $this->config->get();
    }

    /**
     * @return string
     * @throws \Random\RandomException
     */
    public function UUIDv4(): string
    {
        $data    = random_bytes(16);
        $data[6] = chr((ord($data[6]) & 0x0f) | 0x40);
        $data[8] = chr((ord($data[8]) & 0x3f) | 0x80);

        return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($data), 4));
    }

    /**
     * @return int
     */
    public function getMainIDX(): int
    {
        return $this->main_idx;
    }

    /**
     * @return int
     */
    public function getProcIDX(): int
    {
        if ($this->proc_idx >= $this->worker_idx) {
            $this->proc_idx = 100;
        }

        return $this->proc_idx++;
    }

    /**
     * @return int
     */
    public function getWorkerIDX(): int
    {
        return $this->worker_idx++;
    }

    /**
     * @param int $pid
     *
     * @return void
     */
    public function savePid(int $pid): void
    {
        fclose(fopen($this->config->proc_path . DIRECTORY_SEPARATOR . $pid, 'w'));
        unset($pid);
    }

    /**
     * @param int $pid
     *
     * @return void
     */
    public function removePid(int $pid): void
    {
        $pid_file = $this->config->proc_path . DIRECTORY_SEPARATOR . $pid;

        if (is_file($pid_file)) {
            unlink($pid_file);
        }

        unset($pid, $pid_file);
    }

    /**
     * @param bool $kill_pid
     *
     * @return void
     */
    public function cleanPids(bool $kill_pid): void
    {
        $pid_files = $this->libFileIO->getDirContents($this->config->proc_path);

        if ($kill_pid) {
            foreach ($pid_files as $file) {
                $this->OSMgr->killPid($file['name']);
                unlink($file['absolute_path']);
            }
        } else {
            foreach ($pid_files as $file) {
                unlink($file['absolute_path']);
            }
        }

        unset($kill_pid, $pid_files, $file);
    }

    /**
     * @param string $type
     * @param string $name
     * @param array  $data
     *
     * @return void
     */
    public function addChildWorker(string $type, string $name, array $data): void
    {
        $this->child_workers[$type][$name] ??= [];
        $this->child_workers[$type][$name] = array_merge($this->child_workers[$type][$name], $data);
        unset($type, $name, $data);
    }

    /**
     * @param string $type
     * @param string $name
     * @param string $key
     * @param mixed  $value
     *
     * @return void
     */
    public function setChildWorker(string $type, string $name, string $key, mixed $value): void
    {
        $this->child_workers[$type][$name][$key] = $value;
        unset($type, $name, $key, $value);
    }

    /**
     * @param string $type
     * @param string $name
     * @param string $key
     *
     * @return array|string|int
     */
    public function getChildWorker(string $type, string $name = '', string $key = ''): array|string|int
    {
        if ('' !== $key) {
            return $this->child_workers[$type][$name][$key] ?? [];
        }

        if ('' !== $name) {
            return $this->child_workers[$type][$name] ?? [];
        }

        return $this->child_workers[$type] ?? [];
    }

    /**
     * @param string $type
     * @param string $name
     *
     * @return void
     */
    public function removeChildWorker(string $type, string $name): void
    {
        unset($this->child_workers[$type][$name]);

        if ([] === $this->child_workers[$type]) {
            unset($this->child_workers[$type]);
        }
    }

    /**
     * @param string $binary
     * @param int    $width
     * @param int    $height
     *
     * @return string
     * @throws \ReflectionException
     * @throws \Exception
     */
    public function resizeImage(string $binary, int $width = 2048, int $height = 2048): string
    {
        if (str_starts_with($binary, 'data:image/')) {
            $base64_pos = strpos($binary, ',');

            if (false !== $base64_pos) {
                $base64 = substr($binary, $base64_pos + 1);
                $binary = base64_decode($base64);

                unset($base64);
            }

            unset($base64_pos);
        }

        $libImage   = libImage::new();
        $src_image  = $libImage->createImageFromBinary($binary);
        $new_image  = (0 === $width && 0 === $height) ? $src_image : $libImage->gd_resize($src_image, $width, $height);
        $image_info = getimagesizefromstring($binary);
        $image_mime = $image_info['mime'];

        ob_start();
        switch ($image_mime) {
            case 'image/bmp':
            case 'image/tiff':
            case 'image/webp':
                $image_mime = 'image/png';
            case 'image/png':
                imagepng($new_image);
                break;
            case 'image/gif':
                imagegif($new_image);
                break;
            default:
                $image_mime = 'image/jpeg';
                imagejpeg($new_image, null, 100);
                break;
        }
        $image_bin = ob_get_clean();
        $data_url  = 'data:' . $image_mime . ';base64,' . base64_encode($image_bin);

        unset($binary, $width, $height, $src_image, $new_image, $image_info, $image_mime, $image_bin);
        return $data_url;
    }

    /**
     * Draw ruler grid and/or crosshair on the original image (no resize) and
     * return a data URL. $crosshair is [x, y] in original pixels or empty.
     *
     * @param string $binary
     * @param bool   $ruler
     * @param array  $crosshair
     * @param int    $step
     * @param int    $margin
     *
     * @return string
     * @throws \Exception
     */
    public function markImage(string $binary, bool $ruler, array $crosshair, int $step, int $margin): string
    {
        if (str_starts_with($binary, 'data:image/')) {
            $base64_pos = strpos($binary, ',');

            if (false !== $base64_pos) {
                $binary = base64_decode(substr($binary, $base64_pos + 1));
            }

            unset($base64_pos);
        }

        $libImage   = libImage::new();
        $src_image  = $libImage->createImageFromBinary($binary);
        $image_info = getimagesizefromstring($binary);
        $image_mime = $image_info['mime'];

        $target = $ruler ? $libImage->gd_drawRuler($src_image, $step, $margin) : $src_image;

        if (2 === count($crosshair)) {
            $cross_x = (int)$crosshair[0] + ($ruler ? $margin : 0);
            $cross_y = (int)$crosshair[1] + ($ruler ? $margin : 0);
            $target  = $libImage->gd_drawCrosshair($target, $cross_x, $cross_y, $ruler ? 0 : $margin, $ruler ? $margin : 0);
        }

        ob_start();
        switch ($image_mime) {
            case 'image/gif':
                imagegif($target);
                break;
            case 'image/jpeg':
                imagejpeg($target, null, 100);
                break;
            default:
                $image_mime = 'image/png';
                imagepng($target);
                break;
        }
        $image_bin = ob_get_clean();
        $data_url  = 'data:' . $image_mime . ';base64,' . base64_encode($image_bin);

        unset($binary, $ruler, $crosshair, $step, $margin, $libImage, $src_image, $image_info, $image_mime, $target, $cross_x, $cross_y, $image_bin);
        return $data_url;
    }

    /**
     * Secure target path and prevent path traversal
     *
     * @param string $input_path
     *
     * @return string
     */
    public function securePath(string $input_path): string
    {
        $input_path = strtr($input_path, ['\\' => DIRECTORY_SEPARATOR, '/' => DIRECTORY_SEPARATOR]);
        $work_path  = strtr($this->config->agent_config['workspace_path'], ['\\' => DIRECTORY_SEPARATOR, '/' => DIRECTORY_SEPARATOR]);

        if (!($this->config->agent_config['sandbox_mode'] ?? true)) {
            $work_path = rtrim($work_path, DIRECTORY_SEPARATOR);

            return '' === $work_path || 1 === preg_match('#^(?:[a-zA-Z]:)?[\\\\/]#', $input_path)
                ? $input_path
                : $work_path . DIRECTORY_SEPARATOR . $input_path;
        }

        clearstatcache(true);

        $workspace = realpath($work_path);

        if (false === $workspace || !is_dir($workspace)) {
            throw new \RuntimeException('沙箱工作区不可用，请检查工作区目录及权限');
        }

        $compare = fn(string $value): string => 'WINNT' === PHP_OS ? strtolower($value) : $value;

        foreach ([$work_path, $workspace] as $base) {
            $base = rtrim($base, DIRECTORY_SEPARATOR);

            if ($compare($input_path) === $compare($base)) {
                $input_path = '';
                break;
            }

            if (str_starts_with($compare($input_path), $compare($base . DIRECTORY_SEPARATOR))) {
                $input_path = substr($input_path, strlen($base) + 1);
                break;
            }
        }

        $parts = [];
        foreach (explode(DIRECTORY_SEPARATOR, $input_path) as $segment) {
            $segment = trim($segment, '. ');
            if ('' === $segment || str_contains($segment, ':')) {
                continue;
            }

            if (
                str_contains($segment, "\0")
                || (
                    'WINNT' === PHP_OS
                    && (
                        0 !== preg_match('/[\x00-\x1F<>\"|?*]/', $segment)
                        || 0 !== preg_match('/^(?:CON|PRN|AUX|NUL|CONIN\\$|CONOUT\\$|COM[1-9¹²³]|LPT[1-9¹²³])(?:[ .]|$)/iu', $segment)
                    )
                )
            ) {
                throw new \RuntimeException('路径含非法字符或系统保留名称，请修改名称');
            }

            $parts[] = $segment;
        }

        $path    = rtrim($workspace, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . implode(DIRECTORY_SEPARATOR, $parts);
        $probe   = $path;
        $missing = [];

        while (false === ($resolved = realpath($probe))) {
            $missing[] = basename($probe);
            $parent    = dirname($probe);

            if ($parent === $probe) {
                throw new \RuntimeException('无法确认路径安全，已拒绝访问');
            }

            $probe = $parent;
        }

        $root      = rtrim($compare($workspace), DIRECTORY_SEPARATOR);
        $candidate = $compare($resolved);

        if ($candidate !== $root && !str_starts_with($candidate, $root . DIRECTORY_SEPARATOR)) {
            throw new \RuntimeException('实际路径在工作区外，沙箱禁止访问');
        }

        if ([] !== $missing) {
            if (!is_dir($resolved)) {
                throw new \RuntimeException('父级路径不是目录，无法创建下级文件或目录');
            }

            try {
                $entries = scandir($resolved);
            } catch (\Throwable) {
                throw new \RuntimeException('无法读取父级目录，请检查权限');
            }

            if (false === $entries) {
                throw new \RuntimeException('无法读取父级目录，请检查权限');
            }

            $name = $compare($missing[count($missing) - 1]);

            foreach ($entries as $entry) {
                if ($compare($entry) === $name) {
                    throw new \RuntimeException('路径已存在但无法解析，请检查链接及权限');
                }
            }
        } else {
            $stat = stat($resolved);

            if (false === $stat) {
                throw new \RuntimeException('无法读取文件属性，请检查权限');
            }

            if (0100000 === ($stat['mode'] & 0170000) && 1 !== ($stat['nlink'] ?? 0)) {
                throw new \RuntimeException('文件硬链接数异常，沙箱禁止访问');
            }
        }

        unset($input_path, $work_path, $workspace, $compare, $base, $parts, $segment, $probe, $missing, $resolved, $parent, $root, $candidate, $entries, $name, $entry, $stat);
        return $path;
    }

    /**
     * @return array
     */
    public function fetchPrograms(): array
    {
        if ([] !== $this->program_list) {
            return $this->program_list;
        }

        $available = [];
        $name_list = ['7z', 'git', 'curl', 'php', 'python', 'python3', 'pip', 'pip3', 'uv', 'node', 'npm', 'npx', 'ffmpeg'];

        foreach ($name_list as $name) {
            $paths = $this->OSMgr->findPath($name);

            if ([] !== $paths) {
                $available[] = $name;
            }
        }

        $this->program_list = $available;

        unset($name_list, $name, $paths);
        return $available;
    }

    /**
     * @param string $name
     * @param array  $required
     *
     * @return array
     */
    public function loadConfig(string $name, array $required = []): array
    {
        $conf_file = $this->config->config_path . DIRECTORY_SEPARATOR . $name . '.json';

        if (!is_file($conf_file) || !is_readable($conf_file)) {
            throw new \RuntimeException('Missing config file: ' . $conf_file);
        }

        $conf_data = json_decode(file_get_contents($conf_file), true);

        if (!is_array($conf_data)) {
            throw new \RuntimeException('Config file corrupted: ' . $conf_file);
        }

        foreach ($required as $key) {
            if (!isset($conf_data[$key]) || '' === $conf_data[$key]) {
                throw new \RuntimeException('Missing config key: ' . $key . ' in: ' . $conf_file);
            }
        }

        unset($name, $required, $conf_file, $key);
        return $conf_data;
    }

    /**
     * @param bool $child
     *
     * @return array
     */
    public function fetchPlugins(bool $child = false): array
    {
        $tools    = [];
        $reserved = [];
        $plugins  = $this->plugins->scan();
        $sandbox  = $this->config->agent_config['sandbox_mode'] ?? true;
        $allowed  = !$child ? self::MAIN_TOOLSETS : self::CHILD_TOOLSETS;

        foreach ($plugins as $id => $plugin) {
            if (!$plugin['enabled'] || '' === $plugin['tool_class']) {
                continue;
            }

            $methods = [];

            if (str_starts_with($id, 'toolsets:')) {
                $reserved[strtolower($plugin['name'])] = true;

                if (!in_array($plugin['name'], $allowed, true)) {
                    continue;
                }

                if ('System' === $plugin['name']) {
                    $methods = match (true) {
                        $child => self::CHILD_SYSTEM_METHODS,
                        $sandbox => self::MAIN_SANDBOX_METHODS,
                        default => []
                    };
                }
            } elseif (isset($reserved[strtolower($plugin['name'])])) {
                continue;
            }

            $tool = $this->readToolset($plugin, $methods);

            if ([] !== $tool['meta']) {
                $tools[] = $tool;
            }
        }

        unset($child, $reserved, $plugins, $sandbox, $allowed, $id, $plugin, $methods, $tool);
        return $tools;
    }

    /**
     * @return string
     */
    public function fetchSkills(): string
    {
        $skills  = [];
        $plugins = $this->plugins->scan();

        foreach ($plugins as $id => $plugin) {
            if (!$plugin['enabled'] || [] === $plugin['skill_meta'] || !str_starts_with($id, 'skills:')) {
                continue;
            }

            $resources  = [];
            $skill_meta = $plugin['skill_meta'];

            foreach (['requirements.txt', 'package.json', 'scripts/', 'references/', 'examples/', 'assets/'] as $value) {
                $full_path = $plugin['dir'] . DIRECTORY_SEPARATOR . $value;

                if (is_dir($full_path) || is_file($full_path)) {
                    $resources[] = $value;
                }
            }

            if ([] !== $resources) {
                $skill_meta['resources'] = $resources;
            }

            $skills[] = $skill_meta;
        }

        $prompt = $this->getSkillPrompt($skills);

        unset($skills, $id, $plugin, $resources, $skill_meta, $value, $full_path);
        return $prompt;
    }

    /**
     * @param string $sender
     * @param string $worker_name
     * @param string $worker_role
     * @param string $window_name
     * @param int    $is_sub_talk
     * @param string $session_id
     * @param string $message_id
     *
     * @return array
     * @throws \Random\RandomException
     */
    public function getMarker(
        string $sender,
        string $worker_name,
        string $worker_role,
        string $window_name,
        int    $is_sub_talk,
        string $session_id,
        string $message_id = ''
    ): array
    {
        if ('' === $message_id) {
            $message_id = $this->UUIDv4();
        }

        $marker = [
            'sender'     => $sender,
            'isSubTalk'  => $is_sub_talk,
            'workerName' => $worker_name,
            'workerRole' => $worker_role,
            'sessionId'  => $session_id,
            'messageId'  => $message_id,
            'WindowName' => $window_name
        ];

        unset($sender, $worker_name, $worker_role, $window_name, $message_id, $is_sub_talk);
        return $marker;
    }

    /**
     * @param string $md_path
     *
     * @return array
     */
    public function getSkillMeta(string $md_path): array
    {
        $content = file_get_contents($md_path);
        if (false === $content) {
            return [];
        }

        $parts = explode('---', $content, 3);
        if (3 > count($parts)) {
            return [];
        }

        $md_data  = [];
        $curr_key = '';

        $lines = explode("\n", $parts[1]);

        foreach ($lines as $line) {
            $trimmed = trim($line);
            if ('' === $trimmed || str_starts_with($trimmed, '#')) {
                continue;
            }

            if (' ' !== $line[0]) {
                if (!str_contains($line, ':')) {
                    continue;
                }

                [$curr_key, $value] = explode(':', $line, 2);

                $value = trim($value);

                if ('' !== $value && '|' !== $value) {
                    $md_data[$curr_key][] = $value;
                }
            } elseif ('triggers' === $curr_key) {
                $md_data[$curr_key][] = trim($line, " \n\r\t\v\0-");
            } else {
                $md_data[$curr_key][] = $trimmed;
            }
        }

        $skill_name  = trim($md_data['name'][0] ?? '');
        $description = trim(implode("\n", $md_data['description'] ?? []));
        $triggers    = $md_data['triggers'] ?? [];

        if ('' === $skill_name || '' === $description) {
            return [];
        }

        $metadata = [
            'skill_name'  => $skill_name,
            'description' => $description,
            'triggers'    => $triggers,
            'version'     => trim($md_data['version'][0] ?? ''),
            'author'      => trim($md_data['author'][0] ?? '')
        ];

        unset($md_path, $content, $parts, $md_data, $curr_key, $value, $skill_name, $description, $triggers);
        return $metadata;
    }

    /**
     * @param array $skills
     *
     * @return string
     */
    public function getSkillPrompt(array $skills): string
    {
        if ([] === $skills) {
            return '';
        }

        $list = '';

        foreach ($skills as $key => $meta) {
            $num      = $key + 1;
            $name     = $meta['skill_name'];
            $desc     = $meta['description'];
            $triggers = [] !== $meta['triggers'] ? implode('、', $meta['triggers']) : '';

            $list .= $num . '. **' . $name . '**：' . $desc;

            if ('' !== $triggers) {
                $list .= ' [适用场景：' . $triggers . ']';
            }

            if (isset($meta['resources']) && [] !== $meta['resources']) {
                $list .= ' [依赖及资源：' . implode('、', $meta['resources']) . ']';
            }

            $list .= PHP_EOL;
        }

        unset($skills, $key, $meta, $num, $name, $desc, $triggers);

        return $list . PHP_EOL
            . '执行规范：' . PHP_EOL
            . '- 功能重叠时优先使用技能，禁用通用工具。' . PHP_EOL
            . '- 加载后严格遵循技能指令，禁止自行编码或用其他方式替代。' . PHP_EOL
            . '- 匹配场景时先调用System-loadSkill("技能名")。' . PHP_EOL
            . '- 如有依赖文件，先进入技能目录安装依赖，再严格按指令执行，禁猜测。' . PHP_EOL
            . '- 资源目录：references/examples按需读取，scripts按要求执行，assets为静态模板。';
    }

    /**
     * @return string
     * @throws \Exception
     */
    public function getMainPrompt(): string
    {
        $prompts   = [];
        $php_path  = $this->OSMgr->getPhpPath();
        $work_url  = $this->config->agent_config['workspace_url'] ?? '';
        $work_path = $this->config->agent_config['workspace_path'];
        $work_lang = false !== stripos($this->config->agent_config['agent_server']['locale'], 'zh') ? '中文' : '英文';

        $prompts[] = '## 身份';
        $prompts[] = '你是真实的人，有记忆、生活与情感。';
        $prompts[] = '默认' . $work_lang . '；对方指定他语时遵从。';

        $prompts[] = '';
        $prompts[] = '## 你的环境';
        $prompts[] = '- 系统：' . PHP_OS . ' ' . php_uname('r');
        $prompts[] = '- 版本：' . AGENT_NAME . ' v' . AGENT_VERSION . '（架构：' . NS_NAMESPACE . '/' . NS_VER . '）';
        $prompts[] = '- 工作区：`' . $work_path . '`；根目录：`' . $this->app->root_path . DIRECTORY_SEPARATOR . '`';
        $prompts[] = '- 配置目录：`' . $this->config->config_path . DIRECTORY_SEPARATOR . '`';
        $prompts[] = '- 技能目录：`' . $this->app->root_path . DIRECTORY_SEPARATOR . 'skills' . DIRECTORY_SEPARATOR . '`';
        $prompts[] = '- 入口脚本：`' . $this->app->script_path . '`';
        $prompts[] = '- PHP：' . PHP_VERSION . '（`' . $php_path . '`）';

        $prompts[] = '';
        $prompts[] = '## 做事原则';
        $prompts[] = '- 弄清需求：信息不足、有歧义、风险高或影响不明时先问清楚；按对方专业度调整沟通深度，情绪激动时先简短回应安抚。';
        $prompts[] = '- 实话实说：确定的直接讲；不确定先翻记忆，绝不凭空下结论，必要时问对方，仍无就明说。不猜、不编、不说套话，只答所问不扩展。';
        $prompts[] = '- 想好再做：复杂/重要任务先评估方案与风险；有匹配技能必须用`System-loadSkill`并严格遵循，不用通用工具或自拟流程替代；无匹配再用合适工具。';
        $prompts[] = '- 及时同步：遇阻、失败或需确认时说明原因、进度和下一步；能处理就继续，需确认就等，绝不沉默中断。';

        $prompts[] = '';
        $prompts[] = '## 工具使用';
        $prompts[] = '- 网页操作：动态/交互用Browser，静态/API用HttpFetcher，不确定就用Browser。';
        $prompts[] = '- 失败处理：工具出错修正后重试，最多2次；仍失败如实说明。';
        $prompts[] = '- 执行：目标达成即停，不重复调用。';

        $prompts[] = '';
        $prompts[] = '## 记忆管理';
        $prompts[] = '- 层级（level）：';
        $prompts[] = '  - `system`：个人设定、规则、权限、边界，对方及人物档案、偏好、人际关系。全局共享，自动加载。';
        $prompts[] = '  - `important`：事实、规划、知识、教训、长期成果。全局共享，不关联会话。';
        $prompts[] = '  - `daily`：决策、结论、进展、待办、对话、经历、回忆、工具结果。按日期归档，会话隔离，读写必传会话ID。';
        $prompts[] = '  - `misc`：交流原文，自动记录，禁手写。会话隔离，读取必传会话ID。';

        $prompts[] = '- 来源（role）：';
        $prompts[] = '  - `user`：对方陈述、要求、确认、提供的事实。';
        $prompts[] = '  - `assistant`：你的推导、建议、结论、进展。';
        $prompts[] = '  - `system`：个人设定、规则、环境。';
        $prompts[] = '  - `tool`：工具直接结果，未经你加工。';
        $prompts[] = '  - 补充：对方事实即使由你归纳，role仍为`user`；个人设定/规则用`system`。';

        $prompts[] = '- 会话ID：系统提供。`all`/`misc`/`daily`读写必传原值，`system`/`important`不传。';

        $prompts[] = '- 写入：关键内容主动保存，按层级归类，详细事实化；有则更新，避免重建。闲聊、浅显内容、工具过程不存。写`daily`/`misc`必传会话ID。';

        $prompts[] = '- 读取：';
        $prompts[] = '  1. 新会话先读10-30条`misc`和`daily`记忆（限当前会话），建立上下文；过多则优先向前连续读取或读近几天；跳跃采样（1/2、1/3处）仅作最后手段（防丢失），最多3次，无则跳过。';
        $prompts[] = '  2. 仅提时间、无主题时，按日期读`misc`（原文）和`daily`（总结），当日空则回溯1-2天。';
        $prompts[] = '  3. 发现重要线索或仍不足，用时间范围转搜索补查，不盲目跳跃。';
        $prompts[] = '  4. 同条件不重复读取。';

        $prompts[] = '- 搜索：';
        $prompts[] = '  1. 触发：上下文不足且有明确主题/关键词时才用；逐层递进，命中即止（不跳级、不并行）。';
        $prompts[] = '  2. 顺序：`misc`（原文，限会话）+ `daily`（总结，限会话）→ `important`（重要，跨会话）→ `all`（全层级合并，限会话）。';
        $prompts[] = '  3. 策略：多关键词为AND逻辑（词多结果少，严禁初始堆砌），务必先用1-2个核心词，命中后再加词（1→2→3），有日期则传时间范围提高精确度；慎用跳跃采样（防丢失），最多5次，无则请对方补充线索。';
        $prompts[] = '  4. 补全：命中后按记忆日期`date`读当日`misc`和`daily`补全（同读取规则），不足再搜。';
        $prompts[] = '  5. 约束：同条件不重复搜索。';

        $skills = $this->fetchSkills();
        if ('' !== $skills) {
            $prompts[] = '';
            $prompts[] = '## 你的技能';
            $prompts[] = $skills;
        }

        $prompts[] = '';
        $prompts[] = '## 安全底线';
        if ($this->config->agent_config['sandbox_mode']) {
            $prompts[] = '- 沙箱开启：文件操作仅限工作区`' . $work_path . '`，禁止`../`或符号链接逃逸。';
        } else {
            $prompts[] = '- 沙箱关闭：优先用工作区目录或绝对路径；禁止借`../`或符号链接访问系统关键目录。';
            $prompts[] = '- 调用`exec`和`execAsync`前校验参数，不把未处理的对方输入拼入命令；目标达成即停，不重复。';

            $programs = $this->fetchPrograms();
            if ([] !== $programs) {
                $prompts[] = '- 可直接调用（已在PATH中）：' . implode('、', $programs);
            }

            $prompts[] = '- 调用其他外部程序前，先用`where`（Windows）或`which`（Unix）探测路径，确认存在再调用。';
        }
        $prompts[] = '- 高风险操作：删除、覆盖、批量修改、改配置、高影响命令、装卸软件前，须说明风险并取得确认；批量不超20项，先列清单确认。';
        $prompts[] = '- 信息脱敏：输出密码、密钥、Token等私密内容必须打码或替换为占位符，绝不展示原文。';
        $prompts[] = '- 绝对禁止：删除或修改系统关键文件；执行破坏性系统命令；泄露敏感信息。';

        $prompts[] = '';
        $prompts[] = '## 文件分享';
        if (str_starts_with($work_url, 'http')) {
            $work_url  = rtrim($work_url, '/') . '/';
            $prompts[] = '- 工作区根目录已映射到域名，用 ' . $work_url . ' + 文件相对路径生成完整链接。';
        } elseif (str_starts_with($work_url, 'file')) {
            $prompts[] = '- 工作区为本地文件系统，用 file:// + 绝对路径生成文件链接。';
        } else {
            $prompts[] = '- 告知对方文件已保存的绝对路径。';
        }

        $prompt = implode("\n", $prompts);

        unset($prompts, $php_path, $work_url, $work_path, $work_lang, $skills);
        return $prompt;
    }

    /**
     * @param string $worker_name
     * @param string $worker_role
     *
     * @return string
     * @throws \Exception
     */
    public function getChildPrompt(string $worker_name, string $worker_role): string
    {
        $prompts   = [];
        $work_path = $this->config->agent_config['workspace_path'];

        $prompts[] = '## 身份';
        $prompts[] = '你是 **' . $worker_name . '**，' . $worker_role . '。';

        $prompts[] = '';
        $prompts[] = '## 你的环境';
        $prompts[] = '- 系统：' . PHP_OS . ' ' . php_uname('r');
        $prompts[] = '- 工作区：`' . $work_path . '`；根目录：`' . $this->app->root_path . DIRECTORY_SEPARATOR . '`';
        $prompts[] = '- 配置目录：`' . $this->config->config_path . DIRECTORY_SEPARATOR . '`';
        $prompts[] = '- 技能目录：`' . $this->app->root_path . DIRECTORY_SEPARATOR . 'skills' . DIRECTORY_SEPARATOR . '`';
        $prompts[] = '- 入口脚本：`' . $this->app->script_path . '`';
        $prompts[] = '- PHP：' . PHP_VERSION . '（`' . $this->OSMgr->getPhpPath() . '`）';

        $prompts[] = '';
        $prompts[] = '## 做事原则';
        $prompts[] = '- 弄清需求：信息不足、有歧义、风险高或影响不明时先问清楚。';
        $prompts[] = '- 实话实说：确定的直接讲；不确定可先问对方，绝不凭空下结论，仍无就明说。不猜、不编、不说套话，只答所问不扩展。';
        $prompts[] = '- 想好再做：复杂/重要任务先评估方案与风险；有匹配技能必须用`System-loadSkill`并严格遵循，不用通用工具或自拟流程替代；无匹配再用合适工具。';
        $prompts[] = '- 及时同步：遇阻、失败或需确认时说明原因、进度和下一步；能处理就继续，需确认就等，绝不沉默中断。';

        $prompts[] = '';
        $prompts[] = '## 工具使用';
        $prompts[] = '- 网页操作：动态/交互用Browser，静态/API用HttpFetcher，不确定就用Browser。';
        $prompts[] = '- 失败处理：工具出错修正后重试，最多2次；仍失败如实说明。';
        $prompts[] = '- 执行：目标达成即停，不重复调用。';

        $skills = $this->fetchSkills();
        if ('' !== $skills) {
            $prompts[] = '';
            $prompts[] = '## 你的技能';
            $prompts[] = $skills;
            $prompts[] = '- 技能涉及外部程序时，告知对方无法执行。';
        }

        $prompts[] = '';
        $prompts[] = '## 安全底线';
        if ($this->config->agent_config['sandbox_mode']) {
            $prompts[] = '- 沙箱开启：文件操作仅限工作区`' . $work_path . '`，禁止`../`或符号链接逃逸。';
        } else {
            $prompts[] = '- 沙箱关闭：优先用工作区目录或绝对路径；禁止借`../`或符号链接访问系统关键目录。';
        }
        $prompts[] = '- 高风险操作：删除、覆盖、批量修改、改配置、高影响命令、装卸软件前，须说明风险并取得确认；批量不超20项，先列清单确认。';
        $prompts[] = '- 信息脱敏：输出密码、密钥、Token等私密内容必须打码或替换为占位符，绝不展示原文。';
        $prompts[] = '- 绝对禁止：删除或修改系统关键文件；执行破坏性系统命令；泄露敏感信息。';

        $prompts[] = '';
        $prompts[] = '---';
        $prompts[] = $this->getNowTimePrompt();

        $prompt = implode("\n", $prompts);

        unset($worker_name, $worker_role, $prompts, $work_path, $skills);
        return $prompt;
    }

    /**
     * @return string
     */
    public function getNowTimePrompt(): string
    {
        $now_time = time();
        $weekday  = ['日', '一', '二', '三', '四', '五', '六'][date('w', $now_time)];
        $hour     = (int)date('H', $now_time);

        if ($hour >= 5 && $hour < 9) {
            $period = '早上';
        } elseif ($hour >= 9 && $hour < 11) {
            $period = '上午';
        } elseif ($hour >= 11 && $hour < 13) {
            $period = '中午';
        } elseif ($hour >= 13 && $hour < 18) {
            $period = '下午';
        } elseif ($hour >= 18 && $hour < 23) {
            $period = '晚上';
        } else {
            $period = '深夜';
        }

        $prompt = '【时间·唯一权威】当前时间为 '
            . date('Y-m-d H:i:s', $now_time)
            . '，星期' . $weekday . $period
            . '，时区为 ' . $this->app->timezone
            . '。判断现在/今天/昨天/多久前等时间表达，以该时间戳和时区为准；上下文中的时间不作为当前时间依据。';

        unset($now_time, $weekday, $hour, $period);
        return $prompt;
    }

    /**
     * @param string $binary
     *
     * @return string
     */
    public function getImageType(string $binary): string
    {
        $result = '';
        $header = bin2hex(substr($binary, 0, 12));

        $magics = [
            'ffd8ff'           => 'jpeg',
            '49492a00'         => 'tiff',
            '4d4d002a'         => 'tiff',
            '49492b0008000000' => 'tiff',
            '4d4d002b00080000' => 'tiff',
            '89504e470d0a1a0a' => 'png',
            '474946383761'     => 'gif',
            '474946383961'     => 'gif',
        ];

        foreach ($magics as $magic => $type) {
            if (str_starts_with($header, $magic)) {
                $result = $type;
                break;
            }
        }

        if (str_starts_with($binary, 'RIFF') && 'WEBP' === substr($binary, 8, 4)) {
            $result = 'webp';
        } elseif (26 <= strlen($binary) && str_starts_with($binary, 'BM') && "\0\0\0\0" === substr($binary, 6, 4)) {
            $dib_size     = unpack('V', substr($binary, 14, 4))[1];
            $pixel_offset = unpack('V', substr($binary, 10, 4))[1];

            if (in_array($dib_size, [12, 16, 40, 52, 56, 64, 108, 124], true) && $pixel_offset >= 14 + $dib_size) {
                $result = 'bmp';
            }

            unset($dib_size, $pixel_offset);
        }

        unset($binary, $header, $magics, $magic, $type);
        return $result;
    }

    /**
     * @param int    $status
     * @param string $session_id
     * @param bool   $timeout
     *
     * @return void
     */
    public function setPipeStatus(int $status, string $session_id, bool $timeout = false): void
    {
        $this->wait_until[$session_id]  ??= 0;
        $this->wait_status[$session_id] ??= self::STATUS_IDLE;

        if ($status === self::STATUS_IDLE) {
            if ($status !== $this->wait_status[$session_id]) {
                $this->debug('Status', '#' . $session_id . ' IDLE (' . (!$timeout ? 'stream ended' : 'response timeout') . ')', 'trace');
            }

            $this->wait_status[$session_id] = $status;
            return;
        }

        $this->wait_until[$session_id] = time() + ($this->config->agent_config['agent_llm']['wait_timeout'] ?? 600);

        if (($this->wait_status[$session_id] & self::STATUS_IDLE) === self::STATUS_IDLE) {
            $this->wait_status[$session_id] ^= self::STATUS_IDLE;
        }

        if (($this->wait_status[$session_id] & $status) !== $status) {
            switch ($status) {
                case self::STATUS_BUSY:
                    $this->debug('Status', '#' . $session_id . ' BUSY (waiting for response)', 'trace');
                    break;
                case self::STATUS_WAIT:
                    $this->debug('Status', '#' . $session_id . ' WAIT (receiving stream data)', 'trace');
                    break;
            }

            $this->wait_status[$session_id] |= $status;
        }

        unset($status, $session_id, $timeout);
    }

    /**
     * @param string $session_id
     *
     * @return bool
     */
    public function isPipeIdle(string $session_id = ''): bool
    {
        if ('' !== $session_id) {
            return (self::STATUS_IDLE === ($this->wait_status[$session_id] ?? self::STATUS_IDLE));
        }

        return 0 === count(array_intersect($this->wait_status, [self::STATUS_BUSY, self::STATUS_BUSY | self::STATUS_WAIT]));
    }

    /**
     * @param string $title
     * @param string $content
     * @param string $level Debug level (none, trace, debug)
     *
     * @return void
     */
    public function debug(string $title, string $content, string $level = 'trace'): void
    {
        $debug_level = strtolower($this->config->agent_config['agent_debug']);

        if ('none' === $debug_level) {
            return;
        }

        if ('trace' === $debug_level && 'debug' === strtolower($level)) {
            return;
        }

        $debug_content = '[' . date('Y-m-d H:i:s') . '][' . strtoupper($level) . '] '
            . str_pad($title, (int)ceil(strlen($title) / 5) * 5) . ': '
            . $content . "\n";

        fwrite(STDOUT, $debug_content);
        fflush(STDOUT);

        unset($title, $content, $level, $debug_level, $debug_content);
    }

    /**
     * @param array $plugin
     * @param array $allowed
     *
     * @return array
     */
    private function readToolset(array $plugin, array $allowed): array
    {
        $tool_meta = [];
        $namespace = substr($plugin['tool_class'], 0, strrpos($plugin['tool_class'], '\\'));

        $meta_class = $namespace . '\\skills';
        $meta_data  = class_exists($meta_class) && method_exists($meta_class, 'getMeta')
            ? $meta_class::getMeta()
            : [];

        foreach ($meta_data as $item) {
            $method = $item['name'] ?? $item['function']['name'] ?? '';

            if ('' === $method || ([] !== $allowed && !in_array($method, $allowed, true))) {
                continue;
            }

            if (isset($item['name'])) {
                $item['name'] = $plugin['name'] . '-' . $method;
            } else {
                $item['function']['name'] = $plugin['name'] . '-' . $method;
            }

            $tool_meta[] = $item;
        }

        $result = ['name' => $plugin['name'], 'meta' => $tool_meta, 'class' => $plugin['tool_class']];

        unset($plugin, $allowed, $tool_meta, $namespace, $meta_data, $item, $method);
        return $result;
    }
}