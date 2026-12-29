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
use Nervsys\Core\Lib\IOData;
use Nervsys\Core\Mgr\OSMgr;
use Nervsys\Ext\libCrypt;
use Nervsys\Ext\libKeygen;

class config extends Factory
{
    public App      $app;
    public IOData   $IOData;
    public libCrypt $libCrypt;

    public int $user_port = 0;

    public string $boot_file     = '';
    public string $user_name     = '';
    public string $base_path     = '';
    public string $user_path     = '';
    public string $proc_path     = '';
    public string $conf_path     = '';
    public string $config_file   = '';
    public string $hardware_hash = '';

    public array $agent_config = [];

    /**
     * @throws \ReflectionException
     * @throws \Exception
     */
    public function __construct()
    {
        $this->app      = App::new();
        $this->IOData   = IOData::new();
        $this->libCrypt = libCrypt::new()->bindKeygen(libKeygen::new());

        $this->user_name   = getenv('user') ?: ($this->IOData->src_argv[0] ?? WORKER_MAIN);
        $this->base_path   = $this->app->root_path . DIRECTORY_SEPARATOR . 'user';
        $this->user_path   = $this->base_path . DIRECTORY_SEPARATOR . $this->user_name;
        $this->proc_path   = $this->user_path . DIRECTORY_SEPARATOR . '.proc';
        $this->conf_path   = $this->user_path . DIRECTORY_SEPARATOR . 'config';
        $this->boot_file   = $this->user_path . DIRECTORY_SEPARATOR . '.boot';
        $this->config_file = $this->conf_path . DIRECTORY_SEPARATOR . WORKER_MAIN . '.json';

        if (isset($this->IOData->src_argv[1]) && is_numeric($this->IOData->src_argv[1])) {
            $user_port = (int)$this->IOData->src_argv[1];

            if (0 < $user_port && 65536 > $user_port) {
                $this->user_port = $user_port;
            } else {
                echo 'PORT ERROR! MUST between 1 and 65535.';
                exit;
            }

            unset($user_port);
        }

        $this->hardware_hash = OSMgr::new()->getHwHash();

        putenv('user=' . $this->user_name);
    }

    /**
     * @param bool $decrypt
     * @param bool $reload
     *
     * @return array
     * @throws \ReflectionException
     * @throws \Exception
     */
    public function get(bool $decrypt = true, bool $reload = false): array
    {
        if (!$reload && [] !== $this->agent_config) {
            $config_data = $this->agent_config;
        } else {
            $config_data = $this->readJson($this->config_file);

            if ([] === $config_data) {
                $config_data = $this->getDefault();
            }

            if (0 < $this->user_port) {
                $config_data['agent_server']['port'] = $this->user_port;
            } else {
                $this->user_port = $config_data['agent_server']['port'];
            }

            if (!isset($config_data['workspace_path']) || '' === $config_data['workspace_path']) {
                $config_data['workspace_path'] = $this->user_path . DIRECTORY_SEPARATOR . 'workspace' . DIRECTORY_SEPARATOR;
            }

            if (!isset($config_data['reset_interval']) || 0 === (int)$config_data['reset_interval']) {
                $config_data['reset_interval'] = 21600;
            }

            $config_data['agent_llm']['hw_hash']   ??= '';
            $config_data['agent_server']['locale'] ??= 'zh_CN.UTF-8';

            if ('' !== $config_data['agent_llm']['hw_hash']) {
                $api_key = $this->decryptKey($config_data['agent_llm']['api_key'], $config_data['agent_llm']['hw_hash']);

                if ($api_key !== $config_data['agent_llm']['api_key']) {
                    $config_data['agent_llm']['api_key'] = $api_key;
                } else {
                    $config_data['agent_llm']['hw_hash'] = '';
                    $config_data['agent_llm']['hw_hash'] = $this->save($config_data);
                }
            } else {
                $config_data['agent_llm']['hw_hash'] = $this->save($config_data);
            }

            $this->agent_config = $config_data;
        }

        $config_data['agent_llm']['api_type'] = in_array($config_data['agent_llm']['api_type'], ['completions', 'responses', 'messages'], true)
            ? $config_data['agent_llm']['api_type']
            : 'completions';

        if (!$decrypt) {
            $key_data = $this->encryptKey($this->agent_config['agent_llm']['api_key']);

            $config_data['agent_llm']['api_key'] = $key_data['api_key'];
            $config_data['agent_llm']['hw_hash'] = $key_data['hw_hash'];

            unset($key_data);
        }

        unset($decrypt);
        return $config_data;
    }

