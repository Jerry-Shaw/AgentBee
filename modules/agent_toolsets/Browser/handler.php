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

    const MAX_TIMEOUT   = 300;
    const CONTENT_CHARS = 6000;
    const LINK_LIMIT    = 300;
    const FIND_LIMIT    = 30;
    const FIND_CLIP     = 2000;
    const MAX_STEPS     = 30;
    const STEP_BUDGET   = 600;
    const STEP_TIMEOUT  = 60;

    public int $cmd_id  = 0;
    public int $timeout = 30;

    public array $curr_id      = [];
    public array $tab_list     = [];
    public array $browser_data = [];

    public const START_ARGS = [
        '--no-first-run',
        '--no-default-browser-check',
        '--remote-allow-origins=*',
        '--remote-debugging-port=0',
        '--window-size=' . self::VIEWPORT_WIDTH . ',' . self::VIEWPORT_HEIGHT,
        '--disable-sync',
        '--disable-quic',
        '--disable-default-apps',
        '--disable-dev-shm-usage',
        '--disable-suggestions-ui',
        '--disable-component-update',
        '--disable-prompt-on-repost',
        '--disable-domain-reliability',
        '--disable-renderer-backgrounding',
        '--disable-ipc-flooding-protection',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-client-side-phishing-detection',
        '--disable-features=ChromeWhatsNewUI,TranslateUI,AutofillServerCommunication,PrivacySandboxSettings4,PrivacySandboxPromptTrigger',
    ];

    /**
     * 打开页面：未启动则自动启动，无标签页则自动创建，导航并等加载，一次拿到可读页面
     *
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return array
     * @throws \Random\RandomException
     * @throws \ReflectionException
     * @throws \Exception
     */
    public function open(array $payload_data, agent_core $agent_core): array
    {
        $params   = $payload_data['params'];
        $url      = trim($params['url'] ?? '');
        $headless = filter_var($params['headless'] ?? true, FILTER_VALIDATE_BOOLEAN);
        $new_tab  = filter_var($params['new_tab'] ?? false, FILTER_VALIDATE_BOOLEAN);
        $mode_in  = $params['mode'] ?? 'text';
        $mode     = in_array($mode_in, ['text', 'html', 'links'], true) ? $mode_in : 'text';
        $error    = $this->ensureStarted($payload_data, $agent_core, $headless);

        if ('' !== $error) {
            return ['status' => 'error', 'error' => $error];
        }

        if ($new_tab) {
            $result = $this->sendCommand($agent_core, [
                'session_id' => $payload_data['session_id'],
                'params'     => ['url' => 'about:blank', 'timeout' => $params['timeout'] ?? 0],
            ], 'createTab');

            if ('success' !== $result['status']) {
                return ['status' => 'error', 'error' => $result['error']];
            }
        } else {
            $error = $this->ensureTab($payload_data, $agent_core);

            if ('' !== $error) {
                return ['status' => 'error', 'error' => $error];
            }
        }

        $via_new_tab = false;

        if ('' !== $url) {
            $sid         = $payload_data['session_id'];
            $current_url = strtolower($this->tab_list[$sid][$this->curr_id[$sid]]['url']);
            $is_startup  = '' === $current_url
                || str_starts_with($current_url, 'about:blank')
                || str_starts_with($current_url, 'chrome://new-tab-page')
                || str_starts_with($current_url, 'chrome://newtab')
                || str_starts_with($current_url, 'edge://newtab');

            if ($is_startup) {
                // 启动页自身也在导航，先等它稳定，避开 ERR_ABORTED
                $this->checkCondition($agent_core, $payload_data, ['load' => true], 3000);
            }

            $result = $this->navigateWithRetry($agent_core, $payload_data, $url);

            if ('success' !== $result['status']) {
                if (!$is_startup) {
                    return $this->failWithPage($agent_core, $payload_data, $result['error']);
                }

                // 启动页仍抢回导航时，改用新标签承载目标
                $result = $this->openInNewTab($agent_core, $payload_data, $url);

                if ('success' !== $result['status']) {
                    return $this->failWithPage($agent_core, $payload_data, $result['error']);
                }

                $via_new_tab = true;
            }

        }

        $budget    = $this->budgetSeconds($payload_data, $agent_core);
        $condition = $this->pickCondition($params, 'wait_');
        $wait      = $this->checkCondition($agent_core, $payload_data, $condition + ['load' => true], ($budget - 3) * 1000);

        if ('success' !== $wait['status']) {
            return $this->failWithPage($agent_core, $payload_data, $wait['error']);
        }

        if (true !== $wait['data']['ok']) {
            $missing = implode('、', array_map('strval', $wait['data']['missing']));

            return $this->failWithPage(
                $agent_core,
                $payload_data,
                '页面在 ' . $budget . ' 秒内未达到就绪条件（未满足：' . $missing . '），可加大 timeout 或改读当前内容。',
                ['timeout' => $budget, 'missing' => $wait['data']['missing']]
            );
        }

        if ($via_new_tab) {
            try {
                $this->closeStartupTabs($payload_data, $agent_core);
            } catch (\Throwable $throwable) {
                $agent_core->core->utils->debug('Browser', 'Startup tab kept: ' . $throwable->getMessage(), 'trace');
            }
        }

        $state = $this->fetchPageState($agent_core, $payload_data, $mode, trim($params['selector'] ?? ''), $params['max_chars'] ?? 0);

        if ('success' !== $state['status']) {
            return $this->failWithPage($agent_core, $payload_data, $state['error']);
        }

        $data = $state['data'];

        $data['image_in_context'] = false;

        if ('' !== $url && $this->isImageUrl($url)) {
            $image = $this->loadImageIntoContext($agent_core, $payload_data, $url);

            if ('success' === $image['status']) {
                $data['image_in_context'] = true;
                $data['image']            = $image['data'];
            }
        }

        $snapshot        = $this->tabSnapshot($payload_data);
        $data['tabs']    = $snapshot['tabs'];
        $data['current'] = $snapshot['current'];

        unset($payload_data, $agent_core, $params, $url, $headless, $new_tab, $mode_in, $mode, $error, $result, $via_new_tab, $sid, $current_url, $is_startup, $budget, $condition, $wait, $missing, $throwable, $state, $image, $snapshot);
        return [
            'status'  => 'success',
            'data'    => $data,
            'message' => '页面已就绪，内容随结果返回，可直接定下一步。',
        ];
    }

    /**
     * 读取当前页面（整页或子树），可先等条件
     *
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return array|string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     * @throws \Exception
     */
    public function read(array $payload_data, agent_core $agent_core): array
    {
        if (!isset($this->browser_data[$payload_data['session_id']])) {
            return ['status' => 'error', 'error' => '浏览器实例未启动，请先调用 open。'];
        }

        $params    = $payload_data['params'];
        $mode_in   = $params['mode'] ?? 'text';
        $mode      = in_array($mode_in, ['text', 'html', 'links'], true) ? $mode_in : 'text';
        $selector  = trim($params['selector'] ?? '');
        $condition = $this->pickCondition($params, 'wait_');
        $budget    = $this->budgetSeconds($payload_data, $agent_core);

        if ([] !== $condition) {
            $wait = $this->checkCondition($agent_core, $payload_data, $condition, ($budget - 3) * 1000);

            if ('success' !== $wait['status']) {
                return $this->failWithPage($agent_core, $payload_data, $wait['error']);
            }

            if (true !== $wait['data']['ok']) {
                $missing = implode('、', array_map('strval', $wait['data']['missing']));

                return $this->failWithPage(
                    $agent_core,
                    $payload_data,
                    '等待条件在 ' . $budget . ' 秒内未满足（未满足：' . $missing . '），可加大 timeout 或直接读当前内容。',
                    ['timeout' => $budget, 'missing' => $wait['data']['missing']]
                );
            }
        }

        $state = $this->fetchPageState($agent_core, $payload_data, $mode, $selector, $params['max_chars'] ?? 0);

        if ('success' !== $state['status']) {
            return $this->failWithPage($agent_core, $payload_data, $state['error']);
        }

        $data         = $state['data'];
        $snapshot     = $this->tabSnapshot($payload_data);
        $data['tabs'] = $snapshot['tabs'];

        unset($payload_data, $agent_core, $params, $mode_in, $mode, $selector, $condition, $budget, $wait, $missing, $state, $snapshot);
        return [
            'status'  => 'success',
            'data'    => $data,
            'message' => '页面内容已获取。',
        ];
    }

    /**
     * 点击元素：等元素可见 → 取坐标 → 按下释放 → 自动处理新标签页 → 等页面稳定
     *
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return array|string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     * @throws \Exception
     */
    public function click(array $payload_data, agent_core $agent_core): array
    {
        $params   = $payload_data['params'];
        $selector = trim($params['selector'] ?? '');

        if ('' === $selector) {
            return ['status' => 'error', 'error' => '缺少 selector 参数。'];
        }

        $budget = $this->budgetSeconds($payload_data, $agent_core);
        $ready  = $params['ready_timeout'] ?? 0;
        $ready  = 0 < $ready ? min($ready, self::MAX_TIMEOUT) : $budget;
        $before = $this->tabSnapshot($payload_data);

        if (0 === $before['count']) {
            return ['status' => 'error', 'error' => '无可用标签页，请先调用 open。'];
        }

        // JS 内等满 ready，CDP 读超时额外留 3 秒回传余量，避免 PHP 侧先超时误报
        $wait_payload                      = $payload_data;
        $wait_payload['params']['timeout'] = min($ready + 3, self::MAX_TIMEOUT);
        $wait                              = $this->checkCondition($agent_core, $wait_payload, ['selector' => $selector, 'visible' => true], $ready * 1000);

        if ('success' !== $wait['status']) {
            return $this->failWithPage($agent_core, $payload_data, $wait['error'], ['selector' => $selector]);
        }

        if (true !== $wait['data']['ok']) {
            $missing = implode('、', array_map('strval', $wait['data']['missing']));

            return $this->failWithPage(
                $agent_core,
                $payload_data,
                '元素 `' . $selector . '` 在 ' . $ready . ' 秒内未就绪（未满足：' . $missing . '），请确认选择器或页面是否已加载。',
                ['selector' => $selector, 'missing' => $wait['data']['missing']]
            );
        }

        $result = $this->runAction($agent_core, $payload_data, 'getElementPosition', ['selector' => $selector]);

        if ('success' !== $result['status']) {
            return $this->failWithPage($agent_core, $payload_data, $result['error'], ['selector' => $selector]);
        }

        $point  = ['x' => $result['data']['x'], 'y' => $result['data']['y']];
        $result = $this->runAction($agent_core, $payload_data, 'click', $point + ['mouse_type' => 'mousePressed']);

        if ('success' !== $result['status']) {
            return $this->failWithPage($agent_core, $payload_data, '点击按下失败：' . $result['error'], ['selector' => $selector] + $point);
        }

        $warning = '';
        $result  = $this->runAction($agent_core, $payload_data, 'click', $point + ['mouse_type' => 'mouseReleased']);

        if ('success' !== $result['status']) {
            $warning = '按下已生效，释放事件上报异常，请勿重复点击';
        }

        $condition = $this->pickCondition($params, 'wait_');

        if ([] === $condition) {
            $condition = ['load' => true];
        }

        $settled = $this->checkCondition($agent_core, $payload_data, $condition, ($budget - 3) * 1000);

        if ('success' !== $settled['status']) {
            $warning = '' !== $warning
                ? $warning . '；页面稳定检查失败：' . $settled['error']
                : '点击已执行，但页面稳定检查失败：' . $settled['error'];
        } elseif (true !== $settled['data']['ok']) {
            $miss_text = implode('、', array_map('strval', $settled['data']['missing']));
            $warning   = '' !== $warning
                ? $warning . '；等待条件在 ' . $budget . ' 秒内未满足（未满足：' . $miss_text . '）'
                : '点击已执行，但等待条件在 ' . $budget . ' 秒内未满足（未满足：' . $miss_text . '），可能未触发跳转';
        }

        $tab_switched = false;
        $after        = $this->tabSnapshot($payload_data);

        if ($after['count'] > $before['count']) {
            $known = array_column($before['tabs'], 'target_id');

            foreach ($after['tabs'] as $tab) {
                if (in_array($tab['target_id'], $known, true)) {
                    continue;
                }

                $switch = $this->runAction($agent_core, $payload_data, 'switchTab', ['target_id' => $tab['target_id']]);

                if ('success' === $switch['status']) {
                    $tab_switched = true;

                    $this->checkCondition($agent_core, $payload_data, ['load' => true], ($budget - 3) * 1000);
                    $after = $this->tabSnapshot($payload_data);
                }

                break;
            }
        }

        $state = $this->fetchPageState($agent_core, $payload_data, 'text', '', $params['max_chars'] ?? 0);

        if ('success' !== $state['status']) {
            return $this->failWithPage($agent_core, $payload_data, $state['error'], ['selector' => $selector, 'tab_switched' => $tab_switched]);
        }

        $data                 = $state['data'];
        $data['tab_switched'] = $tab_switched;
        $data['tabs']         = $this->tabSnapshot($payload_data)['tabs'];

        if ('' !== $warning) {
            $data['warning'] = $warning;
        }

        unset($payload_data, $agent_core, $params, $selector, $budget, $ready, $before, $wait_payload, $wait, $missing, $result, $point, $warning, $condition, $settled, $miss_text, $after, $known, $tab, $switch, $state);
        return [
            'status'  => 'success',
            'data'    => $data,
            'message' => $tab_switched
                ? '点击已执行，已自动切到新标签页，当前页面状态随结果返回。'
                : '点击已执行，当前页面状态随结果返回。',
        ];
    }

    /**
     * 写入文本：等元素 → 对目标元素一次性赋值（覆写原值）→ 回读校验 → 可选提交
     *
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return array|string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function fill(array $payload_data, agent_core $agent_core): array
    {
        $params   = $payload_data['params'];
        $selector = trim($params['selector'] ?? '');
        $text     = $params['text'] ?? '';
        $submit   = filter_var($params['submit'] ?? false, FILTER_VALIDATE_BOOLEAN);
        $verify   = filter_var($params['verify'] ?? true, FILTER_VALIDATE_BOOLEAN);

        if ('' === $selector) {
            return ['status' => 'error', 'error' => '缺少 selector 参数。'];
        }

        $budget = $this->budgetSeconds($payload_data, $agent_core);
        $ready  = $params['ready_timeout'] ?? 0;
        $ready  = 0 < $ready ? min($ready, self::MAX_TIMEOUT) : $budget;

        // JS 内等满 ready，CDP 读超时额外留 3 秒回传余量，避免 PHP 侧先超时误报
        $wait_payload                      = $payload_data;
        $wait_payload['params']['timeout'] = min($ready + 3, self::MAX_TIMEOUT);
        $wait                              = $this->checkCondition($agent_core, $wait_payload, ['selector' => $selector], $ready * 1000);

        if ('success' !== $wait['status']) {
            return $this->failWithPage($agent_core, $payload_data, $wait['error'], ['selector' => $selector]);
        }

        if (true !== $wait['data']['ok']) {
            return $this->failWithPage(
                $agent_core,
                $payload_data,
                '输入框 `' . $selector . '` 在 ' . $ready . ' 秒内未出现，请确认选择器或改传 ready_timeout。',
                ['selector' => $selector]
            );
        }

        $result = $this->runAction($agent_core, $payload_data, 'fillInput', ['selector' => $selector, 'text' => $text]);

        if ('success' !== $result['status']) {
            return $this->failWithPage(
                $agent_core,
                $payload_data,
                '文本写入失败：' . $result['error'],
                ['selector' => $selector]
            );
        }

        $value         = '';
        $focused       = $result['data']['focused'];
        $value_matched = null;

        if ($verify) {
            $result = $this->runAction($agent_core, $payload_data, 'getValue', ['selector' => $selector]);

            if ('success' !== $result['status']) {
                return $this->failWithPage(
                    $agent_core,
                    $payload_data,
                    '文本已写入但无法回读校验：' . $result['error'],
                    ['selector' => $selector, 'written' => $text]
                );
            }

            $value         = $result['data'];
            $value_matched = ($value === $text);
        }

        $submitted   = false;
        $settled     = [];
        $wait_notice = '';

        if ($submit) {
            $result = $this->runAction($agent_core, $payload_data, 'submit', ['selector' => trim($params['form'] ?? 'form')]);

            if ('success' !== $result['status']) {
                return $this->failWithPage(
                    $agent_core,
                    $payload_data,
                    '提交失败：' . $result['error'],
                    ['selector' => $selector, 'written' => $text, 'value_matched' => $value_matched]
                );
            }

            $submitted = true;

            // 提交后的等待条件由调用方指定，未满足必须写进 notice，不得静默返回成功
            $settled = $this->checkCondition($agent_core, $payload_data, $this->pickCondition($params, 'wait_') + ['load' => true], ($budget - 3) * 1000);

            if ('success' !== $settled['status']) {
                $wait_notice = '已提交，但页面稳定检查失败：' . $settled['error'];
            } elseif (true !== $settled['data']['ok']) {
                $wait_notice = '已提交，但等待条件在 ' . $budget . ' 秒内未满足（未满足：' . implode('、', array_map('strval', $settled['data']['missing'])) . '）';
            }
        }

        $state   = $this->fetchPageState($agent_core, $payload_data, 'text', '', 400);
        $notices = [];

        if ('success' === $state['status']) {
            $data = $state['data'];
        } else {
            $data      = [];
            $notices[] = '文本已写入，但页面状态读取失败：' . $state['error'];
        }

        $data['selector']      = $selector;
        $data['written']       = $text;
        $data['value']         = $value;
        $data['value_matched'] = $value_matched;
        $data['submitted']     = $submitted;
        $data['focused']       = $focused;
        $data['tabs']          = $this->tabSnapshot($payload_data)['tabs'];

        if ('' !== $wait_notice) {
            $notices[] = $wait_notice;
        }

        if (!$focused) {
            $notices[] = '目标输入框赋值后未处于聚焦状态，赋值不依赖焦点，不影响写入结果。';
        }

        if ([] !== $notices) {
            $data['notice'] = implode('；', $notices);
        }

        if ($submitted) {
            $message = $verify
                ? '文本已写入并提交，页面状态随结果返回。'
                : '文本已写入并提交，未回读校验，页面状态随结果返回。';
        } else {
            $message = $verify
                ? '文本已写入，回读校验结果见 value_matched。'
                : '文本已写入，未回读校验。';
        }

        unset($payload_data, $agent_core, $params, $selector, $text, $submit, $verify, $budget, $ready, $wait_payload, $wait, $result, $value, $focused, $value_matched, $submitted, $settled, $wait_notice, $state, $notices);
        return [
            'status'  => 'success',
            'data'    => $data,
            'message' => $message,
        ];
    }

    /**
     * 单点动作合集：hover / pressKey / selectOption / setAttribute / scrollIntoView / evaluate / screenshot / image
     *
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return array|string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function act(array $payload_data, agent_core $agent_core): array
    {
        $params  = $payload_data['params'];
        $action  = trim($params['action'] ?? '');
        $budget  = $this->budgetSeconds($payload_data, $agent_core);
        $select  = trim($params['selector'] ?? '');
        $allowed = ['hover', 'pressKey', 'selectOption', 'setAttribute', 'scrollIntoView', 'evaluate', 'screenshot', 'image'];

        if (!in_array($action, $allowed, true)) {
            return ['status' => 'error', 'error' => '未知 action `' . $action . '`，可用：' . implode('、', $allowed) . '。在 steps 里内层动作请写在 act 字段。'];
        }

        if ('image' !== $action && 0 === $this->tabSnapshot($payload_data)['count']) {
            return ['status' => 'error', 'error' => '无可用标签页，请先调用 open。'];
        }

        if ('evaluate' === $action) {
            $script = $params['script'] ?? '';

            if ('' === trim($script)) {
                return ['status' => 'error', 'error' => 'evaluate 需要 script 参数（要返回值请用表达式或 IIFE）。'];
            }

            $result = $this->runAction($agent_core, $payload_data, 'evaluate', [
                'script'          => $script,
                'return_by_value' => filter_var($params['return_by_value'] ?? true, FILTER_VALIDATE_BOOLEAN),
            ]);

            if ('success' !== $result['status']) {
                return $this->failWithPage($agent_core, $payload_data, $result['error']);
            }

            return [
                'status'  => 'success',
                'data'    => ['action' => $action, 'result' => $result['data']],
                'message' => '脚本已执行，返回值见 result。',
            ];
        }

        if ('image' === $action) {
            $url = trim($params['url'] ?? '');

            if ('' === $url) {
                return ['status' => 'error', 'error' => 'image 需要图片 url 参数。'];
            }

            $image = $this->loadImageIntoContext($agent_core, $payload_data, $url);

            if ('success' !== $image['status']) {
                return $image;
            }

            return [
                'status'  => 'success',
                'data'    => ['action' => $action] + $image['data'],
                'message' => '图片已载入视觉上下文，可直接识别，无需重读文件。',
            ];
        }

        if ('screenshot' === $action) {
            $params['format'] ??= 'jpg';

            $quality = max(1, min(100, $params['quality'] ?? 80));
            $name    = trim($params['filename'] ?? '');

            if ('' === $name) {
                $name = 'page-' . date('His') . '-' . random_int(1000, 9999);
            }

            if (preg_match('/\.[A-Za-z0-9]{1,5}$/', $name)) {
                $name = preg_replace('/\.[A-Za-z0-9]{1,5}$/', '.' . $params['format'], $name);
            } else {
                $name .= '.' . $params['format'];
            }

            $result = $this->runAction(
                $agent_core,
                $payload_data,
                'screenshot',
                [
                    'filename' => $name,
                    'format'   => $params['format'],
                    'quality'  => $quality
                ]
            );

            if ('success' !== $result['status']) {
                return $this->failWithPage($agent_core, $payload_data, $result['error']);
            }

            $saved = $result['data']['saved_path'];
            $data  = ['action' => $action, 'saved_path' => $saved, 'in_context' => false];

            if (filter_var($params['to_context'] ?? true, FILTER_VALIDATE_BOOLEAN) && '' !== $saved && is_readable($saved)) {
                $binary = file_get_contents($saved);

                if (false !== $binary) {
                    $context = $this->putImageIntoContext($binary, '浏览器截图 `' . basename($saved) . '`：已载入上下文，可直接描述，无需重读文件。', $payload_data, $agent_core);

                    if ('success' === $context['status']) {
                        $data['in_context'] = true;
                        $data['width']      = $context['data']['width'];
                        $data['height']     = $context['data']['height'];
                    }
                }
            }

            return [
                'status'  => 'success',
                'data'    => $data,
                'message' => $data['in_context']
                    ? '截图已保存并直接载入视觉上下文，可直接描述内容。'
                    : '截图已保存（未入上下文），路径见 saved_path。',
            ];
        }

        if ('pressKey' === $action) {
            $key       = trim($params['key'] ?? '');
            $modifiers = $params['modifiers'] ?? [];

            if ('' === $key) {
                return ['status' => 'error', 'error' => 'pressKey 需要 key 参数。'];
            }

            $event_in = trim($params['event_type'] ?? '');
            $resolved = $this->resolveKey($key, $modifiers);
            $parts    = [];

            // 传 selector 时先聚焦，按键才落在指定元素上
            if ('' !== $select) {
                $probe = $this->runAction($agent_core, $payload_data, 'evaluate', [
                    'script'          => '(function(){const s=' . json_encode($select, JSON_FORMAT) . ';const el=document.querySelector(s);if(!el)throw new Error("Element not found: "+s);el.focus();return document.activeElement===el;})()',
                    'return_by_value' => true,
                ]);

                if ('success' !== $probe['status']) {
                    return $this->failWithPage($agent_core, $payload_data, $probe['error'], ['selector' => $select]);
                }

                if (true !== $probe['data']) {
                    return $this->failWithPage($agent_core, $payload_data, '元素 `' . $select . '` 已执行 focus 但未取得焦点，可能被页面隐藏或焦点被脚本抢走。', ['selector' => $select]);
                }

                $parts[] = '先聚焦 ' . $select;
            }

            // Enter 补全 rawKeyDown → char → keyUp，表单隐式提交依赖 char 事件
            if ('' === $event_in && 'Enter' === $resolved['code']) {
                $event_list = ['rawKeyDown', 'char', 'keyUp'];
            } else {
                $event_list = [in_array($event_in, ['rawKeyDown', 'keyDown', 'char', 'keyUp'], true) ? $event_in : 'keyDown'];
            }

            foreach ($event_list as $event_type) {
                $result = $this->runAction($agent_core, $payload_data, 'pressKey', [
                    'key'        => $key,
                    'modifiers'  => $modifiers,
                    'event_type' => $event_type,
                ]);

                if ('success' !== $result['status']) {
                    return $this->failWithPage($agent_core, $payload_data, $result['error']);
                }
            }

            if (1 < count($event_list)) {
                $parts[] = implode(' → ', $event_list);
            }

            return [
                'status'  => 'success',
                'data'    => ['action' => $action, 'selector' => $select],
                'message' => [] === $parts ? '按键已执行。' : '按键已执行（' . implode('；', $parts) . '）。',
            ];
        }

        if ('' === $select) {
            return ['status' => 'error', 'error' => $action . ' 需要 selector 参数。'];
        }

        if ('hover' === $action) {
            $wait = $this->checkCondition($agent_core, $payload_data, ['selector' => $select, 'visible' => true], ($budget - 3) * 1000);

            if ('success' !== $wait['status'] || true !== $wait['data']['ok']) {
                return $this->failWithPage($agent_core, $payload_data, '元素 `' . $select . '` 不可见，无法悬停。', ['selector' => $select]);
            }

            $result = $this->runAction($agent_core, $payload_data, 'getElementPosition', ['selector' => $select]);

            if ('success' !== $result['status']) {
                return $this->failWithPage($agent_core, $payload_data, '无法获取元素坐标，无法悬停。', ['selector' => $select]);
            }

            $result = $this->runAction($agent_core, $payload_data, 'hover', [
                'x' => $result['data']['x'],
                'y' => $result['data']['y'],
            ]);
        } else {
            $extra = match ($action) {
                'selectOption' => ['value' => $params['value'] ?? ''],
                'setAttribute' => ['attribute' => $params['attribute'] ?? '', 'value' => $params['value'] ?? ''],
                default => [],
            };

            if ('selectOption' === $action && '' === $extra['value']) {
                return ['status' => 'error', 'error' => 'selectOption 需要 value 参数。'];
            }

            if ('setAttribute' === $action && '' === $extra['attribute']) {
                return ['status' => 'error', 'error' => 'setAttribute 需要 attribute 参数。'];
            }

            $result = $this->runAction($agent_core, $payload_data, $action, ['selector' => $select] + $extra);
        }

        if ('success' !== $result['status']) {
            return $this->failWithPage($agent_core, $payload_data, $result['error'], ['selector' => $select]);
        }

        unset($payload_data, $agent_core, $params, $budget, $allowed, $script, $result, $url, $image, $quality, $name, $saved, $data, $binary, $context, $key, $modifiers, $event_in, $resolved, $parts, $probe, $event_list, $event_type, $output, $wait, $extra);
        return [
            'status'  => 'success',
            'data'    => ['action' => $action, 'selector' => $select],
            'message' => $action . ' 已完成。',
        ];
    }

    /**
     * 批量取值：一次往返拿回多个元素的 text/value/attr/html/visible/exists/count
     *
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return array|string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function find(array $payload_data, agent_core $agent_core): array
    {
        $params = $payload_data['params'];
        $items  = $params['items'] ?? [];

        if (!is_array($items) || [] === $items) {
            return ['status' => 'error', 'error' => '缺少 items 参数，格式：[{selector, get: text|value|attr|html|visible|exists|count|href, attribute?}]。'];
        }

        if (count($items) > self::FIND_LIMIT) {
            return ['status' => 'error', 'error' => '一次最多查 ' . self::FIND_LIMIT . ' 项，当前 ' . count($items) . ' 项。'];
        }

        $allow = ['text', 'value', 'attr', 'html', 'visible', 'exists', 'count', 'href'];
        $ready = [];

        foreach ($items as $item) {
            if (!is_array($item) || '' === trim($item['selector'] ?? '')) {
                return ['status' => 'error', 'error' => 'items 每一项必须包含 selector。'];
            }

            $get = $item['get'] ?? 'text';

            if (!in_array($get, $allow, true)) {
                return ['status' => 'error', 'error' => '未知的 get `' . $get . '`，可用：' . implode('、', $allow) . '。'];
            }

            if ('attr' === $get && '' === trim($item['attribute'] ?? '')) {
                return ['status' => 'error', 'error' => 'get=attr 必须同时提供 attribute。'];
            }

            $ready[] = [
                'selector'  => trim($item['selector']),
                'get'       => $get,
                'attribute' => $item['attribute'] ?? '',
            ];
        }

        $js = '(function(){var items=' . json_encode($ready, JSON_FORMAT) . ',clip=' . self::FIND_CLIP . ';'
            . 'function vis(el){if(!el){return false;}var st=getComputedStyle(el);'
            . 'return !el.hidden&&st.display!=="none"&&st.visibility!=="hidden"&&st.visibility!=="collapse"'
            . '&&st.opacity!=="0"&&el.getClientRects().length>0;}'
            . 'var out={results:[],missing:[]};'
            . 'for(var i=0;i<items.length;i++){var it=items[i],sel=it.selector,get=it.get,n=-1,el=null;'
            . 'if(get==="count"){n=document.querySelectorAll(sel).length;'
            . 'out.results.push({selector:sel,get:get,found:n>0,value:n});'
            . 'if(0===n){out.missing.push(sel);continue;}continue;}'
            . 'el=document.querySelector(sel);'
            . 'if(get==="exists"){out.results.push({selector:sel,get:get,found:!!el,value:!!el});'
            . 'if(!el){out.missing.push(sel);}continue;}'
            . 'if(!el){out.results.push({selector:sel,get:get,found:false,value:null});out.missing.push(sel);continue;}'
            . 'var v=null;'
            . 'if(get==="text"){v=el.innerText;}else if(get==="html"){v=el.outerHTML;}'
            . 'else if(get==="value"){v=el.isContentEditable?String(el.innerText):(("value" in el)?String(el.value):null);}'
            . 'else if(get==="visible"){v=vis(el);}'
            . 'else if(get==="attr"){v=el.getAttribute(it.attribute);}'
            . 'else if(get==="href"){v=el.href||el.getAttribute("href")||null;}'
            . 'if(typeof v==="string"&&v.length>clip){v=v.slice(0,clip)+"…";}'
            . 'out.results.push({selector:sel,get:get,found:true,value:v});}'
            . 'return JSON.stringify(out);})()';

        $result = $this->evalScript($agent_core, $payload_data, $js);

        if ('success' !== $result['status']) {
            return $this->failWithPage($agent_core, $payload_data, $result['error']);
        }

        $found = json_decode($result['data'], true);

        if (!is_array($found)) {
            return $this->failWithPage($agent_core, $payload_data, '批量取值结果解析失败，请重试。');
        }

        $url   = '';
        $title = '';
        $state = $this->fetchPageState($agent_core, $payload_data, 'text', '', 120);

        if ('success' === $state['status']) {
            $url   = $state['data']['url'];
            $title = $state['data']['title'];
        }

        $data = [
            'results' => $found['results'],
            'missing' => $found['missing'],
            'url'     => $url,
            'title'   => $title,
        ];

        unset($payload_data, $agent_core, $params, $items, $allow, $ready, $item, $get, $js, $result, $found, $url, $title, $state);
        return [
            'status'  => 'success',
            'data'    => $data,
            'message' => [] === $data['missing']
                ? '全部项目已取回。'
                : '共 ' . count($data['results']) . ' 项，其中 ' . count($data['missing']) . ' 项未命中（见 missing）。',
        ];
    }

    /**
     * 标签页管理：new / switch_to / close，不传参数为列表
     *
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return array|string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function tabs(array $payload_data, agent_core $agent_core): array
    {
        if (!isset($this->browser_data[$payload_data['session_id']])) {
            return ['status' => 'error', 'error' => '浏览器实例未启动，请先调用 open。'];
        }

        $params = $payload_data['params'];
        $new    = trim($params['new'] ?? '');
        $switch = trim($params['switch_to'] ?? '');
        $close  = trim($params['close'] ?? '');

        if ('' !== $new) {
            $result = $this->openInNewTab($agent_core, $payload_data, $new);

            if ('success' !== $result['status']) {
                return ['status' => 'error', 'error' => $result['error'], 'data' => $this->tabSnapshot($payload_data)];
            }
        } elseif ('' !== $switch) {
            if (!isset($this->tab_list[$payload_data['session_id']][$switch])) {
                return [
                    'status' => 'error',
                    'error'  => '标签页 `' . $switch . '` 不存在或已关闭，请从 data.tabs 里选一个可用的 target_id。',
                    'data'   => $this->tabSnapshot($payload_data),
                ];
            }

            $result = $this->runAction($agent_core, $payload_data, 'switchTab', ['target_id' => $switch]);

            if ('success' !== $result['status']) {
                return ['status' => 'error', 'error' => $result['error'], 'data' => $this->tabSnapshot($payload_data)];
            }
        } elseif ('' !== $close) {
            if (!isset($this->tab_list[$payload_data['session_id']][$close])) {
                return [
                    'status' => 'error',
                    'error'  => '标签页 `' . $close . '` 不存在或已关闭，请从 data.tabs 里选一个可用的 target_id。',
                    'data'   => $this->tabSnapshot($payload_data),
                ];
            }

            $result = $this->runAction($agent_core, $payload_data, 'closeTab', ['target_id' => $close]);

            if ('success' !== $result['status']) {
                return ['status' => 'error', 'error' => $result['error'], 'data' => $this->tabSnapshot($payload_data)];
            }
        }

        $snapshot = $this->tabSnapshot($payload_data);

        unset($payload_data, $agent_core, $params, $new, $switch, $close, $result);
        return [
            'status'  => 'success',
            'data'    => $snapshot,
            'message' => '当前共 ' . $snapshot['count'] . ' 个标签页，current 为正在操作的页。',
        ];
    }

    /**
     * 等待条件成立：selector / text / url / visible / load，多个条件需全部成立
     *
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return array|string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function waitFor(array $payload_data, agent_core $agent_core): array
    {
        if (!isset($this->browser_data[$payload_data['session_id']])) {
            return ['status' => 'error', 'error' => '浏览器实例未启动，请先调用 open。'];
        }

        $condition = $this->pickCondition($payload_data['params']);

        if ([] === $condition) {
            return ['status' => 'error', 'error' => '至少提供一个等待条件：selector、text、url、visible、load。'];
        }

        $budget = $this->budgetSeconds($payload_data, $agent_core);

        // JS 内等满 budget，CDP 读超时额外留 3 秒回传余量，避免 PHP 侧先超时误报
        $wait_payload                      = $payload_data;
        $wait_payload['params']['timeout'] = min($budget + 3, self::MAX_TIMEOUT);
        $wait                              = $this->checkCondition($agent_core, $wait_payload, $condition, $budget * 1000);

        if ('success' !== $wait['status']) {
            return $this->failWithPage($agent_core, $payload_data, $wait['error']);
        }

        if (true !== $wait['data']['ok']) {
            $missing = implode('、', array_map('strval', $wait['data']['missing']));

            return $this->failWithPage(
                $agent_core,
                $payload_data,
                '等待 ' . $budget . ' 秒后条件仍未满足（未满足：' . $missing . '），可加大 timeout 或改读当前页面。',
                ['timeout' => $budget, 'missing' => $wait['data']['missing'], 'waited' => $condition]
            );
        }

        $state = $this->fetchPageState($agent_core, $payload_data, 'text', '', 300);
        $data  = ['matched' => true, 'waited' => $condition];

        if ('success' === $state['status']) {
            $data['url']   = $state['data']['url'];
            $data['title'] = $state['data']['title'];
        }

        unset($payload_data, $agent_core, $condition, $budget, $wait_payload, $wait, $missing, $state);
        return [
            'status'  => 'success',
            'data'    => $data,
            'message' => '条件已满足，可继续下一步。',
        ];
    }

    /**
     * 流水线：一次调用跑完整条链，逐步返回结果与最终页面状态
     *
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return array|string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function steps(array $payload_data, agent_core $agent_core): array
    {
        $params = $payload_data['params'];
        $chain  = $params['steps'] ?? [];

        if (!is_array($chain) || [] === $chain) {
            return ['status' => 'error', 'error' => '缺少 steps 参数，格式：[{action, ...参数}]。'];
        }

        if (count($chain) > self::MAX_STEPS) {
            return ['status' => 'error', 'error' => '一次最多 ' . self::MAX_STEPS . ' 步，当前 ' . count($chain) . ' 步。'];
        }

        $failed   = null;
        $results  = [];
        $allowed  = ['open', 'read', 'click', 'fill', 'act', 'find', 'tabs', 'waitFor'];
        $stop     = filter_var($params['stop_on_error'] ?? true, FILTER_VALIDATE_BOOLEAN);
        $deadline = microtime(true) + self::STEP_BUDGET;

        foreach ($chain as $index => $step) {
            $no = $index + 1;

            if (!is_array($step) || '' === trim($step['action'] ?? '')) {
                $failed = ['step' => $no, 'error' => '每一步必须是对象且包含 action。'];
                break;
            }

            $action = trim($step['action']);

            if (!in_array($action, $allowed, true)) {
                $failed = ['step' => $no, 'action' => $action, 'error' => '不支持的步骤 action，可用：' . implode('、', $allowed) . '。'];
                break;
            }

            if (microtime(true) >= $deadline) {
                $failed = ['step' => $no, 'action' => $action, 'error' => '总时长已达 ' . self::STEP_BUDGET . ' 秒上限，剩余步骤未执行。'];
                break;
            }

            $step_params = $step;
            unset($step_params['action']);

            if (isset($step_params['act']) && is_string($step_params['act'])) {
                // act 的内层动作与步骤名同名，步骤链里用 act 字段传入
                $step_params['action'] = trim($step_params['act']);
                unset($step_params['act']);
            }

            if (isset($step_params['params']) && is_array($step_params['params'])) {
                // act 的内层动作与步骤名同名，用 params 包一层避开冲突
                $inner = $step_params['params'];
                unset($step_params['params']);
                $step_params = $inner + $step_params;
            }

            if (!isset($step_params['timeout']) || 0 >= $step_params['timeout']) {
                // 单步默认上限 STEP_TIMEOUT，避开一步耗尽总预算后长时间空等
                $step_params['timeout'] = max(5, min(self::STEP_TIMEOUT, (int)($deadline - microtime(true))));
            }

            $result = $this->$action(
                [
                    'session_id'   => $payload_data['session_id'],
                    'process_name' => $payload_data['process_name'],
                    'params'       => $step_params,
                ],
                $agent_core
            );

            $ok = ('success' === $result['status']);

            $results[] = [
                'step'   => $no,
                'action' => $action,
                'status' => $ok ? 'success' : 'error',
                'data'   => $ok ? $result['data'] : null,
                'error'  => $ok ? '' : $result['error'],
            ];

            if (!$ok && $stop) {
                $failed = ['step' => $no, 'action' => $action, 'error' => $result['error']];
                break;
            }

        }

        $page = $this->fetchPageState($agent_core, $payload_data, 'text', '', 800);
        $data = [
            'results'   => $results,
            'failed_at' => $failed,
            'executed'  => count($results),
            'total'     => count($chain),
            'page'      => 'success' === $page['status']
                ? [
                    'url'       => $page['data']['url'],
                    'title'     => $page['data']['title'],
                    'content'   => $page['data']['content'],
                    'truncated' => $page['data']['truncated'],
                ]
                : null,
        ];

        unset($payload_data, $agent_core, $params, $chain, $results, $allowed, $stop, $deadline, $step, $index, $no, $action, $step_params, $inner, $result, $ok, $page);
        return [
            'status'  => null === $failed ? 'success' : 'error',
            'data'    => $data,
            'message' => null === $failed
                ? '全部 ' . $data['total'] . ' 步已执行，最终页面状态见 page。'
                : '第 ' . $failed['step'] . ' 步失败，已执行 ' . $data['executed'] . '/' . $data['total'] . ' 步，失败原因与当前页面状态均已返回。',
        ];
    }

    /**
     * 关闭浏览器实例
     *
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return array
     */
    public function close(array $payload_data, agent_core $agent_core): array
    {
        if (!isset($this->browser_data[$payload_data['session_id']])) {
            return ['status' => 'success', 'data' => ['closed' => false], 'message' => '浏览器实例未启动，无需关闭。'];
        }

        $this->shutdown($payload_data, $agent_core);

        unset($payload_data, $agent_core);
        return [
            'status'  => 'success',
            'data'    => ['closed' => true, 'tabs' => []],
            'message' => '浏览器实例已关闭，所有标签页与临时连接已释放。',
        ];
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string
     * @throws \ReflectionException
     * @throws \Exception
     */
    private function start(array $payload_data, agent_core $agent_core): string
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
            $start_args[] = '--disable-blink-features=AutomationControlled';
        }

        switch (PHP_OS) {
            case 'WINNT':
                $platform = 'Windows NT 10.0; Win64; x64';
                break;
            case 'Darwin':
                $platform = 'Macintosh; Intel Mac OS X 10_15_7';
                break;
            default:
                $platform = 'X11; Linux x86_64';

                if (0 === getmyuid()) {
                    $start_args[] = '--no-sandbox';
                }

                break;
        }

        $user_agent = 'Mozilla/5.0 (' . $platform . ') AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
        $data_dir   = rtrim($agent_core->core->utils->config->agent_config['workspace_path'], '/\\') . DIRECTORY_SEPARATOR
            . 'BrowserData' . DIRECTORY_SEPARATOR
            . $payload_data['session_id'] . DIRECTORY_SEPARATOR;

        $start_args[] = '--user-agent=' . $user_agent;
        $start_args[] = '--user-data-dir=' . $data_dir;

        $config      = $this->loadConfig($agent_core);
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

        $ws_addr    = '';
        $tab_list   = [];
        $local_port = parse_url($browser_addr, PHP_URL_PORT);
        $debugger   = $this->fetchDebugger($local_port);

        foreach ($debugger as $item) {
            if (isset($item['type']) && 'page' === $item['type'] && isset($item['webSocketDebuggerUrl'])) {
                $tab_id = $item['id'] ?? '';
                $tab_ws = $item['webSocketDebuggerUrl'];

                if ('' !== $tab_id && '' !== $tab_ws) {
                    if ('' === $ws_addr) {
                        $ws_addr                                    = $tab_ws;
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

        $this->tab_list[$payload_data['session_id']]     = $tab_list;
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

        unset($payload_data, $agent_core, $start_args, $platform, $user_agent, $data_dir, $config, $browser_idx, $browser_addr, $browser_pid, $i, $err_msg, $marker, $ws_pos, $ws_addr, $tab_list, $local_port, $debugger, $item, $tab_id, $tab_ws);
        return $message;
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string
     */
    private function shutdown(array $payload_data, agent_core $agent_core): string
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

        $agent_core->core->utils->debug('Browser', 'Closed.', 'trace');

        unset($this->curr_id[$payload_data['session_id']], $this->tab_list[$payload_data['session_id']], $this->browser_data[$payload_data['session_id']], $payload_data, $agent_core);
        return '浏览器实例已关闭。';
    }

    /**
     * 执行JS并取回值（统一走 evaluate，一次往返）
     *
     * @param agent_core $agent_core
     * @param array      $payload_data
     * @param string     $expression
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    private function evalScript(agent_core $agent_core, array $payload_data, string $expression): array
    {
        $result = $this->sendCommand(
            $agent_core,
            [
                'session_id' => $payload_data['session_id'],
                'params'     => [
                    'target_id'       => $payload_data['params']['target_id'] ?? '',
                    'timeout'         => $payload_data['params']['timeout'] ?? 0,
                    'script'          => $expression,
                    'return_by_value' => true,
                ],
            ],
            'evaluate'
        );

        unset($agent_core, $payload_data, $expression);
        return $result;
    }

    /**
     * 确保存在可用标签页
     *
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string 空串=就绪
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    private function ensureTab(array $payload_data, agent_core $agent_core): string
    {
        $session_id = $payload_data['session_id'];

        if ('' !== $this->curr_id[$session_id]) {
            return '';
        }

        $result = $this->sendCommand(
            $agent_core,
            [
                'session_id' => $session_id,
                'params'     => ['url' => 'about:blank'],
            ],
            'createTab'
        );

        $message = 'success' === $result['status'] ? '' : $result['error'];

        unset($payload_data, $agent_core, $session_id, $result);
        return $message;
    }

    /**
     * 确保浏览器实例已启动
     *
     * @param array      $payload_data
     * @param agent_core $agent_core
     * @param bool       $headless
     *
     * @return string 空串=就绪，否则为可直接决策的错误信息
     * @throws \ReflectionException
     */
    private function ensureStarted(array $payload_data, agent_core $agent_core, bool $headless = true): string
    {
        if ($this->isBrowserAlive($payload_data, $agent_core)) {
            return '';
        }

        $this->start([
            'session_id' => $payload_data['session_id'],
            'params'     => ['headless' => $headless],
        ], $agent_core);

        $message = $this->isBrowserAlive($payload_data, $agent_core)
            ? ''
            : '浏览器实例启动失败，请确认 chrome_path 配置后重试。';

        unset($payload_data, $agent_core, $headless);
        return $message;
    }

    /**
     * 标签页快照
     *
     * @param array $payload_data
     *
     * @return array
     * @throws \ReflectionException
     */
    private function tabSnapshot(array $payload_data): array
    {
        $session_id = $payload_data['session_id'];

        $this->syncTabMeta($payload_data);

        $tabs    = [];
        $current = $this->curr_id[$session_id] ?? '';

        foreach ($this->tab_list[$session_id] ?? [] as $tab_id => $tab_info) {
            $url   = $tab_info['url'];
            $title = $tab_info['title'];

            if (isset($tab_info['doc_title_url']) && $url === $tab_info['doc_title_url']) {
                $title = $tab_info['doc_title'];
            }

            $tabs[] = [
                'target_id'  => $tab_id,
                'url'        => $url,
                'title'      => $title,
                'status'     => $tab_info['status'],
                'is_current' => ($tab_id === $current),
            ];
        }

        $snapshot = ['tabs' => $tabs, 'current' => $current, 'count' => count($tabs)];

        unset($payload_data, $session_id, $tabs, $current, $tab_info, $tab_id, $url, $title);
        return $snapshot;
    }

    /**
     * 从浏览器调试端口取回各标签页的真实 url/title，修正快照里的陈旧值
     *
     * @param array $payload_data
     *
     * @return void
     * @throws \ReflectionException
     */
    private function syncTabMeta(array $payload_data): void
    {
        $session_id = $payload_data['session_id'];

        if (!isset($this->browser_data[$session_id]['debug_port'])) {
            return;
        }

        $debugger = $this->fetchDebugger($this->browser_data[$session_id]['debug_port']);

        if ([] === $debugger) {
            return;
        }

        $seen = [];

        foreach ($debugger as $item) {
            if ('page' !== ($item['type'] ?? '') || !isset($item['id'])) {
                continue;
            }

            $tab_id        = $item['id'];
            $seen[$tab_id] = true;

            if (!isset($this->tab_list[$session_id][$tab_id])) {
                $this->tab_list[$session_id][$tab_id] = [
                    'ws_addr'  => $item['webSocketDebuggerUrl'] ?? '',
                    'url'      => $item['url'] ?? '',
                    'title'    => $item['title'] ?? '',
                    'status'   => 'ready',
                    'action'   => 'idle',
                    'injected' => false
                ];

                continue;
            }

            $this->tab_list[$session_id][$tab_id]['url']   = $item['url'] ?? '';
            $this->tab_list[$session_id][$tab_id]['title'] = $item['title'] ?? '';
        }

        foreach (array_keys($this->tab_list[$session_id]) as $tab_id) {
            if (!isset($seen[$tab_id])) {
                unset($this->tab_list[$session_id][$tab_id]);
            }
        }

        if ([] !== $this->tab_list[$session_id] && !isset($this->tab_list[$session_id][$this->curr_id[$session_id] ?? ''])) {
            $tab_ids                                       = array_keys($this->tab_list[$session_id]);
            $this->curr_id[$session_id]                    = $tab_ids[0];
            $this->browser_data[$session_id]['debug_addr'] = $this->tab_list[$session_id][$tab_ids[0]]['ws_addr'];

        }

        unset($payload_data, $session_id, $debugger, $seen, $item, $tab_id, $tab_ids);
    }

    /**
     * 开空标签页、显式导航、等加载（避开 createTarget 带 URL 时停在 about:blank 的竞态）
     *
     * @param agent_core $agent_core
     * @param array      $payload_data
     * @param string     $url
     *
     * @return array
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    private function openInNewTab(agent_core $agent_core, array $payload_data, string $url): array
    {
        $result = $this->runAction($agent_core, $payload_data, 'createTab', ['url' => 'about:blank']);

        if ('success' !== $result['status']) {
            return ['status' => 'error', 'error' => $result['error']];
        }

        if ('' === $url) {
            return ['status' => 'success'];
        }

        $result = $this->navigateWithRetry($agent_core, $payload_data, $url);

        if ('success' !== $result['status']) {
            return $result;
        }

        $this->checkCondition($agent_core, $payload_data, ['load' => true], ($this->budgetSeconds($payload_data, $agent_core) - 3) * 1000);

        unset($agent_core, $payload_data, $url, $result);
        return ['status' => 'success'];
    }

    /**
     * @param array      $payload_data
     * @param array      $msg_data
     * @param agent_core $agent_core
     *
     * @return string[]
     */
    private function handleCloseTab(array $payload_data, array $msg_data, agent_core $agent_core): array
    {
        if (isset($msg_data['result']['success']) && false === $msg_data['result']['success']) {
            return ['status' => 'error', 'error' => '标签页关闭失败，请调用tabs确认状态后重试。'];
        }

        $target_id = $payload_data['params']['target_id'] ?? '';

        if ('' !== $target_id && isset($this->tab_list[$payload_data['session_id']][$target_id])) {
            unset($this->tab_list[$payload_data['session_id']][$target_id]);
        }

        if ([] === ($this->tab_list[$payload_data['session_id']] ?? [])) {
            $this->shutdown($payload_data, $agent_core);
            return ['status' => 'success', 'message' => '最后一个标签页已关闭，浏览器实例已退出。'];
        }

        if ($this->curr_id[$payload_data['session_id']] === $target_id) {
            $tab_ids = array_keys($this->tab_list[$payload_data['session_id']]);

            $this->curr_id[$payload_data['session_id']] = [] !== $tab_ids ? $tab_ids[0] : '';

            if ('' !== $this->curr_id[$payload_data['session_id']]) {
                $this->browser_data[$payload_data['session_id']]['debug_addr'] = $this->tab_list[$payload_data['session_id']][$this->curr_id[$payload_data['session_id']]]['ws_addr'];
            }

        }

        unset($payload_data, $msg_data, $agent_core, $target_id, $tab_ids);
        return ['status' => 'success', 'message' => '标签页已关闭。'];
    }

    /**
     * @param array      $payload_data
     * @param array      $msg_data
     * @param agent_core $agent_core
     *
     * @return array|string[]
     * @throws \ReflectionException
     */
    private function handleCreateTab(array $payload_data, array $msg_data, agent_core $agent_core): array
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
     * 收掉浏览器自带的启动页，标签列表不留空页
     *
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return int 已关闭数量
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    private function closeStartupTabs(array $payload_data, agent_core $agent_core): int
    {
        $session_id = $payload_data['session_id'];
        $current    = $this->curr_id[$session_id];
        $tab_ids    = array_keys($this->tab_list[$session_id]);

        if (1 >= count($tab_ids)) {
            return 0;
        }

        $closed = 0;

        foreach ($tab_ids as $tab_id) {
            if ($tab_id === $current) {
                continue;
            }

            $url = strtolower($this->tab_list[$session_id][$tab_id]['url']);

            if ('' !== $url
                && !str_starts_with($url, 'about:blank')
                && !str_starts_with($url, 'chrome://new-tab-page')
                && !str_starts_with($url, 'chrome://version')
                && !str_starts_with($url, 'edge://newtab')
            ) {
                continue;
            }

            $result = $this->sendCommand($agent_core, [
                'session_id' => $session_id,
                'params'     => ['target_id' => $tab_id],
            ], 'closeTab');

            if ('success' === $result['status']) {
                ++$closed;
            }

        }

        unset($payload_data, $agent_core, $session_id, $current, $tab_ids, $tab_id, $url, $result);
        return $closed;
    }

    /**
     * 取出等待条件；$prefix 非空时读带前缀的参数，避开与操作目标撞名
     *
     * @param array  $params
     * @param string $prefix
     *
     * @return array
     */
    private function pickCondition(array $params, string $prefix = ''): array
    {
        $condition = [];

        foreach (['selector', 'text', 'url', 'visible', 'load'] as $key) {
            $value = $params[$prefix . $key] ?? null;

            if (null === $value || '' === $value) {
                continue;
            }

            $condition[$key] = in_array($key, ['visible', 'load'], true)
                ? filter_var($value, FILTER_VALIDATE_BOOLEAN)
                : (string)$value;
        }

        unset($params, $prefix, $key, $value);
        return $condition;
    }

    /**
     * 统一等待条件（selector/text/url/visible/load 全部成立才通过）
     *
     * @param agent_core $agent_core
     * @param array      $payload_data
     * @param array      $condition
     * @param int        $timeout_ms
     *
     * @return array
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    private function checkCondition(agent_core $agent_core, array $payload_data, array $condition, int $timeout_ms): array
    {
        $js = 'new Promise(function(resolve){var c=' . json_encode($condition, JSON_FORMAT)
            . ',deadline=Date.now()+' . max(300, $timeout_ms) . ';'
            . 'function isVisible(el){if(!el){return false;}var st=getComputedStyle(el);'
            . 'return !el.hidden&&st.display!=="none"&&st.visibility!=="hidden"&&st.visibility!=="collapse"'
            . '&&st.opacity!=="0"&&el.getClientRects().length>0;}'
            . 'function chk(){var miss=[];try{'
            . 'if(c.selector){if(!document.querySelector(c.selector)){miss.push("selector");}}'
            . 'if(c.visible){if(!isVisible(c.selector?document.querySelector(c.selector):document.body)){miss.push("visible");}}'
            . 'if(c.text){if(!(document.body&&document.body.innerText.indexOf(c.text)>=0)){miss.push("text");}}'
            . 'if(c.url){if(window.location.href.indexOf(c.url)<0){miss.push("url");}}'
            . 'if(c.load){if(document.readyState!=="complete"){miss.push("load");}}'
            . '}catch(err){resolve(JSON.stringify({ok:false,missing:["script"],error:String(err&&err.message?err.message:err)}));return;}'
            . 'if(miss.length===0){resolve(JSON.stringify({ok:true,missing:[]}));return;}'
            . 'if(Date.now()>=deadline){resolve(JSON.stringify({ok:false,missing:miss,'
            . 'url:window.location.href,title:document.title}));return;}'
            . 'setTimeout(chk,120);};chk();})';

        $result = $this->evalScript($agent_core, $payload_data, $js);

        if ('success' !== $result['status']) {
            return $result;
        }

        $matched = json_decode($result['data'], true);

        if (!is_array($matched)) {
            return ['status' => 'error', 'error' => '等待结果解析失败，请重试。'];
        }

        unset($agent_core, $payload_data, $condition, $timeout_ms, $js, $result);
        return ['status' => 'success', 'data' => $matched];
    }

    /**
     * 判断是否图片直链
     *
     * @param string $url
     *
     * @return bool
     */
    private function isImageUrl(string $url): bool
    {
        $path = parse_url($url, PHP_URL_PATH) ?? '';

        if ('' === $path) {
            return false;
        }

        $ext = strtolower(pathinfo($path, PATHINFO_EXTENSION));

        unset($url, $path);
        return in_array($ext, ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'avif', 'tiff'], true);
    }

    /**
     * @param string     $img_base64
     * @param string     $filename
     * @param agent_core $agent_core
     *
     * @return string
     */
    private function saveScreenshot(string $img_base64, string $filename, agent_core $agent_core): string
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
        $result    = false !== file_put_contents($save_path, $image_data) ? $save_path : '';

        unset($img_base64, $filename, $agent_core, $image_data, $save_path);
        return $result;
    }

    /**
     * 把图片二进制直接载入视觉上下文
     *
     * @param string     $binary
     * @param string     $label
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return array
     */
    private function putImageIntoContext(string $binary, string $label, array $payload_data, agent_core $agent_core): array
    {
        if ('' === $binary) {
            return ['status' => 'error', 'error' => '图片数据为空。'];
        }

        try {
            $data_url = $agent_core->core->utils->resizeImage($binary);
        } catch (\Throwable $throwable) {
            $agent_core->core->utils->debug('Browser', 'resizeImage failed: ' . $throwable->getMessage(), 'trace');
            return ['status' => 'error', 'error' => '图片无法解码：请确认是有效图片格式。'];
        }

        if ('' === $data_url) {
            return ['status' => 'error', 'error' => '图片无法解码：请确认是有效图片格式。'];
        }

        try {
            $info = getimagesizefromstring($binary);
        } catch (\Throwable $throwable) {
            $info = false;
        }

        $agent_core->core->context->addUserMessage(
            $payload_data['session_id'],
            $payload_data['process_name'],
            [
                ['type' => 'text', 'content' => $label],
                ['type' => 'image', 'content' => $data_url],
            ]
        );

        $meta = [
            'width'      => is_array($info) ? $info[0] : 0,
            'height'     => is_array($info) ? $info[1] : 0,
            'mime'       => is_array($info) ? $info['mime'] : '',
            'in_context' => true,
        ];

        unset($binary, $label, $payload_data, $agent_core, $data_url, $throwable, $info);
        return ['status' => 'success', 'data' => $meta];
    }

    /**
     * 拉取图片URL并直接载入视觉上下文
     *
     * @param agent_core $agent_core
     * @param array      $payload_data
     * @param string     $url
     *
     * @return array
     */
    private function loadImageIntoContext(agent_core $agent_core, array $payload_data, string $url): array
    {
        try {
            $http      = libHttp::new()->setTimeout($this->budgetSeconds($payload_data, $agent_core));
            $binary    = $http->fetch($url);
            $http_code = $http->getHttpCode();
        } catch (\Throwable $throwable) {
            $agent_core->core->utils->debug('Browser', 'Image fetch failed: ' . $throwable->getMessage(), 'trace');
            return ['status' => 'error', 'error' => '图片下载失败，请确认URL可直接访问。'];
        }

        if (200 !== $http_code || '' === $binary) {
            return ['status' => 'error', 'error' => '图片下载失败（HTTP ' . $http_code . '），请确认URL可直接访问。'];
        }

        $name = basename(parse_url($url, PHP_URL_PATH) ?? 'image');

        unset($url, $http, $http_code, $throwable);
        return $this->putImageIntoContext($binary, '浏览器图片 `' . $name . '`：已载入上下文，可直接识别，无需重读。', $payload_data, $agent_core);
    }

    /**
     * 执行一个动作（自动继用当前标签页与时间预算）
     *
     * @param agent_core $agent_core
     * @param array      $payload_data
     * @param string     $action
     * @param array      $params
     *
     * @return array
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    private function runAction(agent_core $agent_core, array $payload_data, string $action, array $params = []): array
    {
        $result = $this->sendCommand(
            $agent_core,
            [
                'session_id' => $payload_data['session_id'],
                'params'     => $params + [
                        'target_id' => $payload_data['params']['target_id'] ?? '',
                        'timeout'   => $payload_data['params']['timeout'] ?? 0,
                    ],
            ],
            $action
        );

        unset($agent_core, $payload_data, $action, $params);
        return $result;
    }

    /**
     * 归一化按键，返回 CDP 事件所需的 key、code、vk 与 char
     *
     * @param string $key
     * @param array  $modifiers
     *
     * @return array
     */
    private function resolveKey(string $key, array $modifiers = []): array
    {
        $aliases = [
            'Esc'   => 'Escape',
            'Space' => ' ',
            'Left'  => 'ArrowLeft',
            'Right' => 'ArrowRight',
            'Up'    => 'ArrowUp',
            'Down'  => 'ArrowDown',
            'Del'   => 'Delete',
        ];

        $key = $aliases[$key] ?? $key;

        $named = [
            'Enter'      => ['Enter', 13, "\r"],
            'Tab'        => ['Tab', 9, "\t"],
            'Backspace'  => ['Backspace', 8, ''],
            'Escape'     => ['Escape', 27, ''],
            ' '          => ['Space', 32, ' '],
            'PageUp'     => ['PageUp', 33, ''],
            'PageDown'   => ['PageDown', 34, ''],
            'End'        => ['End', 35, ''],
            'Home'       => ['Home', 36, ''],
            'ArrowLeft'  => ['ArrowLeft', 37, ''],
            'ArrowUp'    => ['ArrowUp', 38, ''],
            'ArrowRight' => ['ArrowRight', 39, ''],
            'ArrowDown'  => ['ArrowDown', 40, ''],
            'Insert'     => ['Insert', 45, ''],
            'Delete'     => ['Delete', 46, ''],
            'F1'         => ['F1', 112, ''],
            'F2'         => ['F2', 113, ''],
            'F3'         => ['F3', 114, ''],
            'F4'         => ['F4', 115, ''],
            'F5'         => ['F5', 116, ''],
            'F6'         => ['F6', 117, ''],
            'F7'         => ['F7', 118, ''],
            'F8'         => ['F8', 119, ''],
            'F9'         => ['F9', 120, ''],
            'F10'        => ['F10', 121, ''],
            'F11'        => ['F11', 122, ''],
            'F12'        => ['F12', 123, ''],
        ];

        $char = '';

        if (isset($named[$key])) {
            [$code, $vk, $char] = $named[$key];
        } elseif (1 === preg_match('/^[a-zA-Z]$/', $key)) {
            $upper = strtoupper($key);
            $code  = 'Key' . $upper;
            $vk    = ord($upper);
            $char  = in_array('Shift', $modifiers, true) ? $upper : strtolower($key);
            $key   = $char;
        } elseif (1 === preg_match('/^[0-9]$/', $key)) {
            $code = 'Digit' . $key;
            $vk   = ord($key);
            $char = $key;
        } else {
            $code = '';
            $vk   = 0;
        }

        unset($modifiers, $aliases, $named, $upper);
        return ['key' => $key, 'code' => $code, 'vk' => $vk, 'char' => $char];
    }

    /**
     * @param agent_core $agent_core
     *
     * @return array
     * @throws \Exception
     */
    private function loadConfig(agent_core $agent_core): array
    {
        return $agent_core->core->utils->loadConfig('Browser', ['chrome_path', 'chrome_timeout']);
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
    private function injectScript(string $target_id, array $payload_data, agent_core $agent_core): void
    {
        if (true === ($this->tab_list[$payload_data['session_id']][$target_id]['injected'])) {
            return;
        }

        $ws_addr = $this->tab_list[$payload_data['session_id']][$target_id]['ws_addr'];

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

        unset($target_id, $payload_data, $agent_core, $ws_addr, $source, $socketMgr, $commands, $command, $cmd_id, $message, $write, $except, $expect, $got, $has_error, $dead_line, $remaining, $seconds, $microseconds, $read_sock, $response);
    }

    /**
     * @param string $action
     *
     * @return string
     */
    private function getMessage(string $action): string
    {
        $messages = [
            'click'                 => '点击已执行，当前页面状态随结果返回。',
            'navigate'              => '导航已完成。',
            'getElementPosition'    => '元素坐标已获取。',
            'focus'                 => '元素已聚焦。',
            'submit'                => '表单已提交。',
            'type'                  => '文本已写入。',
            'clearInput'            => '输入框已清空。',
            'fillInput'             => '文本已写入目标输入框。',
            'getUrl'                => '当前页面URL已获取。',
            'getTitle'              => '页面标题已获取。',
            'getContent'            => '页面内容已获取。',
            'getValue'              => '元素值已获取。',
            'getAttribute'          => '元素属性值已获取。',
            'setAttribute'          => '属性已设置。',
            'scrollIntoView'        => '元素已滚动到可视区域。',
            'selectOption'          => '选项已选择。',
            'switchTab'             => '标签页已切换。',
            'createTab'             => '新标签页已创建并切换。',
            'closeTab'              => '标签页已关闭。',
            'evaluate'              => '脚本已执行，返回值见 data。',
            'screenshot'            => '截图已保存。',
            'hover'                 => '悬停已完成。',
            'pressKey'              => '按键已执行。',
            'waitForSelector'       => '等待条件已满足。',
            'waitForPageLoad'       => '页面已加载完成。',
            'waitForText'           => '目标文本已出现。',
            'waitForElementVisible' => '元素已可见。',
            'waitForUrl'            => 'URL已匹配。',
        ];

        $message = $messages[$action] ?? '操作已完成。';

        unset($action, $messages);
        return $message;
    }

    /**
     * @param int $port
     *
     * @return array
     * @throws \ReflectionException
     */
    private function fetchDebugger(int $port): array
    {
        $json_addr = 'http://127.0.0.1:' . $port . '/json';
        $response  = libHttp::new()->fetch($json_addr);
        $results   = json_decode($response, true) ?? [];

        unset($port, $json_addr, $response);
        return $results;
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return bool
     * @throws \ReflectionException
     */
    private function isBrowserAlive(array $payload_data, agent_core $agent_core): bool
    {
        if (!isset($this->browser_data[$payload_data['session_id']]['browser_addr'])) {
            return false;
        }

        $socketMgr = SocketMgr::new('checker');

        try {
            $socketMgr->createWSClient($this->browser_data[$payload_data['session_id']]['browser_addr']);
            $alive = true;
        } catch (\Throwable) {
            $this->shutdown($payload_data, $agent_core);
            $alive = false;
        }

        Factory::destroy($socketMgr);

        unset($payload_data, $agent_core, $socketMgr);
        return $alive;
    }

    /**
     * 失败结果一律带上当前页面状态，保证拿到就能定下一步
     *
     * @param agent_core $agent_core
     * @param array      $payload_data
     * @param string     $error
     * @param array      $extra
     *
     * @return array
     * @throws \ReflectionException
     */
    private function failWithPage(agent_core $agent_core, array $payload_data, string $error, array $extra = []): array
    {
        $data = $extra;

        try {
            $state = $this->fetchPageState($agent_core, $payload_data, 'text', '', 600);

            if ('success' === $state['status']) {
                $data['url']     = $state['data']['url'];
                $data['title']   = $state['data']['title'];
                $data['excerpt'] = $state['data']['content'];
            }
        } catch (\Throwable $throwable) {
            $agent_core->core->utils->debug('Browser', 'State unavailable on failure: ' . $throwable->getMessage(), 'trace');
        }

        $snapshot     = $this->tabSnapshot($payload_data);
        $data['tabs'] = $snapshot['tabs'];

        unset($agent_core, $payload_data, $extra, $state, $throwable, $snapshot);
        return ['status' => 'error', 'error' => $error, 'data' => $data];
    }

    /**
     * 一次往返取回 url/title/正文
     *
     * @param agent_core $agent_core
     * @param array      $payload_data
     * @param string     $mode
     * @param string     $selector
     * @param int        $max_chars
     *
     * @return array
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    private function fetchPageState(agent_core $agent_core, array $payload_data, string $mode = 'text', string $selector = '', int $max_chars = 0): array
    {
        $js = '(function(){var mode=' . json_encode($mode, JSON_FORMAT)
            . ',sel=' . json_encode($selector, JSON_FORMAT)
            . ',max=' . (max(0, $max_chars) > 0 ? max(0, $max_chars) : self::CONTENT_CHARS)
            . ';var out={url:window.location.href,title:document.title,content:"",total:0,truncated:false};'
            . 'function clip(s){s=(s===null||s===undefined)?"":String(s);out.total=s.length;'
            . 'if(max>0&&s.length>max){out.content=s.slice(0,max);out.truncated=true;}else{out.content=s;}}'
            . 'try{if(mode==="links"){var a=document.querySelectorAll("a[href]"),r=[],seen={};'
            . 'for(var i=0;i<a.length;i++){var el=a[i],h=el.href||"";'
            . 'if(!h||h.indexOf("javascript:")===0||seen[h]){continue;}seen[h]=1;'
            . 'r.push({text:(el.innerText||el.getAttribute("aria-label")||"").replace(/\\s+/g," ").trim().slice(0,120),href:h});'
            . 'if(r.length>=' . self::LINK_LIMIT . '){break;}}'
            . 'out.count=r.length;out.links=r;}'
            . 'else if(sel){var e=document.querySelector(sel);'
            . 'if(!e){out.error="Element not found: "+sel;return JSON.stringify(out);}'
            . 'e.scrollIntoView({behavior:"auto",block:"nearest",inline:"nearest"});'
            . 'clip(mode==="html"?e.outerHTML:e.innerText);}'
            . 'else{var root=document.documentElement;if(root){'
            . 'clip(mode==="html"?root.outerHTML:(document.body?document.body.innerText:root.innerText));}}'
            . '}catch(err){out.error=String(err&&err.message?err.message:err);}'
            . 'return JSON.stringify(out);})()';

        $result = $this->evalScript($agent_core, $payload_data, $js);

        if ('success' !== $result['status']) {
            return $result;
        }

        $state = json_decode($result['data'], true);

        if (!is_array($state)) {
            return ['status' => 'error', 'error' => '页面状态解析失败，请重试。'];
        }

        if ('' !== ($state['error'] ?? '')) {
            return [
                'status' => 'error',
                'error'  => $this->jsErrorMessage($state['error']),
                'data'   => ['url' => $state['url'] ?? '', 'title' => $state['title'] ?? ''],
            ];
        }

        if ('links' === $mode) {
            unset($state['content'], $state['total'], $state['truncated']);
        }

        $this->rememberDocTitle($payload_data, $state['url'], $state['title']);

        unset($agent_core, $payload_data, $mode, $selector, $max_chars, $js, $result);
        return ['status' => 'success', 'data' => $state];
    }

    /**
     * @param string $action
     * @param array  $params
     * @param int    $cmd_id
     *
     * @return string
     */
    private function buildCommand(string $action, array $params, int $cmd_id): string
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

            case 'clearInput':
                $selector   = json_encode($params['selector'], JSON_FORMAT);
                $method     = 'Runtime.evaluate';
                $cdp_params = [
                    'expression'    => '(function(){const el=document.querySelector(' . $selector . ');if(!el)throw new Error("Element not found: "+' . $selector . ');if(el.disabled)throw new Error("Element is disabled: "+' . $selector . ');if(el.readOnly)throw new Error("Element is read-only: "+' . $selector . ');el.focus();if(el.isContentEditable){el.innerText="";el.dispatchEvent(new Event("input",{bubbles:true}));return true;}if(!("value" in el))throw new Error("Element does not support text input: "+' . $selector . ');const proto=(el instanceof HTMLTextAreaElement)?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;const desc=Object.getOwnPropertyDescriptor(proto,"value");if(desc&&desc.set){desc.set.call(el,"");}else{el.value="";}el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));return true;})()',
                    'returnByValue' => true,
                ];
                break;

            case 'fillInput':
                $selector   = json_encode($params['selector'], JSON_FORMAT);
                $input      = json_encode($params['text'], JSON_FORMAT);
                $method     = 'Runtime.evaluate';
                $cdp_params = [
                    'expression'    => '(function(){const el=document.querySelector(' . $selector . ');if(!el)throw new Error("Element not found: "+' . $selector . ');if(el.disabled)throw new Error("Element is disabled: "+' . $selector . ');if(el.readOnly)throw new Error("Element is read-only: "+' . $selector . ');const text=' . $input . ';el.focus();let value="";if(el.isContentEditable){el.innerText=text;el.dispatchEvent(new Event("input",{bubbles:true}));value=String(el.innerText);}else{if(!("value" in el))throw new Error("Element does not support text input: "+' . $selector . ');const proto=(el instanceof HTMLTextAreaElement)?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;const desc=Object.getOwnPropertyDescriptor(proto,"value");if(desc&&desc.set){desc.set.call(el,text);}else{el.value=text;}el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));value=String(el.value);}return{focused:document.activeElement===el,value:value};})()',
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
                $cdp_params = ['text' => $params['text']];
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
                    'expression'    => '(function() { const el = document.querySelector(' . $selector . '); if (!el) throw new Error("Element not found: " + ' . $selector . '); if (el.isContentEditable) return String(el.innerText); if (!("value" in el)) throw new Error("Element has no value property: " + ' . $selector . '); return el.value; })()',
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
                $method = 'Page.captureScreenshot';

                if ('png' === $params['format']) {
                    $cdp_params = ['format' => 'png'];
                } else {
                    $cdp_params = [
                        'format'  => 'jpeg',
                        'quality' => $params['quality'] ?? 80
                    ];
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
                $modifiers  = $params['modifiers'] ?? [];
                $event_list = ['rawKeyDown', 'keyDown', 'char', 'keyUp'];
                $event_in   = $params['event_type'] ?? 'keyDown';
                $event_type = in_array($event_in, $event_list, true) ? $event_in : 'keyDown';
                $resolved   = $this->resolveKey($params['key'], $modifiers);
                $mod_bits   = 0;

                foreach (['Alt' => 1, 'Control' => 2, 'Meta' => 4, 'Shift' => 8] as $modifier => $bit) {
                    if (in_array($modifier, $modifiers, true)) {
                        $mod_bits |= $bit;
                    }
                }

                $method     = 'Input.dispatchKeyEvent';
                $cdp_params = [
                    'type'                  => $event_type,
                    'modifiers'             => $mod_bits,
                    'key'                   => $resolved['key'],
                    'code'                  => $resolved['code'],
                    'windowsVirtualKeyCode' => $resolved['vk'],
                    'nativeVirtualKeyCode'  => $resolved['vk'],
                    'autoRepeat'            => false,
                    'isKeypad'              => false,
                    'isSystemKey'           => in_array('Alt', $modifiers, true),
                    'location'              => 0,
                ];

                if ('char' === $event_type && '' !== $resolved['char']) {
                    $cdp_params['text'] = $resolved['char'];
                }

                break;

            default:
                return '';
        }

        $command = json_encode(['id' => $cmd_id, 'method' => $method, 'params' => $cdp_params], JSON_FORMAT);

        unset($action, $params, $cmd_id, $timeout_ms, $method, $cdp_params, $selector, $input, $mouse_type, $html, $expr, $attribute, $value, $text, $url_pattern, $modifiers, $event_list, $event_in, $event_type, $resolved, $mod_bits, $bit, $modifier);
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
    private function sendCommand(agent_core $agent_core, array $payload_data, string $action): array
    {
        if (!isset($this->browser_data[$payload_data['session_id']])) {
            return ['status' => 'error', 'error' => '浏览器实例未启动，请先调用 open。'];
        }

        $target_id = $payload_data['params']['target_id'] ?? '';

        if ('' === $target_id) {
            $target_id = $this->curr_id[$payload_data['session_id']] ?? '';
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
                return ['status' => 'error', 'error' => '标签页`' . $target_id . '`不存在或已关闭，请调用tabs查看可用标签页。'];
            }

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
            }
        }

        $this->tab_list[$payload_data['session_id']][$target_id]['status'] = 'busy';
        $this->tab_list[$payload_data['session_id']][$target_id]['action'] = $action;

        $ws_addr = $tab_info['ws_addr'];

        if ('' === $ws_addr) {
            unset($this->tab_list[$payload_data['session_id']][$target_id]);

            if ($this->curr_id[$payload_data['session_id']] === $target_id) {
                $tab_ids = array_keys($this->tab_list[$payload_data['session_id']]);

                $this->curr_id[$payload_data['session_id']] = [] !== $tab_ids ? $tab_ids[0] : '';
            }

            return ['status' => 'error', 'error' => '标签页`' . $target_id . '`已失效，已自动移除。请创建或切换新标签页。'];
        }

        $socketMgr     = SocketMgr::new('browser');
        $this->timeout = $this->budgetSeconds($payload_data, $agent_core);

        try {
            $agent_core->core->utils->debug('Browser', 'Working on ' . $action . '.', 'debug');

            $socketMgr->createWSClient($ws_addr);

            $raw_msg   = '';
            $msg_data  = [];
            $cmd_id    = $this->cmd_id++;
            $master_id = $socketMgr->master_id;
            $deadline  = microtime(true) + $this->timeout;
            $command   = $this->buildCommand($action, $payload_data['params'], $cmd_id);

            if ('' === $command) {
                $this->tab_list[$payload_data['session_id']][$target_id]['status'] = 'ready';
                $this->tab_list[$payload_data['session_id']][$target_id]['action'] = 'idle';

                return [
                    'status' => 'error',
                    'error'  => '不支持的浏览器操作：' . $action . '。',
                ];
            }

            $write = $except = null;
            $socketMgr->sendMessage($master_id, $socketMgr->wsEncode($command, false, true));

            while (microtime(true) < $deadline) {
                $remaining = $deadline - microtime(true);

                if (0 >= $remaining) {
                    break;
                }

                $seconds      = (int)$remaining;
                $microseconds = (int)(($remaining - $seconds) * 1000000);

                $read     = $socketMgr->master_sock;
                $selected = stream_select($read, $write, $except, $seconds, $microseconds);

                if (false === $selected) {
                    throw new \RuntimeException('等待CDP响应失败。');
                }

                if (0 === $selected) {
                    break;
                }

                $response_msg = $socketMgr->readMessage($master_id, true);

                // 空响应=分片帧未收全或Ping/Pong控制帧，跳过并继续等带id的响应
                if ('' === $response_msg) {
                    continue;
                }

                $response_data = json_decode($response_msg, true);

                if (!is_array($response_data)) {
                    $raw_msg = $response_msg;
                    break;
                }

                if (!array_key_exists('id', $response_data)) {
                    continue;
                }

                if ($response_data['id'] !== $cmd_id) {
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
                        $this->shutdown($payload_data, $agent_core);
                        return ['status' => 'error', 'error' => '最后一个标签页已失效，浏览器已关闭。'];
                    }

                    if ($this->curr_id[$payload_data['session_id']] === $target_id) {
                        $tab_ids = array_keys($this->tab_list[$payload_data['session_id']]);

                        $this->curr_id[$payload_data['session_id']] = [] !== $tab_ids ? $tab_ids[0] : '';

                        if ('' !== $this->curr_id[$payload_data['session_id']]) {
                            $this->browser_data[$payload_data['session_id']]['debug_addr'] = $this->tab_list[$payload_data['session_id']][$this->curr_id[$payload_data['session_id']]]['ws_addr'];
                        }

                    }

                    return ['status' => 'error', 'error' => '标签页`' . $target_id . '`已失效，请调用tabs查看剩余标签页。'];
                }

                return [
                    'status' => 'error',
                    'error'  => '浏览器拒绝了本次操作：' . ($msg_data['error']['message'] ?? '未知错误') . '。实例仍可用，可换方式重试。',
                ];
            }

            $runtime_error = '';

            if (isset($msg_data['result']['exceptionDetails'])) {
                $exception_details = $msg_data['result']['exceptionDetails'];
                $runtime_error     = $exception_details['exception']['description']
                    ?? $exception_details['exception']['value']
                    ?? $exception_details['text']
                    ?? '脚本异常';

                if (is_array($runtime_error)) {
                    $runtime_error = json_encode($runtime_error, JSON_FORMAT) ?: '脚本异常';
                }

            } elseif (isset($msg_data['result']['result']['subtype']) && 'error' === $msg_data['result']['result']['subtype']) {
                $runtime_error = $msg_data['result']['result']['description']
                    ?? $msg_data['result']['result']['value']
                    ?? '脚本执行错误';
            }

            if (!is_string($runtime_error)) {
                $runtime_error = json_encode($runtime_error, JSON_FORMAT) ?: '脚本执行错误';
            }

            if ('' !== $runtime_error) {
                $agent_core->core->utils->debug('Browser', 'JS error raw: ' . $runtime_error, 'debug');

                return [
                    'status' => 'error',
                    'error'  => $this->jsErrorMessage($runtime_error),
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
            $reason = mb_substr(trim($throwable->getMessage()), 0, 200);

            $agent_core->core->utils->debug('Browser', 'Closed due to communication errors. (' . $reason . ')', 'trace');
            $this->shutdown($payload_data, $agent_core);

            return [
                'status' => 'error',
                'error'  => '浏览器通信错误，已关闭。如有需要，请重新启动。' . ('' !== $reason ? '（原因：' . $reason . '）' : ''),
            ];
        } finally {
            Factory::destroy($socketMgr);
            unset($agent_core, $payload_data, $action, $target_id, $debugger, $item, $tab_info, $throwable, $ws_addr, $tab_ids, $socketMgr, $raw_msg, $msg_data, $cmd_id, $master_id, $deadline, $command, $remaining, $seconds, $microseconds, $read, $write, $except, $selected, $response_msg, $response_data, $runtime_error, $exception_details, $saved_path, $data, $nav_url, $reason);
        }
    }

    /**
     * JS 抛出的错误消息转成中文，未命中映射时以脚本执行失败标注
     *
     * @param string $error
     *
     * @return string
     */
    private function jsErrorMessage(string $error): string
    {
        $text = trim(explode("\n", $error)[0]);

        if (str_starts_with($text, 'Error: ')) {
            $text = substr($text, 7);
        }

        $map = [
            '/^Element not found: (?<v>.+)$/'                   => ['未找到元素 ', ''],
            '/^Element is not visible: (?<v>.+)$/'              => ['元素 ', ' 不可见'],
            '/^Element is disabled: (?<v>.+)$/'                 => ['元素 ', ' 处于 disabled 状态'],
            '/^Element is read-only: (?<v>.+)$/'                => ['元素 ', ' 处于 readOnly 状态'],
            '/^Element does not support text input: (?<v>.+)$/' => ['元素 ', ' 不支持文本输入，需 input、textarea 或 contenteditable'],
            '/^Element has no value property: (?<v>.+)$/'       => ['元素 ', ' 没有可读取的值'],
            '/^Element is not a form: (?<v>.+)$/'               => ['元素 ', ' 不是 form'],
            '/^Element is not a select: (?<v>.+)$/'             => ['元素 ', ' 不是 select'],
            '/^Form not found: (?<v>.+)$/'                      => ['未找到表单 ', ''],
            '/^Option value not found: (?<v>.+)$/'              => ['该 select 中不存在取值 ', ''],
        ];

        $result = '脚本执行失败：' . $text;

        foreach ($map as $pattern => $affix) {
            if (0 < preg_match($pattern, $text, $hit)) {
                $result = $affix[0] . $hit['v'] . $affix[1];
                break;
            }
        }

        unset($error, $text, $map, $affix, $pattern);
        return $result;
    }

    /**
     * 本次调用的时间预算（秒），0=用配置 chrome_timeout，上限 MAX_TIMEOUT
     *
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return int
     * @throws \Exception
     */
    private function budgetSeconds(array $payload_data, agent_core $agent_core): int
    {
        $request = $payload_data['params']['timeout'] ?? 0;

        if ($request > 0) {
            return min($request, self::MAX_TIMEOUT);
        }

        $config = $this->loadConfig($agent_core);
        $base   = $config['chrome_timeout'] ?? 30;

        unset($payload_data, $agent_core, $request, $config);
        return $base > 0 ? min($base, self::MAX_TIMEOUT) : 30;
    }

    /**
     * 导航并校验落地主机，启动页抢回（ERR_ABORTED）最多重试一次
     *
     * @param agent_core $agent_core
     * @param array      $payload_data
     * @param string     $url
     *
     * @return array
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    private function navigateWithRetry(agent_core $agent_core, array $payload_data, string $url): array
    {
        $want_host = parse_url($url, PHP_URL_HOST);

        for ($attempt = 0; $attempt < 2; ++$attempt) {
            $result = $this->sendCommand($agent_core, [
                'session_id' => $payload_data['session_id'],
                'params'     => [
                    'target_id' => $payload_data['params']['target_id'] ?? '',
                    'timeout'   => $payload_data['params']['timeout'] ?? 0,
                    'url'       => $url,
                ],
            ], 'navigate');

            if ('success' !== $result['status']) {
                $error = $result['error'];

                if (false === stripos($error, 'ERR_ABORTED') || 1 === $attempt) {
                    return $result;
                }

                usleep(400000);
                continue;
            }

            $state  = $this->fetchPageState($agent_core, $payload_data, 'text', '', 120);
            $landed = 'success' === $state['status'] ? $state['data']['url'] : '';
            $have   = parse_url($landed, PHP_URL_HOST);

            if (null === $want_host || null === $have || $want_host === $have) {
                return ['status' => 'success', 'data' => ['url' => $landed]];
            }

            if (1 === $attempt) {
                return ['status' => 'error', 'error' => '导航未落到目标主机，期望 `' . $want_host . '`，实际 `' . $have . '`，可能被重定向或拦截。'];
            }

            usleep(400000);
        }

        unset($agent_core, $payload_data, $url, $want_host, $attempt, $error, $state, $landed, $have);
        return $result;
    }

    /**
     * 记下本次取到的真实 document.title，连同页面 url 一起缓存
     *
     * @param array  $payload_data
     * @param string $url
     * @param string $doc_title
     *
     * @return void
     */
    private function rememberDocTitle(array $payload_data, string $url, string $doc_title): void
    {
        $session_id = $payload_data['session_id'];
        $target_id  = $payload_data['params']['target_id'] ?? '';

        if ('' === $target_id) {
            $target_id = $this->curr_id[$session_id];
        }

        if ('' !== $target_id && isset($this->tab_list[$session_id][$target_id])) {
            $this->tab_list[$session_id][$target_id]['doc_title']     = $doc_title;
            $this->tab_list[$session_id][$target_id]['doc_title_url'] = $url;
        }

        unset($payload_data, $url, $doc_title, $session_id, $target_id);
    }
}