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

use Nervsys\Core\Factory;

class go extends Factory
{
    /**
     * @param string $url
     * @param bool   $headless
     * @param bool   $new_tab
     * @param string $mode
     * @param string $selector
     * @param int    $max_chars
     * @param string $wait_selector
     * @param string $wait_text
     * @param bool   $wait_visible
     * @param int    $timeout
     *
     * @return array
     */
    public function open(
        string $url = '',
        bool   $headless = true,
        bool   $new_tab = false,
        string $mode = 'text',
        string $selector = '',
        int    $max_chars = 0,
        string $wait_selector = '',
        string $wait_text = '',
        bool   $wait_visible = false,
        int    $timeout = 0
    ): array
    {
        if (!in_array($mode, ['text', 'html', 'links'], true)) {
            $mode = 'text';
        }

        return [
            'action'  => __FUNCTION__,
            'params'  => [
                'url'           => $url,
                'headless'      => $headless,
                'new_tab'       => $new_tab,
                'mode'          => $mode,
                'selector'      => $selector,
                'max_chars'     => $max_chars,
                'wait_selector' => $wait_selector,
                'wait_text'     => $wait_text,
                'wait_visible'  => $wait_visible,
                'timeout'       => $timeout,
            ],
            'handler' => handler::class,
        ];
    }

    /**
     * @param string $selector
     * @param string $mode
     * @param int    $max_chars
     * @param string $wait_selector
     * @param string $wait_text
     * @param bool   $wait_visible
     * @param int    $timeout
     *
     * @return array
     */
    public function read(
        string $selector = '',
        string $mode = 'text',
        int    $max_chars = 0,
        string $wait_selector = '',
        string $wait_text = '',
        bool   $wait_visible = false,
        int    $timeout = 0
    ): array
    {
        if (!in_array($mode, ['text', 'html', 'links'], true)) {
            $mode = 'text';
        }

        return [
            'action'  => __FUNCTION__,
            'params'  => [
                'selector'      => $selector,
                'mode'          => $mode,
                'max_chars'     => $max_chars,
                'wait_selector' => $wait_selector,
                'wait_text'     => $wait_text,
                'wait_visible'  => $wait_visible,
                'timeout'       => $timeout,
            ],
            'handler' => handler::class,
        ];
    }

    /**
     * @param string $selector
     * @param string $wait_selector
     * @param string $wait_text
     * @param string $wait_url
     * @param bool   $wait_visible
     * @param int    $max_chars
     * @param int    $timeout
     * @param int    $ready_timeout
     *
     * @return array
     */
    public function click(
        string $selector,
        string $wait_selector = '',
        string $wait_text = '',
        string $wait_url = '',
        bool   $wait_visible = false,
        int    $max_chars = 0,
        int    $timeout = 0,
        int    $ready_timeout = 0
    ): array
    {
        return [
            'action'  => __FUNCTION__,
            'params'  => [
                'selector'      => $selector,
                'wait_selector' => $wait_selector,
                'wait_text'     => $wait_text,
                'wait_url'      => $wait_url,
                'wait_visible'  => $wait_visible,
                'max_chars'     => $max_chars,
                'timeout'       => $timeout,
                'ready_timeout' => $ready_timeout,
            ],
            'handler' => handler::class,
        ];
    }

    /**
     * @param string $selector
     * @param string $text
     * @param bool   $submit
     * @param bool   $verify
     * @param string $form
     * @param string $wait_selector
     * @param string $wait_text
     * @param int    $timeout
     * @param int    $ready_timeout
     *
     * @return array
     */
    public function fill(
        string $selector,
        string $text,
        bool   $submit = false,
        bool   $verify = true,
        string $form = 'form',
        string $wait_selector = '',
        string $wait_text = '',
        int    $timeout = 0,
        int    $ready_timeout = 0
    ): array
    {
        return [
            'action'  => __FUNCTION__,
            'params'  => [
                'selector'      => $selector,
                'text'          => $text,
                'submit'        => $submit,
                'verify'        => $verify,
                'form'          => $form,
                'wait_selector' => $wait_selector,
                'wait_text'     => $wait_text,
                'timeout'       => $timeout,
                'ready_timeout' => $ready_timeout,
            ],
            'handler' => handler::class,
        ];
    }