    /**
     * @param array $config_data
     *
     * @return string
     * @throws \Exception
     */
    public function save(array $config_data): string
    {
        $config_data['agent_llm']['api_key'] ??= '';
        $config_data['agent_llm']['hw_hash'] ??= '';

        if ('' !== $config_data['agent_llm']['api_key'] && '' !== $config_data['agent_llm']['hw_hash']) {
            $api_key = $this->decryptKey($config_data['agent_llm']['api_key'], $config_data['agent_llm']['hw_hash']);

            if ($api_key === $config_data['agent_llm']['api_key']) {
                $key_data = $this->encryptKey($config_data['agent_llm']['api_key']);

                $config_data['agent_llm']['api_key'] = $key_data['api_key'];
                $config_data['agent_llm']['hw_hash'] = $key_data['hw_hash'];
            }
        } elseif ('' !== $config_data['agent_llm']['api_key']) {
            $key_data = $this->encryptKey($config_data['agent_llm']['api_key']);

            $config_data['agent_llm']['api_key'] = $key_data['api_key'];
            $config_data['agent_llm']['hw_hash'] = $key_data['hw_hash'];
        }

        $config_data = array_merge($this->agent_config, $config_data);
        $config_hash = $config_data['agent_llm']['hw_hash'];

        if (!is_dir($this->conf_path)) {
            mkdir($this->conf_path, 0777, true);
        }

        $this->writeJson($this->config_file, $config_data);

        unset($config_data, $api_key, $key_data);
        return $config_hash;
    }

    /**
     * @return array
     */
    public function getDefault(): array
    {
        return [
            'agent_server'   => [
                'host'          => '127.0.0.1',
                'port'          => 8686,
                'locale'        => 'zh_CN.UTF-8',
                'ws_token'      => '',
                'ping_interval' => 60,
            ],
            'agent_llm'      => [
                'org_id'           => '',
                'api_url'          => 'http://127.0.0.1:8685',
                'api_key'          => 'sk-xx-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
                'api_type'         => 'responses',
                'model_id'         => '',
                'model_ctx'        => 131072,
                'timeout'          => 3600,
                'wait_timeout'     => 600,
                'low_speed_time'   => 300,
                'hw_hash'          => '',
                'keep_reasons'     => false,
                'keep_response_id' => false,
                'params'           => [
                    'max_tokens'           => 12288,
                    'temperature'          => 0.6,
                    'reasoning'            => 'none',
                    'min_p'                => 0.05,
                    'top_p'                => 0.95,
                    'top_k'                => 20,
                    'store'                => false,
                    'frequency_penalty'    => 0,
                    'presence_penalty'     => 0,
                    'repetition_penalty'   => 1,
                    'enable_thinking'      => false,
                    'stop'                 => ['<|im_end|>', '<|endoftext|>'],
                    'chat_template_kwargs' => [
                        'enable_thinking' => false,
                    ],
                    'extra_body'           => [
                        'enable_thinking' => false,
                    ],
                    'thinking'             => [
                        'type' => 'disabled',
                    ],
                ],
            ],
            'misc_keep_days' => 365,
            'sandbox_mode'   => true,
            'workspace_url'  => '',
            'workspace_path' => '',
            'reset_interval' => 21600,
            'memory_limit'   => '4G',
            'agent_debug'    => 'trace'
        ];
    }

    /**
     * @param string $file
     *
     * @return array
     */
    public function readJson(string $file): array
    {
        if (!is_file($file)) {
            return [];
        }

        $json = file_get_contents($file);

        if (false === $json) {
            return [];
        }

        $data = json_decode($json, true);

        if (!is_array($data)) {
            return [];
        }

        unset($file, $json);
        return $data;
    }

    /**
     * @param string $target
     * @param array  $data
     *
     * @return int
     */
    public function writeJson(string $target, array $data): int
    {
        $dir = dirname($target);

        if (!is_dir($dir)) {
            return -1;
        }

        $json = json_encode($data, JSON_PRETTY);
        $temp = tempnam($dir, 'edit-');

        if (false === $temp) {
            return -1;
        }

        $bytes = file_put_contents($temp, $json);

        if ($bytes !== strlen($json)) {
            unlink($temp);
            return 0;
        }

        if (!rename($temp, $target)) {
            unlink($temp);
            return 0;
        }

        if (is_file($temp)) {
            unlink($temp);
        }

        unset($target, $data, $dir, $json, $temp);
        return $bytes;
    }

    /**
     * @param string $api_key
     *
     * @return array
     * @throws \Exception
     */
    private function encryptKey(string $api_key): array
    {
        $key_hash = $this->libCrypt->encrypt($api_key, $this->hardware_hash);
        $key_sign = $this->libCrypt->sign($key_hash);
        $hw_hash  = hash('sha256', $this->hardware_hash . $key_sign);

        $result = [
            'api_key' => $key_sign,
            'hw_hash' => $hw_hash,
        ];

        unset($api_key, $key_hash, $key_sign, $hw_hash);
        return $result;
    }

    /**
     * @param string $api_key
     * @param string $hw_hash
     *
     * @return string
     * @throws \Exception
     */
    private function decryptKey(string $api_key, string $hw_hash): string
    {
        if (hash('sha256', $this->hardware_hash . $api_key) === $hw_hash) {
            $key_hash = $this->libCrypt->verify($api_key);
            $api_key  = $this->libCrypt->decrypt($key_hash, $this->hardware_hash);
        }

        unset($hw_hash, $key_hash);
        return $api_key;
    }
}