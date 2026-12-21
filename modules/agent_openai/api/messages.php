<?php

/**
 * Agent Anthropic Messages module for AgentBee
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

namespace modules\agent_openai\api;

use modules\agent_openai\lib\stream;

class messages extends stream
{
    public array $tool_calls = [];

    public int    $same_calls = 0;
    public string $call_hash  = '';

    public string $reason_content    = '';
    public string $assistant_content = '';

    public string $message_type  = 'content';
    public string $finish_reason = 'undefined';

    /**
     * @param array $events
     *
     * @return array
     */
    public function build(array $events): array
    {
        $messages = [];

        foreach ($events as $event) {
            $contents = [];

            switch ($event['role']) {
                case 'user':
                    if ([] === $event['contents']) {
                        break;
                    }

                    foreach ($event['contents'] as $content) {
                        switch ($content['type']) {
                            case 'text':
                                $contents[] = ['type' => 'text', 'text' => $content['content']];
                                break;

                            case 'image':
                                if (!str_contains($content['content'], ';base64,')) {
                                    break;
                                }

                                [$mime_type, $img_base64] = explode(',', $content['content'], 2);

                                $contents[] = [
                                    'type'   => 'image',
                                    'source' => [
                                        'type'       => 'base64',
                                        'media_type' => substr($mime_type, 5, -7),
                                        'data'       => $img_base64,
                                    ],
                                ];
                                break;
                        }
                    }

                    $messages[] = [
                        'role'    => 'user',
                        'content' => 1 === count($contents) && 'text' === $contents[0]['type']
                            ? $contents[0]['text']
                            : $contents
                    ];
                    break;

                case 'assistant':
                    if (isset($event['content']) && '' !== $event['content']) {
                        $contents[] = ['type' => 'text', 'text' => $event['content']];
                    }

                    if (isset($event['reasoning_content']) && '' !== $event['reasoning_content']) {
                        $contents[] = [
                            'type'     => 'thinking',
                            'thinking' => $event['reasoning_content'],
                        ];
                    }

                    if (isset($event['tool_calls']) && [] !== $event['tool_calls']) {
                        $contents[] = [
                            'type'  => 'tool_use',
                            'id'    => $event['tool_calls']['id'],
                            'name'  => $event['tool_calls']['name'],
                            'input' => json_decode($event['tool_calls']['arguments'], true) ?: [],
                        ];
                    }

                    $messages[] = [
                        'role'    => 'assistant',
                        'content' => $contents,
                    ];
                    break;

                case 'tool':
                    $messages[] = [
                        'role'    => 'user',
                        'content' => [
                            [
                                'type'        => 'tool_result',
                                'tool_use_id' => $event['id'],
                                'content'     => $event['content'],
                            ],
                        ],
                    ];
                    break;
            }
        }

        unset($events, $event, $contents, $content, $mime_type, $img_base64);
        return $messages;
    }

    /**
     * @param array $tools
     *
     * @return array
     */
    public function buildTools(array $tools): array
    {
        return array_map(
            function (array $tool): array
            {
                $result = [
                    'name'        => $tool['name'],
                    'description' => $tool['description'],
                ];

                if (isset($tool['parameters'])) {
                    $result['input_schema'] = $tool['parameters'];
                }

                return $result;
            },
            $tools
        );
    }

    /**
     * @param array $tools
     *
     * @return array
     */
    public function formatTools(array $tools): array
    {
        $normalized = [];

        foreach ($tools as $tool) {
            $definition = [
                'type'        => 'function',
                'name'        => $tool['name'],
                'description' => $tool['description'],
            ];

            if (isset($tool['input_schema']) && [] !== $tool['input_schema']) {
                $definition['parameters'] = $tool['input_schema'];
            }

            $normalized[] = $definition;
        }

        unset($tools, $tool, $definition);
        return $normalized;
    }

    /**
     * @param string $key
     * @param array  $data
     * @param bool   $finished
     * @param array  $metadata
     *
     * @return void
     */
    public function streamHandler(string $key, array $data, bool $finished, array $metadata): void
    {
        if (!$finished) {
            $this->handleChunk($data, $metadata);
            return;
        }

        if (isset($data['error'])) {
            $this->tool_calls    = [];
            $this->finish_reason = 'error';
            $this->output('end', 'error', $metadata, ['message' => $data['error']]);
            return;
        }

        if (isset($data['status']) && 'aborted' === $data['status']) {
            $this->tool_calls    = [];
            $this->finish_reason = 'abort';
            $this->output('end', 'abort', $metadata, ['message' => '已停止生成']);
            return;
        }

        $this->finishStream($metadata);

        $this->tool_calls        = [];
        $this->reason_content    = '';
        $this->assistant_content = '';
        $this->message_type      = 'content';
        $this->finish_reason     = 'undefined';

        unset($key, $data, $finished, $metadata);
    }

    /**
     * @param array $chunk
     * @param array $metadata
     *
     * @return void
     */
    private function handleChunk(array $chunk, array $metadata): void
    {
        switch ($chunk['type']) {
            case 'message_start':
                break;

            case 'message_delta':
                if (isset($chunk['delta']['stop_reason'])) {
                    $this->finish_reason = match ($chunk['delta']['stop_reason']) {
                        'end_turn', 'stop_sequence' => 'stop',
                        'max_tokens' => 'length',
                        'tool_use' => 'tool_calls',
                        default => 'undefined',
                    };
                }
                break;

            case 'content_block_start':
                $block = $chunk['content_block'] ?? [];
                $index = $chunk['index'] ?? 0;

                if ('tool_use' === ($block['type'] ?? '')) {
                    $tool_chunk = [
                        'id'        => $block['id'] ?? '',
                        'type'      => 'function',
                        'name'      => $block['name'] ?? '',
                        'arguments' => ''
                    ];
                    $this->mergeToolCallChunk((string)$index, $tool_chunk);
                } elseif ('thinking' === ($block['type'] ?? '')) {
                    $this->message_type = 'think';
                }
                break;

            case 'content_block_delta':
                $delta = $chunk['delta'] ?? [];
                $index = (string)($chunk['index'] ?? 0);

                if (isset($delta['type'])) {
                    switch ($delta['type']) {
                        case 'text_delta':
                            if (isset($delta['text']) && '' !== $delta['text']) {
                                if ('content' === $this->message_type) {
                                    $this->assistant_content .= $delta['text'];
                                } elseif ('think' === $this->message_type) {
                                    $this->reason_content .= $delta['text'];
                                }

                                $this->output('stream', $this->message_type, $metadata, $delta['text']);
                            }
                            break;

                        case 'thinking_delta':
                            if (isset($delta['thinking']) && '' !== $delta['thinking']) {
                                if ($this->core->utils->config->agent_config['agent_llm']['keep_reasons'] ?? false) {
                                    $this->reason_content .= $delta['thinking'];
                                }

                                $this->output('stream', 'think', $metadata, $delta['thinking']);
                            }
                            break;

                        case 'input_json_delta':
                            if (isset($delta['partial_json']) && '' !== $delta['partial_json']) {
                                $tool_chunk = ['arguments' => $delta['partial_json'],];

                                $this->mergeToolCallChunk($index, $tool_chunk);
                            }
                            break;
                    }
                }
                break;

            case 'content_block_stop':
                break;

            case 'message_stop':
                break;

            case 'error':
                $this->finish_reason = 'error';
                $this->output('end', 'error', $metadata, $chunk['error'] ?? ['message' => 'Unknown error']);
                break;
        }

        unset($chunk, $metadata);
    }

    /**
     * @param array $metadata
     *
     * @return void
     */
    private function finishStream(array $metadata): void
    {
        if ('stop' === $this->finish_reason && [] !== $this->tool_calls) {
            $this->finish_reason = 'tool_calls';
        }

        switch ($this->finish_reason) {
            case 'stop':
                if ('' !== $this->assistant_content || '' !== $this->reason_content) {
                    $this->output('context', 'addAssistantMessage', $metadata, $this->buildAssistantEvent());
                }

                if ('' !== $this->assistant_content) {
                    $this->output('memory', 'save', $metadata, $this->assistant_content);
                }

                $this->output('end', 'end', $metadata, $this->assistant_content);
                break;

            case 'length':
                $this->output('context', 'addAssistantMessage', $metadata, $this->buildAssistantEvent());
                $this->output('context', 'addUserMessage', $metadata, [
                    'role'    => 'user',
                    'content' => [[
                        'type'    => 'text',
                        'content' => '' !== $this->assistant_content ? '[续写] 紧接末尾，直接续写，不重复。' : '[续写] 直接输出最终内容。',
                    ]],
                ]);

                if ('' !== $this->assistant_content) {
                    $this->output('memory', 'save', $metadata, $this->assistant_content);
                }

                $this->output('end', 'length', $metadata, '[系统提示] 内容过长被截断。');
                break;

            case 'tool_calls':
                $error_args    = 0;
                $error_names   = 0;
                $error_calls   = 0;
                $tool_calls    = [];
                $handler_calls = [];

                foreach ($this->tool_calls as $fn_call) {
                    if (!str_contains($fn_call['name'], '-')) {
                        ++$error_names;
                        continue;
                    }

                    if ('' === $fn_call['arguments']) {
                        ++$error_args;
                        continue;
                    }

                    if ($this->tooManySameCalls($fn_call['name'], $fn_call['arguments'])) {
                        $this->output('context', 'addUserMessage', $metadata, [
                            'role'    => 'user',
                            'content' => [[
                                'type'    => 'text',
                                'content' => '[系统提醒] 立即停止用相同参数重复调用`' . $fn_call['name'] . '`。重新审查需求，调整计划后再继续。',
                            ]],
                        ]);
                        break;
                    }

                    $tool_args = json_decode($fn_call['arguments'], true);

                    if (!is_array($tool_args)) {
                        ++$error_args;
                        continue;
                    }

                    $tool_call = [
                        'id'        => $fn_call['id'],
                        'type'      => $fn_call['type'],
                        'name'      => $fn_call['name'],
                        'arguments' => $fn_call['arguments'],
                    ];

                    try {
                        $exec_result = $this->core->execTools($fn_call['id'], $fn_call['name'], $tool_args);
                        $result_data = json_decode($exec_result['content'], true);

                        if (!isset($result_data['handler'])) {
                            // Sync tool calls
                            $tool_calls[$fn_call['id']] = [
                                'tools'   => $tool_call,
                                'results' => [
                                    'id'      => $exec_result['id'],
                                    'content' => $exec_result['content']
                                ]
                            ];
                        } else {
                            // Async tool calls
                            $result_data['session_id']   = $metadata['sessionId'];
                            $result_data['process_name'] = $metadata['workerName'];

                            $handler_calls[] = [
                                'tool_calls'   => [
                                    'id'             => $fn_call['id'],
                                    'type'           => $fn_call['type'],
                                    'name'           => $fn_call['name'],
                                    'arguments'      => $fn_call['arguments'],
                                    'content'        => $this->assistant_content,
                                    'reason_content' => $this->reason_content
                                ],
                                'handler_args' => $result_data,
                            ];
                        }
                    } catch (\Throwable $throwable) {
                        // Tool calls with errors
                        $tool_calls[$fn_call['id']] = [
                            'tools'   => $tool_call,
                            'results' => [
                                'id'      => $fn_call['id'],
                                'content' => $throwable->getMessage()
                            ]
                        ];

                        unset($throwable);
                        ++$error_calls;
                        continue;
                    }
                }

                // Process sync tool calls and tool results
                if ([] !== $tool_calls) {
                    foreach ($tool_calls as $tool_call) {
                        // Stream
                        $this->output('stream', 'tool_calls', $metadata, [
                            'id'        => $tool_call['tools']['id'],
                            'name'      => $tool_call['tools']['name'],
                            'arguments' => $tool_call['tools']['arguments']
                        ]);
                        $this->output('stream', 'tool_result', $metadata, [
                            'id'      => $tool_call['results']['id'],
                            'name'    => $tool_call['tools']['name'],
                            'content' => $tool_call['results']['content']
                        ]);

                        // Context history
                        $this->output('context', 'addToolCalls', $metadata, $this->buildToolEvent($tool_call['tools']));
                        $this->output('context', 'addToolResults', $metadata, $tool_call['results']);

                        // Save chat history
                        $this->output('memory', 'saveToolCalls', $metadata, [
                            'tools'          => [
                                'id'        => $tool_call['tools']['id'],
                                'name'      => $tool_call['tools']['name'],
                                'arguments' => $tool_call['tools']['arguments']
                            ],
                            'results'        => [
                                'id'      => $tool_call['results']['id'],
                                'name'    => $tool_call['tools']['name'],
                                'content' => $tool_call['results']['content']
                            ],
                            'content'        => $this->assistant_content,
                            'reason_content' => $this->reason_content
                        ]);

                        // Empty assistant content and reasoning content after saving once
                        $this->assistant_content = '';
                        $this->reason_content    = '';
                    }
                }

                // Process async calls (Forward to main process)
                if ([] !== $handler_calls) {
                    $this->output('toolCalls', 'callHandler', $metadata, $handler_calls);
                }

                $error_types = [];

                if (0 < $error_args) {
                    $error_types['argv'] = '部分工具调用参数缺失';
                }

                if (0 < $error_names) {
                    $error_types['name'] = '部分工具调用名称错误';
                }

                if (0 < $error_calls) {
                    $error_types['error'] = '部分工具调用失败';
                }

                if ([] !== $error_types) {
                    $this->output('context', 'addUserMessage', $metadata, [
                        'role'    => 'user',
                        'content' => [[
                            'type'    => 'text',
                            'content' => '[系统提示] ' . implode('，', $error_types) . '，已自动过滤。请核对工具并补全参数后重新调用。',
                        ]],
                    ]);
                }

                $this->output('end', 'tools', $metadata);

                unset($error_args, $error_names, $error_calls, $tool_calls, $handler_calls, $fn_call, $tool_args, $tool_call, $exec_result, $result_data, $error_types);
                break;

            case 'content_filter':
                $this->output('end', 'error', $metadata, ['message' => '[系统提示] 内容被安全策略过滤，已终止生成。']);
                $this->finish_reason = 'error';
                break;

            case 'undefined':
                if ([] !== $this->tool_calls) {
                    $this->output('context', 'addUserMessage', $metadata, [
                        'role'    => 'user',
                        'content' => [[
                            'type'    => 'text',
                            'content' => '[系统提示] 生成中断，未收到结束信号，工具调用已丢弃。请重新调用并确保参数完整。',
                        ]],
                    ]);
                }

                $this->output('end', 'error', $metadata, ['message' => '[系统提示] 生成异常中断。']);
                $this->finish_reason = 'error';
                break;

            default:
                $this->output('end', 'error', $metadata, ['message' => '[系统提示] 未知的结束原因（' . $this->finish_reason . '），已终止生成。']);
                $this->finish_reason = 'error';
                break;
        }

        unset($metadata);
    }

    /**
     * @return array
     */
    private function buildAssistantEvent(): array
    {
        $event = ['content' => $this->assistant_content];

        if ('' !== $this->reason_content) {
            $event['reasoning_content'] = $this->reason_content;
        }

        return $event;
    }

    /**
     * @param array $tool_calls
     *
     * @return array
     */
    private function buildToolEvent(array $tool_calls): array
    {
        $event = [
            'content'    => $this->assistant_content,
            'tool_calls' => $tool_calls
        ];

        if ('' !== $this->reason_content) {
            $event['reasoning_content'] = $this->reason_content;
        }

        unset($tool_calls);
        return $event;
    }

    /**
     * @param string $call_name
     * @param string $call_argv
     *
     * @return bool
     */
    private function tooManySameCalls(string $call_name, string $call_argv): bool
    {
        $call_hash = hash('md5', $call_name . $call_argv);

        if ($this->call_hash !== $call_hash) {
            $this->call_hash  = $call_hash;
            $this->same_calls = 0;
        } else {
            ++$this->same_calls;
        }

        unset($call_name, $call_argv, $call_hash);
        return 3 <= $this->same_calls;
    }

    /**
     * @param string $index
     * @param array  $chunk
     *
     * @return void
     */
    private function mergeToolCallChunk(string $index, array $chunk): void
    {
        if (!isset($this->tool_calls[$index])) {
            $this->tool_calls[$index] = [
                'id'        => '',
                'type'      => '',
                'name'      => '',
                'arguments' => '',
            ];
        }

        if (isset($chunk['id']) && '' !== $chunk['id']) {
            $this->tool_calls[$index]['id'] = $chunk['id'];
        }

        if (isset($chunk['type']) && '' !== $chunk['type']) {
            $this->tool_calls[$index]['type'] = $chunk['type'];
        }

        if (isset($chunk['name']) && '' !== $chunk['name']) {
            $this->tool_calls[$index]['name'] = $chunk['name'];
        }

        if (isset($chunk['arguments'])) {
            $this->tool_calls[$index]['arguments'] .= $chunk['arguments'];
        }

        unset($index, $chunk);
    }
}