    /**
     * @param string $action
     * @param string $selector
     * @param string $script
     * @param bool   $return_by_value
     * @param string $key
     * @param array  $modifiers
     * @param string $event_type
     * @param string $url
     * @param string $filename
     * @param string $format
     * @param int    $quality
     * @param bool   $to_context
     * @param string $attribute
     * @param string $value
     * @param int    $timeout
     *
     * @return array
     */
    public function act(
        string $action,
        string $selector = '',
        string $script = '',
        bool   $return_by_value = true,
        string $key = '',
        array  $modifiers = [],
        string $event_type = '',
        string $url = '',
        string $filename = '',
        string $format = 'jpg',
        int    $quality = 80,
        bool   $to_context = true,
        string $attribute = '',
        string $value = '',
        int    $timeout = 0
    ): array
    {
        if (!in_array($format, ['jpg', 'png'], true)) {
            $format = 'jpg';
        }

        if ('' !== $event_type && !in_array($event_type, ['rawKeyDown', 'keyDown', 'char', 'keyUp'], true)) {
            $event_type = 'keyDown';
        }

        return [
            'action'  => __FUNCTION__,
            'params'  => [
                'action'          => $action,
                'selector'        => $selector,
                'script'          => $script,
                'return_by_value' => $return_by_value,
                'key'             => $key,
                'modifiers'       => $modifiers,
                'event_type'      => $event_type,
                'url'             => $url,
                'filename'        => $filename,
                'format'          => $format,
                'quality'         => $quality,
                'to_context'      => $to_context,
                'attribute'       => $attribute,
                'value'           => $value,
                'timeout'         => $timeout,
            ],
            'handler' => handler::class,
        ];
    }

    /**
     * @param array $items
     * @param int   $timeout
     *
     * @return array
     */
    public function find(array $items, int $timeout = 0): array
    {
        return [
            'action'  => __FUNCTION__,
            'params'  => ['items' => $items, 'timeout' => $timeout],
            'handler' => handler::class,
        ];
    }

    /**
     * @param string $new
     * @param string $switch_to
     * @param string $close
     *
     * @return array
     */
    public function tabs(string $new = '', string $switch_to = '', string $close = ''): array
    {
        return [
            'action'  => __FUNCTION__,
            'params'  => ['new' => $new, 'switch_to' => $switch_to, 'close' => $close],
            'handler' => handler::class,
        ];
    }

    /**
     * @param string $selector
     * @param string $text
     * @param string $url
     * @param bool   $visible
     * @param bool   $load
     * @param int    $timeout
     *
     * @return array
     */
    public function waitFor(
        string $selector = '',
        string $text = '',
        string $url = '',
        bool   $visible = false,
        bool   $load = false,
        int    $timeout = 0
    ): array
    {
        return [
            'action'  => __FUNCTION__,
            'params'  => [
                'selector' => $selector,
                'text'     => $text,
                'url'      => $url,
                'visible'  => $visible,
                'load'     => $load,
                'timeout'  => $timeout,
            ],
            'handler' => handler::class,
        ];
    }

    /**
     * @param array $steps
     * @param bool  $stop_on_error
     *
     * @return array
     */
    public function steps(array $steps, bool $stop_on_error = true): array
    {
        return [
            'action'  => __FUNCTION__,
            'params'  => ['steps' => $steps, 'stop_on_error' => $stop_on_error],
            'handler' => handler::class,
        ];
    }

    /**
     * @return array
     */
    public function close(): array
    {
        return [
            'action'  => __FUNCTION__,
            'params'  => [],
            'handler' => handler::class,
        ];
    }
}