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
    private const EDIT_OPS = ['write', 'write_base64', 'replace', 'insert_lines', 'replace_lines'];

    private const EDIT_FIELDS = [
        'write'         => ['op', 'new', 'append'],
        'write_base64'  => ['op', 'new', 'append'],
        'replace'       => ['op', 'old', 'new', 'count', 'regex', 'ignore_case', 'start', 'end'],
        'insert_lines'  => ['op', 'new', 'line', 'before', 'after', 'anchor'],
        'replace_lines' => ['op', 'new', 'start', 'end', 'before', 'after', 'anchor'],
    ];

    private const MAX_EDIT_BYTES = 67108864; // 整体载入上限 64MB

    private const EOL_SAMPLE_BYTES = 65536; // 行尾探测只读头部样本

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
     * 提交一组编辑：逐项在临时快照上演算，任一项失败则目标文件原封不动。
     *
     * @param array      $payload_data
     * @param agent_core $agent_core
     *
     * @return array
     */
    public function editFile(array $payload_data, agent_core $agent_core): array
    {
        $temps = [];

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
                return ['status' => 'error', 'error' => '无法创建目标目录：' . $file_dir];
            }

            $file_perms = $exists ? $this->filePerms($file_path) : false;
            $source     = $exists ? $file_path : '';
            $results    = [];
            $inferred   = [];
            $total      = 0;

            foreach ($edits as $index => $edit) {
                $temp_path = $this->tempPath($file_dir);

                if (false === $temp_path) {
                    return ['status' => 'error', 'error' => '无法创建临时文件：' . $file_dir];
                }

                $temps[] = $temp_path;
                [$result, $total, $error] = $this->applyEdit($source, $edit, $temp_path, $verify);

                if ('' !== $error) {
                    return ['status' => 'error', 'error' => '第' . ($index + 1) . '项' . $edit['op'] . '：' . $error . '，目标文件未改'];
                }

                if (!empty($edit['op_inferred'])) {
                    $inferred[] = '第' . ($index + 1) . '项未传op，按字段推断为' . $edit['op'];
                }

                $results[] = $result;
                $source    = $temp_path;
            }

            $bytes_written = $this->fileSize($source);
            $this->applyFilePerms($source, $file_perms);

            if (false === $bytes_written || !$this->renameFile($source, $file_path)) {
                return ['status' => 'error', 'error' => '无法提交编辑，目标文件未改：' . $file_path];
            }

            unset($temps[array_search($source, $temps, true)]);
            clearstatcache(true, $file_path);

            $result = [
                'status'        => 'success',
                'bytes_written' => $bytes_written,
                'total_lines'   => $total,
                'edits'         => $results,
            ];

            if ([] !== $inferred) {
                $result['message'] = implode('；', $inferred);
            }

            unset($payload_data, $agent_core, $edits, $edit, $index, $error, $file_path, $file_dir, $exists, $file_perms, $source, $temp_path, $bytes_written);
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

            unset($verify, $results, $inferred, $total, $result, $temps);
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
     * 校验并规范化编辑列表，缺省值在此一次补齐。
     *
     * @param mixed $edits
     *
     * @return array [edits, error]
     */
    private function normalizeEdits(mixed $edits): array
    {
        if (!is_array($edits) || !array_is_list($edits) || [] === $edits) {
            return [[], 'edits须为非空编辑数组'];
        }

        $normalized = [];

        foreach ($edits as $index => $edit) {
            [$item, $error] = $this->normalizeEdit($edit);

            if ('' !== $error) {
                return [[], '第' . ($index + 1) . '项：' . $error];
            }

            $normalized[] = $item;
        }

        unset($edits, $index, $edit, $item, $error);
        return [$normalized, ''];
    }

    /**
     * 单项编辑的入参校验：未知参数直接拒绝，拼错字段名当场暴露。
     *
     * @param mixed $edit
     *
     * @return array [edit, error]
     */
    private function normalizeEdit(mixed $edit): array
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

            $edit['op'] = $op;
            $edit['op_inferred'] = true;
        }

        if (!is_string($op) || !in_array($op, self::EDIT_OPS, true)) {
            return [[], (is_string($op)
                ? 'op参数错误：' . json_encode($op, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)
                : 'op须为字符串' . $this->showValue($op)) . '，仅支持：' . implode('/', self::EDIT_OPS)];
        }

        $unknown = array_values(array_diff(array_keys($edit), [...self::EDIT_FIELDS[$op], 'op_inferred']));

        if ([] !== $unknown) {
            return [[], '未知参数' . implode('/', $unknown) . '，' . $op . '仅支持：' . implode('/', self::EDIT_FIELDS[$op])];
        }

        return match ($op) {
            'write', 'write_base64' => $this->normalizeWriteEdit($edit),
            'replace' => $this->normalizeReplaceEdit($edit),
            'insert_lines' => $this->normalizeInsertEdit($edit),
            'replace_lines' => $this->normalizeReplaceLinesEdit($edit),
        };
    }

    /**
     * op缺席时按字段推断动作，仅在唯一可行时成立；覆写有破坏性，宁可要求显式声明。
     *
     * @param array $edit
     *
     * @return array [op, error]
     */
    private function inferOp(array $edit): array
    {
        $filled = static fn(mixed $value): bool => null !== $value && '' !== $value;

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

        return ['', '缺少op参数：' . (
            $filled($edit['before'] ?? null) || $filled($edit['after'] ?? null)
                ? '仅给before或after无法区分insert_lines与replace_lines'
                : '仅给new无法确认是否要覆写全文'
            ) . '，请补op（' . implode('/', self::EDIT_OPS) . '）'];
    }

    /**
     * @param array $edit
     *
     * @return array [edit, error]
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

        return [$edit, $error];
    }

    /**
     * @param array $edit
     *
     * @return array [edit, error]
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

        $edit['old'] = $old;
        $edit['new'] = $new;
        $edit['count'] = $count ?? 0;
        $edit['regex'] = $regex;
        $edit['ignore_case'] = $ignore_case;
        $edit['start'] = $start;
        $edit['end'] = $end;

        return [$edit, ''];
    }

    /**
     * @param array $edit
     *
     * @return array [edit, error]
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

        $edit['new'] = $new;
        $edit['line'] = $line;
        $edit['before'] = $before;
        $edit['after'] = $after;
        $edit['anchor'] = $anchor;

        return [$edit, ''];
    }

    /**
     * @param array $edit
     *
     * @return array [edit, error]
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

        $edit['new'] = $new;
        $edit['start'] = $start;
        $edit['end'] = $end;
        $edit['before'] = $before;
        $edit['after'] = $after;
        $edit['anchor'] = $anchor;

        return [$edit, ''];
    }

    /**
     * @param mixed  $text
     * @param string $field
     *
     * @return array [text, error]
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

        return [$text, ''];
    }

    /**
     * @param mixed  $value
     * @param string $field
     *
     * @return array [value, error] value为null表示未提供
     */
    private function intField(mixed $value, string $field): array
    {
        if (null === $value) {
            return [null, ''];
        }

        if (!is_int($value)) {
            return [null, $field . '须为整数' . $this->showValue($value)];
        }

        return [$value, ''];
    }

    /**
     * 行号字段：0 无意义，负数从文件末尾倒数。
     *
     * @param mixed  $value
     * @param string $field
     *
     * @return array [value, error]
     */
    private function lineField(mixed $value, string $field): array
    {
        [$line, $error] = $this->intField($value, $field);

        if ('' !== $error) {
            return [null, $error];
        }

        if (null !== $line && 0 === $line) {
            return [null, $field . '=0无效：行号从1起，负数从文件末尾倒数（-1为最后一行）'];
        }

        return [$line, ''];
    }

    /**
     * @param mixed  $value
     * @param string $field
     *
     * @return array [value, error]
     */
    private function boolField(mixed $value, string $field): array
    {
        if (null === $value) {
            return [false, ''];
        }

        if (!is_bool($value)) {
            return [false, $field . '须为布尔值' . $this->showValue($value)];
        }

        return [$value, ''];
    }

    /**
     * @param mixed       $value
     * @param string|null $before
     * @param string|null $after
     *
     * @return array [value, error]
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

        return [$value, ''];
    }

    /**
     * @param mixed  $value
     * @param string $field
     *
     * @return array [value, error]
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

        return [$value, ''];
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
            return '（收到' . json_encode($value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . '）';
        }

        return '（收到' . gettype($value) . '）';
    }

    /**
     * 执行单项编辑：读当前快照、写新快照，全程不触碰目标文件。
     *
     * @param string $source     当前快照路径，空串代表空文件
     * @param array  $edit
     * @param string $temp_path
     * @param bool   $verify
     *
     * @return array [result, total_lines, error]
     */
    private function applyEdit(string $source, array $edit, string $temp_path, bool $verify): array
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

        [$total, $error] = ('write_base64' !== $edit['op'] && $verify)
            ? $this->checkFileLines($temp_path)
            : $this->countFileLines($temp_path);

        if ('' !== $error) {
            return [[], 0, $error];
        }

        return [$result, $total, ''];
    }

    /**
     * @param string $source
     * @param array  $edit
     * @param        $handle
     *
     * @return array [result, error]
     */
    private function runWrite(string $source, array $edit, $handle): array
    {
        // 覆写与追加都沿用目标文件既有行尾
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

        return $this->writeAll($handle, $content)
            ? [['edit_type' => 'write'], '']
            : [[], '临时文件写入失败'];
    }

    /**
     * @param string $source
     * @param array  $edit
     * @param        $handle
     *
     * @return array [result, error]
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

        return $this->writeAll($handle, $bytes)
            ? [['edit_type' => 'write_base64'], '']
            : [[], '临时文件写入失败'];
    }

    /**
     * @param string $source
     * @param array  $edit
     * @param        $handle
     *
     * @return array [result, error]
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

        // 模板行尾跟随文件；正则下按需展开捕获组引用，字面量路径不做额外处理
        $template = $this->matchEol($edit['new'], $this->resolveEol($edit['new'], $eol));
        $refs     = $edit['regex'] && (str_contains($template, '$') || str_contains($template, '\\'));

        [$matches, $error] = $this->collectMatches(substr($body, $from, $to - $from), $edit, $refs);

        if ('' !== $error) {
            return [[], $error];
        }

        // 命中位置是行段内偏移，先折算回全文坐标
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

        return [[
            'edit_type'    => 'replace',
            'replacements' => count($matches),
            'lines'        => [] === $lines ? [] : [min($lines), max($lines)],
        ], ''];
    }

    /**
     * @param string $source
     * @param array  $edit
     * @param        $handle
     *
     * @return array [result, error]
     */
    private function runInsertLines(string $source, array $edit, $handle): array
    {
        [$content, $index, , $eol, $error] = $this->loadText($source);

        if ('' !== $error) {
            return [[], $error];
        }

        $total = count($index);
        $at = 0;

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

        // 新增行的行尾跟随文件
        $block_eol = $this->resolveEol($edit['new'], $eol);
        $block     = $this->matchEol($edit['new'], $block_eol);

        if ($at <= $total) {
            $cut = $index[$at - 1];

            if ('' !== $block && !str_ends_with($block, "\n")) {
                $block .= $block_eol;
            }

            $written = $this->writeAll($handle, substr($content, 0, $cut))
                && $this->writeAll($handle, $block)
                && $this->writeAll($handle, substr($content, $cut));
        } else {
            $separator = '' !== $block && '' !== $content && !str_ends_with($content, "\n") ? $eol : '';

            $written = $this->writeAll($handle, $content)
                && $this->writeAll($handle, $separator)
                && $this->writeAll($handle, $block);
        }

        return $written
            ? [['edit_type' => 'insert_lines', 'line' => $at], '']
            : [[], '临时文件写入失败'];
    }

    /**
     * @param string $source
     * @param array  $edit
     * @param        $handle
     *
     * @return array [result, error]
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

        $total = count($index);
        $tail_from = $end < $total ? $index[$end] : strlen($content);
        // 重写行的行尾跟随文件
        $block_eol    = $this->resolveEol($edit['new'], $eol);
        $block        = $this->matchEol($edit['new'], $block_eol);
        $last_newline = str_ends_with(substr($content, $index[$total - 1]), "\n");

        if ('' !== $block && !str_ends_with($block, "\n") && !($end === $total && !$last_newline)) {
            $block .= $block_eol;
        }

        $written = $this->writeAll($handle, substr($content, 0, $index[$start - 1]))
            && $this->writeAll($handle, $block)
            && $this->writeAll($handle, substr($content, $tail_from));

        return $written
            ? [['edit_type' => 'replace_lines', 'lines' => [$start, $end]], '']
            : [[], '临时文件写入失败'];
    }

    /**
     * 载入当前快照并建行索引：偏移含BOM，行1起始于BOM之后，行尾按多数派判定。
     *
     * @param string $source
     *
     * @return array [content, index, bom, eol, error]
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

        return [$content, $this->lineIndex($content, $bom), $bom, $this->pickEol(substr($content, $bom)), ''];
    }

    /**
     * @param string $content
     * @param int    $bom
     *
     * @return int[] 每行起始字节偏移
     */
    private function lineIndex(string $content, int $bom): array
    {
        $index = [];
        $length = strlen($content);
        $offset = $bom;

        while ($offset < $length) {
            $index[] = $offset;
            $found = strpos($content, "\n", $offset);

            if (false === $found) {
                break;
            }

            $offset = $found + 1;
        }

        unset($content, $bom, $length, $offset, $found);
        return $index;
    }

    /**
     * 负数行号换算成正序行号。
     *
     * @param int|null $line
     * @param int      $total
     * @param string   $field
     *
     * @return array [line, error]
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

        return [$resolved, ''];
    }

    /**
     * 按锚点文本定位行号：默认要求全文唯一命中，避免改错位置。
     *
     * @param string $content
     * @param array  $index
     * @param string $text
     * @param string $pick  first|last，空串要求唯一
     * @param int    $from  起始查找行
     *
     * @return array [line, error]
     */
    private function locateAnchor(string $content, array $index, string $text, string $pick, int $from = 1): array
    {
        $total = count($index);
        $needle = mb_strtolower($text, 'UTF-8');
        $hits = [];

        for ($line = max(1, $from); $line <= $total; ++$line) {
            $start = $index[$line - 1];
            $end = $line < $total ? $index[$line] : strlen($content);
            $body = mb_strtolower(rtrim(substr($content, $start, $end - $start), "\r\n"), 'UTF-8');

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

        return [$hits[count($hits) - 1], ''];
    }

    /**
     * 解析 replace_lines 的行区间：单锚点替换命中行本身，双锚点替换两锚点之间（不含锚点行）。
     *
     * @param string $content
     * @param array  $index
     * @param array  $edit
     *
     * @return array [start, end, error]
     */
    private function resolveLineRegion(string $content, array $index, array $edit): array
    {
        $total = count($index);
        $start = null;
        $end = null;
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

            // 双锚点只换两锚点之间（锚点行本身不动），单锚点换命中行本身
            $start = null === $marker ? $hit : $marker + 1;
            $end = null === $marker ? $hit : $hit - 1;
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
            return [0, 0, 'end=' . $end . '小于start=' . $start . '，区间内无行'
                . (null !== $edit['before'] && null !== $edit['after'] ? '（两锚点相邻）' : '')];
        }

        return [$start, $end, ''];
    }

    /**
     * replace 的行段限定：换算成字节区间 [from, to)。
     *
     * @param array    $index
     * @param int      $length
     * @param int|null $start
     * @param int|null $end
     *
     * @return array [from, to, error]
     */
    private function regionOffsets(array $index, int $length, ?int $start, ?int $end): array
    {
        $total = count($index);
        $from = 0;
        $to = $length;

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

        return [$from, $to, ''];
    }

    /**
     * 收集非重叠命中位置：字面量按字节定位，正则按/u解析；仅在模板用到引用时才带回捕获组，
     * 避免大量命中时 preg_match_all 多占成倍内存。
     *
     * @param string $region
     * @param array  $edit
     * @param bool   $want_groups
     *
     * @return array [matches, error] matches为[位置, 长度, 命中集]列表
     */
    private function collectMatches(string $region, array $edit, bool $want_groups): array
    {
        if (!$edit['regex']) {
            $needle = $edit['old'];
            $matches = [];
            $offset = 0;

            while (false !== ($position = $edit['ignore_case']
                ? stripos($region, $needle, $offset)
                : strpos($region, $needle, $offset))) {
                $matches[] = [$position, strlen($needle), []];
                $offset = $position + strlen($needle);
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
            // 带回捕获组时每项为命中集，否则仅为整段命中的[文本, 偏移]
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

        return [$matches, ''];
    }

    /**
     * 命中位置折算成行号，供报错与回执定位。
     *
     * @param array $index
     * @param int   $bom
     * @param array $matches
     *
     * @return int[]
     */
    private function matchLines(array $index, int $bom, array $matches): array
    {
        $total = count($index);
        $lines = [];
        $cursor = 0;

        foreach ($matches as [$position, ]) {
            if (0 === $total) {
                break;
            }

            $offset = $bom + $position;

            while ($cursor + 1 < $total && $index[$cursor + 1] <= $offset) {
                ++$cursor;
            }

            $lines[] = $cursor + 1;
        }

        return array_values(array_unique($lines));
    }

    /**
     * @param int[] $lines
     *
     * @return string
     */
    private function listLines(array $lines): string
    {
        $shown = array_slice($lines, 0, 10);

        return implode(',', $shown) . (10 < count($lines) ? '…' : '');
    }

    /**
     * @param array $edit
     *
     * @return string
     */
    private function replaceMissed(array $edit): string
    {
        return (null !== $edit['start'] ? 'start–end行段内' : '文件中')
            . '未找到' . ($edit['regex'] ? '正则' : '文本') . '匹配'
            . ($edit['ignore_case'] ? '（已忽略大小写）' : '（区分大小写）')
            . '；查找内容「' . $this->preview($edit['old']) . '」，可先用readFile核对原文';
    }

    /**
     * @param string $text
     * @param int    $limit
     *
     * @return string
     */
    private function preview(string $text, int $limit = 60): string
    {
        $text = str_replace(["\r", "\n", "\t"], ['\\r', '\\n', '\\t'], $text);

        return mb_strwidth($text, 'UTF-8') <= $limit
            ? $text
            : mb_substr($text, 0, $limit, 'UTF-8') . '…';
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

        return true;
    }

    /**
     * 整份拷贝当前快照，并回带是否以换行结尾。
     *
     * @param string $source
     * @param        $handle
     *
     * @return array [bytes, ends_with_newline, error]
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

            return [$bytes, "\n" === fread($src, 1), ''];
        } finally {
            fclose($src);
        }
    }

    /**
     * 校验并计数：逐行读回，编码异常点名行号并给出跳过方式。
     *
     * @param string $path
     *
     * @return array [total_lines, error]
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

        return [$total, $error];
    }

    /**
     * 只计数不校验。
     *
     * @param string $path
     *
     * @return array [total_lines, error]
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
        $last = "\n";

        try {
            while (!feof($handle)) {
                $chunk = fread($handle, 1048576);

                if (false === $chunk || '' === $chunk) {
                    break;
                }

                $total += substr_count($chunk, "\n");
                $last = substr($chunk, -1);
            }
        } finally {
            fclose($handle);
        }

        return ["\n" === $last ? $total : $total + 1, ''];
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
     * @param string $from
     * @param string $to
     *
     * @return bool
     */
    private function renameFile(string $from, string $to): bool
    {
        try {
            return rename($from, $to);
        } catch (\Throwable) {
            return false;
        }
    }

    /**
     * @param string $dir
     *
     * @return string|false
     */
    private function tempPath(string $dir): string|false
    {
        try {
            $path = tempnam($dir, '.edit-');
        } catch (\Throwable) {
            return false;
        }

        return false === $path ? false : $path;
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
     * 按多数派判定文本行尾：CRLF过半取CRLF，否则LF；无换行符则空串表示无依据。
     *
     * @param string $text
     *
     * @return string
     */
    private function pickEol(string $text): string
    {
        $lf   = substr_count($text, "\n");
        $crlf = substr_count($text, "\r\n");

        return 0 === $lf ? '' : (2 * $crlf > $lf ? "\r\n" : "\n");
    }

    /**
     * 探测已有文件行尾风格：只读头部样本，不为覆写整体载入；无依据时空串。
     *
     * @param string $source
     *
     * @return string
     */
    private function detectEol(string $source): string
    {
        if ('' === $source) {
            return '';
        }

        try {
            $handle = fopen($source, 'rb');
        } catch (\Throwable) {
            $handle = false;
        }

        if (false === $handle) {
            return '';
        }

        try {
            $sample = fread($handle, self::EOL_SAMPLE_BYTES);
        } catch (\Throwable) {
            $sample = false;
        } finally {
            fclose($handle);
        }

        unset($source, $handle);
        return $this->pickEol(false === $sample ? '' : $sample);
    }

    /**
     * 写入行尾取舍：文件有明确风格则一律跟随文件，新建或无换行文件取new自身风格，都无则LF。
     *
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
     * 按目标行尾重排文本：先归一为LF，再展开为指定行尾；孤立\r原样保留。
     *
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
     * 展开替换模板里的捕获组引用：$0整段命中、$n编号组（最多两位）、${n}或${name}；
     * 反斜线仅对$与自身起转义作用，$$亦写为字面$，$后接其他字符按字面保留；
     * 未参与匹配的空组写为空串，引用不存在的组直接报错。
     *
     * @param string $template
     * @param array  $groups 单次命中的捕获组集（键含编号与命名）
     *
     * @return array [text, error]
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
                $text .= $next;
                $offset += 2;
                continue;
            }

            if ('$' !== $char) {
                $text .= $char;
                ++$offset;
                continue;
            }

            if ('$' === $next) {
                $text .= '$';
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
                    . ($brace
                        ? '表达式无该命名捕获组'
                        : '表达式' . (0 === $count ? '无捕获组' : '仅' . $count . '个捕获组（$1-$' . $count . '）'))
                    . '；字面$请改写$$'];
            }

            $value  = $groups[$name][0] ?? null;
            $text .= is_string($value) ? $value : '';
        }

        unset($template, $groups, $name, $digits);
        return [$text, ''];
    }
}