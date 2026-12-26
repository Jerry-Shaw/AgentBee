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

namespace modules\agent_core;

use modules\agent_core\lib\context;
use modules\agent_core\lib\utils;
use Nervsys\Core\Factory;
use Nervsys\Core\Mgr\SocketMgr;
use Nervsys\Core\Reflect;
use Nervsys\Core\System;

final class core extends Factory
{
    use System;

    public utils     $utils;
    public context   $context;
    public SocketMgr $socketMgr;

    public array $llm_tools       = [];
    public array $agent_tools     = [];
    public array $curr_message_id = [];

    /**
     * Initialize core components.
     *
     * @param bool $reload
     *
     * @return void
     * @throws \ReflectionException
     */
    public function initCore(bool $reload = false): void
    {
        $this->init();

        $this->utils     = utils::new();
        $this->context   = context::new();
        $this->socketMgr = SocketMgr::new(WORKER_MAIN);

        $this->utils->config->get(true, $reload);
        $this->context->setApiType($this->utils->config->agent_config['agent_llm']['api_type']);
    }

    /**
     * @param string $type
     * @param string $session_id
     * @param string $worker_name
     * @param array  $llm_params
     *
     * @return int
     * @throws \ReflectionException
     */
    public function getMaxTokens(string $type, string $session_id, string $worker_name, array $llm_params = []): int
    {
        $llm_tools = [] !== $this->llm_tools ? $this->llm_tools : [];

        if (isset($llm_tools['tools']) && [] !== $llm_tools['tools']) {
            $llm_tools['tools'] = $this->context->formatTools($llm_tools['tools']);
            $llm_tools['tools'] = $this->context->buildTools($llm_tools['tools']);
        }

        $history = $this->context->getHistory($session_id, $worker_name, false);

        $params_tokens    = $this->calcTokenValue($llm_params + $llm_tools);
        $params_tokens    += [] !== $llm_tools ? 64 : 0;
        $history_tokens   = $this->calcTokenValue($history);
        $message_overhead = count($history) * 8;

        $raw_inputs = $params_tokens + $history_tokens + $message_overhead;
        $inputs     = (int)ceil($raw_inputs * 1.05) + 64;
        $capacity   = $this->utils->config->agent_config['agent_llm']['model_ctx'] ?? 131072;
        $remaining  = (int)($capacity - $inputs);

        unset($type, $session_id, $worker_name, $llm_params, $llm_tools, $history, $params_tokens, $history_tokens, $message_overhead, $raw_inputs, $inputs, $capacity);
        return $remaining;
    }

    /**
     * @return void
     */
    public function resetSkills(): void
    {
        $this->agent_tools = [];
        $this->llm_tools   = [];
    }

    /**
     * @param array $fetched_skills
     *
     * @return void
     * @throws \ReflectionException
     */
    public function addSkills(array $fetched_skills): void
    {
        $skill_metadata = [];

        foreach ($fetched_skills as $skill) {
            try {
                $skill['meta'] = $this->context->formatTools($skill['meta']);

                $this->agent_tools[$skill['name']] = ($skill['class'])::new();

                $skill_metadata = array_merge($skill_metadata, $skill['meta']);
            } catch (\Throwable $throwable) {
                $this->error->exceptionHandler($throwable, false, false);
                unset($throwable);
            }
        }

        if ([] !== $skill_metadata) {
            $this->llm_tools['tools']               = array_merge($this->llm_tools['tools'] ?? [], $skill_metadata);
            $this->llm_tools['tool_choice']         = 'auto';
            $this->llm_tools['parallel_tool_calls'] = true;
        }

        unset($fetched_skills, $skill_metadata, $skill);
    }

    /**
     * @param string $call_id
     * @param string $call_name
     * @param array  $tool_call_args
     *
     * @return array
     * @throws \ReflectionException
     */
    public function execTools(string $call_id, string $call_name, array $tool_call_args): array
    {
        $this->IOData->src_cmd   = $call_name;
        $this->IOData->src_input = $tool_call_args;

        [$module_name, $method_name] = explode('-', $call_name);

        $fn_params   = Reflect::getCallable([$this->agent_tools[$module_name], $method_name])->getParameters();
        $fn_args     = Factory::buildArgs($fn_params, $tool_call_args);
        $tool_result = $this->agent_tools[$module_name]->$method_name(...$fn_args);
        $call_result = json_encode($tool_result, JSON_FORMAT);

        if (false === $call_result) {
            throw new \RuntimeException(json_last_error_msg());
        }

        $this->IOData->src_cmd   = '';
        $this->IOData->src_input = [];

        $results = [
            'id'      => $call_id,
            'name'    => $call_name,
            'content' => $call_result
        ];

        unset($call_id, $call_name, $tool_call_args, $module_name, $method_name, $fn_params, $fn_args, $tool_result, $call_result);
        return $results;
    }

