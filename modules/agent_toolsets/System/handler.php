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
     * 读取或搜索单个文件：按内容判定类型后分派到图片、二进制、文本三条路径。
     *
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     */
    public function readFile(array $payload_data, agent_core $agent_core): array
    {
        $file_path = $agent_core->core->utils->securePath($payload_data['file_path']);

        if (!is_file($file_path)) {
            return ['status' => 'error', 'error' => (file_exists($file_path) ? '目标不是文件：' : '文件不存在：') . $file_path];
        }

        $handle = fopen($file_path, 'rb');

        if (false === $handle) {
            return ['status' => 'error', 'error' => '文件打开失败：' . $file_path];
        }

        try {
            $sample = fread($handle, 8192);

            if (false === $sample) {
                return ['status' => 'error', 'error' => '文件读取失败：' . $file_path];
            }

            // 只看文件头取样判定类型，扩展名不作数
            $type = '' !== $agent_core->core->utils->getImageType($sample)
                ? 'image'
                : (str_contains($sample, "\0") ? 'binary' : 'text');

            [$range, $opt, $error] = $this->normalizeReadArgs($payload_data, $type);

            if ('' !== $error) {
                return ['status' => 'error', 'error' => $error];
            }

            $payload_data['file_path'] = $file_path;

            if ('image' === $type) {
                $result = $this->readImage($payload_data, $agent_core, $handle);
            } elseif ('binary' === $type) {
                if ([] !== $opt['patterns']) {
                    return ['status' => 'error', 'error' => '二进制文件不支持pattern搜索'];
                }

                $result = $this->readBinaryFile($handle, $file_path, $range[0], $range[1]);
            } else {
                if (!rewind($handle)) {
                    return ['status' => 'error', 'error' => '文件定位失败：' . $file_path];
                }

                $result = 0 > $range[0]
                    ? $this->readTextFileFromEnd($handle, $file_path, $range, $opt)
                    : $this->readTextFile($handle, $file_path, $range, $opt);

                // 反斜杠少写一层时正则照样合法、只是永不命中，最容易被误读成“文件里没有”
                if (
                    [] !== $opt['regexes']
                    && 0 === ($result['total_matches'] ?? -1)
                    && str_contains(implode('', $opt['patterns']), chr(92))
                ) {
                    $retried = $this->scanWithDoubledBackslashes($handle, $file_path, $range, $opt);

                    if ([] !== $retried) {
                        $result = $retried;
                    }

                    unset($retried);
                }
            }
        } finally {
            fclose($handle);
        }

        unset($payload_data, $agent_core, $file_path, $handle, $sample, $type, $range, $opt, $error);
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
        $source_handle = false;
        $temp_handle   = false;
        $temp_path     = false;

        try {
            $edits = $payload_data['edits'] ?? null;

            if (!is_array($edits) || !array_is_list($edits) || [] === $edits) {
                return ['status' => 'error', 'error' => 'edits须为非空编辑数组'];
            }

            foreach ($edits as $index => $edit) {
                $error = $this->validateEdit($edit);

                if ('' !== $error) {
                    return ['status' => 'error', 'error' => '第' . ($index + 1) . '项：' . $error];
                }
            }

            $file_path = $agent_core->core->utils->securePath($payload_data['file_path']);
            $file_dir  = dirname($file_path);
            $exists    = is_file($file_path);

            if (file_exists($file_path) && !$exists) {
                return ['status' => 'error', 'error' => '目标不是文件'];
            }

            if (!$exists && !in_array($edits[0]['op'], ['write', 'write_base64'], true)) {
                return ['status' => 'error', 'error' => '文件不存在，首项须为全文写入'];
            }

            if (!is_dir($file_dir)) {
                try {
                    $mkdir = mkdir($file_dir, 0777, true);
                } catch (\Throwable) {
                    $mkdir = is_dir($file_dir);
                }

                if (!$mkdir) {
                    return ['status' => 'error', 'error' => '无法创建目标目录'];
                }

                unset($mkdir);
            }

            $source_handle = $exists ? fopen($file_path, 'rb') : tmpfile();

            if (false === $source_handle) {
                return ['status' => 'error', 'error' => '无法打开输入文件'];
            }

            $results     = [];
            $has_replace = false;

            foreach ($edits as $index => $edit) {
                $has_replace = $has_replace || ('replace' === $edit['op']);
                $temp_handle = tmpfile();

                if (false === $temp_handle) {
                    return ['status' => 'error', 'error' => '无法创建临时流'];
                }

                $result = $this->applyEdit($source_handle, $temp_handle, $edit);

                if ('success' !== $result['status']) {
                    return ['status' => 'error', 'error' => '第' . ($index + 1) . '项：' . $result['error'] . '，目标文件未改'];
                }

                fclose($source_handle);
                $source_handle = $temp_handle;

                $results[]   = $result;
                $temp_handle = false;
            }

            $temp_path   = tempnam($file_dir, '.edit-');
            $temp_handle = false !== $temp_path ? fopen($temp_path, 'w+b') : false;

            if (false === $temp_handle || false === stream_copy_to_stream($source_handle, $temp_handle) || !fflush($temp_handle)) {
                return ['status' => 'error', 'error' => '最终文件准备失败，目标文件未改'];
            }

            $bytes_written = ftell($temp_handle);

            if ($exists) {
                try {
                    $file_perms = fileperms($file_path);
                } catch (\Throwable) {
                    $file_perms = false;
                }
            } else {
                $file_perms = false;
            }

            fclose($temp_handle);
            $temp_handle = false;
            fclose($source_handle);
            $source_handle = false;

            $this->applyFilePerms($temp_path, $file_perms);

            try {
                $renamed = rename($temp_path, $file_path);
            } catch (\Throwable) {
                $renamed = false;
            }

            if (false === $bytes_written || !$renamed) {
                return ['status' => 'error', 'error' => '无法提交编辑文件，目标文件未改'];
            }

            clearstatcache(true, $file_path);

            $payload_data = [
                'status'        => 'success',
                'file_path'     => $file_path,
                'edit_type'     => 'batch',
                'bytes_written' => $bytes_written,
                'edits'         => $results
            ];

            if ($has_replace) {
                $payload_data['replacements'] = array_sum(array_column($results, 'replacements'));
            }

            return $payload_data;
        } catch (\Throwable $throwable) {
            return ['status' => 'error', 'error' => '文件编辑失败：' . $throwable->getMessage()];
        } finally {
            if (is_resource($source_handle)) {
                fclose($source_handle);
            }

            if (is_resource($temp_handle)) {
                fclose($temp_handle);
            }

            if (false !== $temp_path && is_file($temp_path)) {
                unlink($temp_path);
            }

            unset($payload_data, $agent_core, $source_handle, $has_replace, $temp_handle, $temp_path, $edits, $index, $edit, $error, $file_path, $file_dir, $exists, $results, $result, $bytes_written, $file_perms, $renamed);
        }
    }

    /**
     * 参数校验与规范化：一次校验成型，range 统一补成两元素。
     *
     * @param array  $payload_data
     * @param string $type image|binary|text
     *
     * @return array [range, opt, error]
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

        if (!is_int($max_matches) || 1 > $max_matches || 200 < $max_matches) {
            return [[], [], 'max_matches须为1至200的整数'];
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

        $opt = [
            'patterns'     => $patterns,
            'regexes'      => $regexes,
            'context'      => is_array($context) && 2 === count($context) ? $context : [3, 3],
            'max_matches'  => $max_matches,
            'line_numbers' => $line_numbers
        ];

        unset($payload_data, $type, $patterns, $regexes, $max_matches, $line_numbers, $context, $error);
        return [$range, $opt, ''];
    }

    /**
     * pattern 规范化：去空去重、校验编码，regex 开启时一并编译，非法当场报错。
     *
     * @param mixed $pattern_in
     * @param mixed $regex
     *
     * @return array [patterns, regexes, error]
     */
    private function normalizePatterns(mixed $pattern_in, mixed $regex): array
    {
        // pattern 是联合类型，框架的类型校验对联合类型不生效，数字/布尔会原样到这里
        if (is_scalar($pattern_in)) {
            $pattern_in = [(string)$pattern_in];
        }

        if (!is_array($pattern_in) || !array_is_list($pattern_in) || 8 < count($pattern_in)) {
            return [[], [], 'pattern须为字符串或最多8个字符串的数组'];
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

        unset($pattern_in, $regex, $term, $expr, $compiled, $reason);
        return [array_keys($patterns), $regexes, ''];
    }

    /**
     * read_range 校验与补全：二进制按字节、文本按行，均补成两元素。
     *
     * @param mixed  $range
     * @param string $type image|binary|text
     *
     * @return array [range, error]
     */
    private function normalizeReadRange(mixed $range, string $type): array
    {
        if ('image' === $type) {
            return [[0, 0], ''];
        }

        $got = json_encode($range, JSON_UNESCAPED_UNICODE);

        if (!is_array($range) || !array_is_list($range) || 2 < count($range)) {
            return [[], ('binary' === $type
                    ? '二进制read_range为[]、[字节偏移]或[字节偏移,字节数]，最多两个元素（收到'
                    : 'read_range为[]、[起始行,结束行]、[起始行]或[-N,行数]，最多两个元素（收到') . $got . '）'];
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

        // 三种写歪的情形分别点名，不把整段用法再吐一遍
        if (0 === $from) {
            return [[], '起始行从1起，读全文请传[]或省略read_range（收到' . $got . '）'];
        }

        if (0 > $from && 0 > $to) {
            return [[], 'read_range的[-N,行数]第二段是行数不是行号，读到末尾传0（收到' . $got . '）'];
        }

        if (0 !== $to && $to < $from) {
            return [[], 'read_range的结束行不能小于起始行（收到' . $got . '）'];
        }

        return [[$from, $to], ''];
    }

    /**
     * 正向读取：从起始行扫到区间上界，再补齐真实总行数。
     *
     * @param        $handle
     * @param string $file_path
     * @param array  $range
     * @param array  $opt
     *
     * @return array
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
        }

        $return_data = $this->renderTextResult($scanned, $total_lines, $opt);

        unset($handle, $file_path, $range, $opt, $fatal_error, $scanned, $start, $end, $total_lines, $rest);
        return $return_data;
    }

    /**
     * 反斜杠翻倍重试：模型少写一层转义时正则依旧合法、只是永不命中，重扫一遍兜底。
     * patterns 保持原样，只换 regexes，命中计数与展示仍以模型传入的字面为准。
     *
     * @param        $handle
     * @param string $file_path
     * @param array  $range
     * @param array  $opt
     *
     * @return array 重试命中则返回结果，否则空数组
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

        $result['message'] = '按双写反斜杠重试后命中' . $result['total_matches'] . '处（原写法的反斜杠被正则当作转义符）';

        unset($handle, $file_path, $range, $opt, $regexes, $term, $expr, $compiled);
        return $result;
    }

    /**
     * 反向读取：先建立行首偏移索引，再定位到目标起始行正向扫描。
     *
     * @param        $handle
     * @param string $file_path
     * @param array  $range
     * @param array  $opt
     *
     * @return array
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

        unset($handle, $file_path, $range, $opt, $offsets, $offset, $result, $start, $available, $end, $total_lines, $fatal_error, $scanned);
        return $return_data;
    }

    /**
     * 逐行扫描：定位起始行、命中收集、上下文、命中上限与长行裁剪。
     *
     * @param        $handle
     * @param int    $start
     * @param int    $end
     * @param array  $opt
     * @param string $fatal_error
     * @param int    $precount 指针已停在第N行时传入N，免去重复定位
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
            $result = $this->readTextLine($handle, true);

            if (false === $result['line']) {
                if ('' !== $result['error']) {
                    $fatal_error = '第' . ($total + 1) . '行：' . $result['error'];
                }

                $eof = true;

                break;
            }

            ++$total;

            // 起始行之前只推进行号，不收集内容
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
                    // 配额已满但仍在上个命中块的下文窗口内，按普通上下文续上，避免断行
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

            unset($result, $line, $indexes, $col, $hit, $number, $text);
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

        unset($handle, $start, $end, $opt, $total, $precount, $matches, $returned, $remaining, $eof, $previous, $output, $matched, $hits);
        return $return_data;
    }

    /**
     * 单行匹配：返回[命中关键词序号数组, 首个命中列]，未命中返回[[], 0]。
     * 一行同时含多个关键词时全部计入，列取 patterns 顺序中第一个命中位置。
     *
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
                if (1 !== preg_match($opt['regexes'][$i], $line, $found) || '' === $found[0]) {
                    continue;
                }

                $term = $found[0];
            }

            $position = mb_stripos($line, $term, 0, 'UTF-8');

            if (false === $position) {
                continue;
            }

            $indexes[] = $i;
            $column    = 0 === $column ? $position + 1 : $column;
        }

        unset($line, $opt, $i, $term, $found, $position);
        return [$indexes, $column];
    }

    /**
     * 长行裁剪：命中行保留命中点附近窗口，其余取行首。
     *
     * @param string $line
     * @param int    $col 命中列，0表示非命中行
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
        }

        unset($line, $col, $length, $from, $to);
        return $return_data;
    }

    /**
     * 统计文件指针之后剩余的行数（按\n计数，不解析内容）。
     *
     * @param $handle
     *
     * @return int -1表示读取失败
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
     * 组装文本返回：只给不可推导的信息，边界情况才附 message。
     *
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

            // 经 scanWithDoubledBackslashes 重试仍零命中才会走到这里；措辞不带反斜杠字面量，免被序列化再翻一层
            if ([] !== $opt['regexes'] && str_contains(implode('', $opt['patterns']), chr(92))) {
                $result['message'] .= '（正则含反斜杠：若你要匹配的是转义符本身，入参里需写成两个反斜杠；不确定就改用字符类，如[0-9]）';
            }
        }

        unset($scanned, $total_lines, $opt, $searching);
        return $result;
    }

    /**
     * @param      $handle
     * @param bool $tolerant
     * @param bool $raw //Skip encoding checks when indexing byte offsets.
     *
     * @return array
     */
    private function readTextLine($handle, bool $tolerant = false, bool $raw = false): array
    {
        $bytes = 16777216; // max line bytes 16MB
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
            try {
                $detected = mb_check_encoding($line, 'UTF-8') ? 'UTF-8' : mb_detect_encoding($line, ['GB18030', 'BIG-5', 'ASCII'], true);
                $line     = iconv($detected ?: 'UTF-8', 'UTF-8//IGNORE', $line);

                if (false === $line || '' === $line) {
                    throw new \RuntimeException('文本编码转换失败');
                }
            } catch (\Throwable) {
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

        unset($handle, $tolerant, $bytes, $line_length, $ending_length, $detected, $body);
        return ['line' => $line, 'error' => ''];
    }

    /**
     * @param array      $payload_data
     * @param agent_core $agent_core
     * @param            $handle
     *
     * @return array|string[]
     * @throws \Random\RandomException
     * @throws \ReflectionException
     * @throws \Exception
     */
    private function readImage(array $payload_data, agent_core $agent_core, $handle): array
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

        if ($ruler || 2 === count($crosshair)) {
            $data_url = $agent_core->core->utils->markImage($binary_data, $ruler, $crosshair, $step, $margin);
        } elseif ($original) {
            $data_url = $agent_core->core->utils->resizeImage($binary_data, 0, 0);
        } else {
            $data_url = $agent_core->core->utils->resizeImage($binary_data);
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
            'message'   => '图片已载入上下文'
        ];

        unset($payload_data, $agent_core, $handle, $binary_data, $image_info, $file_path, $filename, $ruler, $crosshair, $original, $step, $margin, $render, $data_url);
        return $result;
    }

    /**
     * 二进制按字节转十六进制转储。
     *
     * @param        $handle
     * @param string $file_path
     * @param int    $offset
     * @param int    $length 最大字节数，0读到末尾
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

        if ($offset >= $total_bytes) {
            $result['message'] = '起始偏移超出文件大小（共' . $total_bytes . '字节）';

            unset($handle, $file_path, $offset, $length, $file_stat, $total_bytes);
            return $result;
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

        $result['content'] = implode("\n", $rows);

        unset($handle, $file_path, $offset, $length, $file_stat, $total_bytes, $rows, $position, $remaining, $chunk, $row);
        return $result;
    }

    /**
     * Validate one operation before execution.
     *
     * @param mixed $edit
     *
     * @return string
     */
    private function validateEdit(mixed $edit): string
    {
        if (!is_array($edit)) {
            return '编辑项须为对象';
        }

        $ops = ['write', 'write_base64', 'replace', 'insert_lines', 'replace_lines'];

        if (!isset($edit['op'])) {
            return '缺少op参数，仅支持：' . implode('/', $ops);
        }

        if (!in_array($edit['op'], $ops, true)) {
            return 'op参数错误，仅支持：' . implode('/', $ops);
        }

        if ('write_base64' === $edit['op']) {
            return is_string($edit['new'] ?? null) ? '' : 'new须为Base64字符串';
        }

        $error = $this->validateEditText($edit['new'] ?? null, 'new');

        if ('' !== $error) {
            return $error;
        }

        $result = match ($edit['op']) {
            'write' => '',
            'replace' => $this->validateReplaceEdit($edit),
            'insert_lines', 'replace_lines' => $this->validateLineEdit($edit)
        };

        unset($edit, $ops, $error);
        return $result;
    }

    /**
     * Validate required UTF-8 text without coercing missing or null values.
     *
     * @param mixed  $text
     * @param string $field
     *
     * @return string
     */
    private function validateEditText(mixed $text, string $field): string
    {
        if (!is_string($text)) {
            return $field . '须为字符串';
        }

        if (!mb_check_encoding($text, 'UTF-8')) {
            return $field . '须为有效UTF-8文本';
        }

        if (str_contains($text, "\0")) {
            return $field . '不能包含NUL';
        }

        if (str_contains(str_replace("\r\n", '', $text), "\r")) {
            return $field . '换行仅支持LF或CRLF';
        }

        unset($text, $field);
        return '';
    }

    /**
     * Validate line numbers; file-dependent upper bounds are checked during execution.
     *
     * @param array $edit
     *
     * @return string
     */
    private function validateLineEdit(array $edit): string
    {
        $fields = 'insert_lines' === $edit['op'] ? ['line'] : ['start', 'end'];

        foreach ($fields as $field) {
            if (!is_int($edit[$field] ?? null)) {
                return $field . '须为整数';
            }

            if (1 > $edit[$field]) {
                return $field . '须大于0';
            }
        }

        if ('replace_lines' === $edit['op'] && $edit['start'] > $edit['end']) {
            return 'start不能大于end';
        }

        unset($edit, $fields, $field);
        return '';
    }

    /**
     * Validate literal replacement fields.
     *
     * @param array $edit
     *
     * @return string
     */
    private function validateReplaceEdit(array $edit): string
    {
        $error = $this->validateEditText($edit['old'] ?? null, 'old');

        if ('' !== $error) {
            return $error;
        }

        if ('' === $edit['old']) {
            return 'old不能为空';
        }

        unset($edit, $error);
        return '';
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
     * Apply one validated operation to streams without committing the target file.
     *
     * @param       $source_handle
     * @param       $temp_handle
     * @param array $edit
     *
     * @return array|string[]
     */
    private function applyEdit($source_handle, $temp_handle, array $edit): array
    {
        $edit_type = $edit['op'];

        if ('write_base64' === $edit_type) {
            $bytes = base64_decode($edit['new'], true);

            if (false === $bytes || base64_encode($bytes) !== $edit['new']) {
                return ['status' => 'error', 'error' => 'new须为标准Base64（含必要填充，无空白或data URI前缀）'];
            }

            if (!$this->writeAll($temp_handle, $bytes) || !fflush($temp_handle) || !rewind($temp_handle)) {
                return ['status' => 'error', 'error' => '二进制写入失败'];
            }

            return ['status' => 'success', 'edit_type' => $edit_type];
        }

        $content = $this->normalizeLineEndings($edit['new']);

        $replacements = 0;

        if (in_array($edit_type, ['insert_lines', 'replace_lines'], true)) {
            $sample = fread($source_handle, 3);

            if (false === $sample || !rewind($source_handle)) {
                return ['status' => 'error', 'error' => '输入流读取失败'];
            }

            if ("\xEF\xBB\xBF" === $sample && (0 !== fseek($source_handle, 3) || !$this->writeAll($temp_handle, $sample))) {
                return ['status' => 'error', 'error' => 'BOM处理失败'];
            }
        }

        $error = match ($edit_type) {
            'write' => $this->overwriteTextFile($source_handle, $temp_handle, $content),
            'replace' => $this->replaceTextFile($source_handle, $temp_handle, $content, $this->normalizeLineEndings($edit['old']), $replacements),
            'insert_lines' => $this->editTextLines($source_handle, $temp_handle, $content, [$edit['line']], 'insert'),
            'replace_lines' => $this->editTextLines($source_handle, $temp_handle, $content, [$edit['start'], $edit['end']], 'lines')
        };

        if ('' !== $error || ('replace' === $edit_type && 0 === $replacements)) {
            return ['status' => 'error', 'error' => $error ?: '未找到匹配文本'];
        }

        if (!fflush($temp_handle) || !rewind($temp_handle)) {
            return ['status' => 'error', 'error' => '临时流定位失败'];
        }

        while (true) {
            $line_result = $this->readTextLine($temp_handle);

            if ('' !== $line_result['error']) {
                return ['status' => 'error', 'error' => '编辑后：' . $line_result['error']];
            }

            if (false === $line_result['line']) {
                break;
            }
        }

        if (!rewind($temp_handle)) {
            return ['status' => 'error', 'error' => '临时流定位失败'];
        }

        $result = ['status' => 'success', 'edit_type' => $edit_type];

        if ('replace' === $edit_type) {
            $result['replacements'] = $replacements;
        }

        unset($source_handle, $temp_handle, $edit, $edit_type, $content, $replacements, $sample, $error, $line_result);
        return $result;
    }

    /**
     * Keep the original file mode; a brand-new file stays private at 0600.
     *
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

        unset($temp_path, $file_perms);
    }

    /**
     * @param        $source_handle
     * @param        $temp_handle
     * @param string $content
     * @param array  $line_range
     * @param string $edit_type
     *
     * @return string
     */
    private function editTextLines($source_handle, $temp_handle, string $content, array $line_range, string $edit_type): string
    {
        $number  = 0;
        $start   = $line_range[0];
        $end     = $line_range[1] ?? 0;
        $insert  = 'insert' === $edit_type;
        $middle  = '' !== $content && !str_ends_with($content, "\n") ? $content . "\n" : $content;
        $newline = false;

        while (true) {
            $result = $this->readTextLine($source_handle);
            if ('' !== $result['error']) {
                return $result['error'];
            }

            if (false === $result['line']) {
                break;
            }

            ++$number;

            $line    = $result['line'];
            $newline = str_ends_with($line, "\n");

            if (($insert && $number === $start) || (!$insert && $number === $end + 1)) {
                if (!$this->writeAll($temp_handle, $middle)) {
                    return '临时文件写入失败';
                }
            }

            if (($insert || $number < $start || $number > $end) && !$this->writeAll($temp_handle, $line)) {
                return '临时文件写入失败';
            }
        }

        if ($insert) {
            if ($start > $number + 1) {
                return '插入行须在1–' . ($number + 1) . '内';
            }

            $tail = $start === $number + 1
                ? ('' !== $content && 0 < $number && !$newline ? "\n" : '') . $content
                : '';
        } else {
            if ($end > $number) {
                return '结束行' . $end . '超出总行数' . $number;
            }

            $tail = $end === $number ? ($newline ? $middle : $content) : '';
        }

        $result = $this->writeAll($temp_handle, $tail) ? '' : '临时文件写入失败';

        unset($source_handle, $temp_handle, $content, $line_range, $edit_type, $number, $start, $end, $insert, $middle, $newline, $line, $tail);
        return $result;
    }

    /**
     * @param        $source_handle
     * @param        $temp_handle
     * @param string $content
     * @param string $matched_text
     * @param int    $replacements
     *
     * @return string
     */
    private function replaceTextFile($source_handle, $temp_handle, string $content, string $matched_text, int &$replacements): string
    {
        $carry        = '';
        $write_failed = false;
        $match_length = strlen($matched_text);

        while (true) {
            $line_result = $this->readTextLine($source_handle);

            if (false === $line_result['line']) {
                if ('' !== $line_result['error']) {
                    return $line_result['error'];
                }

                break;
            }

            $line   = $line_result['line'];
            $buffer = $carry . $line;

            while (false !== ($match_position = strpos($buffer, $matched_text))) {
                if (!$this->writeAll($temp_handle, substr($buffer, 0, $match_position)) || !$this->writeAll($temp_handle, $content)) {
                    $write_failed = true;
                    break 2;
                }

                ++$replacements;

                $buffer = substr($buffer, $match_position + $match_length);
            }

            $keep_length  = min(strlen($buffer), $match_length - 1);
            $flush_length = strlen($buffer) - $keep_length;

            if (0 < $flush_length && !$this->writeAll($temp_handle, substr($buffer, 0, $flush_length))) {
                $write_failed = true;
                break;
            }

            $carry = 0 < $keep_length ? substr($buffer, -$keep_length) : '';
        }

        if (!$write_failed && '' !== $carry && !$this->writeAll($temp_handle, $carry)) {
            $write_failed = true;
        }

        unset($source_handle, $temp_handle, $content, $matched_text, $replacements, $carry, $match_length, $line_result, $line, $buffer, $match_position, $keep_length, $flush_length);
        return $write_failed ? '临时文件写入失败' : '';
    }

    /**
     * @param        $source_handle
     * @param        $temp_handle
     * @param string $content
     *
     * @return string
     */
    private function overwriteTextFile($source_handle, $temp_handle, string $content): string
    {
        while (true) {
            $line_result = $this->readTextLine($source_handle);

            if (false === $line_result['line']) {
                if ('' !== $line_result['error']) {
                    return $line_result['error'];
                }

                break;
            }
        }

        $result = $this->writeAll($temp_handle, $content) ? '' : '临时文件写入失败';

        unset($source_handle, $temp_handle, $content, $line_result);
        return $result;
    }

    /**
     * @param string $text
     *
     * @return string
     */
    private function normalizeLineEndings(string $text): string
    {
        return str_replace("\r\n", "\n", $text);
    }
}