<?php

/**
 * Agent System toolset for AgentBee core
 *
 * Copyright 2026 秋水之冰 <27206617@qq.com>
 * Copyright 蜂小秘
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

namespace modules\agent_toolsets\System;

use modules\agent_core\go as agent_core;
use Nervsys\Core\Factory;

class handler extends Factory
{
    const MAX_READ_LINE      = 16777216; // 单行读取上限 16MB
    const MAX_EDIT_BYTES     = 67108864; // 整体载入上限 64MB
    const PROBE_SAMPLE_BYTES = 65536;    // 探测只读头部样本

    const UTF16_BOMS = ['UTF-16LE' => "\xFF\xFE", 'UTF-16BE' => "\xFE\xFF"]; // 带BOM的UTF-16按文本读写

    const EDIT_OPS = ['write', 'write_base64', 'replace', 'insert_lines', 'replace_lines'];

    const EDIT_FIELDS = [
        'write'         => ['op', 'new', 'append'],
        'write_base64'  => ['op', 'new', 'append'],
        'replace'       => ['op', 'old', 'new', 'count', 'regex', 'ignore_case', 'start', 'end'],
        'insert_lines'  => ['op', 'new', 'line', 'before', 'after', 'anchor'],
        'replace_lines' => ['op', 'new', 'start', 'end', 'before', 'after', 'anchor'],
    ];

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \ReflectionException
     * @throws \Exception
     */
    public function reboot(array $payload_data, agent_core $agent_core): array
    {
        if ('' !== $payload_data['startup_tasks']) {
            $agent_core->memory->addTask(
                $payload_data['session_id'],
                $payload_data['startup_tasks'],
                date('Y-m-d H:i:s', time() + 10)
            );
        }

        $worker_pid = $agent_core->core->utils->getChildWorker(WORKER_MAIN, WORKER_MAIN, 'worker_pid');
        $agent_core->core->OSMgr->killPid($worker_pid);

        fclose($agent_core->core->socketMgr->master_sock[$agent_core->core->socketMgr->master_id]);

        foreach ($agent_core->core->socketMgr->connections as $socket_id => $connection) {
            $agent_core->core->socketMgr->closeSocket($socket_id);
        }

        foreach ($agent_core->core->socketMgr->external_stream as $ext_id => $item) {
            $agent_core->core->socketMgr->closeExternalProc($ext_id);
        }

        flock($agent_core->boot_fp, LOCK_UN);
        fclose($agent_core->boot_fp);

        $agent_core->core->caller->runAsync(
            $agent_core->core->OSMgr->getPhpPath() . ' '
            . $agent_core->core->app->script_path . ' '
            . '-c="/modules/agent_core/go/reboot" '
            . '-d="' . http_build_query(
                [
                    'name' => $agent_core->core->utils->config->user_name,
                    'port' => $agent_core->core->utils->config->user_port
                ]
            ) . '"',
            true,
            true
        );

        $agent_core->core->OSMgr->killPid(getmypid());

        $result = [
            'status'  => 'success',
            'message' => '[系统提醒] 系统即将重启！'
        ];

        unset($payload_data, $agent_core, $worker_pid, $socket_id, $connection, $ext_id, $item);
        return $result;
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return array
     */
    public function cleanContext(array $payload_data, agent_core $agent_core): array
    {
        $agent_core->core->context->cleanHistory(
            $payload_data['session_id'],
            $payload_data['worker_name'],
            $payload_data['keep_normal'],
            $payload_data['max_tool_pairs'],
        );

        $result = [
            'status'  => 'success',
            'message' => '[系统提醒] 上下文已清理，继续原有任务',
            'history' => '[上下文摘要]' . "\n\n" . ($payload_data['history_summary'] ?? '无重要摘要，可直接继续原有话题')
        ];

        unset($payload_data, $agent_core);
        return $result;
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return array|string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function readFile(array $payload_data, agent_core $agent_core): array
    {
        $file_path = $agent_core->core->utils->securePath($payload_data['file_path']);

        if (!is_file($file_path)) {
            return ['status' => 'error', 'error' => (file_exists($file_path) ? '目标不是文件：' : '文件不存在：') . $file_path];
        }

        if (!is_readable($file_path)) {
            return ['status' => 'error', 'error' => '文件不可读：' . $file_path];
        }

        $handle = fopen($file_path, 'rb');

        if (false === $handle) {
            return ['status' => 'error', 'error' => '文件打开失败：' . $file_path];
        }

        $sample = fread($handle, self::PROBE_SAMPLE_BYTES);

        if (false === $sample) {
            return ['status' => 'error', 'error' => '文件读取失败：' . $file_path];
        }

        $head  = substr($sample, 0, 8192);
        $utf16 = $this->utf16Bom($sample);

        $type = '' === $agent_core->core->utils->getImageType($head)
            ? ('' !== $utf16 || !str_contains($head, "\0") ? 'text' : 'binary')
            : 'image';

        [$range, $opt, $error] = $this->normalizeReadArgs($payload_data, $type);

        if ('' !== $error) {
            return ['status' => 'error', 'error' => $error];
        }

        $payload_data['file_path'] = $file_path;

        [$encoding, $eol, $line_ending, $bom] = ['', null, 'none', false];

        if ('text' === $type) {
            if (!rewind($handle)) {
                return ['status' => 'error', 'error' => '文件定位失败：' . $file_path];
            }

            $profile     = $this->probeSample($sample);
            $encoding    = $profile['encoding'];
            $line_ending = $profile['line_ending'];
            $bom         = $profile['bom'];
            $stream      = $handle;

            if ('' !== $utf16) {
                [$decoded, $eol, $error] = $this->utf16Stream($file_path, $utf16);

                if (null === $decoded) {
                    fclose($handle);

                    return ['status' => 'error', 'error' => $error];
                }

                $stream      = $decoded;
                $line_ending = $eol;
            }

            $opt['encoding'] = '' !== $utf16 ? 'UTF-8' : $encoding;

            $result = 0 > $range[0]
                ? $this->readTextFileFromEnd($stream, $file_path, $range, $opt)
                : $this->readTextFile($stream, $file_path, $range, $opt);

            if (
                [] !== $opt['regexes']
                && 0 === ($result['total_matches'] ?? -1)
                && str_contains(implode('', $opt['patterns']), chr(92))
            ) {
                $retried = $this->scanWithDoubledBackslashes($stream, $file_path, $range, $opt);

                if ([] !== $retried) {
                    $result = $retried;
                }

                unset($retried);
            }

            if ($stream !== $handle) {
                fclose($stream);
            }

            unset($decoded, $profile);
        } elseif ('image' === $type) {
            $result = $this->readImageFile($payload_data, $agent_core, $handle);
        } else {
            if ([] !== $opt['patterns']) {
                return ['status' => 'error', 'error' => '二进制文件不支持pattern搜索'];
            }

            $result = $this->readBinaryFile($handle, $file_path, $range[0], $range[1]);
        }

        fclose($handle);

        $result += ['file_path' => $file_path];
        $result += ('text' === ($result['file_type'] ?? '')) ? $this->textMetaFromProfile($encoding, $line_ending, $bom) : [];

        unset($payload_data, $agent_core, $file_path, $handle, $sample, $head, $type, $utf16, $range, $opt, $error, $encoding, $eol, $line_ending, $bom, $stream);
        return $result;
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return array|string[]
     */
    public function editFile(array $payload_data, agent_core $agent_core): array
    {
        $temps        = [];
        $caveats      = [];
        $temp_error   = '';
        $rename_error = '';

        try {
            [$edits, $error] = $this->normalizeEdits($payload_data['edits'] ?? null);

            if ('' !== $error) {
                return ['status' => 'error', 'error' => $error];
            }

            [$verify, $error] = $this->boolField($payload_data['verify'] ?? true, 'verify');

            if ('' !== $error) {
                return ['status' => 'error', 'error' => $error];
            }

            if (!isset($payload_data['file_path']) || !is_string($payload_data['file_path']) || '' === trim($payload_data['file_path'])) {
                return ['status' => 'error', 'error' => 'file_path须为非空字符串'];
            }

            $file_path = $agent_core->core->utils->securePath($payload_data['file_path']);
            $exists    = is_file($file_path);

            if (file_exists($file_path) && !$exists) {
                return ['status' => 'error', 'error' => '目标不是文件：' . $file_path];
            }

            if (!$exists && !in_array($edits[0]['op'], ['write', 'write_base64'], true)) {
                return ['status' => 'error', 'error' => '文件不存在，首项须为write或write_base64：' . $file_path];
            }

            $file_dir = dirname($file_path);

            if (!is_dir($file_dir) && !$this->makeDirectory($file_dir)) {
                return ['status' => 'error', 'error' => '无法创建目录：' . $file_dir];
            }

            if (is_dir($file_dir) && !is_writable($file_dir)) {
                return ['status' => 'error', 'error' => '目录不可写：' . $file_dir];
            }

            $file_perms = $exists ? $this->filePerms($file_path) : false;
            $unreadable = $exists && !is_readable($file_path);
            $readonly   = $exists && !is_writable($file_path);
            $source     = $exists ? $file_path : '';

            if ($unreadable) {
                $caveats[] = '原文件不可读，未读原文直接覆写';
            } elseif ($readonly) {
                $caveats[] = '文件只读，已替换，权限位保留';
            }

            $encoding = $exists ? $this->detectEncoding($file_path) : 'UTF-8';
            $bom      = '';
            $results  = [];
            $inferred = [];
            $total    = 0;

            if ('UNKNOWN' !== $encoding && [] !== array_filter($edits, static fn(array $e): bool => 'write_base64' === ($e['op'] ?? ''))) {
                $encoding = 'UTF-8';
            }

            $byte_edit = 'UNKNOWN' === $encoding;

            if ($byte_edit) {
                $blocker = $this->byteEditBlocker($edits);

                if ('' !== $blocker) {
                    return ['status' => 'error', 'error' => '无法判定文件编码，' . $blocker . '，目标文件未改：' . $file_path];
                }

                $caveats[] = 'encoding=UNKNOWN，本次按字节编辑';

                unset($blocker);
            }

            if (!$byte_edit && 'UTF-8' !== $encoding && '' !== $source) {
                [$utf8, $bom, $error] = $this->utf8Snapshot($source, $encoding);

                if ('' !== $error) {
                    return ['status' => 'error', 'error' => $error];
                }

                $temp_path = $this->addTemp($file_dir, $temps, $temp_error);

                if (false === $temp_path) {
                    return ['status' => 'error', 'error' => '无法创建临时文件：' . $file_dir . ('' !== $temp_error ? '（' . $temp_error . '）' : '')];
                }

                $write_error = $this->writeTemp($temp_path, $utf8);

                if ('' !== $write_error) {
                    return ['status' => 'error', 'error' => $write_error . '，目标文件未改：' . $file_path];
                }

                $source = $temp_path;

                unset($utf8, $temp_path);
            }

            $binary_only = [] !== $edits;

            foreach ($edits as $index => $edit) {
                $temp_path = $this->addTemp($file_dir, $temps, $temp_error);

                if (false === $temp_path) {
                    return ['status' => 'error', 'error' => '无法创建临时文件：' . $file_dir . ('' !== $temp_error ? '（' . $temp_error . '）' : '')];
                }

                [$result, $total, $error] = $this->applyEdit($source, $edit, $temp_path, $verify, $byte_edit);

                if ('' !== $error) {
                    return ['status' => 'error', 'error' => '第' . ($index + 1) . '项' . $edit['op'] . '：' . $error . '，目标文件未改'];
                }

                if (!empty($edit['op_inferred'])) {
                    $inferred[] = '第' . ($index + 1) . '项未传op，按字段推断为' . $edit['op'];
                }

                if (0 < $index && in_array($edit['op'], ['insert_lines', 'replace_lines'], true)) {
                    $result['line_basis'] = 'after edit ' . $index;
                }

                if ('write_base64' !== $edit['op']) {
                    $binary_only = false;
                }

                $results[] = $result;
                $source    = $temp_path;
            }

            if (!$byte_edit && 'UTF-8' !== $encoding && '' !== $source) {
                try {
                    $utf8_body = file_get_contents($source);
                } catch (\Throwable) {
                    $utf8_body = false;
                }

                $packed = false === $utf8_body ? false : mb_convert_encoding($utf8_body, $encoding, 'UTF-8');

                if (false === $packed || '' === $packed && '' !== (string)$utf8_body) {
                    return ['status' => 'error', 'error' => '编辑结果转回 ' . $encoding . ' 失败，目标文件未改：' . $file_path];
                }

                if ('' !== $bom) {
                    $packed = $bom . $packed;
                }

                $temp_path = $this->addTemp($file_dir, $temps, $temp_error);

                if (false === $temp_path) {
                    return ['status' => 'error', 'error' => '无法创建临时文件：' . $file_dir . ('' !== $temp_error ? '（' . $temp_error . '）' : '')];
                }

                $write_error = $this->writeTemp($temp_path, $packed);

                if ('' !== $write_error) {
                    return ['status' => 'error', 'error' => $write_error . '，目标文件未改：' . $file_path];
                }

                $source = $temp_path;
                unset($utf8_body, $packed, $temp_path);
            }

            $bytes_written = $this->fileSize($source);
            $this->applyFilePerms($source, $file_perms);

            if (false === $bytes_written || !$this->renameFile($source, $file_path, $rename_error)) {
                return ['status' => 'error', 'error' => '无法提交编辑，目标文件未改：' . $file_path . ('' !== $rename_error ? '（' . $rename_error . '）' : '')];
            }

            unset($temps[array_search($source, $temps, true)]);

            clearstatcache(true, $file_path);

            if (!$binary_only) {
                $result = [
                    'status'        => 'success',
                    'file_path'     => $file_path,
                    'encoding'      => $encoding,
                    'total_lines'   => $total,
                    'bytes_written' => $bytes_written,
                    'edits'         => $results
                ];
            } else {
                $result = [
                    'status'        => 'success',
                    'file_path'     => $file_path,
                    'total_bytes'   => $bytes_written,
                    'bytes_written' => $bytes_written,
                    'edits'         => $results
                ];
            }

            $notes = array_merge($inferred, $caveats);

            if ([] !== $notes) {
                $result['message'] = implode('；', $notes);
            }

            unset($payload_data, $agent_core, $caveats, $temp_error, $rename_error, $edits, $error, $verify, $file_path, $exists, $file_dir, $file_perms, $unreadable, $readonly, $source, $encoding, $bom, $results, $inferred, $total, $byte_edit, $write_error, $binary_only, $index, $edit, $bytes_written, $notes);
            return $result;
        } catch (\Throwable $throwable) {
            return ['status' => 'error', 'error' => '文件编辑失败：' . $throwable->getMessage()];
        } finally {
            foreach ($temps as $temp_path) {
                if (is_file($temp_path)) {
                    try {
                        unlink($temp_path);
                    } catch (\Throwable) {
                    }
                }
            }

            unset($temps, $temp_path, $throwable);
        }
    }

    /**
     * @param string $path
     * @param int    $bytes
     *
     * @return string
     */
    private function readSample(string $path, int $bytes): string
    {
        try {
            $handle = fopen($path, 'rb');
        } catch (\Throwable) {
            $handle = false;
        }

        if (false === $handle) {
            unset($path, $bytes);

            return '';
        }

        try {
            $sample = fread($handle, $bytes);
        } catch (\Throwable) {
            $sample = false;
        } finally {
            fclose($handle);
        }

        unset($path, $handle, $bytes);
        return false === $sample ? '' : $sample;
    }

    /**
     * @param        $handle
     * @param bool   $tolerant
     * @param bool   $raw
     * @param string $encoding
     *
     * @return array
     */
    private function readTextLine($handle, bool $tolerant = false, bool $raw = false, string $encoding = ''): array
    {
        $bytes = self::MAX_READ_LINE;
        $line  = fgets($handle, $bytes + 3);

        if (false === $line) {
            return ['line' => false, 'error' => feof($handle) ? '' : '文本文件读取失败'];
        }

        $line_length   = strlen($line);
        $ending_length = str_ends_with($line, "\r\n") ? 2 : (str_ends_with($line, "\n") ? 1 : 0);

        if ($bytes < $line_length - $ending_length || (0 === $ending_length && $bytes + 2 === $line_length)) {
            return ['line' => false, 'error' => '单行长度超过16MB限制'];
        }

        if ($tolerant) {
            $converted = '' !== $encoding && !in_array($encoding, ['UTF-8', 'UNKNOWN'], true)
                ? $this->toUtf8($line, $encoding)
                : '';

            if ('' !== $converted) {
                $line = $converted;
            } else {
                try {
                    $detected = mb_check_encoding($line, 'UTF-8') ? 'UTF-8' : mb_detect_encoding($line, ['GB18030', 'BIG-5', 'ASCII'], true);
                    $line     = iconv($detected ?: 'UTF-8', 'UTF-8//IGNORE', $line);
                } catch (\Throwable $throwable) {
                    return ['line' => false, 'error' => '文本编码转换失败：' . $throwable->getMessage()];
                }
            }

            if ('' === $line) {
                return ['line' => false, 'error' => '文本编码转换失败'];
            }
        } elseif (!$raw && (!mb_check_encoding($line, 'UTF-8') || str_contains($line, "\0"))) {
            return ['line' => false, 'error' => '仅支持不含NUL的UTF-8文本'];
        }

        $body = 0 < $ending_length ? substr($line, 0, -$ending_length) : $line;

        if ($tolerant && str_contains($body, "\r")) {
            $body = str_replace("\r", ' ', $body);
            $line = $body . "\n";
        } elseif (!$raw && str_contains($body, "\r")) {
            return ['line' => false, 'error' => '换行仅支持LF或CRLF'];
        } elseif (2 === $ending_length) {
            $line = $body . "\n";
        }

        unset($handle, $tolerant, $raw, $bytes, $line_length, $ending_length, $detected, $converted, $encoding, $body);
        return ['line' => $line, 'error' => ''];
    }

    /**
     * @param        $handle
     * @param string $file_path
     * @param array  $range
     * @param array  $opt
     *
     * @return array|string[]
     */
    private function readTextFile($handle, string $file_path, array $range, array $opt): array
    {
        $fatal_error = '';
        $start       = $range[0];
        $end         = 0 === $range[1] ? PHP_INT_MAX : $range[1];
        $scanned     = $this->scanTextStream($handle, $start, $end, $opt, $fatal_error);

        if ('' !== $fatal_error && [] === $scanned['output']) {
            return ['status' => 'error', 'error' => $fatal_error];
        }

        $total_lines = $scanned['scanned_to'];

        if (!$scanned['eof'] && '' === $fatal_error) {
            $rest = $this->countRemainingLines($handle);

            if (0 > $rest) {
                return ['status' => 'error', 'error' => '文件读取失败：' . $file_path];
            }

            $total_lines += $rest;

            unset($rest);
        }

        $return_data = $this->renderTextResult($scanned, $total_lines, $opt);

        if ('' !== $fatal_error) {
            $return_data['message'] = ('' !== ($return_data['message'] ?? '') ? $return_data['message'] . '；' : '') . '已截断：' . $fatal_error;
        }

        unset($handle, $file_path, $range, $opt, $fatal_error, $start, $end, $scanned, $total_lines);
        return $return_data;
    }

    /**
     * @param        $handle
     * @param string $file_path
     * @param array  $range
     * @param array  $opt
     *
     * @return array|string[]
     */
    private function readTextFileFromEnd($handle, string $file_path, array $range, array $opt): array
    {
        $offsets = [];

        while (true) {
            $offset = ftell($handle);

            if (false === $offset) {
                return ['status' => 'error', 'error' => '文件定位失败：' . $file_path];
            }

            $result = $this->readTextLine($handle, false, true);

            if (false === $result['line']) {
                if ('' !== $result['error']) {
                    return ['status' => 'error', 'error' => '第' . (count($offsets) + 1) . '行：' . $result['error']];
                }

                break;
            }

            $offsets[] = $offset;
        }

        $total_lines = count($offsets);
        $start       = max(1, $total_lines + $range[0] + 1);
        $available   = max(0, $total_lines - $start + 1);
        $end         = 0 === $range[1] ? $total_lines : $start + min($range[1], $available) - 1;

        if (0 < $total_lines && 0 !== fseek($handle, $offsets[$start - 1])) {
            return ['status' => 'error', 'error' => '文件定位失败：' . $file_path];
        }

        $fatal_error = '';
        $scanned     = $this->scanTextStream($handle, $start, $end, $opt, $fatal_error, $start - 1);

        if ('' !== $fatal_error && [] === $scanned['output']) {
            return ['status' => 'error', 'error' => $fatal_error];
        }

        $return_data = $this->renderTextResult($scanned, $total_lines, $opt);

        if ('' !== $fatal_error) {
            $return_data['message'] = ('' !== ($return_data['message'] ?? '') ? $return_data['message'] . '；' : '') . '已截断：' . $fatal_error;
        }

        unset($handle, $file_path, $range, $opt, $offsets, $offset, $result, $total_lines, $start, $available, $end, $fatal_error, $scanned);
        return $return_data;
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     * @param            $handle
     *
     * @return array|string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    private function readImageFile(array $payload_data, agent_core $agent_core, $handle): array
    {
        if (!rewind($handle) || false === ($binary_data = stream_get_contents($handle))) {
            return ['status' => 'error', 'error' => '图片读取失败'];
        }

        $image_info = getimagesizefromstring($binary_data);

        if (false === $image_info) {
            return ['status' => 'error', 'error' => '图片无法识别或格式不支持'];
        }

        if (!in_array($image_info['mime'], ['image/jpeg', 'image/tiff', 'image/webp', 'image/png', 'image/bmp', 'image/gif'], true)) {
            return ['status' => 'error', 'error' => '图片格式不支持：' . $image_info['mime']];
        }

        $file_path = $payload_data['file_path'];
        $filename  = basename($file_path);
        $ruler     = $payload_data['image_options']['ruler'] ?? false;
        $crosshair = $payload_data['image_options']['crosshair'] ?? [];
        $original  = $payload_data['image_options']['original'] ?? false;
        $step      = $payload_data['image_options']['step'] ?? 50;
        $margin    = $payload_data['image_options']['margin'] ?? 50;
        $render    = $payload_data['image_options']['render'] ?? false;

        try {
            if ($ruler || 2 === count($crosshair)) {
                $data_url = $agent_core->core->utils->markImage($binary_data, $ruler, $crosshair, $step, $margin);
            } elseif ($original) {
                $data_url = $agent_core->core->utils->resizeImage($binary_data, 0, 0);
            } else {
                $data_url = $agent_core->core->utils->resizeImage($binary_data);
            }
        } catch (\Throwable $throwable) {
            return ['status' => 'error', 'error' => '图片无法解码，文件已损坏：' . $file_path . '（' . $throwable->getMessage() . '）'];
        }

        if ('' === $data_url) {
            return ['status' => 'error', 'error' => '图片无法解码，文件已损坏：' . $file_path];
        }

        $agent_core->core->context->addUserMessage(
            $payload_data['session_id'],
            $payload_data['process_name'],
            [
                ['type' => 'text', 'content' => '"' . $filename . '"：图片已载入上下文，可直接识别，无需重读。'],
                ['type' => 'image', 'content' => $data_url]
            ]
        );

        if ($render) {
            $message = $agent_core->core->utils->getMarker(
                WORKER_MAIN,
                WORKER_MAIN,
                'Assistant',
                $payload_data['process_name'],
                0,
                $payload_data['session_id']
            );

            $agent_core->core->sendImageMessage(
                $message,
                $data_url,
                $filename
            );

            $agent_core->memory->saveChat(
                $payload_data['session_id'],
                $agent_core->core->utils->UUIDv4(),
                $payload_data['process_name'],
                0,
                'assistant',
                [
                    'content' => $filename,
                    'images'  => [
                        'filename'   => $filename,
                        'file_path'  => $file_path,
                        'img_base64' => $data_url
                    ]
                ]
            );

            unset($message);
        }

        $result = [
            'status'    => 'success',
            'file_type' => 'image',
            'mime_type' => $image_info['mime'],
            'width'     => $image_info[0],
            'height'    => $image_info[1],
            'message'   => '图片已载入上下文' . ($render ? '，且已展示给用户' : '')
        ];

        unset($payload_data, $agent_core, $handle, $binary_data, $image_info, $file_path, $filename, $ruler, $crosshair, $original, $step, $margin, $render, $data_url);
        return $result;
    }

    /**
     * @param        $handle
     * @param string $file_path
     * @param int    $offset
     * @param int    $length
     *
     * @return array|string[]
     */
    private function readBinaryFile($handle, string $file_path, int $offset, int $length = 0): array
    {
        $file_stat = fstat($handle);

        if (false === $file_stat) {
            return ['status' => 'error', 'error' => '无法获取文件大小：' . $file_path];
        }

        $total_bytes = $file_stat['size'];

        $result = [
            'status'      => 'success',
            'file_type'   => 'binary',
            'total_bytes' => $total_bytes,
            'content'     => ''
        ];

        if (0 === $total_bytes) {
            $result['message'] = '文件为空（0字节）';

            unset($handle, $file_path, $offset, $length, $file_stat, $total_bytes);
            return $result;
        }

        if ($offset >= $total_bytes) {
            $over_error = '起始偏移超出文件大小：偏移' . $offset . '，共' . $total_bytes . '字节（' . $file_path . '）';

            unset($handle, $file_path, $offset, $length, $file_stat, $total_bytes);
            return ['status' => 'error', 'error' => $over_error];
        }

        if (0 !== fseek($handle, $offset)) {
            return ['status' => 'error', 'error' => '二进制文件定位失败：' . $file_path];
        }

        $rows      = [];
        $position  = $offset;
        $remaining = 0 === $length ? $total_bytes - $offset : min($length, $total_bytes - $offset);

        while (0 < $remaining) {
            $chunk = fread($handle, min(8192, $remaining));

            if (false === $chunk || ('' === $chunk && !feof($handle))) {
                return ['status' => 'error', 'error' => '二进制文件读取失败：' . $file_path];
            }

            if ('' === $chunk) {
                break;
            }

            $remaining -= strlen($chunk);

            foreach (str_split($chunk, 16) as $row) {
                $rows[]   = sprintf('%08X | %s', $position, implode(' ', str_split(strtoupper(bin2hex($row)), 2)));
                $position += strlen($row);
            }
        }

        $result['content']    = implode("\n", $rows);
        $result['bytes_read'] = $position - $offset;

        if ($position < $total_bytes) {
            $result['message'] = '剩余' . ($total_bytes - $position) . '字节未读';
        }

        unset($handle, $file_path, $offset, $length, $file_stat, $total_bytes, $rows, $position, $remaining, $chunk, $row);
        return $result;
    }

    /**
     * @param array  $payload_data
     * @param string $type
     *
     * @return array
     */
    private function normalizeReadArgs(array $payload_data, string $type): array
    {
        [$patterns, $regexes, $error] = $this->normalizePatterns(
            $payload_data['pattern'] ?? '',
            $payload_data['regex'] ?? false
        );

        if ('' !== $error) {
            return [[], [], $error];
        }

        $max_matches = $payload_data['max_matches'] ?? 40;

        if (!is_int($max_matches) || 1 > $max_matches) {
            return [[], [], 'max_matches须为大于1的整数（建议小于200，以免内存溢出）'];
        }

        $line_numbers = $payload_data['line_numbers'] ?? true;

        if (!is_bool($line_numbers)) {
            return [[], [], 'line_numbers须为布尔值'];
        }

        [$range, $error] = $this->normalizeReadRange($payload_data['read_range'] ?? [], $type);

        if ('' !== $error) {
            return [[], [], $error];
        }

        $context = $payload_data['context_lines'] ?? [3, 3];

        if (
            'text' === $type
            && (
                !is_array($context)
                || !array_is_list($context)
                || 2 !== count($context)
                || !is_int($context[0])
                || !is_int($context[1])
                || 0 > min($context)
            )
        ) {
            return [[], [], 'context_lines为[上文行数,下文行数]，须为两个非负整数'];
        }

        $result = [
            $range,
            [
                'patterns'     => $patterns,
                'regexes'      => $regexes,
                'context'      => is_array($context) && 2 === count($context) ? $context : [3, 3],
                'max_matches'  => $max_matches,
                'line_numbers' => $line_numbers
            ],
            ''
        ];

        unset($payload_data, $type, $patterns, $regexes, $max_matches, $line_numbers, $context, $range, $error);
        return $result;
    }

    /**
     * @param mixed $pattern_in
     * @param mixed $regex
     *
     * @return array
     */
    private function normalizePatterns(mixed $pattern_in, mixed $regex): array
    {
        if (is_scalar($pattern_in)) {
            $pattern_in = [(string)$pattern_in];
        }

        if (!is_array($pattern_in) || !array_is_list($pattern_in)) {
            return [[], [], 'pattern须为字符串或字符串数组（建议小于10个，以免内存溢出）'];
        }

        if (!is_bool($regex)) {
            return [[], [], 'regex须为布尔值'];
        }

        $patterns = [];
        $regexes  = [];
        $reason   = '';

        foreach ($pattern_in as $term) {
            if (!is_string($term)) {
                return [[], [], 'pattern每项须为字符串'];
            }

            if ('' === $term || isset($patterns[$term])) {
                continue;
            }

            if (!mb_check_encoding($term, 'UTF-8') || false !== strpbrk($term, "\r\n\0")) {
                return [[], [], 'pattern须为不含换行和NUL的UTF-8文本'];
            }

            $patterns[$term] = true;

            if (!$regex) {
                continue;
            }

            $expr = '/' . $term . '/iu';

            try {
                $compiled = preg_match($expr, '');
            } catch (\Throwable $error) {
                $compiled = false;
                $reason   = $error->getMessage();
            }

            if (false === $compiled || PREG_NO_ERROR !== preg_last_error()) {
                return [[], [], '正则无效：' . $term . '（'
                    . ('' !== $reason ? $reason : preg_last_error_msg())
                    . '）；分隔符为/，内部斜杠要转义'];
            }

            $regexes[] = $expr;
        }

        $result = [array_keys($patterns), $regexes, ''];

        unset($pattern_in, $regex, $term, $patterns, $expr, $compiled, $reason, $regexes);
        return $result;
    }

    /**
     * @param mixed  $range
     * @param string $type
     *
     * @return array
     */
    private function normalizeReadRange(mixed $range, string $type): array
    {
        if ('image' === $type) {
            return [[0, 0], ''];
        }

        $got = json_encode($range, JSON_FORMAT);

        if (!is_array($range) || !array_is_list($range) || 2 < count($range)) {
            return [
                [],
                (
                'binary' === $type
                    ? '二进制read_range为[]、[字节偏移]或[字节偏移,字节数]，最多两个元素（收到'
                    : 'read_range为[]、[起始行,结束行]、[起始行]或[-N,行数]，最多两个元素（收到'
                ) . $got . '）'
            ];
        }

        if ([] === $range) {
            return [['binary' === $type ? 0 : 1, 0], ''];
        }

        [$from, $to] = [$range[0], $range[1] ?? 0];

        if (!is_int($from) || !is_int($to)) {
            return [[], ('binary' === $type ? '二进制' : '') . 'read_range的两端须为整数（收到' . $got . '）'];
        }

        if ('binary' === $type) {
            return 0 > $from || 0 > $to
                ? [[], '二进制read_range为[字节偏移]或[字节偏移,字节数]，均须非负整数，0读到末尾（收到' . $got . '）']
                : [[$from, $to], ''];
        }

        if (0 === $from) {
            return [[], '起始行从1起，读全文请传[]或省略read_range（收到' . $got . '）'];
        }

        if (0 > $from && 0 > $to) {
            return [[], 'read_range的[-N,行数]，第二个是行数不是行号，读到末尾传0（收到' . $got . '）'];
        }

        if (0 !== $to && $to < $from) {
            return [[], 'read_range的结束行不能小于起始行（收到' . $got . '）'];
        }

        $result = [[$from, $to], ''];

        unset($range, $type, $got, $from, $to);
        return $result;
    }

    /**
     * @param mixed $edits
     *
     * @return array
     */
    private function normalizeEdits(mixed $edits): array
    {
        if (!is_array($edits) || !array_is_list($edits) || [] === $edits) {
            return [[], 'edits须为非空编辑数组'];
        }

        $normalized = [];

        foreach ($edits as $index => $edit) {
            [$item, $error] = $this->normalizeEditUnit($edit);

            if ('' !== $error) {
                return [[], '第' . ($index + 1) . '项：' . $error];
            }

            $normalized[] = $item;
        }

        unset($edits, $index, $edit, $item, $error);
        return [$normalized, ''];
    }

    /**
     * @param mixed $edit
     *
     * @return array
     */
    private function normalizeEditUnit(mixed $edit): array
    {
        if (!is_array($edit)) {
            return [[], '编辑项须为对象'];
        }

        $op = $edit['op'] ?? null;

        if (null === $op) {
            [$op, $error] = $this->inferOp($edit);

            if ('' !== $error) {
                return [[], $error];
            }

            $edit['op']          = $op;
            $edit['op_inferred'] = true;
        }

        if (!is_string($op) || !in_array($op, self::EDIT_OPS, true)) {
            return [[], (is_string($op)
                    ? 'op参数错误：' . json_encode($op, JSON_FORMAT)
                    : 'op须为字符串' . $this->showValue($op)) . '，仅支持：' . implode('/', self::EDIT_OPS)];
        }

        $unknown = array_values(array_diff(array_keys($edit), [...self::EDIT_FIELDS[$op], 'op_inferred']));

        if ([] !== $unknown) {
            return [[], '未知参数' . implode('/', $unknown) . '，' . $op . '仅支持：' . implode('/', self::EDIT_FIELDS[$op])];
        }

        $result = match ($op) {
            'write', 'write_base64' => $this->normalizeWriteEdit($edit),
            'replace' => $this->normalizeReplaceEdit($edit),
            'insert_lines' => $this->normalizeInsertEdit($edit),
            'replace_lines' => $this->normalizeReplaceLinesEdit($edit),
        };

        unset($edit, $op, $error, $unknown);
        return $result;
    }

    /**
     * @param array $edit
     *
     * @return array
     */
    private function normalizeWriteEdit(array $edit): array
    {
        if ('write_base64' === $edit['op']) {
            if (!is_string($edit['new'] ?? null)) {
                return [$edit, 'new须为Base64字符串' . $this->showValue($edit['new'] ?? null)];
            }
        } else {
            [$new, $error] = $this->textField($edit['new'] ?? null, 'new');

            if ('' !== $error) {
                return [$edit, $error];
            }

            $edit['new'] = $new;
        }

        [$append, $error] = $this->boolField($edit['append'] ?? null, 'append');
        $edit['append'] = $append;

        $result = [$edit, $error];

        unset($edit, $new, $append, $error);
        return $result;
    }

    /**
     * @param array $edit
     *
     * @return array
     */
    private function normalizeReplaceEdit(array $edit): array
    {
        [$old, $error] = $this->textField($edit['old'] ?? null, 'old');

        if ('' !== $error) {
            return [$edit, $error];
        }

        if ('' === $old) {
            return [$edit, 'old不能为空；插入文本请用insert_lines'];
        }

        [$new, $error] = $this->textField($edit['new'] ?? null, 'new');

        if ('' !== $error) {
            return [$edit, $error];
        }

        [$count, $error] = $this->intField($edit['count'] ?? null, 'count');

        if ('' === $error && null !== $count && 1 > $count) {
            $error = 'count须大于0；不限处数请省略count';
        }

        [$regex, $error2] = $this->boolField($edit['regex'] ?? null, 'regex');
        $error = '' !== $error ? $error : $error2;

        if ('' !== $error) {
            return [$edit, $error];
        }

        [$ignore_case, $error2] = $this->boolField($edit['ignore_case'] ?? null, 'ignore_case');
        $error = '' !== $error2 ? $error2 : $error;
        [$start, $error2] = $this->lineField($edit['start'] ?? null, 'start');
        $error = '' !== $error2 ? $error2 : $error;
        [$end, $error2] = $this->lineField($edit['end'] ?? null, 'end');
        $error = '' !== $error2 ? $error2 : $error;

        if ('' !== $error) {
            return [$edit, $error];
        }

        if (null === $start && null !== $end) {
            return [$edit, '只给end时须同时给start'];
        }

        if (null !== $start && null !== $end && 0 < $start && 0 < $end && $end < $start) {
            return [$edit, 'end=' . $end . '不能小于start=' . $start];
        }

        $edit['old']         = $old;
        $edit['new']         = $new;
        $edit['count']       = $count ?? 0;
        $edit['regex']       = $regex;
        $edit['ignore_case'] = $ignore_case;
        $edit['start']       = $start;
        $edit['end']         = $end;

        unset($old, $error, $new, $count, $regex, $error2, $ignore_case, $start, $end);
        return [$edit, ''];
    }

    /**
     * @param array $edit
     *
     * @return array
     */
    private function normalizeInsertEdit(array $edit): array
    {
        [$new, $error] = $this->textField($edit['new'] ?? null, 'new');

        if ('' !== $error) {
            return [$edit, $error];
        }

        [$line, $error] = $this->lineField($edit['line'] ?? null, 'line');

        if ('' !== $error) {
            return [$edit, $error];
        }

        [$before, $error] = $this->anchorField($edit['before'] ?? null, 'before');

        if ('' !== $error) {
            return [$edit, $error];
        }

        [$after, $error] = $this->anchorField($edit['after'] ?? null, 'after');

        if ('' !== $error) {
            return [$edit, $error];
        }

        if (null !== $line && (null !== $before || null !== $after)) {
            return [$edit, 'line与before/after二选一，不能同时给'];
        }

        if (null !== $before && null !== $after) {
            return [$edit, 'insert_lines的before与after只能选一个；要插在两锚点之间请用replace_lines配new'];
        }

        if (null === $line && null === $before && null === $after) {
            return [$edit, 'insert_lines需要line或before或after'];
        }

        [$anchor, $error] = $this->anchorPick($edit['anchor'] ?? null, $before, $after);

        if ('' !== $error) {
            return [$edit, $error];
        }

        $edit['new']    = $new;
        $edit['line']   = $line;
        $edit['before'] = $before;
        $edit['after']  = $after;
        $edit['anchor'] = $anchor;

        unset($new, $error, $line, $before, $after, $anchor);
        return [$edit, ''];
    }

    /**
     * @param array $edit
     *
     * @return array
     */
    private function normalizeReplaceLinesEdit(array $edit): array
    {
        [$new, $error] = $this->textField($edit['new'] ?? null, 'new');

        if ('' !== $error) {
            return [$edit, $error];
        }

        [$start, $error] = $this->lineField($edit['start'] ?? null, 'start');

        if ('' !== $error) {
            return [$edit, $error];
        }

        [$end, $error] = $this->lineField($edit['end'] ?? null, 'end');

        if ('' !== $error) {
            return [$edit, $error];
        }

        [$before, $error] = $this->anchorField($edit['before'] ?? null, 'before');

        if ('' !== $error) {
            return [$edit, $error];
        }

        [$after, $error] = $this->anchorField($edit['after'] ?? null, 'after');

        if ('' !== $error) {
            return [$edit, $error];
        }

        if (null !== $start && null !== $before) {
            return [$edit, 'start与before冲突：before已确定起始行'];
        }

        if (null !== $end && null !== $after) {
            return [$edit, 'end与after冲突：after已确定结束行'];
        }

        if (null === $start && null === $before && null === $after) {
            return [$edit, 'replace_lines需要start或before或after'];
        }

        if (null === $start && null !== $end && null === $before && null === $after) {
            return [$edit, '只给end时须同时给start'];
        }

        if (null !== $start && null !== $end && 0 < $start && 0 < $end && $end < $start) {
            return [$edit, 'end=' . $end . '不能小于start=' . $start];
        }

        [$anchor, $error] = $this->anchorPick($edit['anchor'] ?? null, $before, $after);

        if ('' !== $error) {
            return [$edit, $error];
        }

        $edit['new']    = $new;
        $edit['start']  = $start;
        $edit['end']    = $end;
        $edit['before'] = $before;
        $edit['after']  = $after;
        $edit['anchor'] = $anchor;

        unset($new, $error, $start, $end, $before, $after, $anchor);
        return [$edit, ''];
    }

    /**
     * @param string $source
     * @param array  $edit
     * @param        $handle
     *
     * @return array
     */
    private function runWrite(string $source, array $edit, $handle): array
    {
        $eol     = $this->resolveEol($edit['new'], $this->detectEol($source));
        $content = $this->matchEol($edit['new'], $eol);

        if ($edit['append'] && '' !== $source) {
            [$bytes, $ends_with_newline, $error] = $this->copyInto($source, $handle);

            if ('' !== $error) {
                return [[], $error];
            }

            if ('' !== $content && 0 < $bytes && !$ends_with_newline && !$this->writeAll($handle, $eol)) {
                return [[], '临时文件写入失败'];
            }
        }

        $result = $this->writeAll($handle, $content)
            ? [['edit_type' => 'write'], '']
            : [[], '临时文件写入失败'];

        unset($source, $edit, $handle, $eol, $content, $bytes, $ends_with_newline, $error);
        return $result;
    }

    /**
     * @param string $source
     * @param array  $edit
     * @param        $handle
     *
     * @return array
     */
    private function runWriteBase64(string $source, array $edit, $handle): array
    {
        $bytes = base64_decode($edit['new'], true);

        if (false === $bytes || base64_encode($bytes) !== $edit['new']) {
            return [[], 'new须为标准Base64（含必要填充，无空白或data URI前缀）'];
        }

        if ($edit['append'] && '' !== $source) {
            [, , $error] = $this->copyInto($source, $handle);

            if ('' !== $error) {
                return [[], $error];
            }
        }

        $result = $this->writeAll($handle, $bytes)
            ? [['edit_type' => 'write_base64'], '']
            : [[], '临时文件写入失败'];

        unset($source, $edit, $handle, $bytes, $error);
        return $result;
    }

    /**
     * @param string $source
     * @param array  $edit
     * @param        $handle
     *
     * @return array
     */
    private function runReplace(string $source, array $edit, $handle): array
    {
        [$content, $index, $bom, $eol, $error] = $this->loadText($source);

        if ('' !== $error) {
            return [[], $error];
        }

        $body = substr($content, $bom);
        [$from, $to, $error] = $this->regionOffsets($index, strlen($body), $edit['start'], $edit['end']);

        if ('' !== $error) {
            return [[], $error];
        }

        $template = $this->matchEol($edit['new'], $this->resolveEol($edit['new'], $eol));
        $refs     = $edit['regex'] && (str_contains($template, '$') || str_contains($template, '\\'));

        [$matches, $error] = $this->collectMatches(substr($body, $from, $to - $from), $edit, $refs);

        if ('' !== $error) {
            return [[], $error];
        }

        $normalized = false;

        if ([] === $matches && "\r\n" === $eol
            && !str_contains($edit['old'], "\r") && str_contains($edit['old'], "\n")) {
            $retry        = $edit;
            $retry['old'] = str_replace("\n", "\r\n", $edit['old']);

            [$again, $again_error] = $this->collectMatches(substr($body, $from, $to - $from), $retry, $refs);

            if ([] !== $again) {
                $matches    = $again;
                $normalized = true;
            }

            unset($retry, $again, $again_error);
        }

        foreach ($matches as &$match) {
            $match[0] += $from;
        }

        unset($match);

        if ([] === $matches) {
            return [[], $this->replaceMissed($edit)];
        }

        $lines = $this->matchLines($index, $bom, $matches);
        $found = count($matches);

        if (0 < $edit['count'] && $edit['count'] !== $found) {
            return [[], '替换命中' . $found . '处（行' . $this->listLines($lines) . '），与count='
                . $edit['count'] . '不符；请缩小start/end或按实际处数改count'];
        }

        if (0 < $edit['count']) {
            $matches = array_slice($matches, 0, $edit['count']);
        }

        $cursor  = $from;
        $written = $this->writeAll($handle, substr($content, 0, $bom + $from));

        foreach ($matches as [$position, $size, $groups]) {
            $text = $template;

            if ($refs) {
                [$text, $error] = $this->expandRefs($template, $groups);

                if ('' !== $error) {
                    return [[], $error];
                }
            }

            $written = $written
                && $this->writeAll($handle, substr($body, $cursor, $position - $cursor))
                && $this->writeAll($handle, $text);

            if (!$written) {
                break;
            }

            $cursor = $position + $size;
        }

        if (!$written || !$this->writeAll($handle, substr($body, $cursor))) {
            return [[], '临时文件写入失败'];
        }

        $result = [
            'edit_type'    => 'replace',
            'replacements' => count($matches),
            'lines'        => [] === $lines ? [] : [min($lines), max($lines)],
        ];

        if ($normalized) {
            $result['newline_normalized'] = 'old已按文件CRLF重试命中';
        }

        unset($source, $edit, $handle, $content, $index, $bom, $eol, $error, $body, $from, $to, $template, $refs, $matches, $normalized, $lines, $found, $cursor, $written, $position, $size, $groups, $text);
        return [$result, ''];
    }

    /**
     * @param string $source
     * @param array  $edit
     * @param        $handle
     *
     * @return array
     */
    private function runInsertLines(string $source, array $edit, $handle): array
    {
        [$content, $index, , $eol, $error] = $this->loadText($source);

        if ('' !== $error) {
            return [[], $error];
        }

        $total = count($index);

        if (null !== $edit['line']) {
            [$at, $error] = $this->resolveLine($edit['line'], $total, 'line');

            if ('' !== $error) {
                return [[], $error];
            }

            if ($total + 1 < $at) {
                return [[], 'line=' . $edit['line'] . '超出总行数' . $total . '（插到末尾用line=' . ($total + 1) . '）'];
            }
        } else {
            [$at, $error] = $this->locateAnchor($content, $index, $edit['before'] ?? $edit['after'], $edit['anchor']);

            if ('' !== $error) {
                return [[], ($edit['before'] ?? false ? 'before：' : 'after：') . $error];
            }

            if (null === $edit['before']) {
                ++$at;
            }
        }

        $block_eol = $this->resolveEol($edit['new'], $eol);
        $block     = $this->matchEol($edit['new'], $block_eol);

        if ($at <= $total) {
            $cut = $index[$at - 1];

            if ('' !== $block && !str_ends_with($block, "\n")) {
                $block .= $block_eol;
            }

            $written = $this->writeSpliced($handle, substr($content, 0, $cut), $block, substr($content, $cut));
        } else {
            $separator = '' !== $block && '' !== $content && !str_ends_with($content, "\n") ? $eol : '';

            $written = $this->writeSpliced($handle, $content, $separator . $block, '');
        }

        $result = $written
            ? [['edit_type' => 'insert_lines', 'line' => $at], '']
            : [[], '临时文件写入失败'];

        unset($source, $edit, $handle, $content, $index, $eol, $error, $total, $at, $block_eol, $block, $cut, $written, $separator);
        return $result;
    }

    /**
     * @param string $source
     * @param array  $edit
     * @param        $handle
     *
     * @return array
     */
    private function runReplaceLines(string $source, array $edit, $handle): array
    {
        [$content, $index, , $eol, $error] = $this->loadText($source);

        if ('' !== $error) {
            return [[], $error];
        }

        [$start, $end, $error] = $this->resolveLineRegion($content, $index, $edit);

        if ('' !== $error) {
            return [[], $error];
        }

        $total        = count($index);
        $tail_from    = $end < $total ? $index[$end] : strlen($content);
        $block_eol    = $this->resolveEol($edit['new'], $eol);
        $block        = $this->matchEol($edit['new'], $block_eol);
        $last_newline = str_ends_with(substr($content, $index[$total - 1]), "\n");

        if ('' !== $block && !str_ends_with($block, "\n") && !($end === $total && !$last_newline)) {
            $block .= $block_eol;
        }

        $written = $this->writeSpliced(
            $handle,
            substr($content, 0, $index[$start - 1]),
            $block,
            substr($content, $tail_from)
        );

        $result = $written
            ? [['edit_type' => 'replace_lines', 'lines' => [$start, $end]], '']
            : [[], '临时文件写入失败'];

        unset($source, $edit, $handle, $content, $index, $eol, $error, $start, $end, $total, $tail_from, $block_eol, $block, $last_newline, $written);
        return $result;
    }

    /**
     * @param mixed  $value
     * @param string $field
     *
     * @return array
     */
    private function intField(mixed $value, string $field): array
    {
        if (null === $value) {
            return [null, ''];
        }

        if (!is_int($value)) {
            return [null, $field . '须为整数' . $this->showValue($value)];
        }

        unset($field);
        return [$value, ''];
    }

    /**
     * @param mixed  $value
     * @param string $field
     *
     * @return array
     */
    private function lineField(mixed $value, string $field): array
    {
        [$line, $error] = $this->intField($value, $field);

        if ('' !== $error) {
            return [null, $error];
        }

        if (0 === $line) {
            return [null, $field . '=0无效：行号从1起，负数从文件末尾倒数（-1为最后一行）'];
        }

        unset($value, $field, $error);
        return [$line, ''];
    }

    /**
     * @param string $content
     * @param int    $bom
     *
     * @return array
     */
    private function lineIndex(string $content, int $bom): array
    {
        $index  = [];
        $length = strlen($content);
        $offset = $bom;

        while ($offset < $length) {
            $index[] = $offset;
            $found   = strpos($content, "\n", $offset);

            if (false === $found) {
                break;
            }

            $offset = $found + 1;
        }

        unset($content, $bom, $length, $offset, $found);
        return $index;
    }

    /**
     * @param mixed  $value
     * @param string $field
     *
     * @return array
     */
    private function boolField(mixed $value, string $field): array
    {
        if (null === $value) {
            return [false, ''];
        }

        if (!is_bool($value)) {
            return [false, $field . '须为布尔值' . $this->showValue($value)];
        }

        unset($field);
        return [$value, ''];
    }

    /**
     * @param mixed  $text
     * @param string $field
     *
     * @return array|string[]
     */
    private function textField(mixed $text, string $field): array
    {
        if (!is_string($text)) {
            return [null, $field . '须为字符串' . $this->showValue($text)];
        }

        if (!mb_check_encoding($text, 'UTF-8')) {
            return [null, $field . '须为有效UTF-8文本'];
        }

        if (str_contains($text, "\0")) {
            return [null, $field . '不能包含NUL；二进制请用write_base64'];
        }

        if (str_contains(str_replace("\r\n", '', $text), "\r")) {
            return [null, $field . '换行仅支持LF或CRLF'];
        }

        unset($field);
        return [$text, ''];
    }

    /**
     * @param mixed       $value
     * @param string|null $before
     * @param string|null $after
     *
     * @return string[]
     */
    private function anchorPick(mixed $value, ?string $before, ?string $after): array
    {
        if (null === $value) {
            return ['', ''];
        }

        if (!in_array($value, ['first', 'last'], true)) {
            return ['', 'anchor仅支持first或last' . $this->showValue($value)];
        }

        if (null === $before && null === $after) {
            return ['', 'anchor仅在给出before或after时有效'];
        }

        unset($before, $after);
        return [$value, ''];
    }

    /**
     * @param mixed  $value
     * @param string $field
     *
     * @return array|string[]
     */
    private function anchorField(mixed $value, string $field): array
    {
        if (null === $value) {
            return [null, ''];
        }

        if (!is_string($value)) {
            return [null, $field . '须为字符串' . $this->showValue($value)];
        }

        if ('' === trim($value)) {
            return [null, $field . '不能为空；按行号定位请用line或start'];
        }

        if (false !== strpbrk($value, "\r\n\0")) {
            return [null, $field . '须为单行文本，不能含换行和NUL'];
        }

        if (!mb_check_encoding($value, 'UTF-8')) {
            return [null, $field . '须为有效UTF-8文本'];
        }

        unset($field);
        return [$value, ''];
    }

    /**
     * @param        $handle
     * @param int    $start
     * @param int    $end
     * @param array  $opt
     * @param string $fatal_error
     * @param int    $precount
     *
     * @return array
     */
    private function scanTextStream($handle, int $start, int $end, array $opt, string &$fatal_error, int $precount = 0): array
    {
        $total     = $precount;
        $matches   = 0;
        $returned  = 0;
        $remaining = 0;
        $eof       = false;
        $previous  = [];
        $output    = [];
        $matched   = [];
        $hits      = array_fill_keys($opt['patterns'], 0);

        while ($total < $end) {
            $result = $this->readTextLine($handle, true, false, $opt['encoding']);

            if (false === $result['line']) {
                if ('' !== $result['error']) {
                    $fatal_error = '第' . ($total + 1) . '行：' . $result['error'];
                }

                $eof = true;

                break;
            }

            ++$total;

            if ($total < $start) {
                continue;
            }

            $line = $result['line'];

            if (1 === $total && str_starts_with($line, "\xEF\xBB\xBF")) {
                $line = substr($line, 3);
            }

            if (str_ends_with($line, "\n")) {
                $line = substr($line, 0, -1);
            }

            if ([] === $opt['patterns']) {
                $output[$total] = $line;
                unset($result, $line);
                continue;
            }

            [$indexes, $col] = $this->matchLine($line, $opt);

            if ([] !== $indexes) {
                ++$matches;

                foreach ($indexes as $hit) {
                    ++$hits[$opt['patterns'][$hit]];
                }

                if ($returned < $opt['max_matches']) {
                    foreach ($previous as $number => $text) {
                        $output[$number] ??= $this->clipLine($text, -1);
                    }

                    $output[$total]  = $this->clipLine($line, $col);
                    $matched[$total] = true;
                    $remaining       = $opt['context'][1];

                    ++$returned;
                } elseif (0 < $remaining) {
                    $output[$total] = $this->clipLine($line, -1);
                    --$remaining;
                }
            } elseif (0 < $remaining) {
                $output[$total] = $this->clipLine($line, -1);
                --$remaining;
            }

            if (0 < $opt['context'][0]) {
                $previous[$total] = $line;

                if (count($previous) > $opt['context'][0]) {
                    unset($previous[array_key_first($previous)]);
                }
            }
        }

        $return_data = [
            'output'     => $output,
            'matched'    => $matched,
            'matches'    => $matches,
            'returned'   => $returned,
            'hits'       => $hits,
            'eof'        => $eof,
            'start'      => $start,
            'scanned_to' => $total
        ];

        unset($handle, $start, $end, $opt, $precount, $total, $matches, $returned, $remaining, $eof, $previous, $output, $matched, $hits, $result, $line, $indexes, $col, $hit, $number, $text);
        return $return_data;
    }

    /**
     * @param        $handle
     * @param string $file_path
     * @param array  $range
     * @param array  $opt
     *
     * @return array|string[]
     */
    private function scanWithDoubledBackslashes($handle, string $file_path, array $range, array $opt): array
    {
        $regexes = [];

        foreach ($opt['patterns'] as $term) {
            $expr = '/' . str_replace(chr(92), chr(92) . chr(92), $term) . '/iu';

            try {
                $compiled = preg_match($expr, '');
            } catch (\Throwable) {
                return [];
            }

            if (false === $compiled || PREG_NO_ERROR !== preg_last_error()) {
                return [];
            }

            $regexes[] = $expr;
        }

        if (!rewind($handle)) {
            return [];
        }

        $opt['regexes'] = $regexes;

        $result = 0 > $range[0]
            ? $this->readTextFileFromEnd($handle, $file_path, $range, $opt)
            : $this->readTextFile($handle, $file_path, $range, $opt);

        if (0 === ($result['total_matches'] ?? 0)) {
            return [];
        }

        $result['message'] = '按转义双写反斜杠后命中' . $result['total_matches'] . '处';

        unset($handle, $file_path, $range, $opt, $regexes, $term, $expr, $compiled);
        return $result;
    }

    /**
     * @param string $text
     * @param string $eol
     *
     * @return string
     */
    private function matchEol(string $text, string $eol): string
    {
        $text = str_replace("\r\n", "\n", $text);
        return "\n" === $eol ? $text : str_replace("\n", "\r\n", $text);
    }

    /**
     * @param string $line
     * @param int    $col
     *
     * @return string
     */
    private function clipLine(string $line, int $col): string
    {
        $length = mb_strlen($line, 'UTF-8');

        if (400 >= $length) {
            $return_data = $line;
        } elseif (0 >= $col) {
            $return_data = mb_substr($line, 0, 400, 'UTF-8') . '…';
        } else {
            $from = max(0, $col - 160);
            $to   = min($length, $col + 240);

            $return_data = (0 < $from ? '…' : '')
                . mb_substr($line, $from, $to - $from, 'UTF-8')
                . ($length > $to ? '…' : '');

            unset($from, $to);
        }

        unset($line, $col, $length);
        return $return_data;
    }

    /**
     * @param int[] $lines
     *
     * @return string
     */
    private function listLines(array $lines): string
    {
        $shown  = array_slice($lines, 0, 10);
        $result = implode(',', $shown) . (10 < count($lines) ? '…' : '');

        unset($lines, $shown);
        return $result;
    }

    /**
     * @param string $line
     * @param array  $opt
     *
     * @return array
     */
    private function matchLine(string $line, array $opt): array
    {
        $indexes = [];
        $column  = 0;

        foreach ($opt['patterns'] as $i => $term) {
            if ([] !== $opt['regexes']) {
                if (1 !== preg_match($opt['regexes'][$i], $line, $found, PREG_OFFSET_CAPTURE) || '' === ($found[0][0] ?? '')) {
                    continue;
                }

                $term     = $found[0][0];
                $position = mb_strlen(substr($line, 0, $found[0][1]), 'UTF-8');
            } else {
                $position = mb_stripos($line, $term, 0, 'UTF-8');

                if (false === $position) {
                    continue;
                }
            }

            $indexes[] = $i;
            $column    = 0 === $column ? $position + 1 : $column;
        }

        $result = [$indexes, $column];

        unset($line, $opt, $indexes, $column, $i, $term, $found, $position);
        return $result;
    }

    /**
     * @param array $index
     * @param int   $bom
     * @param array $matches
     *
     * @return array
     */
    private function matchLines(array $index, int $bom, array $matches): array
    {
        $total  = count($index);
        $lines  = [];
        $cursor = 0;

        foreach ($matches as [$position,]) {
            if (0 === $total) {
                break;
            }

            $offset = $bom + $position;

            while ($cursor + 1 < $total && $index[$cursor + 1] <= $offset) {
                ++$cursor;
            }

            $lines[] = $cursor + 1;
        }

        $lines = array_values(array_unique($lines));

        unset($index, $bom, $matches, $total, $cursor, $position, $offset);
        return $lines;
    }

    /**
     * @param string $path
     *
     * @return array
     */
    private function checkFileLines(string $path): array
    {
        try {
            $handle = fopen($path, 'rb');
        } catch (\Throwable) {
            $handle = false;
        }

        if (false === $handle) {
            return [0, '无法回读编辑结果：' . $path];
        }

        $total = 0;
        $error = '';

        try {
            while (true) {
                $result = $this->readTextLine($handle);

                if (false === $result['line']) {
                    if ('' !== $result['error']) {
                        $error = '编辑结果第' . ($total + 1) . '行起：' . $result['error'] . '；确认无误可传verify:false';
                    }

                    break;
                }

                ++$total;
            }
        } finally {
            fclose($handle);
        }

        unset($path, $handle, $result);
        return [$total, $error];
    }

    /**
     * @param string $path
     *
     * @return array
     */
    private function countFileLines(string $path): array
    {
        try {
            $handle = fopen($path, 'rb');
        } catch (\Throwable) {
            $handle = false;
        }

        if (false === $handle) {
            return [0, '无法回读编辑结果：' . $path];
        }

        $total = 0;
        $last  = "\n";

        try {
            while (!feof($handle)) {
                $chunk = fread($handle, 1048576);

                if (false === $chunk || '' === $chunk) {
                    break;
                }

                $total += substr_count($chunk, "\n");
                $last  = substr($chunk, -1);
            }
        } finally {
            fclose($handle);
        }

        unset($path, $handle, $chunk);
        return ["\n" === $last ? $total : $total + 1, ''];
    }

    /**
     * @param $handle
     *
     * @return int
     */
    private function countRemainingLines($handle): int
    {
        $lines     = 0;
        $last_char = '';

        while (true) {
            $chunk = fread($handle, 8388608);

            if (false === $chunk) {
                return -1;
            }

            if ('' === $chunk) {
                break;
            }

            $lines     += substr_count($chunk, "\n");
            $last_char = substr($chunk, -1);
        }

        if ('' !== $last_char && "\n" !== $last_char) {
            ++$lines;
        }

        unset($handle, $last_char, $chunk);
        return $lines;
    }

    /**
     * @param string $dir
     * @param array  $temps
     * @param string $error
     *
     * @return string|false
     */
    private function addTemp(string $dir, array &$temps, string &$error = ''): string|false
    {
        $error = '';

        try {
            $path = tempnam($dir, '.edit-');
        } catch (\Throwable $throwable) {
            $path  = false;
            $error = $throwable->getMessage();

            unset($throwable);
        }

        if (false !== $path) {
            $temps[] = $path;
        }

        unset($dir);
        return $path;
    }

    /**
     * @param string $source
     * @param array  $edit
     * @param string $temp_path
     * @param bool   $verify
     * @param bool   $byte_edit
     *
     * @return array
     */
    private function applyEdit(string $source, array $edit, string $temp_path, bool $verify, bool $byte_edit = false): array
    {
        try {
            $handle = fopen($temp_path, 'wb');
        } catch (\Throwable) {
            $handle = false;
        }

        if (false === $handle) {
            return [[], 0, '无法创建临时文件：' . $temp_path];
        }

        try {
            [$result, $error] = match ($edit['op']) {
                'write' => $this->runWrite($source, $edit, $handle),
                'write_base64' => $this->runWriteBase64($source, $edit, $handle),
                'replace' => $this->runReplace($source, $edit, $handle),
                'insert_lines' => $this->runInsertLines($source, $edit, $handle),
                'replace_lines' => $this->runReplaceLines($source, $edit, $handle),
            };
        } finally {
            fclose($handle);
        }

        if ('' !== $error) {
            return [[], 0, $error];
        }

        [$total, $error] = ('write_base64' !== $edit['op'] && $verify && !$byte_edit)
            ? $this->checkFileLines($temp_path)
            : $this->countFileLines($temp_path);

        if ('' !== $error) {
            return [[], 0, $error];
        }

        $result = [$result, $total, ''];

        unset($source, $edit, $temp_path, $verify, $byte_edit, $handle, $error, $total);
        return $result;
    }

    /**
     * @param string    $temp_path
     * @param int|false $file_perms
     *
     * @return void
     */
    private function applyFilePerms(string $temp_path, int|false $file_perms): void
    {
        try {
            chmod($temp_path, false === $file_perms ? 0600 : $file_perms & 07777);
        } catch (\Throwable) {
        }
    }

    /**
     * @param        $handle
     * @param string $data
     *
     * @return bool
     */
    private function writeAll($handle, string $data): bool
    {
        $offset = 0;
        $length = strlen($data);

        while ($offset < $length) {
            $written = fwrite($handle, substr($data, $offset, 1048576));

            if (false === $written || 0 === $written) {
                return false;
            }

            $offset += $written;
        }

        unset($handle, $data, $offset, $length, $written);
        return true;
    }

    /**
     * @param        $handle
     * @param string $prefix
     * @param string $block
     * @param string $suffix
     *
     * @return bool
     */
    private function writeSpliced($handle, string $prefix, string $block, string $suffix): bool
    {
        $result = $this->writeAll($handle, $prefix)
            && $this->writeAll($handle, $block)
            && $this->writeAll($handle, $suffix);

        unset($handle, $prefix, $block, $suffix);
        return $result;
    }

    /**
     * @param string $temp_path
     * @param string $data
     *
     * @return string
     */
    private function writeTemp(string $temp_path, string $data): string
    {
        try {
            $handle = fopen($temp_path, 'wb');
        } catch (\Throwable) {
            $handle = false;
        }

        if (false === $handle) {
            return '无法写入临时文件：' . $temp_path;
        }

        $error = '';

        try {
            $written = $this->writeAll($handle, $data);

            if (false === $written) {
                throw new \RuntimeException('文件写入时发生错误');
            }
        } catch (\Throwable $throwable) {
            $error = '临时文件"' . $temp_path . '"写入失败：' . $throwable->getMessage();
        }

        fclose($handle);

        unset($temp_path, $data, $handle, $written);
        return $error;
    }

    /**
     * @param string $source
     *
     * @return string
     */
    private function detectEol(string $source): string
    {
        if ('' === $source) {
            return '';
        }

        $result = $this->pickEol($this->readSample($source, self::PROBE_SAMPLE_BYTES));

        unset($source);
        return $result;
    }

    /**
     * @param string $path
     *
     * @return string
     */
    private function detectEncoding(string $path): string
    {
        $profile  = $this->probeSample($this->readSample($path, self::PROBE_SAMPLE_BYTES));
        $encoding = $profile['encoding'];

        unset($path, $profile);
        return $encoding;
    }

    /**
     * @param string $new
     * @param string $file_eol
     *
     * @return string
     */
    private function resolveEol(string $new, string $file_eol): string
    {
        if ('' !== $file_eol) {
            return $file_eol;
        }

        $own = $this->pickEol($new);

        unset($new, $file_eol);
        return '' !== $own ? $own : "\n";
    }

    /**
     * @param int|null $line
     * @param int      $total
     * @param string   $field
     *
     * @return array
     */
    private function resolveLine(?int $line, int $total, string $field): array
    {
        if (null === $line) {
            return [0, $field . '缺失'];
        }

        $resolved = 0 < $line ? $line : $total + $line + 1;

        if (1 > $resolved) {
            return [0, $field . '=' . $line . '超出总行数' . $total . '（负数从末尾倒数，-1为最后一行）'];
        }

        unset($line, $total, $field);
        return [$resolved, ''];
    }

    /**
     * @param string $content
     * @param array  $index
     * @param array  $edit
     *
     * @return array
     */
    private function resolveLineRegion(string $content, array $index, array $edit): array
    {
        $total  = count($index);
        $start  = null;
        $end    = null;
        $marker = null;

        if (null !== $edit['before']) {
            [$marker, $error] = $this->locateAnchor($content, $index, $edit['before'], $edit['anchor']);

            if ('' !== $error) {
                return [0, 0, 'before：' . $error];
            }
        }

        if (null !== $edit['after']) {
            [$hit, $error] = $this->locateAnchor(
                $content,
                $index,
                $edit['after'],
                '' !== $edit['anchor'] ? $edit['anchor'] : 'first',
                null === $marker ? 1 : $marker + 1
            );

            if ('' !== $error) {
                return [0, 0, 'after：' . $error];
            }

            $start = null === $marker ? $hit : $marker + 1;
            $end   = null === $marker ? $hit : $hit - 1;
        } elseif (null !== $marker) {
            $start = $marker;
        }

        if (null === $start) {
            [$start, $error] = $this->resolveLine($edit['start'], $total, 'start');

            if ('' !== $error) {
                return [0, 0, $error];
            }
        }

        if (null === $end) {
            [$end, $error] = $this->resolveLine($edit['end'] ?? $start, $total, 'end');

            if ('' !== $error) {
                return [0, 0, $error];
            }
        }

        if ($total < $start) {
            return [0, 0, 'start=' . ($edit['start'] ?? $start) . '超出总行数' . $total];
        }

        if ($end < $start) {
            return [0, 0, 'end=' . $end . '小于start=' . $start . '，区间内无行' . (null !== $edit['before'] && null !== $edit['after'] ? '（两锚点相邻）' : '')];
        }

        if ($end > $total) {
            $end = $total;
        }

        unset($content, $index, $edit, $total, $marker, $error, $hit);
        return [$start, $end, ''];
    }

    /**
     * @param string $path
     *
     * @return int|false
     */
    private function fileSize(string $path): int|false
    {
        try {
            return filesize($path);
        } catch (\Throwable) {
            return false;
        }
    }

    /**
     * @param string $path
     *
     * @return int|false
     */
    private function filePerms(string $path): int|false
    {
        try {
            return fileperms($path);
        } catch (\Throwable) {
            return false;
        }
    }

    /**
     * @param string $text
     *
     * @return string
     */
    private function pickEol(string $text): string
    {
        $lf   = substr_count($text, "\n");
        $crlf = substr_count($text, "\r\n");

        unset($text);
        return 0 === $lf ? '' : (2 * $crlf > $lf ? "\r\n" : "\n");
    }

    /**
     * @param string $sample
     *
     * @return string
     */
    private function describeEol(string $sample): string
    {
        $lf   = substr_count($sample, "\n");
        $crlf = substr_count($sample, "\r\n");

        $result = match (true) {
            0 === $lf => 'none',
            0 === $crlf => 'lf',
            $crlf === $lf => 'crlf',
            default => 'mixed',
        };

        unset($sample, $lf, $crlf);
        return $result;
    }

    /**
     * @param string $source
     *
     * @return array
     */
    private function loadText(string $source): array
    {
        if ('' === $source) {
            return ['', [], 0, "\n", ''];
        }

        try {
            $size = filesize($source);
        } catch (\Throwable) {
            $size = false;
        }

        if (false === $size) {
            return ['', [], 0, "\n", '无法读取当前内容：' . $source];
        }

        if (self::MAX_EDIT_BYTES < $size) {
            return ['', [], 0, "\n", '文件' . $this->humanSize($size) . '超过64MB，按行与按文本编辑需整体载入；请改用write覆写'];
        }

        try {
            $content = file_get_contents($source);
        } catch (\Throwable) {
            $content = false;
        }

        if (false === $content) {
            return ['', [], 0, "\n", '无法读取当前内容：' . $source];
        }

        $bom = str_starts_with($content, "\xEF\xBB\xBF") ? 3 : 0;

        $result = [$content, $this->lineIndex($content, $bom), $bom, $this->pickEol(substr($content, $bom)), ''];

        unset($source, $size, $content, $bom);
        return $result;
    }

    /**
     * @param string $source
     * @param        $handle
     *
     * @return array
     */
    private function copyInto(string $source, $handle): array
    {
        try {
            $src = fopen($source, 'rb');
        } catch (\Throwable) {
            $src = false;
        }

        if (false === $src) {
            return [0, true, '无法读取当前内容：' . $source];
        }

        try {
            $bytes = stream_copy_to_stream($src, $handle);

            if (false === $bytes) {
                return [0, true, '无法读取当前内容：' . $source];
            }

            if (0 === $bytes || 0 !== fseek($src, -1, SEEK_END)) {
                return [$bytes, true, ''];
            }

            $result = [$bytes, "\n" === fread($src, 1), ''];

            unset($source, $handle, $bytes);
            return $result;
        } finally {
            fclose($src);
            unset($src);
        }
    }

    /**
     * @param string $from
     * @param string $to
     * @param string $error
     *
     * @return bool
     */
    private function renameFile(string $from, string $to, string &$error = ''): bool
    {
        $error = '';

        try {
            $ok = rename($from, $to);
        } catch (\Throwable $throwable) {
            $ok    = false;
            $error = $throwable->getMessage();

            unset($throwable);
        }

        unset($from, $to);
        return $ok;
    }

    /**
     * @param string $content
     * @param array  $index
     * @param string $text
     * @param string $pick
     * @param int    $from
     *
     * @return array
     */
    private function locateAnchor(string $content, array $index, string $text, string $pick, int $from = 1): array
    {
        $total  = count($index);
        $needle = mb_strtolower($text, 'UTF-8');
        $hits   = [];

        for ($line = max(1, $from); $line <= $total; ++$line) {
            $start = $index[$line - 1];
            $end   = $line < $total ? $index[$line] : strlen($content);
            $body  = mb_strtolower(rtrim(substr($content, $start, $end - $start), "\r\n"), 'UTF-8');

            if (!str_contains($body, $needle)) {
                continue;
            }

            if ('first' === $pick) {
                return [$line, ''];
            }

            $hits[] = $line;

            if (20 <= count($hits)) {
                break;
            }
        }

        if ([] === $hits) {
            return [0, '锚点「' . $text . '」' . (1 < $from ? '在第' . $from . '行之后' : '')
                . '未找到；可先用readFile搜索核对'];
        }

        if (1 !== count($hits) && '' === $pick) {
            return [0, '锚点「' . $text . '」命中' . (20 === count($hits) ? '至少' : '')
                . count($hits) . '行（' . $this->listLines($hits) . '），请加长锚点或传anchor=first/last'];
        }

        $result = [$hits[count($hits) - 1], ''];

        unset($content, $index, $text, $pick, $from, $total, $needle, $hits, $line, $start, $end, $body);
        return $result;
    }

    /**
     * @param array $edit
     *
     * @return string
     */
    private function replaceMissed(array $edit): string
    {
        $result = (null !== $edit['start'] ? 'start–end行段内' : '文件中')
            . '未找到' . ($edit['regex'] ? '正则' : '文本') . '匹配'
            . ($edit['ignore_case'] ? '（已忽略大小写）' : '（区分大小写）')
            . '；查找内容「' . $this->preview($edit['old']) . '」，可先用readFile核对原文';

        unset($edit);
        return $result;
    }

    /**
     * @param string $dir_path
     *
     * @return bool
     */
    private function makeDirectory(string $dir_path): bool
    {
        try {
            return mkdir($dir_path, 0777, true) || is_dir($dir_path);
        } catch (\Throwable) {
            return is_dir($dir_path);
        }
    }

    /**
     * @param string $text
     * @param int    $limit
     *
     * @return string
     */
    private function preview(string $text, int $limit = 60): string
    {
        $text   = str_replace(["\r", "\n", "\t"], ['\\r', '\\n', '\\t'], $text);
        $result = mb_strwidth($text, 'UTF-8') <= $limit ? $text : mb_substr($text, 0, $limit, 'UTF-8') . '…';

        unset($text, $limit);
        return $result;
    }

    /**
     * @param array $edit
     *
     * @return string[]
     */
    private function inferOp(array $edit): array
    {
        $filled = fn(mixed $value): bool => null !== $value && '' !== $value;

        if ($filled($edit['old'] ?? null)) {
            return ['replace', ''];
        }

        if ($filled($edit['line'] ?? null)) {
            return ['insert_lines', ''];
        }

        if ($filled($edit['start'] ?? null) || $filled($edit['end'] ?? null)) {
            return ['replace_lines', ''];
        }

        if (true === ($edit['append'] ?? null)) {
            return ['write', ''];
        }

        $result = ['', '缺少op参数：' . (
            $filled($edit['before'] ?? null) || $filled($edit['after'] ?? null)
                ? '仅给before或after无法区分insert_lines与replace_lines'
                : '仅给new无法确认是否要覆写全文'
            ) . '，请补op（' . implode('/', self::EDIT_OPS) . '）'];

        unset($edit, $filled);
        return $result;
    }

    /**
     * @param mixed $value
     *
     * @return string
     */
    private function showValue(mixed $value): string
    {
        if (is_bool($value)) {
            return '（收到' . ($value ? 'true' : 'false') . '）';
        }

        if (is_scalar($value)) {
            return '（收到' . json_encode($value, JSON_FORMAT) . '）';
        }

        return '（收到' . gettype($value) . '）';
    }

    /**
     * @param int $bytes
     *
     * @return string
     */
    private function humanSize(int $bytes): string
    {
        return round($bytes / 1048576, 1) . 'MB';
    }

    /**
     * @param string $region
     * @param array  $edit
     * @param bool   $want_groups
     *
     * @return array
     */
    private function collectMatches(string $region, array $edit, bool $want_groups): array
    {
        if (!$edit['regex']) {
            $needle  = $edit['old'];
            $matches = [];
            $offset  = 0;

            while (false !== ($position = $edit['ignore_case']
                    ? stripos($region, $needle, $offset)
                    : strpos($region, $needle, $offset))) {
                $matches[] = [$position, strlen($needle), []];
                $offset    = $position + strlen($needle);
            }

            return [$matches, ''];
        }

        $pattern = '/' . $edit['old'] . '/' . ($edit['ignore_case'] ? 'i' : '') . 'u';

        try {
            $flags = PREG_OFFSET_CAPTURE | PREG_UNMATCHED_AS_NULL | ($want_groups ? PREG_SET_ORDER : 0);
            $found = preg_match_all($pattern, $region, $sets, $flags);
        } catch (\Throwable $throwable) {
            return [[], '正则无效：' . $throwable->getMessage() . '（表达式 ' . $this->preview($edit['old']) . '）'];
        }

        if (false === $found) {
            return [[], '正则匹配失败：' . preg_last_error_msg() . '（表达式 ' . $this->preview($edit['old']) . '）'];
        }

        $matches  = [];
        $taken_to = 0;
        $hits     = $want_groups ? $sets : ($sets[0] ?? []);

        foreach ($hits as $hit) {
            $pair     = $want_groups ? ($hit[0] ?? []) : $hit;
            $text     = $pair[0] ?? null;
            $position = $pair[1] ?? -1;

            if (!is_string($text) || '' === $text || 0 > $position || $position < $taken_to) {
                continue;
            }

            $matches[] = [$position, strlen($text), $want_groups ? $hit : []];
            $taken_to  = $position + strlen($text);
        }

        if ([] === $matches && 0 < $found) {
            return [[], '正则命中均为空串，无法替换；请检查表达式'];
        }

        unset($region, $edit, $want_groups, $needle, $offset, $position, $pattern, $flags, $found, $sets, $throwable, $taken_to, $hits, $hit, $pair, $text);
        return [$matches, ''];
    }

    /**
     * @param array $scanned
     * @param int   $total_lines
     * @param array $opt
     *
     * @return array
     */
    private function renderTextResult(array $scanned, int $total_lines, array $opt): array
    {
        $searching = [] !== $opt['patterns'];

        $result = [
            'status'      => 'success',
            'file_type'   => 'text',
            'total_lines' => $total_lines,
            'content'     => ''
        ];

        if ($searching) {
            $result['total_matches']    = $scanned['matches'];
            $result['matches_returned'] = $scanned['returned'];

            if (1 < count($opt['patterns'])) {
                $result['pattern_hits'] = $scanned['hits'];
            }
        }

        if ([] !== $scanned['output']) {
            $formatted = [];
            $last      = 0;

            foreach ($scanned['output'] as $number => $text) {
                if (0 < $last && $number > $last + 1) {
                    $formatted[] = '...';
                }

                $prefix      = isset($scanned['matched'][$number]) ? '>> ' : '';
                $formatted[] = $opt['line_numbers'] ? $prefix . $number . ': ' . $text : $prefix . $text;

                $last = $number;
            }

            $result['content'] = implode("\n", $formatted);

            unset($scanned, $total_lines, $opt, $searching, $formatted, $last, $number, $text, $prefix);
            return $result;
        }

        if (0 === $total_lines) {
            $result['message'] = '文件为空';
        } elseif ($scanned['start'] > $total_lines) {
            $result['message'] = '起始行超出总行数（共' . $total_lines . '行）';
        } elseif ($searching) {
            $result['message'] = '范围内无匹配行';

            if ($scanned['scanned_to'] < $total_lines) {
                $result['message'] .= '（已扫至第' . $scanned['scanned_to'] . '行，共' . $total_lines . '行）';
            }

            if ([] !== $opt['regexes'] && str_contains(implode('', $opt['patterns']), chr(92))) {
                $result['message'] .= '（正则含反斜杠：若你要匹配的是转义符本身，入参里需写成两个反斜杠；不确定就改用字符类，如[0-9]）';
            }
        }

        unset($scanned, $total_lines, $opt, $searching);
        return $result;
    }

    /**
     * @param string $template
     * @param array  $groups
     *
     * @return string[]
     */
    private function expandRefs(string $template, array $groups): array
    {
        $length = strlen($template);
        $count  = 0;

        foreach (array_keys($groups) as $key) {
            if (is_int($key) && $key > $count) {
                $count = $key;
            }
        }

        $text   = '';
        $offset = 0;

        while ($offset < $length) {
            $char = $template[$offset];
            $next = $offset + 1 < $length ? $template[$offset + 1] : '';

            if ('\\' === $char && ('$' === $next || '\\' === $next)) {
                $text   .= $next;
                $offset += 2;
                continue;
            }

            if ('$' !== $char) {
                $text .= $char;
                ++$offset;
                continue;
            }

            if ('$' === $next) {
                $text   .= '$';
                $offset += 2;
                continue;
            }

            if ('{' === $next) {
                $closed = strpos($template, '}', $offset + 2);

                if (false === $closed) {
                    return ['', '替换模板中的${缺少收尾大括号（' . $this->preview($template) . '）'];
                }

                $name   = substr($template, $offset + 2, $closed - $offset - 2);
                $brace  = true;
                $offset = $closed + 1;
            } else {
                $digits = '';

                while (2 > strlen($digits) && $offset + 1 + strlen($digits) < $length
                    && ctype_digit($template[$offset + 1 + strlen($digits)])) {
                    $digits .= $template[$offset + 1 + strlen($digits)];
                }

                if ('' === $digits) {
                    $text .= '$';
                    ++$offset;
                    continue;
                }

                $name   = $digits;
                $brace  = false;
                $offset += 1 + strlen($digits);
            }

            if (!array_key_exists($name, $groups)) {
                return ['', '替换模板引用' . ($brace ? '${' . $name . '}' : '$' . $name) . '，但'
                    . (
                    $brace
                        ? '表达式无该命名捕获组'
                        : '表达式' . (0 === $count ? '无捕获组' : '仅' . $count . '个捕获组（$1-$' . $count . '）')
                    ) . '；字面$请改写$$'];
            }

            $value = $groups[$name][0] ?? null;
            $text  .= is_string($value) ? $value : '';
        }

        unset($template, $groups, $length, $count, $key, $offset, $char, $next, $closed, $name, $brace, $digits, $value);
        return [$text, ''];
    }

    /**
     * @param string $sample
     *
     * @return array
     */
    private function probeSample(string $sample): array
    {
        $utf16    = $this->utf16Bom($sample);
        $encoding = 'UTF-8';

        if ('' !== $utf16) {
            $encoding = $utf16;
        } elseif ('' !== $sample && !mb_check_encoding($sample, 'UTF-8')) {
            $encoding = mb_detect_encoding($sample, ['GB18030', 'BIG-5'], true) ?: 'UNKNOWN';
        }

        $bom = str_starts_with($sample, "\xEF\xBB\xBF") || '' !== $utf16;

        $result = [
            'encoding'    => $encoding,
            'line_ending' => $this->describeEol($sample),
            'bom'         => $bom
        ];

        unset($sample, $utf16, $encoding, $bom);
        return $result;
    }

    /**
     * @param array    $index
     * @param int      $length
     * @param int|null $start
     * @param int|null $end
     *
     * @return array
     */
    private function regionOffsets(array $index, int $length, ?int $start, ?int $end): array
    {
        $total = count($index);
        $from  = 0;
        $to    = $length;

        if (null !== $start) {
            [$line, $error] = $this->resolveLine($start, $total, 'start');

            if ('' !== $error) {
                return [0, 0, $error];
            }

            if ($total < $line) {
                return [0, 0, 'start=' . $start . '超出总行数' . $total];
            }

            $from = $index[$line - 1];
        }

        if (null !== $end) {
            [$line, $error] = $this->resolveLine($end, $total, 'end');

            if ('' !== $error) {
                return [0, 0, $error];
            }

            if ($total < $line) {
                return [0, 0, 'end=' . $end . '超出总行数' . $total];
            }

            $to = $line < $total ? $index[$line] : $length;
        }

        if ($to < $from) {
            return [0, 0, 'end行在start行之前，区间内无行'];
        }

        unset($index, $length, $start, $end, $total, $line, $error);
        return [$from, $to, ''];
    }

    /**
     * @param array $edits
     *
     * @return string
     */
    private function byteEditBlocker(array $edits): string
    {
        foreach ($edits as $index => $edit) {
            if (in_array($edit['op'], ['write', 'write_base64'], true)) {
                continue;
            }

            foreach (['new', 'old'] as $field) {
                if (!isset($edit[$field]) || !is_string($edit[$field]) || '' === $edit[$field]) {
                    continue;
                }

                if (!mb_check_encoding($edit[$field], 'ASCII')) {
                    return '第' . ($index + 1) . '项' . $edit['op'] . '的' . $field . '含非ASCII字符，按字节编辑无法转码；请先转为UTF-8，或改用write覆写';
                }
            }
        }

        unset($edits, $index, $edit, $field);
        return '';
    }

    /**
     * @param string $encoding
     * @param string $line_ending
     * @param bool   $bom
     *
     * @return array
     */
    private function textMetaFromProfile(string $encoding, string $line_ending, bool $bom): array
    {
        $result = [
            'encoding'    => $encoding,
            'line_ending' => $line_ending,
            'bom'         => $bom
        ];

        unset($encoding, $line_ending, $bom);
        return $result;
    }

    /**
     * @param string $sample
     *
     * @return string
     */
    private function utf16Bom(string $sample): string
    {
        $result = '';

        foreach (self::UTF16_BOMS as $encoding => $bom) {
            if (str_starts_with($sample, $bom)) {
                $result = $encoding;
                break;
            }
        }

        unset($sample, $encoding, $bom);
        return $result;
    }

    /**
     * @param string $path
     * @param string $encoding
     *
     * @return array
     */
    private function utf16Stream(string $path, string $encoding): array
    {
        $size = $this->fileSize($path);

        if (false === $size) {
            return [null, '', '无法读取文件大小：' . $path];
        }

        if (self::MAX_EDIT_BYTES < $size) {
            return [null, '', 'UTF-16文件' . $this->humanSize($size) . '超过64MB，无法整体转码读取，请先转为UTF-8：' . $path];
        }

        try {
            $raw = file_get_contents($path);
        } catch (\Throwable) {
            $raw = false;
        }

        if (false === $raw) {
            return [null, '', '无法读取UTF-16文件：' . $path];
        }

        $utf8 = mb_convert_encoding(substr($raw, 2), 'UTF-8', $encoding);

        if (false === $utf8) {
            return [null, '', 'UTF-16文件按' . $encoding . '转UTF-8失败：' . $path];
        }

        $eol = $this->describeEol($utf8);

        try {
            $stream = fopen('php://temp', 'r+b');
        } catch (\Throwable) {
            $stream = false;
        }

        if (false === $stream || !$this->writeAll($stream, $utf8) || !rewind($stream)) {
            if (false !== $stream) {
                fclose($stream);
            }

            unset($path, $encoding, $size, $raw, $utf8, $eol, $stream);

            return [null, '', '无法写入UTF-16转码缓冲区'];
        }

        unset($path, $encoding, $size, $raw, $utf8);
        return [$stream, $eol, ''];
    }

    /**
     * @param string $text
     * @param string $enc
     *
     * @return string
     */
    private function toUtf8(string $text, string $enc): string
    {
        if ('' === $text || !mb_check_encoding($text, $enc)) {
            unset($text, $enc);

            return '';
        }

        $utf8   = mb_convert_encoding($text, 'UTF-8', $enc);
        $result = false === $utf8 ? '' : $utf8;

        unset($text, $enc, $utf8);
        return $result;
    }

    /**
     * @param string $path
     * @param string $enc
     *
     * @return array|string[]
     */
    private function utf8Snapshot(string $path, string $enc): array
    {
        try {
            $raw = file_get_contents($path);
        } catch (\Throwable) {
            $raw = false;
        }

        if (false === $raw) {
            return ['', '', '无法读取源文件用于编码转换：' . $path];
        }

        $utf8 = mb_convert_encoding($raw, 'UTF-8', $enc);

        if (false === $utf8) {
            return ['', '', '文件按 ' . $enc . ' 转UTF-8失败：' . $path];
        }

        if (mb_convert_encoding($utf8, $enc, 'UTF-8') !== $raw) {
            return ['', '', '文件编码 ' . $enc . ' 往返不可逆，拒编辑以免损坏原文：' . $path];
        }

        $bom = isset(self::UTF16_BOMS[$enc]) && str_starts_with($utf8, "\xEF\xBB\xBF")
            ? self::UTF16_BOMS[$enc]
            : '';

        if ('' !== $bom) {
            $utf8 = substr($utf8, 3);
        }

        unset($path, $enc, $raw);
        return [$utf8, $bom, ''];
    }
}