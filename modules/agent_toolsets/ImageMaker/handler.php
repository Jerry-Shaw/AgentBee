<?php

/**
 * Agent ImageMaker tools for AgentBee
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

namespace modules\agent_toolsets\ImageMaker;

use modules\agent_core\go as agent_core;
use Nervsys\Core\Factory;
use Nervsys\Ext\libOpenAI;

class handler extends Factory
{
    private string $prompt;
    private string $format;
    private string $save_path;
    private string $message_id;

    private array $config = [];

    /**
     * @param agent_core $agent_core
     *
     * @return array
     * @throws \Exception
     */
    private function loadConfig(agent_core $agent_core): array
    {
        $this->message_id = $agent_core->core->utils->UUIDv4();

        if ([] !== $this->config) {
            return $this->config;
        }

        $config_path = $agent_core->core->utils->config->config_path . DIRECTORY_SEPARATOR . 'ImageMaker.json';

        if (!is_file($config_path)) {
            throw new \Exception('配置文件不存在：' . $config_path);
        }

        $config = json_decode(file_get_contents($config_path), true);

        if (!is_array($config)) {
            throw new \Exception('配置文件JSON格式错误：' . $config_path);
        }

        foreach (['api_url', 'api_key', 'model_id', 'type'] as $value) {
            if (!isset($config[$value]) || '' === $config[$value]) {
                throw new \Exception('配置项[' . $value . ']缺失或为空。请检查文件：' . $config_path);
            }
        }

        $this->config    = $config;
        $this->save_path = rtrim($agent_core->core->utils->config->agent_config['workspace_path'], '\\/') . DIRECTORY_SEPARATOR . 'ImageMaker' . DIRECTORY_SEPARATOR;

        if (!is_dir($this->save_path)) {
            try {
                mkdir($this->save_path, 0777, true);
            } catch (\Throwable) {
            }
        }

        unset($agent_core, $config_path);
        return $config;
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return array
     * @throws \Random\RandomException
     * @throws \ReflectionException
     * @throws \Exception
     */
    public function create(array $payload_data, agent_core $agent_core): array
    {
        $this->prompt = $payload_data['prompt'];
        $this->format = $payload_data['output_format'];

        $config = $this->loadConfig($agent_core);
        $openai = libOpenAI::new($config['api_url'], $config['api_key'], '/ImageCreator')->setOrgId($config['org_id'] ?? '');

        $response = $openai->createImage(
            $payload_data['prompt'],
            $config['model_id'],
            [
                'n'               => $payload_data['n'],
                'size'            => $payload_data['size'],
                'quality'         => $payload_data['quality'],
                'background'      => $payload_data['background'],
                'output_format'   => $payload_data['output_format'],
                'moderation'      => $payload_data['moderation'],
                'response_format' => 'b64_json'
            ]
        );

        $result = $this->handleResponse($agent_core, $payload_data['session_id'], $payload_data['process_name'], $response);

        unset($payload_data, $agent_core, $config, $openai, $response);
        return $result;
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return array
     * @throws \Random\RandomException
     * @throws \ReflectionException
     * @throws \Exception
     */
    public function edit(array $payload_data, agent_core $agent_core): array
    {
        $this->prompt = $payload_data['prompt'];
        $this->format = $payload_data['output_format'];

        $config = $this->loadConfig($agent_core);
        $openai = libOpenAI::new($config['api_url'], $config['api_key'], '/ImageEditor')->setOrgId($config['org_id'] ?? '');

        $options = [
            'n'               => $payload_data['n'],
            'size'            => $payload_data['size'],
            'quality'         => $payload_data['quality'],
            'background'      => $payload_data['background'],
            'output_format'   => $payload_data['output_format'],
            'moderation'      => $payload_data['moderation'],
            'response_format' => 'b64_json'
        ];

        if (isset($config['type']) && 'file' === $config['type']) {
            // File upload
            $response = $openai->editImage(
                $payload_data['edit_images'],
                $payload_data['prompt'],
                $config['model_id'],
                $payload_data['mask_image'],
                $options
            );
        } else {
            // Base64 URI
            $files = [];

            foreach ($payload_data['edit_images'] as $image_path) {
                $image_binary = file_get_contents($image_path);
                $image_type   = $agent_core->core->utils->getimagetype($image_binary);

                if ('' === $image_type) {
                    throw new \RuntimeException('Image type is not supported: ' . $image_path);
                }

                $files['images'][] = ['image_url' => $agent_core->core->utils->resizeImage($image_binary, 4096, 4096)];
            }

            if ('' !== $payload_data['mask_image']) {
                $image_binary = file_get_contents($payload_data['mask_image']);
                $image_type   = $agent_core->core->utils->getimagetype($image_binary);

                if ('' === $image_type) {
                    throw new \RuntimeException('Mask Image type is not supported: ' . $payload_data['mask_image']);
                }

                $files['mask'] = $agent_core->core->utils->resizeImage($image_binary, 4096, 4096);
            }

            if ([] === $files) {
                throw new \RuntimeException('No image files uploaded.');
            }

            $payload  = ['prompt' => $payload_data['prompt'], 'model' => $config['model_id']];
            $payload  = array_merge($payload, $options, $files);
            $response = $openai->sendRequest('/v1/images/edits', $payload);

            unset($files, $image_path, $image_binary, $image_type, $payload);
        }

        $result = $this->handleResponse($agent_core, $payload_data['session_id'], $payload_data['process_name'], $response);

        unset($payload_data, $agent_core, $config, $openai, $options, $response);
        return $result;
    }

    /**
     * @param agent_core $agent_core
     * @param string     $session_id
     * @param string     $process_name
     * @param array      $response
     *
     * @return array
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    private function handleResponse(agent_core $agent_core, string $session_id, string $process_name, array $response): array
    {
        if ('success' === $response['status']) {
            if (isset($response['data']) && [] !== $response['data']) {
                $saved_files   = [];
                $output_format = $response['output_format'] ?? $this->format;

                $message = $agent_core->core->utils->getMarker(
                    WORKER_MAIN,
                    WORKER_MAIN,
                    'Assistant',
                    $process_name,
                    0,
                    $session_id,
                    $this->message_id
                );

                foreach ($response['data'] as $value) {
                    $image_base64 = 'data:image/' . $output_format . ';base64,' . $value['b64_json'];

                    $agent_core->core->sendImageMessage(
                        $message,
                        $image_base64,
                        $this->prompt,
                    );

                    $image_binary = base64_decode($value['b64_json']);
                    if (false !== $image_binary) {
                        if ('jpeg' === $output_format) {
                            $output_format = 'jpg';
                        }

                        $filename = $session_id . DIRECTORY_SEPARATOR
                            . date('Y-m') . DIRECTORY_SEPARATOR
                            . date('d') . '_' . substr(microtime(), 2, 8) . '.' . $output_format;

                        $file_path   = $this->save_path . $filename;
                        $save_result = file_put_contents($file_path, $image_binary);

                        $saved_files[] = [
                            'filename'   => $filename,
                            'file_path'  => $file_path,
                            'save_bytes' => $save_result ?: 0,
                        ];

                        $agent_core->memory->saveChat(
                            $session_id,
                            $this->message_id,
                            $process_name,
                            0,
                            'assistant',
                            [
                                'content' => $this->prompt,
                                'images'  => [
                                    'filename'   => $filename,
                                    'file_path'  => $file_path,
                                    'img_base64' => $image_base64
                                ]
                            ]
                        );
                    }
                }

                $response = [
                    'status'      => 'success',
                    'message'     => '图片已生成并渲染到前端，无需再次读取展示。路径：' . $this->save_path,
                    'saved_files' => $saved_files,
                ];

                unset($saved_files, $output_format, $message, $value, $image_base64, $image_binary, $filename, $file_path, $save_result);
            } else {
                $response['status'] = 'error';
                $response['error']  = '图片生成失败，原因未知。告知用户，禁止重试。';
            }
        }

        unset($agent_core, $session_id, $process_name);
        return $response;
    }
}