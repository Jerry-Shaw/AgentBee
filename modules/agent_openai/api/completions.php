<?php

/**
 * Agent OpenAI completions module for AgentBee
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

class completions extends stream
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
                                $contents[] = ['type' => 'image_url', 'image_url' => ['url' => $content['content']]];
                                break;
                        }
                    }

                    $messages[] = ['role' => 'user', 'content' => $contents];
                    break;

                case 'assistant':
                    $contents['content'] = $event['content'] ?? '';

                    if (isset($event['reasoning_content']) && '' !== $event['reasoning_content']) {
                        $contents['reasoning_content'] = $event['reasoning_content'];
                    }

                    if (isset($event['tool_calls']) && [] !== $event['tool_calls']) {
                        $contents['tool_calls'][] = [
                            'id'       => $event['tool_calls']['id'],
                            'type'     => $event['tool_calls']['type'],
                            'function' => ['name' => $event['tool_calls']['name'], 'arguments' => $event['tool_calls']['arguments']],
                        ];
                    }

                    $messages[] = ['role' => 'assistant'] + $contents;
                    break;

                case 'tool':
                    $messages[] = [
                        'role'         => 'tool',
                        'tool_call_id' => $event['id'],
                        'content'      => $event['content']
                    ];
                    break;
            }
        }

        unset($events, $event, $contents, $content);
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
                $function = [
                    'name'        => $tool['name'],
                    'description' => $tool['description'],
                ];

                if (isset($tool['parameters'])) {
                    $function['parameters'] = $tool['parameters'];
                }

                return [
                    'type'     => $tool['type'],
                    'function' => $function,
                ];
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
                'type'        => $tool['type'] ?? 'function',
                'name'        => $tool['function']['name'],
                'description' => $tool['function']['description']
            ];

            if (isset($tool['function']['parameters']) && [] !== $tool['function']['parameters']) {
                $definition['parameters'] = $tool['function']['parameters'];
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
            $this->output('end', 'error', $metadata, $data['error']);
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
        if (isset($chunk['choices'][0]['finish_reason']) && is_string($chunk['choices'][0]['finish_reason'])) {
            $this->finish_reason = $chunk['choices'][0]['finish_reason'];
        }

        $delta = $chunk['choices'][0]['delta'] ?? [];

        if (isset($delta['content']) && '' !== $delta['content']) {
            if ('<|channel>' === $delta['content']) {
                $this->message_type = 'think';
            } elseif ('<channel|>' === $delta['content']) {
                $this->message_type = 'content';
            } elseif ('content' === $this->message_type || 'thought' !== $delta['content'] || '' !== $this->reason_content) {
                if ('content' === $this->message_type) {
                    $this->assistant_content .= $delta['content'];
                } elseif ('think' === $this->message_type) {
                    $this->reason_content .= $delta['content'];
                }
            }

            $this->output('stream', $this->message_type, $metadata, $delta['content']);
        }

        if (isset($delta['reasoning_content']) && '' !== $delta['reasoning_content']) {
            if ($this->core->utils->config->agent_config['agent_llm']['keep_reasons'] ?? false) {
                $this->reason_content .= $delta['reasoning_content'];
            }

            $this->output('stream', 'think', $metadata, $delta['reasoning_content']);
        }

        if (isset($delta['tool_calls']) && [] !== $delta['tool_calls']) {
            foreach ($delta['tool_calls'] as $index => $tool_chunk) {
                $this->mergeToolCallChunk($index, $tool_chunk);
            }
        }

        unset($chunk, $metadata, $delta, $index, $tool_chunk);
    }

    /**
     * @param array $metadata
     *
     * @return void
     */
    private function finishStream(array $metadata): void
    {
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
                    if (!str_contains($fn_call['function']['name'], '-')) {
                        ++$error_names;
                        continue;
                    }

                    if ('' === $fn_call['function']['arguments']) {
                        ++$error_args;
                        continue;
                    }

                    if ($this->tooManySameCalls($fn_call['function']['name'], $fn_call['function']['arguments'])) {
                        $this->output('context', 'addUserMessage', $metadata, [
                            'role'    => 'user',
                            'content' => [[
                                'type'    => 'text',
                                'content' => '[系统提醒] 立即停止用相同参数重复调用`' . $fn_call['function']['name'] . '`。重新审查需求，调整计划后再继续。',
                            ]],
                        ]);
                        break;
                    }

                    $tool_args = json_decode($fn_call['function']['arguments'], true);

                    if (!is_array($tool_args)) {
                        ++$error_args;
                        continue;
                    }

                    $tool_call = [
                        'id'       => $fn_call['id'],
                        'type'     => $fn_call['type'],
                        'function' => [
                            'name'      => $fn_call['function']['name'],
                            'arguments' => $fn_call['function']['arguments'],
                        ],
                    ];

                    try {
                        $exec_result = $this->core->execTools($fn_call['id'], $fn_call['function']['name'], $tool_args);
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
                                    'name'           => $fn_call['function']['name'],
                                    'arguments'      => $fn_call['function']['arguments'],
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
                            'name'      => $tool_call['tools']['function']['name'],
                            'arguments' => $tool_call['tools']['function']['arguments']
                        ]);
                        $this->output('stream', 'tool_result', $metadata, [
                            'id'      => $tool_call['results']['id'],
                            'name'    => $tool_call['tools']['function']['name'],
                            'content' => $tool_call['results']['content']
                        ]);

                        // Context history
                        $this->output('context', 'addToolCalls', $metadata, $this->buildToolEvent($tool_call['tools']));
                        $this->output('context', 'addToolResults', $metadata, $tool_call['results']);

                        // Save chat history
                        $this->output('memory', 'saveToolCalls', $metadata, [
                            'tools'          => [
                                'id'        => $tool_call['tools']['id'],
                                'name'      => $tool_call['tools']['function']['name'],
                                'arguments' => $tool_call['tools']['function']['arguments']
                            ],
                            'results'        => [
                                'id'      => $tool_call['results']['id'],
                                'name'    => $tool_call['tools']['function']['name'],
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
     * @param int   $index
     * @param array $chunk
     *
     * @return void
     */
    private function mergeToolCallChunk(int $index, array $chunk): void
    {
        $this->tool_calls[$index] ??= [
            'id'       => '',
            'type'     => '',
            'function' => ['name' => '', 'arguments' => ''],
        ];

        if (isset($chunk['id']) && '' !== $chunk['id']) {
            $this->tool_calls[$index]['id'] = $chunk['id'];
        }

        if (isset($chunk['type']) && '' !== $chunk['type']) {
            $this->tool_calls[$index]['type'] = $chunk['type'];
        }

        if (isset($chunk['function']['name']) && '' !== $chunk['function']['name']) {
            $this->tool_calls[$index]['function']['name'] = $chunk['function']['name'];
        }

        if (isset($chunk['function']['arguments']) && '' !== $chunk['function']['arguments']) {
            $this->tool_calls[$index]['function']['arguments'] .= $chunk['function']['arguments'];
        }

        unset($index, $chunk);
    }
}