    /**
     * @param string $socket_id
     * @param string $session_id
     *
     * @return void
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function sendClose(string $socket_id, string $session_id): void
    {
        $message = [
            'type'      => 'close',
            'sessionId' => $session_id,
            'messageId' => $this->curr_message_id[$session_id]
        ];

        $buffers = ['create_id' => (int)(microtime(true) * 1000000)] + $message;
        $this->socketMgr->sendMessage($socket_id, $this->socketMgr->wsEncode(json_encode($buffers, JSON_FORMAT)));

        unset($socket_id, $session_id, $message, $buffers);
    }

    /**
     * @param array $message
     * @param array $to_sockets
     *
     * @return void
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function sendMessage(array $message, array $to_sockets = []): void
    {
        if (!isset($message['type'])) {
            $this->utils->debug('System', 'Missing type (' . json_encode($message, JSON_FORMAT) . ')', 'debug');
            return;
        }

        if ([] === $to_sockets) {
            $to_sockets = $this->utils->socket_session;
        }

        if ([] === $to_sockets) {
            $this->utils->message_buffers[] = $message;
            $this->utils->debug('System', 'No client online, message queued in buffer for next delivery.', 'debug');
            return;
        }

        $buffers = ['create_id' => (int)(microtime(true) * 1000000)] + $message;

        foreach ($to_sockets as $socket_id => $socket_status) {
            if ('ready' !== $socket_status) {
                continue;
            }

            if (!$this->socketMgr->sendMessage($socket_id, $this->socketMgr->wsEncode(json_encode($buffers, JSON_FORMAT)))) {
                $this->utils->debug('System', 'Failed to send message to #' . $socket_id, 'debug');
            }
        }

        unset($message, $to_sockets, $buffers, $socket_id, $socket_status);
    }

    /**
     * @param array  $message
     * @param string $data_url
     * @param string $image_prompt
     *
     * @return void
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function sendImageMessage(array $message, string $data_url, string $image_prompt = ''): void
    {
        $message['type']   = 'image';
        $message['data']   = $data_url;
        $message['prompt'] = $image_prompt;

        $this->sendMessage($message);
        unset($message, $data_url, $image_prompt);
    }

    /**
     * @param mixed $value
     *
     * @return int
     */
    private function calcTokenValue(mixed $value): int
    {
        if (is_array($value)) {
            if ('image' === ($value['type'] ?? '') && isset($value['content']) && is_string($value['content'])) {
                return $this->calcImageTokens($value['content']);
            }

            $tokens = 2 + count($value);

            foreach ($value as $key => $item) {
                $tokens += (is_string($key) ? $this->calcTextTokens($key) : 0) + $this->calcTokenValue($item);
            }

            unset($key, $item);
            return $tokens;
        }

        if (is_string($value)) {
            $tokens = $this->calcTextTokens($value);
        } elseif (is_int($value) || is_float($value)) {
            $tokens = 3;
        } else {
            $tokens = 2;
        }

        unset($value);
        return $tokens;
    }

    /**
     * @param string $text
     *
     * @return int
     */
    private function calcTextTokens(string $text): int
    {
        if ('' === $text) {
            return 0;
        }

        $cjk = preg_match_all('/[\p{Han}\p{Hiragana}\p{Katakana}\p{Hangul}]/u', $text);

        if (false === $cjk) {
            return (int)ceil(strlen($text) / 2);
        }

        $len   = mb_strlen($text, 'UTF-8');
        $wide  = preg_match_all('/[\x{3000}-\x{303F}\x{FF00}-\x{FFEF}]/u', $text);
        $wide  = false !== $wide ? $wide : 0;
        $emoji = preg_match_all('/\p{Extended_Pictographic}/u', $text);
        $emoji = false !== $emoji ? $emoji : 0;
        $punct = preg_match_all('/[!-\/:-@\[-`{-~]/', $text);
        $punct = false !== $punct ? $punct : 0;
        $other = max(0, $len - $cjk - $wide - $emoji - $punct);

        $tokens = (int)ceil($cjk * 1.35 + $wide * 1.0 + $emoji * 2.5 + $punct * 0.75 + $other * 0.25);

        unset($text, $cjk, $len, $wide, $emoji, $punct, $other);
        return $tokens;
    }

    /**
     * @param string $image
     *
     * @return int
     */
    private function calcImageTokens(string $image): int
    {
        $comma = strpos($image, ',');

        if (false === $comma || !str_starts_with($image, 'data:image/')) {
            return 2048;
        }

        $header = base64_decode(substr($image, $comma + 1, 262144), true);
        $size   = false !== $header ? getimagesizefromstring($header) : false;

        if (false === $size || 0 >= $size[0] || 0 >= $size[1]) {
            return 2048;
        }

        $patches = (int)ceil($size[0] / 28) * (int)ceil($size[1] / 28);
        $tokens  = (int)max(258, $patches);

        unset($image, $comma, $header, $size, $patches);
        return $tokens;
    }
}