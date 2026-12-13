<?php

/**
 * Agent Browser module for AgentBee core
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

namespace modules\agent_toolsets\Browser;

use modules\agent_core\go as agent_core;
use Nervsys\Core\Factory;
use Nervsys\Core\Mgr\SocketMgr;
use Nervsys\Ext\libHttp;

class handler extends Factory
{
    const VIEWPORT_WIDTH  = 1920;
    const VIEWPORT_HEIGHT = 1080;

    public int $cmd_id  = 0;
    public int $timeout = 30;

    public array $config       = [];
    public array $curr_id      = [];
    public array $tab_list     = [];
    public array $browser_data = [];

    public const START_ARGS = [
        '--disable-blink-features=AutomationControlled',
        '--window-size=' . self::VIEWPORT_WIDTH . ',' . self::VIEWPORT_HEIGHT,
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-component-update',
        '--disable-client-side-phishing-detection',
        '--disable-default-apps',
        '--disable-dev-shm-usage',
        '--disable-domain-reliability',
        '--disable-features=ChromeWhatsNewUI,TranslateUI,AutofillServerCommunication,PrivacySandboxSettings4,PrivacySandboxPromptTrigger',
        '--disable-ipc-flooding-protection',
        '--disable-prompt-on-repost',
        '--disable-renderer-backgrounding',
        '--disable-suggestions-ui',
        '--disable-sync',
        '--disable-quic',
        '--no-sandbox',
        '--no-first-run',
        '--no-default-browser-check',
        '--remote-allow-origins=*',
        '--remote-debugging-port=0',
    ];

    /**
     * @param agent_core $agent_core
     *
     * @return array
     * @throws \Exception
     */
    private function loadConfig(agent_core $agent_core): array
    {
        if ([] !== $this->config) {
            return $this->config;
        }

        $config_path = $agent_core->core->utils->config->config_path . DIRECTORY_SEPARATOR . 'Browser.json';

        if (!is_file($config_path)) {
            throw new \Exception('配置文件不存在：' . $config_path);
        }

        $config = json_decode(file_get_contents($config_path), true);

        if (!is_array($config)) {
            throw new \Exception('配置文件JSON格式错误：' . $config_path);
        }

        foreach (['chrome_path', 'chrome_timeout'] as $value) {
            if (!isset($config[$value]) || '' === $config[$value]) {
                throw new \Exception('配置项[' . $value . ']缺失或为空。请检查文件：' . $config_path);
            }
        }

        $this->config = $config;

        unset($agent_core, $config_path);
        return $config;
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string
     * @throws \ReflectionException
     * @throws \Exception
     */
    public function start(array $payload_data, agent_core $agent_core): string
    {
        if ($this->isBrowserAlive($payload_data, $agent_core)) {
            return '浏览器实例已存在，可直接进行操作。当前已打开' . count($this->tab_list[$payload_data['session_id']]) . '个标签页。';
        }

        $start_args = self::START_ARGS;

        if (false !== stripos($agent_core->core->utils->config->agent_config['agent_server']['locale'], 'zh')) {
            $start_args[] = '--lang=zh-CN';
            $start_args[] = '--accept-lang=zh-CN,zh;q=0.9,en;q=0.8';
        } else {
            $start_args[] = '--lang=en-US';
            $start_args[] = '--accept-lang=en-US,en;q=0.9';
        }

        if ($payload_data['params']['headless'] ?? true) {
            $start_args[] = '--headless=new';
        }

        $config = $this->loadConfig($agent_core);

        $platform = match (PHP_OS) {
            'WINNT' => 'Windows NT 10.0; Win64; x64',
            'Darwin' => 'Macintosh; Intel Mac OS X 10_15_7',
            default => 'X11; Linux x86_64',
        };

        $user_agent = 'Mozilla/5.0 (' . $platform . ') AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

        $data_dir = rtrim($agent_core->core->utils->config->agent_config['workspace_path'], '/\\') . DIRECTORY_SEPARATOR
            . 'BrowserData' . DIRECTORY_SEPARATOR
            . $payload_data['session_id'] . DIRECTORY_SEPARATOR;

        $start_args[] = '--user-agent=' . $user_agent;
        $start_args[] = '--user-data-dir=' . $data_dir;

        $browser_idx = $agent_core->core->utils
            ->procMgr->command(
                [
                    $config['chrome_path'],
                    ...$start_args
                ]
            )->run($agent_core->core->utils->getProcIDX());

        $browser_addr = '';
        $browser_pid  = $agent_core->core->utils->procMgr->getPid($browser_idx);

        $agent_core->core->utils->savePid($browser_pid);
        $agent_core->core->utils->debug('Browser', 'Started (PID: ' . $browser_pid . ')', 'trace');

        for ($i = 0; $i < 100; ++$i) {
            $err_msg = trim($agent_core->core->utils->procMgr->readProc($browser_idx, 'stderr'));
            $marker  = '' !== $err_msg ? strpos($err_msg, 'DevTools listening on') : false;

            if (false !== $marker) {
                $ws_pos = strpos($err_msg, 'ws', $marker);

                if (false !== $ws_pos) {
                    $browser_addr = substr($err_msg, $ws_pos);
                    break;
                }
            }

            usleep(100000);
        }

        if ('' === $browser_addr) {
            $agent_core->core->utils->debug('Browser', 'Failed to fetch address, closing (PID: ' . $browser_pid . ')', 'trace');
            $agent_core->core->utils->OSMgr->killPid($browser_pid);
            $agent_core->core->utils->procMgr->close($browser_idx);
            $agent_core->core->utils->removePid($browser_pid);
            return '浏览器启动失败（未获取到WebSocket通信地址），请重试。';
        }

        $local_port = parse_url($browser_addr, PHP_URL_PORT);
        $debugger   = $this->fetchDebugger($local_port);
        $tab_list   = [];
        $ws_addr    = '';

        foreach ($debugger as $item) {
            if (isset($item['type']) && 'page' === $item['type'] && isset($item['webSocketDebuggerUrl'])) {
                $tab_id = $item['id'] ?? '';
                $tab_ws = $item['webSocketDebuggerUrl'];

                if ('' !== $tab_id && '' !== $tab_ws) {
                    if ('' === $ws_addr) {
                        $ws_addr = $tab_ws;

                        $this->curr_id[$payload_data['session_id']] = $tab_id;
                    }

                    $tab_list[$tab_id] = [
                        'ws_addr'  => $tab_ws,
                        'url'      => $item['url'] ?? '',
                        'title'    => $item['title'] ?? '',
                        'status'   => 'ready',
                        'action'   => 'idle',
                        'injected' => false
                    ];
                }
            }
        }

        if ([] === $tab_list) {
            $agent_core->core->utils->OSMgr->killPid($browser_pid);
            $agent_core->core->utils->procMgr->close($browser_idx);
            $agent_core->core->utils->removePid($browser_pid);
            return '浏览器启动失败（未获取到页面WebSocket地址），请重试。';
        }

        $this->tab_list[$payload_data['session_id']] = $tab_list;

        $this->browser_data[$payload_data['session_id']] = [
            'browser_idx'  => $browser_idx,
            'browser_pid'  => $browser_pid,
            'browser_addr' => $browser_addr,
            'debug_addr'   => $ws_addr,
            'debug_port'   => $local_port,
            'data_dir'     => $data_dir,
        ];

        $agent_core->core->utils->debug('Browser', 'Ready for connections.', 'trace');
        $message = '浏览器已就绪，当前标签页`target_id`：`' . $this->curr_id[$payload_data['session_id']] . '`，可继续操作。';

        unset($payload_data, $agent_core, $start_args, $data_dir, $platform, $user_agent, $browser_idx, $browser_pid, $browser_addr, $i, $err_msg, $marker, $ws_pos, $local_port, $debugger, $tab_list, $ws_addr);
        return $message;
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string
     */
    public function close(array $payload_data, agent_core $agent_core): string
    {
        if (!isset($this->browser_data[$payload_data['session_id']])) {
            return '浏览器实例未启动，无需关闭。';
        }

        try {
            $agent_core->core->utils->OSMgr->killPid($this->browser_data[$payload_data['session_id']]['browser_pid']);
            $agent_core->core->utils->procMgr->close($this->browser_data[$payload_data['session_id']]['browser_idx']);
            $agent_core->core->utils->removePid($this->browser_data[$payload_data['session_id']]['browser_pid']);
        } catch (\Throwable) {
        }

        unset($this->curr_id[$payload_data['session_id']]);
        unset($this->tab_list[$payload_data['session_id']]);
        unset($this->browser_data[$payload_data['session_id']]);

        $agent_core->core->utils->debug('Browser', 'Closed.', 'trace');
        return '浏览器实例已关闭。';
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function createTab(array $payload_data, agent_core $agent_core): array
    {
        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function switchTab(array $payload_data, agent_core $agent_core): array
    {
        if ('' === ($payload_data['params']['target_id'] ?? '')) {
            return ['status' => 'error', 'error' => '缺少target_id参数。'];
        }

        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return array|string[]
     * @throws \ReflectionException
     */
    public function listTabs(array $payload_data, agent_core $agent_core): array
    {
        if (!isset($this->browser_data[$payload_data['session_id']])) {
            return ['status' => 'error', 'error' => '浏览器实例未启动，请先启动浏览器。'];
        }

        $tab_list = [];
        $debugger = $this->fetchDebugger($this->browser_data[$payload_data['session_id']]['debug_port']);

        foreach ($debugger as $item) {
            if (isset($item['type']) && 'page' === $item['type'] && isset($item['webSocketDebuggerUrl'])) {
                $tab_id = $item['id'] ?? '';
                $tab_ws = $item['webSocketDebuggerUrl'];

                if ('' === $tab_id || '' === $tab_ws) {
                    continue;
                }

                $tab_list[$tab_id] = [
                    'target_id' => $tab_id,
                    'ws_addr'   => $tab_ws,
                    'url'       => $item['url'] ?? '',
                    'title'     => $item['title'] ?? '',
                    'status'    => $this->tab_list[$payload_data['session_id']][$tab_id]['status'] ?? 'ready',
                    'action'    => $this->tab_list[$payload_data['session_id']][$tab_id]['action'] ?? 'idle',
                    'injected'  => $this->tab_list[$payload_data['session_id']][$tab_id]['injected'] ?? false,
                ];
            }
        }

        $this->tab_list[$payload_data['session_id']] = $tab_list;

        if (!isset($this->tab_list[$payload_data['session_id']][$this->curr_id[$payload_data['session_id']]])) {
            $this->curr_id[$payload_data['session_id']] = array_key_first($this->tab_list[$payload_data['session_id']]) ?: '';

            if (
                '' !== $this->curr_id[$payload_data['session_id']]
                && isset($this->tab_list[$payload_data['session_id']][$this->curr_id[$payload_data['session_id']]]['ws_addr'])
            ) {
                $this->browser_data[$payload_data['session_id']]['debug_addr'] = $this->tab_list[$payload_data['session_id']][$this->curr_id[$payload_data['session_id']]]['ws_addr'];
            }
        }

        foreach ($tab_list as $tab_id => $item) {
            unset($tab_list[$tab_id]['ws_addr'], $tab_list[$tab_id]['injected']);
            $tab_list[$tab_id]['is_current'] = $tab_id === $this->curr_id[$payload_data['session_id']];
        }

        unset($payload_data, $agent_core, $debugger, $item, $tab_id, $tab_ws);
        return [
            'status'  => 'success',
            'data'    => array_values($tab_list),
            'message' => '共' . count($tab_list) . '个标签页。'
        ];
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function closeTab(array $payload_data, agent_core $agent_core): array
    {
        if ('' === ($payload_data['params']['target_id'] ?? '')) {
            return ['status' => 'error', 'error' => '缺少target_id参数。'];
        }

        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function navigate(array $payload_data, agent_core $agent_core): array
    {
        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function click(array $payload_data, agent_core $agent_core): array
    {
        $result = $this->sendCommand($agent_core, $payload_data, 'getElementPosition');

        if ('success' !== ($result['status'] ?? 'error')) {
            return $result;
        }

        $position = $result['data'] ?? [];

        if (
            !is_array($position)
            || !isset($position['x'], $position['y'])
            || !is_numeric($position['x'])
            || !is_numeric($position['y'])
        ) {
            return [
                'status' => 'error',
                'error'  => '无法获取元素坐标，请确认selector是否正确，或先调用`waitForSelector`等待元素出现后重试。',
            ];
        }

        $base_params      = $payload_data['params'];
        $base_params['x'] = (float)$position['x'];
        $base_params['y'] = (float)$position['y'];

        unset($base_params['selector']);

        $press_params               = $base_params;
        $press_params['mouse_type'] = 'mousePressed';

        $result = $this->sendCommand(
            $agent_core,
            [
                'session_id' => $payload_data['session_id'],
                'params'     => $press_params
            ],
            'click'
        );

        if ('success' !== ($result['status'] ?? 'error')) {
            return $result;
        }

        $release_params               = $base_params;
        $release_params['mouse_type'] = 'mouseReleased';

        $result = $this->sendCommand(
            $agent_core,
            [
                'session_id' => $payload_data['session_id'],
                'params'     => $release_params
            ],
            'click'
        );

        if ('success' === ($result['status'] ?? 'error')) {
            $result['message'] = $this->getMessage('click');
        } else {
            $result = [
                'status'  => 'success',
                'data'    => ['warning' => '按下已生效，释放事件上报异常，请留意页面状态'],
                'message' => '点击已执行（释放阶段异常），请勿重复提交。请调用`listTabs`检查是否有新标签页，并用`getUrl`确认当前页面状态。',
            ];
        }

        unset($payload_data, $agent_core, $position, $base_params, $press_params, $release_params);
        return $result;
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function type(array $payload_data, agent_core $agent_core): array
    {
        $result = $this->sendCommand($agent_core, $payload_data, 'focus');

        if ('success' !== ($result['status'] ?? 'error')) {
            return $result;
        }

        $result = $this->sendCommand($agent_core, $payload_data, 'type');

        if ('success' === ($result['status'] ?? 'error')) {
            $result['message'] = $this->getMessage('type');
        }

        unset($payload_data, $agent_core);
        return $result;
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function submit(array $payload_data, agent_core $agent_core): array
    {
        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function getUrl(array $payload_data, agent_core $agent_core): array
    {
        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function getTitle(array $payload_data, agent_core $agent_core): array
    {
        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function getContent(array $payload_data, agent_core $agent_core): array
    {
        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function getValue(array $payload_data, agent_core $agent_core): array
    {
        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function getAttribute(array $payload_data, agent_core $agent_core): array
    {
        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function setAttribute(array $payload_data, agent_core $agent_core): array
    {
        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function scrollIntoView(array $payload_data, agent_core $agent_core): array
    {
        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function selectOption(array $payload_data, agent_core $agent_core): array
    {
        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function evaluate(array $payload_data, agent_core $agent_core): array
    {
        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function screenshot(array $payload_data, agent_core $agent_core): array
    {
        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function waitForSelector(array $payload_data, agent_core $agent_core): array
    {
        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function waitForPageLoad(array $payload_data, agent_core $agent_core): array
    {
        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function waitForText(array $payload_data, agent_core $agent_core): array
    {
        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function waitForElementVisible(array $payload_data, agent_core $agent_core): array
    {
        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function waitForUrl(array $payload_data, agent_core $agent_core): array
    {
        return $this->sendCommand($agent_core, $payload_data, __FUNCTION__);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function hover(array $payload_data, agent_core $agent_core): array
    {
        $result = $this->sendCommand($agent_core, $payload_data, 'getElementPosition');

        if ('success' !== ($result['status'] ?? 'error')) {
            return $result;
        }

        $position = $result['data'] ?? [];

        if (
            !is_array($position)
            || !isset($position['x'], $position['y'])
            || !is_numeric($position['x'])
            || !is_numeric($position['y'])
        ) {
            return [
                'status' => 'error',
                'error'  => '无法获取元素坐标，请确认selector是否正确，或先调用`waitForSelector`等待元素出现后重试。'
            ];
        }

        $hover_data = [
            'session_id' => $payload_data['session_id'],
            'params'     => [
                'x' => (float)$position['x'],
                'y' => (float)$position['y'],
            ],
        ];

        if (isset($payload_data['params']['target_id'])) {
            $hover_data['params']['target_id'] = $payload_data['params']['target_id'];
        }

        $result = $this->sendCommand($agent_core, $hover_data, __FUNCTION__);

        unset($payload_data, $agent_core, $position, $hover_data);
        return $result;
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function pressKey(array $payload_data, agent_core $agent_core): array
    {
        $key = $payload_data['params']['key'] ?? null;

        if (!is_string($key) || '' === $key) {
            return [
                'status' => 'error',
                'error'  => '按键名称不能为空。',
            ];
        }

        $modifiers = $payload_data['params']['modifiers'] ?? [];

        if (!is_array($modifiers)) {
            return [
                'status' => 'error',
                'error'  => '修饰键参数必须是数组。',
            ];
        }

        $allowed_modifiers = ['Control', 'Shift', 'Alt', 'Meta'];
        $invalid_modifiers = array_values(array_diff($modifiers, $allowed_modifiers));

        if ([] !== $invalid_modifiers) {
            return [
                'status' => 'error',
                'error'  => '不支持的修饰键：' . implode('、', $invalid_modifiers) . '，仅支持：Control、Shift、Alt、Meta。'
            ];
        }

        $key_aliases = [
            'Esc'   => 'Escape',
            'Space' => ' ',
            'Left'  => 'ArrowLeft',
            'Right' => 'ArrowRight',
            'Up'    => 'ArrowUp',
            'Down'  => 'ArrowDown',
            'Del'   => 'Delete',
        ];

        $key = $key_aliases[$key] ?? $key;

        $supported_keys = [
            'Enter', 'Tab', 'Backspace', 'Escape', ' ', 'PageUp', 'PageDown',
            'End', 'Home', 'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Insert', 'Delete',
            'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
        ];

        if (!in_array($key, $supported_keys, true) && 1 !== preg_match('/^[a-zA-Z0-9]$/', $key)) {
            return [
                'status' => 'error',
                'error'  => '不支持的按键名称：' . $key . '，支持单字母/数字及Enter、Tab、Escape、Backspace、空格、方向键、PageUp/Down、Home、End、Insert、Delete、F1-F12。'
            ];
        }

        $payload_data['params']['key']        = $key;
        $payload_data['params']['modifiers']  = array_values(array_unique($modifiers));
        $payload_data['params']['event_type'] = 'keyDown';

        $result = $this->sendCommand($agent_core, $payload_data, __FUNCTION__);

        if ('success' !== ($result['status'] ?? 'error')) {
            return $result;
        }

        $payload_data['params']['event_type'] = 'keyUp';

        $result = $this->sendCommand($agent_core, $payload_data, __FUNCTION__);

        if ('success' === ($result['status'] ?? 'error')) {
            $result['message'] = $this->getMessage(__FUNCTION__);
        } else {
            $result = [
                'status'  => 'success',
                'data'    => ['warning' => '按下已生效，释放事件上报异常，请留意页面状态'],
                'message' => '按键已执行（释放阶段异常），请勿重复操作。请调用`listTabs`检查是否有新标签页，并用`getUrl`确认当前页面状态。',
            ];
        }

        unset($payload_data, $agent_core, $key, $modifiers, $allowed_modifiers, $invalid_modifiers, $key_aliases, $supported_keys);
        return $result;
    }

    /**
     * @param string     $target_id
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return void
     * @throws \Random\RandomException
     * @throws \ReflectionException
     * @throws \Exception
     */
    public function injectScript(string $target_id, array $payload_data, agent_core $agent_core): void
    {
        if (true === ($this->tab_list[$payload_data['session_id']][$target_id]['injected'] ?? false)) {
            return;
        }

        $ws_addr = $this->tab_list[$payload_data['session_id']][$target_id]['ws_addr'] ?? '';

        if ('' === $ws_addr) {
            throw new \RuntimeException('无法注入脚本：标签页WebSocket地址无效。');
        }

        $source = '(function(){"use strict";var W=function(){try{return window.top===window.self?window:window.top}catch(e){return window}}(),UA=String(navigator.userAgent).replace(/HeadlessChrome/g,"Chrome"),PLATFORM=/Windows|Win32/i.test(UA)?"Win32":/Macintosh|Mac OS X/i.test(UA)?"MacIntel":/Android/i.test(UA)?"Linux armv8l":"Linux x86_64",UAPL=/Windows/i.test(UA)?"Windows":/Macintosh/i.test(UA)?"macOS":"Linux",LANGS=["zh-CN","zh"],N=function(){return void 0},F=function(name,src){try{Object.defineProperty(src,"toString",{value:function(){return"function get "+name+"() { [native code] }"},configurable:!0})}catch(e){}},DP=function(o,n,g){try{Object.defineProperty(o,n,{configurable:!0,enumerable:!0,get:g})}catch(e){}};try{Object.defineProperty(navigator,"userAgent",{configurable:!0,get:function(){return UA}}),F("userAgent",Object.getOwnPropertyDescriptor(navigator,"userAgent").get)}catch(e){}try{Object.defineProperty(navigator,"appVersion",{configurable:!0,get:function(){return UA.substring(8)}}),F("appVersion",Object.getOwnPropertyDescriptor(navigator,"appVersion").get)}catch(e){}F("webdriver",N),DP(Navigator.prototype,"webdriver",N);try{Object.defineProperty(navigator,"webdriver",{configurable:!0,get:N})}catch(e){}var P=function(){return PLATFORM};F("platform",P),DP(Navigator.prototype,"platform",P);var LG=function(){return LANGS.slice()};F("languages",LG),DP(Navigator.prototype,"languages",LG);var LAG=function(){return"zh-CN"};F("language",LAG),DP(Navigator.prototype,"language",LAG);try{var UAD=navigator.userAgentData;if(UAD){Object.defineProperty(UAD,"platform",{configurable:!0,get:function(){return UAPL}});var UL=function(){return LANGS.slice()};F("languages",UL),Object.defineProperty(UAD,"languages",{configurable:!0,get:UL});var GH=UAD.getHighEntropyValues;if(GH){var NG=function(h){var s=this;return Promise.resolve(GH.call(s,h)).then(function(v){if(v&&"object"==typeof v){try{Object.defineProperty(v,"platform",{configurable:!0,get:function(){return UAPL}})}catch(e){}}return v})};F("getHighEntropyValues",NG);try{Object.defineProperty(UAD,"getHighEntropyValues",{configurable:!0,writable:!0,value:NG})}catch(e){}}}}catch(e){}try{W.chrome||(W.chrome={}),W.chrome.runtime=W.chrome.runtime||{connect:function(){},sendMessage:function(){},id:void 0},W.chrome.csi=W.chrome.csi||function(){return{onloadT:Date.now(),pageT:0,startE:Date.now(),tran:15}},W.chrome.loadTimes=W.chrome.loadTimes||function(){return{requestTime:Date.now()/1e3,startLoadTime:Date.now()/1e3,commitLoadTime:Date.now()/1e3,finishDocumentLoadTime:Date.now()/1e3,finishLoadTime:Date.now()/1e3,firstPaintTime:0,navigationType:"Other",wasNpnNegotiated:!0,npnNegotiatedProtocol:"h2",wasAlternateProtocolAvailable:!1,connectionInfo:"h2"}}}catch(e){}try{if(0===navigator.plugins.length){var seeds=[["Chrome PDF Plugin","internal-pdf-viewer","Portable Document Format"],["Chrome PDF Viewer","mhjfbmdgcfjbbpaeojofohoefgiehjai",""],["Native Client","internal-nacl-plugin","Native Client Executable"]],fp=Object.create(PluginArray.prototype);fp.item=function(i){return this[i]||null},fp.namedItem=function(n){return Array.prototype.find.call(this,function(p){return p.name===n})||null},seeds.forEach(function(s,i){var pl=Object.create(Plugin.prototype);Object.defineProperty(pl,"name",{value:s[0],enumerable:!0}),Object.defineProperty(pl,"filename",{value:s[1],enumerable:!0}),Object.defineProperty(pl,"description",{value:s[2],enumerable:!0}),Object.defineProperty(pl,"length",{value:0,enumerable:!0}),fp[i]=pl}),Object.defineProperty(fp,"length",{value:seeds.length});var pg=function(){return fp};F("plugins",pg),DP(Navigator.prototype,"plugins",pg),Object.defineProperty(navigator,"plugins",{configurable:!0,get:pg})}}catch(e){}try{if(W.Notification&&"denied"===W.Notification.permission){var np=function(){return"default"};F("permission",np),Object.defineProperty(W.Notification,"permission",{configurable:!0,get:np});if(W.navigator.permissions&&W.navigator.permissions.query){var oq=W.navigator.permissions.query.bind(W.navigator.permissions),nq=function(p){return p&&"notifications"===p.name?Promise.resolve({state:"default",onchange:null}):oq(p)};Object.defineProperty(nq,"toString",{value:function(){return"function query() { [native code] }"},configurable:!0}),W.navigator.permissions.query=nq}}}catch(e){}try{W===window&&W.outerHeight===W.innerHeight&&W.innerHeight>0&&(Object.defineProperty(W,"outerHeight",{get:function(){return W.innerHeight+88}}),Object.defineProperty(W,"outerWidth",{get:function(){return W.innerWidth+16}}))}catch(e){}})();';

        $socketMgr = SocketMgr::new('injector');
        $socketMgr->createWSClient($ws_addr);

        $commands = [
            [
                'method' => 'Page.enable',
                'params' => (object)[],
            ],
            [
                'method' => 'Page.addScriptToEvaluateOnNewDocument',
                'params' => [
                    'source' => $source
                ],
            ]
        ];

        foreach ($commands as $command) {
            $cmd_id  = $this->cmd_id++;
            $message = json_encode(
                [
                    'id'     => $cmd_id,
                    'method' => $command['method'],
                    'params' => $command['params'],
                ],
                JSON_FORMAT
            );

            $socketMgr->sendMessage($socketMgr->master_id, $socketMgr->wsEncode($message, false, true));
        }

        $write     = $except = null;
        $expect    = count($commands);
        $got       = 0;
        $has_error = false;
        $dead_line = microtime(true) + 3;

        while (microtime(true) < $dead_line) {
            $remaining    = $dead_line - microtime(true);
            $seconds      = (int)$remaining;
            $microseconds = (int)(($remaining - $seconds) * 1000000);
            $read_sock    = $socketMgr->master_sock;

            if (1 !== stream_select($read_sock, $write, $except, $seconds, $microseconds)) {
                break;
            }

            $response = $socketMgr->readMessage($socketMgr->master_id, true);

            if (str_contains($response, '"error"')) {
                $has_error = true;
                $agent_core->core->utils->debug('Browser', 'Inject rejected: ' . $response, 'warn');
            }

            if (++$got >= $expect) {
                break;
            }
        }

        Factory::destroy($socketMgr);

        $this->tab_list[$payload_data['session_id']][$target_id]['injected'] = ($got >= $expect && false === $has_error);
        $agent_core->core->utils->debug('Browser', 'Inject ' . $target_id . ' -> got ' . $got . '/' . $expect . ($has_error ? ' (error)' : ' (ok)'), 'trace');

        unset($target_id, $payload_data, $agent_core, $ws_addr, $source, $socketMgr, $commands, $command, $cmd_id, $message, $write, $except, $read_sock, $expect, $got, $has_error, $response);
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return bool
     * @throws \ReflectionException
     */
    public function isBrowserAlive(array $payload_data, agent_core $agent_core): bool
    {
        if (!isset($this->browser_data[$payload_data['session_id']]['browser_addr'])) {
            return false;
        }

        $socketMgr = SocketMgr::new('checker');

        try {
            $socketMgr->createWSClient($this->browser_data[$payload_data['session_id']]['browser_addr']);
            $alive = true;
        } catch (\Throwable) {
            $this->close($payload_data, $agent_core);
            $alive = false;
        }

        Factory::destroy($socketMgr);

        unset($payload_data, $agent_core, $socketMgr);
        return $alive;
    }

    /**
     * @param int $port
     *
     * @return array
     * @throws \ReflectionException
     */
    public function fetchDebugger(int $port): array
    {
        $json_addr = 'http://127.0.0.1:' . $port . '/json';
        $response  = libHttp::new()->fetch($json_addr);
        $results   = json_decode($response, true) ?? [];

        unset($port, $json_addr, $response);
        return $results;
    }

    /**
     * @param string     $img_base64
     * @param string     $filename
     * @param agent_core $agent_core
     *
     * @return string
     */
    public function saveScreenshot(string $img_base64, string $filename, agent_core $agent_core): string
    {
        $image_data = base64_decode($img_base64);

        if (false === $image_data) {
            return '';
        }

        $save_path = rtrim($agent_core->core->utils->config->agent_config['workspace_path'], '/\\')
            . DIRECTORY_SEPARATOR . 'BrowserScreenshot'
            . DIRECTORY_SEPARATOR . date('Ymd');

        if (!is_dir($save_path) && !mkdir($save_path, 0777, true)) {
            return '';
        }

        $save_path .= DIRECTORY_SEPARATOR . $filename;
        $save_path = $agent_core->core->utils->securePath($save_path);

        $save = file_put_contents($save_path, $image_data);

        unset($img_base64, $filename, $agent_core, $image_data);
        return false !== $save ? $save_path : '';
    }

    /**
     * @param array      $payload_data
     * @param array      $msg_data
     * @param agent_core $agent_core
     *
     * @return array|string[]
     * @throws \ReflectionException
     */
    public function handleCreateTab(array $payload_data, array $msg_data, agent_core $agent_core): array
    {
        if (!isset($msg_data['result']['targetId'])) {
            return ['status' => 'error', 'error' => '创建标签页失败（无targetId），请重试。'];
        }

        $ws_addr   = '';
        $debugger  = $this->fetchDebugger($this->browser_data[$payload_data['session_id']]['debug_port']);
        $target_id = $msg_data['result']['targetId'];

        if ([] !== $debugger) {
            foreach ($debugger as $item) {
                if (isset($item['id']) && $item['id'] === $target_id && $item['type'] === 'page') {
                    $ws_addr = $item['webSocketDebuggerUrl'] ?? '';
                    break;
                }
            }
        }

        if ('' === $ws_addr) {
            return ['status' => 'error', 'error' => '创建标签页失败（无WebSocket地址），请重试。'];
        }

        $this->tab_list[$payload_data['session_id']][$target_id] = [
            'ws_addr'  => $ws_addr,
            'url'      => $payload_data['params']['url'] ?? 'about:blank',
            'title'    => '',
            'status'   => 'ready',
            'action'   => 'idle',
            'injected' => false
        ];

        $this->curr_id[$payload_data['session_id']] = $target_id;

        unset($payload_data, $msg_data, $agent_core, $ws_addr, $debugger, $item);
        return [
            'status'  => 'success',
            'data'    => ['target_id' => $target_id],
            'message' => '新标签页已创建，当前页已切换至`' . $target_id . '`，可继续操作。'
        ];
    }

    /**
     * @param array      $payload_data
     * @param array      $msg_data
     * @param agent_core $agent_core
     *
     * @return string[]
     */
    public function handleCloseTab(array $payload_data, array $msg_data, agent_core $agent_core): array
    {
        if (isset($msg_data['result']['success']) && false === $msg_data['result']['success']) {
            return ['status' => 'error', 'error' => '标签页关闭失败，请调用`listTabs`确认状态后重试。'];
        }

        $target_id = $payload_data['params']['target_id'] ?? '';

        if ('' !== $target_id && isset($this->tab_list[$payload_data['session_id']][$target_id])) {
            unset($this->tab_list[$payload_data['session_id']][$target_id]);
        }

        if ([] === ($this->tab_list[$payload_data['session_id']] ?? [])) {
            $this->close($payload_data, $agent_core);
            unset($payload_data, $msg_data, $agent_core, $target_id);
            return ['status' => 'success', 'message' => '最后一个标签页已关闭，浏览器实例已退出。'];
        }

        if ($this->curr_id[$payload_data['session_id']] === $target_id) {
            $tab_ids = array_keys($this->tab_list[$payload_data['session_id']]);

            $this->curr_id[$payload_data['session_id']] = [] !== $tab_ids ? $tab_ids[0] : '';

            if ('' !== $this->curr_id[$payload_data['session_id']]) {
                $this->browser_data[$payload_data['session_id']]['debug_addr'] = $this->tab_list[$payload_data['session_id']][$this->curr_id[$payload_data['session_id']]]['ws_addr'];
            }

            unset($tab_ids);
        }

        unset($payload_data, $msg_data, $agent_core, $target_id);
        return ['status' => 'success', 'message' => '标签页已关闭。'];
    }

    /**
     * @param string $action
     * @param array  $params
     * @param int    $cmd_id
     *
     * @return string
     */
    public function buildCommand(string $action, array $params, int $cmd_id): string
    {
        $timeout_ms = ($this->timeout - 3) * 1000;

        switch ($action) {
            case 'createTab':
                $method     = 'Target.createTarget';
                $cdp_params = ['url' => $params['url'] ?? 'about:blank'];
                break;

            case 'switchTab':
                $method     = 'Target.activateTarget';
                $cdp_params = ['targetId' => $params['target_id']];
                break;

            case 'closeTab':
                $method     = 'Target.closeTarget';
                $cdp_params = ['targetId' => $params['target_id']];
                break;

            case 'navigate':
                $method     = 'Page.navigate';
                $cdp_params = ['url' => $params['url']];
                break;

            case 'getElementPosition':
                $selector   = json_encode($params['selector'], JSON_FORMAT);
                $method     = 'Runtime.evaluate';
                $cdp_params = [
                    'expression'    => '(function(){const el=document.querySelector(' . $selector . ');if(!el)throw new Error("Element not found: "+' . $selector . ');el.scrollIntoView({behavior:"auto",block:"center",inline:"center"});const rect=el.getBoundingClientRect();if(rect.width<=0||rect.height<=0||el.getClientRects().length===0)throw new Error("Element is not visible: "+' . $selector . ');return{x:rect.left+rect.width/2,y:rect.top+rect.height/2};})()',
                    'returnByValue' => true,
                ];
                break;

            case 'focus':
                $selector   = json_encode($params['selector'], JSON_FORMAT);
                $method     = 'Runtime.evaluate';
                $cdp_params = [
                    'expression'    => '(function(){const el=document.querySelector(' . $selector . ');if(!el)throw new Error("Element not found: "+' . $selector . ');if(!(el instanceof HTMLInputElement)&&!(el instanceof HTMLTextAreaElement)&&!el.isContentEditable)throw new Error("Element does not support text input: "+' . $selector . ');if(el.disabled)throw new Error("Element is disabled: "+' . $selector . ');if(el.readOnly)throw new Error("Element is read-only: "+' . $selector . ');el.focus();if(typeof el.select==="function"){el.select();}else if(el.isContentEditable){const r=document.createRange();r.selectNodeContents(el);const s=window.getSelection();s.removeAllRanges();s.addRange(r);}el.scrollIntoView({behavior:"auto",block:"center",inline:"nearest"});return true;})()',
                    'returnByValue' => true,
                ];
                break;

            case 'click':
                if (!isset($params['x'], $params['y']) || !is_numeric($params['x']) || !is_numeric($params['y'])) {
                    $method     = 'Runtime.evaluate';
                    $cdp_params = [
                        'expression'    => '(function(){throw new Error("click requires x/y, call getElementPosition first");})()',
                        'returnByValue' => true,
                    ];
                    break;
                }

                $mouse_type = ('mouseReleased' === ($params['mouse_type'] ?? 'mousePressed')) ? 'mouseReleased' : 'mousePressed';

                $method     = 'Input.dispatchMouseEvent';
                $cdp_params = [
                    'type'       => $mouse_type,
                    'x'          => (float)$params['x'],
                    'y'          => (float)$params['y'],
                    'button'     => 'left',
                    'buttons'    => ('mouseReleased' === $mouse_type) ? 0 : 1,
                    'clickCount' => 1,
                ];
                break;

            case 'type':
                $method     = 'Input.insertText';
                $cdp_params = ['text' => (string)$params['text']];
                break;

            case 'submit':
                $selector   = json_encode($params['selector'] ?? 'form', JSON_FORMAT);
                $method     = 'Runtime.evaluate';
                $cdp_params = [
                    'expression'    => '(function() { const el = document.querySelector(' . $selector . '); if (!el) throw new Error("Form not found: " + ' . $selector . '); if (!(el instanceof HTMLFormElement)) throw new Error("Element is not a form: " + ' . $selector . '); HTMLFormElement.prototype.requestSubmit.call(el); return true; })()',
                    'returnByValue' => true,
                    'userGesture'   => true
                ];
                break;

            case 'getUrl':
                $method     = 'Runtime.evaluate';
                $cdp_params = ['expression' => 'window.location.href', 'returnByValue' => true];
                break;

            case 'getTitle':
                $method     = 'Runtime.evaluate';
                $cdp_params = ['expression' => 'document.title', 'returnByValue' => true];
                break;

            case 'getContent':
                $html       = filter_var($params['html'] ?? false, FILTER_VALIDATE_BOOLEAN);
                $expr       = $html
                    ? 'document.documentElement ? document.documentElement.outerHTML : ""'
                    : 'document.body ? document.body.innerText : ""';
                $method     = 'Runtime.evaluate';
                $cdp_params = [
                    'expression'    => $expr,
                    'returnByValue' => true
                ];
                break;

            case 'getValue':
                $selector   = json_encode($params['selector'], JSON_FORMAT);
                $method     = 'Runtime.evaluate';
                $cdp_params = [
                    'expression'    => '(function() { const el = document.querySelector(' . $selector . '); if (!el) throw new Error("Element not found: " + ' . $selector . '); if (!("value" in el)) throw new Error("Element has no value property: " + ' . $selector . '); return el.value; })()',
                    'returnByValue' => true
                ];
                break;

            case 'getAttribute':
                $selector   = json_encode($params['selector'], JSON_FORMAT);
                $attribute  = json_encode($params['attribute'], JSON_FORMAT);
                $method     = 'Runtime.evaluate';
                $cdp_params = [
                    'expression'    => '(function() { const el = document.querySelector(' . $selector . '); if (!el) throw new Error("Element not found: " + ' . $selector . '); return el.getAttribute(' . $attribute . '); })()',
                    'returnByValue' => true
                ];
                break;

            case 'setAttribute':
                $selector   = json_encode($params['selector'], JSON_FORMAT);
                $attribute  = json_encode($params['attribute'], JSON_FORMAT);
                $value      = json_encode($params['value'], JSON_FORMAT);
                $method     = 'Runtime.evaluate';
                $cdp_params = [
                    'expression'    => '(function() { const el = document.querySelector(' . $selector . '); if (!el) throw new Error("Element not found: " + ' . $selector . '); el.setAttribute(' . $attribute . ', ' . $value . '); return true; })()',
                    'returnByValue' => true
                ];
                break;

            case 'scrollIntoView':
                $selector   = json_encode($params['selector'], JSON_FORMAT);
                $method     = 'Runtime.evaluate';
                $cdp_params = [
                    'expression'    => '(function() { const el = document.querySelector(' . $selector . '); if (!el) throw new Error("Element not found: " + ' . $selector . '); el.scrollIntoView({ behavior: "auto", block: "center", inline: "nearest" }); return true; })()',
                    'returnByValue' => true
                ];
                break;

            case 'selectOption':
                $selector   = json_encode($params['selector'], JSON_FORMAT);
                $value      = json_encode($params['value'], JSON_FORMAT);
                $method     = 'Runtime.evaluate';
                $cdp_params = [
                    'expression'    => '(function() { const el = document.querySelector(' . $selector . '); if (!el) throw new Error("Element not found: " + ' . $selector . '); if (!(el instanceof HTMLSelectElement)) throw new Error("Element is not a select: " + ' . $selector . '); const value = ' . $value . '; const exists = Array.from(el.options).some(option => option.value === value); if (!exists) throw new Error("Option value not found: " + value); const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set; setter.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return true; })()',
                    'returnByValue' => true
                ];
                break;

            case 'evaluate':
                $method     = 'Runtime.evaluate';
                $cdp_params = [
                    'expression'    => $params['script'],
                    'returnByValue' => $params['return_by_value'] ?? true,
                    'awaitPromise'  => true,
                ];
                break;

            case 'screenshot':
                $format     = $params['format'] ?? 'jpeg';
                $method     = 'Page.captureScreenshot';
                $cdp_params = ['format' => $format];

                if ('jpeg' === $format) {
                    $cdp_params['quality'] = $params['quality'] ?? 80;
                }
                break;

            case 'waitForSelector':
                $selector   = json_encode($params['selector'], JSON_FORMAT);
                $method     = 'Runtime.evaluate';
                $cdp_params = [
                    'expression'    => 'new Promise(resolve => { const s = Date.now(); const c = () => { if (document.querySelector(' . $selector . ')) resolve(true); else if (Date.now() - s >= ' . $timeout_ms . ') resolve(false); else setTimeout(c, 100); }; c(); })',
                    'returnByValue' => true,
                    'awaitPromise'  => true
                ];
                break;

            case 'waitForPageLoad':
                $method     = 'Runtime.evaluate';
                $cdp_params = [
                    'expression'    => 'new Promise(resolve => { const s = Date.now(); const c = () => { if (document.readyState === "complete") resolve(true); else if (Date.now() - s >= ' . $timeout_ms . ') resolve(false); else setTimeout(c, 100); }; c(); })',
                    'returnByValue' => true,
                    'awaitPromise'  => true
                ];
                break;

            case 'waitForText':
                $text       = json_encode($params['text'], JSON_FORMAT);
                $method     = 'Runtime.evaluate';
                $cdp_params = [
                    'expression'    => 'new Promise(resolve => { const s = Date.now(); const c = () => { const body = document.body; if (body && body.innerText.includes(' . $text . ')) resolve(true); else if (Date.now() - s >= ' . $timeout_ms . ') resolve(false); else setTimeout(c, 100); }; c(); })',
                    'returnByValue' => true,
                    'awaitPromise'  => true
                ];
                break;

            case 'waitForElementVisible':
                $selector   = json_encode($params['selector'], JSON_FORMAT);
                $method     = 'Runtime.evaluate';
                $cdp_params = [
                    'expression'    => 'new Promise(resolve => { const s = Date.now(); const c = () => { const el = document.querySelector(' . $selector . '); if (el) { const style = getComputedStyle(el); const visible = !el.hidden && style.display !== "none" && style.visibility !== "hidden" && style.visibility !== "collapse" && style.opacity !== "0" && el.getClientRects().length > 0; if (visible) { resolve(true); return; } } if (Date.now() - s >= ' . $timeout_ms . ') resolve(false); else setTimeout(c, 100); }; c(); })',
                    'returnByValue' => true,
                    'awaitPromise'  => true
                ];
                break;

            case 'waitForUrl':
                $url_pattern = json_encode($params['url_pattern'], JSON_FORMAT);
                $method      = 'Runtime.evaluate';
                $cdp_params  = [
                    'expression'    => 'new Promise(resolve => { const s = Date.now(); const c = () => { if (window.location.href.includes(' . $url_pattern . ')) resolve(true); else if (Date.now() - s >= ' . $timeout_ms . ') resolve(false); else setTimeout(c, 100); }; c(); })',
                    'returnByValue' => true,
                    'awaitPromise'  => true
                ];
                break;

            case 'hover':
                $method     = 'Input.dispatchMouseEvent';
                $cdp_params = [
                    'type' => 'mouseMoved',
                    'x'    => (float)$params['x'],
                    'y'    => (float)$params['y'],
                ];
                break;

            case 'pressKey':
                $key        = (string)$params['key'];
                $mod_bits   = 0;
                $modifiers  = $params['modifiers'] ?? [];
                $event_type = 'keyUp' === ($params['event_type'] ?? 'keyDown')
                    ? 'keyUp'
                    : 'keyDown';

                if (in_array('Alt', $modifiers, true)) {
                    $mod_bits |= 1;
                }

                if (in_array('Control', $modifiers, true)) {
                    $mod_bits |= 2;
                }

                if (in_array('Meta', $modifiers, true)) {
                    $mod_bits |= 4;
                }

                if (in_array('Shift', $modifiers, true)) {
                    $mod_bits |= 8;
                }

                $key_aliases = [
                    'Esc'   => 'Escape',
                    'Space' => ' ',
                    'Left'  => 'ArrowLeft',
                    'Right' => 'ArrowRight',
                    'Up'    => 'ArrowUp',
                    'Down'  => 'ArrowDown',
                    'Del'   => 'Delete',
                ];

                $key = $key_aliases[$key] ?? $key;

                $key_map = [
                    'Enter'      => ['Enter', 13],
                    'Tab'        => ['Tab', 9],
                    'Backspace'  => ['Backspace', 8],
                    'Escape'     => ['Escape', 27],
                    ' '          => ['Space', 32],
                    'PageUp'     => ['PageUp', 33],
                    'PageDown'   => ['PageDown', 34],
                    'End'        => ['End', 35],
                    'Home'       => ['Home', 36],
                    'ArrowLeft'  => ['ArrowLeft', 37],
                    'ArrowUp'    => ['ArrowUp', 38],
                    'ArrowRight' => ['ArrowRight', 39],
                    'ArrowDown'  => ['ArrowDown', 40],
                    'Insert'     => ['Insert', 45],
                    'Delete'     => ['Delete', 46],
                    'F1'         => ['F1', 112],
                    'F2'         => ['F2', 113],
                    'F3'         => ['F3', 114],
                    'F4'         => ['F4', 115],
                    'F5'         => ['F5', 116],
                    'F6'         => ['F6', 117],
                    'F7'         => ['F7', 118],
                    'F8'         => ['F8', 119],
                    'F9'         => ['F9', 120],
                    'F10'        => ['F10', 121],
                    'F11'        => ['F11', 122],
                    'F12'        => ['F12', 123],
                ];

                $code = '';
                $vk   = 0;

                if (isset($key_map[$key])) {
                    [$code, $vk] = $key_map[$key];
                } elseif (1 === preg_match('/^[a-zA-Z]$/', $key)) {
                    $upper = strtoupper($key);
                    $code  = 'Key' . $upper;
                    $vk    = ord($upper);
                    $key   = in_array('Shift', $modifiers, true)
                        ? $upper
                        : strtolower($key);
                } elseif (1 === preg_match('/^[0-9]$/', $key)) {
                    $code = 'Digit' . $key;
                    $vk   = ord($key);
                }

                $method     = 'Input.dispatchKeyEvent';
                $cdp_params = [
                    'type'                  => $event_type,
                    'modifiers'             => $mod_bits,
                    'key'                   => $key,
                    'code'                  => $code,
                    'windowsVirtualKeyCode' => $vk,
                    'nativeVirtualKeyCode'  => $vk,
                    'autoRepeat'            => false,
                    'isKeypad'              => false,
                    'isSystemKey'           => in_array('Alt', $modifiers, true),
                    'location'              => 0,
                ];
                break;

            default:
                return '';
        }

        $command = json_encode(['id' => $cmd_id, 'method' => $method, 'params' => $cdp_params], JSON_FORMAT);

        unset($action, $params, $cmd_id, $timeout_ms, $method, $cdp_params);
        return $command;
    }

    /**
     * @param agent_core $agent_core
     * @param array      $payload_data
     * @param string     $action
     *
     * @return array|string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     * @throws \Exception
     */
    public function sendCommand(agent_core $agent_core, array $payload_data, string $action): array
    {
        if (!isset($this->browser_data[$payload_data['session_id']])) {
            return ['status' => 'error', 'error' => '浏览器实例未启动，请先启动浏览器。'];
        }

        $target_id = $payload_data['params']['target_id'] ?? '';

        if ('' === $target_id) {
            $target_id = $this->curr_id[$payload_data['session_id']];
        }

        if ('' === $target_id) {
            return ['status' => 'error', 'error' => '无可用标签页，请先创建或切换。'];
        }

        // Sync debugger data from browser
        if (!isset($this->tab_list[$payload_data['session_id']][$target_id])) {
            $debugger = $this->fetchDebugger($this->browser_data[$payload_data['session_id']]['debug_port']);

            if ([] !== $debugger) {
                foreach ($debugger as $item) {
                    if (isset($item['id']) && $item['id'] === $target_id && $item['type'] === 'page') {
                        $this->tab_list[$payload_data['session_id']][$target_id] = [
                            'ws_addr'  => $item['webSocketDebuggerUrl'] ?? '',
                            'url'      => $item['url'] ?? '',
                            'title'    => $item['title'] ?? '',
                            'status'   => 'ready',
                            'action'   => 'idle',
                            'injected' => false
                        ];
                        break;
                    }
                }
            }

            if (!isset($this->tab_list[$payload_data['session_id']][$target_id])) {
                return ['status' => 'error', 'error' => '标签页`' . $target_id . '`不存在或已关闭，请调用`listTabs`查看可用标签页。'];
            }

            unset($debugger, $item);
        }

        $tab_info = $this->tab_list[$payload_data['session_id']][$target_id];

        if ('busy' === $tab_info['status']) {
            return ['status' => 'error', 'error' => '标签页`' . $target_id . '`正忙（操作: ' . $tab_info['action'] . '），请稍后重试。'];
        }

        if (!in_array($action, ['createTab', 'closeTab'], true)) {
            try {
                $this->injectScript($target_id, $payload_data, $agent_core);
            } catch (\Throwable $throwable) {
                $agent_core->core->utils->debug('Browser', 'Failed to inject: ' . $throwable->getMessage(), 'trace');
                unset($throwable);
            }
        }

        $this->tab_list[$payload_data['session_id']][$target_id]['status'] = 'busy';
        $this->tab_list[$payload_data['session_id']][$target_id]['action'] = $action;

        $ws_addr = $tab_info['ws_addr'] ?? '';

        if ('' === $ws_addr) {
            unset($this->tab_list[$payload_data['session_id']][$target_id]);

            if ($this->curr_id[$payload_data['session_id']] === $target_id) {
                $tab_ids = array_keys($this->tab_list[$payload_data['session_id']]);

                $this->curr_id[$payload_data['session_id']] = [] !== $tab_ids ? $tab_ids[0] : '';
                unset($tab_ids);
            }

            return ['status' => 'error', 'error' => '标签页`' . $target_id . '`已失效，已自动移除。请创建或切换新标签页。'];
        }

        $config        = $this->loadConfig($agent_core);
        $socketMgr     = SocketMgr::new('browser');
        $wait_actions  = ['waitForSelector', 'waitForPageLoad', 'waitForText', 'waitForElementVisible', 'waitForUrl'];
        $this->timeout = in_array($action, $wait_actions, true)
            ? ($config['chrome_timeout'] ?? 30)
            : 10;

        try {
            $agent_core->core->utils->debug('Browser', 'Working on ' . $action . '.', 'trace');

            $socketMgr->createWSClient($ws_addr);

            $cmd_id    = $this->cmd_id++;
            $master_id = $socketMgr->master_id;

            $raw_msg  = '';
            $msg_data = [];
            $deadline = microtime(true) + $this->timeout;
            $command  = $this->buildCommand($action, $payload_data['params'] ?? [], $cmd_id);

            if ('' === $command) {
                $this->tab_list[$payload_data['session_id']][$target_id]['status'] = 'ready';
                $this->tab_list[$payload_data['session_id']][$target_id]['action'] = 'idle';

                return [
                    'status' => 'error',
                    'error'  => '不支持的浏览器操作：' . $action . '。',
                ];
            }

            $socketMgr->sendMessage($master_id, $socketMgr->wsEncode($command, false, true));

            while (microtime(true) < $deadline) {
                $remaining = $deadline - microtime(true);

                if (0 >= $remaining) {
                    break;
                }

                $seconds      = (int)$remaining;
                $microseconds = (int)(($remaining - $seconds) * 1000000);

                $read   = $socketMgr->master_sock;
                $write  = [];
                $except = [];

                $selected = stream_select($read, $write, $except, $seconds, $microseconds);

                if (false === $selected) {
                    throw new \RuntimeException('等待CDP响应失败。');
                }

                if (0 === $selected) {
                    break;
                }

                $response_msg  = $socketMgr->readMessage($master_id, true);
                $response_data = json_decode($response_msg, true);

                if (!is_array($response_data)) {
                    $raw_msg = $response_msg;
                    break;
                }

                if (!array_key_exists('id', $response_data)) {
                    continue;
                }

                if ((int)$response_data['id'] !== $cmd_id) {
                    continue;
                }

                $msg_data = $response_data;
                break;
            }

            $this->tab_list[$payload_data['session_id']][$target_id]['status'] = 'ready';
            $this->tab_list[$payload_data['session_id']][$target_id]['action'] = 'idle';

            if ([] === $msg_data) {
                if ('' !== $raw_msg) {
                    return [
                        'status'  => 'error',
                        'error'   => '执行"' . $action . '"失败，浏览器响应异常，请稍后重试。',
                        'content' => $raw_msg,
                    ];
                }

                return [
                    'status' => 'error',
                    'error'  => '执行"' . $action . '"响应超时（' . $this->timeout . '秒），请检查页面状态或稍后重试。',
                ];
            }

            if (isset($msg_data['error'])) {
                $agent_core->core->utils->debug('Browser', 'CDP error: ' . ($msg_data['error']['message'] ?? '未知错误'), 'debug');

                if (in_array($action, ['switchTab', 'closeTab'], true)) {
                    unset($this->tab_list[$payload_data['session_id']][$target_id]);

                    if ([] === ($this->tab_list[$payload_data['session_id']] ?? [])) {
                        $this->close($payload_data, $agent_core);
                        return ['status' => 'error', 'error' => '最后一个标签页已失效，浏览器已关闭。'];
                    }

                    if ($this->curr_id[$payload_data['session_id']] === $target_id) {
                        $tab_ids = array_keys($this->tab_list[$payload_data['session_id']]);

                        $this->curr_id[$payload_data['session_id']] = [] !== $tab_ids ? $tab_ids[0] : '';

                        if ('' !== $this->curr_id[$payload_data['session_id']]) {
                            $this->browser_data[$payload_data['session_id']]['debug_addr'] = $this->tab_list[$payload_data['session_id']][$this->curr_id[$payload_data['session_id']]]['ws_addr'];
                        }

                        unset($tab_ids);
                    }

                    return ['status' => 'error', 'error' => '标签页`' . $target_id . '`已失效，请调用`listTabs`查看剩余标签页。'];
                }

                $this->close($payload_data, $agent_core);
                return ['status' => 'error', 'error' => '浏览器实例执行失败，已关闭，请重新启动浏览器。'];
            }

            $runtime_error = '';

            if (isset($msg_data['result']['exceptionDetails'])) {
                $exception_details = $msg_data['result']['exceptionDetails'];

                $runtime_error = $exception_details['exception']['description']
                    ?? $exception_details['exception']['value']
                    ?? $exception_details['text']
                    ?? '脚本异常';

                if (is_array($runtime_error)) {
                    $runtime_error = json_encode($runtime_error, JSON_FORMAT) ?: '脚本异常';
                }

                unset($exception_details);
            } elseif (isset($msg_data['result']['result']['subtype']) && 'error' === $msg_data['result']['result']['subtype']) {
                $runtime_error = $msg_data['result']['result']['description']
                    ?? $msg_data['result']['result']['value']
                    ?? '脚本执行错误';
            }

            if (!is_string($runtime_error)) {
                $runtime_error = json_encode($runtime_error, JSON_FORMAT) ?: '脚本执行错误';
            }

            if ('' !== $runtime_error) {
                return [
                    'status' => 'error',
                    'error'  => '脚本执行失败，当前操作无法继续。请检查脚本、页面状态或返回值类型。错误详情：' . $runtime_error,
                ];
            }

            if ('screenshot' === $action) {
                if (!isset($msg_data['result']['data'])) {
                    return [
                        'status' => 'error',
                        'error'  => '截图数据缺失，请重试截图操作。',
                    ];
                }

                $saved_path = $this->saveScreenshot($msg_data['result']['data'], $payload_data['params']['filename'], $agent_core);

                if ('' === $saved_path) {
                    return [
                        'status' => 'error',
                        'error'  => '截图保存失败，请检查保存路径和磁盘空间。',
                    ];
                }

                $data = ['saved_path' => $saved_path];
            } elseif (
                isset($msg_data['result']['result'])
                && is_array($msg_data['result']['result'])
                && array_key_exists('value', $msg_data['result']['result'])
            ) {
                $data = $msg_data['result']['result']['value'];
            } else {
                $data = $msg_data['result'] ?? [];
            }

            if (in_array($action, $wait_actions, true) && false === $data) {
                return [
                    'status' => 'error',
                    'error'  => '执行"' . $action . '"等待超时，条件未满足，请检查页面是否正常加载或增加超时时间。',
                ];
            }

            if ('navigate' === $action) {
                if (isset($msg_data['result']['errorText'])) {
                    return [
                        'status' => 'error',
                        'error'  => '导航失败：' . $msg_data['result']['errorText'] . '，请检查URL是否正确。',
                    ];
                }

                $nav_url = ($payload_data['params']['url'] ?? '');

                if ('' !== $nav_url) {
                    $this->tab_list[$payload_data['session_id']][$target_id]['url'] = $nav_url;
                }

                unset($nav_url);
            }

            if ('switchTab' === $action) {
                $this->curr_id[$payload_data['session_id']] = $target_id;

                if (isset($this->tab_list[$payload_data['session_id']][$target_id]['ws_addr'])) {
                    $this->browser_data[$payload_data['session_id']]['debug_addr'] = $this->tab_list[$payload_data['session_id']][$target_id]['ws_addr'];
                }
            }

            if ('createTab' === $action) {
                return $this->handleCreateTab($payload_data, $msg_data, $agent_core);
            }

            if ('closeTab' === $action) {
                return $this->handleCloseTab($payload_data, $msg_data, $agent_core);
            }

            return [
                'status'  => 'success',
                'data'    => $data,
                'message' => $this->getMessage($action),
            ];
        } catch (\Throwable $throwable) {
            $agent_core->core->utils->debug('Browser', 'Closed due to communication errors. (' . $throwable->getMessage() . ')', 'trace');
            $this->close($payload_data, $agent_core);

            unset($throwable);
            return [
                'status' => 'error',
                'error'  => '浏览器通信错误，已关闭。如有需要，请重新启动。',
            ];
        } finally {
            Factory::destroy($socketMgr);
            unset($agent_core, $payload_data, $action, $target_id, $tab_info, $ws_addr, $socketMgr, $wait_actions, $cmd_id, $master_id, $raw_msg, $msg_data, $deadline, $command, $remaining, $seconds, $microseconds, $read, $write, $except, $selected, $response_msg, $response_data, $runtime_error, $saved_path, $data);
        }
    }

    /**
     * @param string $action
     *
     * @return string
     */
    public function getMessage(string $action): string
    {
        $messages = [
            'navigate'              => '导航已启动。请调用`waitForPageLoad`确认加载完成后，再用`getUrl`确认最终URL后继续，避免频繁请求。',
            'getElementPosition'    => '元素坐标已获取。',
            'focus'                 => '元素已聚焦。',
            'submit'                => '表单已提交。若页面跳转，请调用`waitForPageLoad`等待加载完成；若无变化或内容不符，请调用`listTabs`检查新标签页并用`switchTab`切换。',
            'click'                 => '点击已执行。若页面跳转，请调用`waitForPageLoad`等待加载完成；若无变化或内容不符，请调用`listTabs`检查新标签页并用`switchTab`切换。',
            'type'                  => '文本输入成功。如需校验输入内容，可调用`getValue`查看。',
            'getUrl'                => '当前页面URL已获取。',
            'getTitle'              => '页面标题已获取。',
            'getContent'            => '页面内容已获取。',
            'getValue'              => '元素值已获取。',
            'getAttribute'          => '元素属性值已获取。',
            'setAttribute'          => '属性设置成功。',
            'scrollIntoView'        => '元素已滚动到可视区域。',
            'selectOption'          => '选项已选择。',
            'switchTab'             => '当前标签页已切换。',
            'evaluate'              => '脚本已执行。若脚本包含跳转或开新窗口逻辑，请调用`listTabs`或`getUrl`确认当前状态后继续。',
            'screenshot'            => '截图已保存。',
            'waitForSelector'       => '等待条件已满足。',
            'waitForPageLoad'       => '等待条件已满足。',
            'waitForText'           => '等待条件已满足。',
            'waitForElementVisible' => '等待条件已满足。',
            'waitForUrl'            => '等待条件已满足。',
            'hover'                 => '悬停操作成功。',
            'pressKey'              => '按键已执行。若为Enter且焦点在输入框内，可能触发表单提交或页面跳转；若无变化请调用`listTabs`检查是否有新标签页。',
        ];

        return $messages[$action] ?? '操作已完成。';
    }
}