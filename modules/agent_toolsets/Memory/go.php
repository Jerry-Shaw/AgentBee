<?php

/**
 * Memory module for AgentBee - Industrial Refactored Version
 *
 * This module provides memory management, session management
 * and task scheduling for AgentBee.
 *
 * Copyright 2026 AgentBee self developed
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

namespace modules\agent_toolsets\Memory;

use modules\agent_core\lib\utils;
use Nervsys\Core\Factory;
use Nervsys\Core\Lib\App;
use Nervsys\Ext\Algo\NGram;
use Nervsys\Ext\libPDO;
use Nervsys\Ext\libSQLite;

class go extends Factory
{
    public utils     $utils;
    public NGram     $NGram;
    public libPDO    $libPDO;
    public libSQLite $libSQLite;

    private string $db_path;
    private bool   $fts_enabled = true;

    private const ROLES      = ['system', 'user', 'assistant', 'tool'];
    private const LEVELS     = ['system', 'important', 'daily', 'misc'];
    private const ALL_LEVELS = ['system', 'important', 'daily', 'misc', 'all'];

    private const DDL_SESSION = '
        CREATE TABLE IF NOT EXISTS agent_session (
            session_id     CHAR(36) PRIMARY KEY,
            session_name   VARCHAR(64) NOT NULL,
            session_status TINYINT NOT NULL,
            create_time    INTEGER NOT NULL,
            last_time      INTEGER NOT NULL DEFAULT 0
        )';

    private const DDL_CHAT = '
        CREATE TABLE IF NOT EXISTS agent_chat (
            create_id   INTEGER PRIMARY KEY,
            session_id  CHAR(36) NOT NULL,
            message_id  CHAR(36) NOT NULL,
            worker_name VARCHAR(64) NOT NULL,
            type        INTEGER NOT NULL,
            role        VARCHAR(16) NOT NULL,
            data        TEXT NOT NULL
        )';

    private const DDL_MEMORY = '
        CREATE TABLE IF NOT EXISTS agent_memory (
            create_id  INTEGER PRIMARY KEY,
            session_id CHAR(36) DEFAULT NULL,
            date_key   INTEGER NOT NULL,
            expire_at  INTEGER DEFAULT 0,
            level      VARCHAR(16) NOT NULL,
            role       VARCHAR(16) NOT NULL,
            content    TEXT NOT NULL,
            tokens     TEXT NOT NULL
        )';

    private const DDL_TASK = '
        CREATE TABLE IF NOT EXISTS agent_task (
            create_id    INTEGER PRIMARY KEY,
            session_id   CHAR(36) NOT NULL,
            run_at       INTEGER NOT NULL,
            days_of_week VARCHAR(28) DEFAULT "",
            repeat       TINYINT DEFAULT 0,
            interval     INTEGER DEFAULT 0,
            status       TINYINT DEFAULT 1,
            prompt       TEXT NOT NULL
        )';

    private const DDL_INDEXES = [
        'CREATE INDEX IF NOT EXISTS idx_session_status ON agent_session(session_status)',
        'CREATE INDEX IF NOT EXISTS idx_session_last_time ON agent_session(last_time)',
        'CREATE INDEX IF NOT EXISTS idx_mem_level ON agent_memory(level)',
        'CREATE INDEX IF NOT EXISTS idx_mem_session_id ON agent_memory(session_id)',
        'CREATE INDEX IF NOT EXISTS idx_mem_date_key ON agent_memory(date_key)',
        'CREATE INDEX IF NOT EXISTS idx_mem_expire_at ON agent_memory(expire_at)',
        'CREATE INDEX IF NOT EXISTS idx_mem_level_session_id_create_id ON agent_memory(level, session_id, create_id DESC)',
        'CREATE INDEX IF NOT EXISTS idx_chat_worker_name ON agent_chat(worker_name)',
        'CREATE INDEX IF NOT EXISTS idx_chat_session_id_type_create_id ON agent_chat(session_id, type, create_id DESC)',
        'CREATE INDEX IF NOT EXISTS idx_task_session_id_status ON agent_task(session_id, status)',
        'CREATE INDEX IF NOT EXISTS idx_task_run_at ON agent_task(run_at)',
    ];

    private const DDL_FTS = '
        CREATE VIRTUAL TABLE IF NOT EXISTS agent_memory_fts USING fts5(
            tokens,
            level,
            role,
            content=\'agent_memory\',
            content_rowid=\'create_id\',
            tokenize="unicode61 tokenchars \'_\'"
        )';

    private const DDL_FTS_TRIGGERS = [
        'CREATE TRIGGER IF NOT EXISTS memory_insert AFTER INSERT ON agent_memory BEGIN
            INSERT INTO agent_memory_fts(rowid, tokens, level, role) VALUES (new.create_id, new.tokens, new.level, new.role); END',
        'CREATE TRIGGER IF NOT EXISTS memory_delete AFTER DELETE ON agent_memory BEGIN
            INSERT INTO agent_memory_fts(agent_memory_fts, rowid, tokens, level, role) VALUES (\'delete\', old.create_id, old.tokens, old.level, old.role); END',
        'CREATE TRIGGER IF NOT EXISTS memory_update AFTER UPDATE ON agent_memory BEGIN
            INSERT INTO agent_memory_fts(agent_memory_fts, rowid, tokens, level, role) VALUES (\'delete\', old.create_id, old.tokens, old.level, old.role);
            INSERT INTO agent_memory_fts(rowid, tokens, level, role) VALUES (new.create_id, new.tokens, new.level, new.role); END'
    ];

    /**
     * @throws \ReflectionException
     */
    public function __construct()
    {
        $this->utils   = utils::new();
        $this->NGram   = NGram::new();
        $this->db_path = $this->utils->config->user_path . DIRECTORY_SEPARATOR . 'memory';

        if (!is_dir($this->db_path)) {
            mkdir($this->db_path, 0777, true);
        }

        $this->initDatabase();
        $this->purgeExpired();
    }

    // =========================================================================
    //  Session CRUD
    // =========================================================================

    /**
     * @param string $session_id
     * @param string $session_name
     *
     * @return string[]
     * @throws \ReflectionException
     */
    public function createSession(string $session_id, string $session_name): array
    {
        $session_id   = trim($session_id);
        $session_name = trim($session_name);

        if (36 < strlen($session_id)) {
            return ['status' => 'error', 'error' => '会话ID须为UUID v4'];
        }

        if ('' === $session_name) {
            return ['status' => 'error', 'error' => '会话名称不能为空'];
        }

        $now_time = time();

        try {
            $saved = $this->libSQLite->table('agent_session')
                ->insert([
                    'session_id'     => $session_id,
                    'session_name'   => $session_name,
                    'session_status' => 1,
                    'create_time'    => $now_time,
                    'last_time'      => $now_time
                ])
                ->execute();

            $result = $saved
                ? ['status' => 'success', 'session_id' => $session_id]
                : ['status' => 'error', 'error' => '会话`' . $session_id . '`保存失败'];

            unset($saved);
        } catch (\Throwable $throwable) {
            $result = ['status' => 'error', 'error' => '会话`' . $session_id . '`保存失败：' . $throwable->getMessage()];
            unset($throwable);
        }

        unset($session_id, $session_name, $now_time);
        return $result;
    }

    /**
     * @param int    $session_status 0：全部；1：启用；2：禁用
     * @param string $session_id     指定获取对应 session_id 的信息
     * @param bool   $keep_datetime
     *
     * @return array
     * @throws \ReflectionException
     */
    public function listSessions(int $session_status = 1, string $session_id = '', bool $keep_datetime = false): array
    {
        $session_id = trim($session_id);

        if ('' === $session_id && !in_array($session_status, [0, 1, 2], true)) {
            return ['status' => 'error', 'error' => '无效会话状态，可用：0/1/2'];
        }

        $now   = time();
        $query = $this->libSQLite
            ->table('agent_session')
            ->select('session_id', 'session_name', 'session_status', 'create_time', 'last_time');

        if ('' !== $session_id) {
            $query->where(['session_id', $session_id]);
        } elseif (0 !== $session_status) {
            $query->where(['session_status', $session_status]);
        }

        $sessions = $query->order(['last_time' => 'DESC'])->fetchAll();

        foreach ($sessions as $id => $session) {
            if ($keep_datetime) {
                $sessions[$id]['create_time'] = date('Y-m-d H:i', $session['create_time']);
                $sessions[$id]['last_time']   = date('Y-m-d H:i', $session['last_time']);
            } else {
                $sessions[$id]['create_time']    = $this->formatMicroTime($session['create_time'], $now);
                $sessions[$id]['last_time']      = $this->formatMicroTime($session['last_time'], $now);
                $sessions[$id]['session_status'] = match ($session['session_status']) {
                    1 => '启用',
                    default => '已删除'
                };
            }
        }

        $result = ['status' => 'success', 'sessions' => $sessions];

        unset($session_status, $session_id, $keep_datetime, $now, $query, $sessions, $id, $session);
        return $result;
    }

    /**
     * @param string $session_id
     * @param string $session_name
     *
     * @return array|string[]
     * @throws \ReflectionException
     */
    public function renameSession(string $session_id, string $session_name): array
    {
        $session_name = trim($session_name);

        if ('' === $session_name) {
            return ['status' => 'error', 'error' => '会话名称不能为空'];
        }

        $session = $this->libSQLite->select()
            ->table('agent_session')
            ->where(['session_id', $session_id])
            ->limit(1)
            ->fetch();

        if ([] === $session) {
            return ['status' => 'error', 'error' => '该会话不存在，请核实会话ID'];
        }

        $this->libSQLite->table('agent_session')
            ->update(['session_name' => $session_name])
            ->where(['session_id', $session_id])
            ->execute();

        $result = ['status' => 'success', 'affected_rows' => $this->libSQLite->getAffectedRows()];

        unset($session_id, $session_name, $session);
        return $result;
    }

    /**
     * @param string $session_id
     *
     * @return string[]
     * @throws \ReflectionException
     */
    public function deleteSession(string $session_id): array
    {
        return $this->updateSessionStatus($session_id, 2);
    }

    /**
     * @param string $session_id
     *
     * @return string[]
     * @throws \ReflectionException
     */
    public function restoreSession(string $session_id): array
    {
        return $this->updateSessionStatus($session_id, 1);
    }

    /**
     * @param string $session_id
     * @param int    $session_status
     *
     * @return array|string[]
     * @throws \ReflectionException
     */
    private function updateSessionStatus(string $session_id, int $session_status): array
    {
        $session = $this->libSQLite->select()
            ->table('agent_session')
            ->where(['session_id', $session_id])
            ->limit(1)
            ->fetch();

        if ([] === $session) {
            return ['status' => 'error', 'error' => '该会话不存在，请核实会话ID'];
        }

        $this->libSQLite->table('agent_session')
            ->update(['session_status' => $session_status])
            ->where(['session_id', $session_id])
            ->execute();

        $result = ['status' => 'success', 'affected_rows' => $this->libSQLite->getAffectedRows()];

        unset($session_id, $session_status, $session);
        return $result;
    }

    // =========================================================================
    //  Chat CRUD
    //  Not for Tools
    // =========================================================================

    /**
     * @param string $session_id
     * @param string $message_id
     * @param string $worker_name
     * @param int    $type
     * @param string $role
     * @param array  $data
     *
     * @return bool
     * @throws \ReflectionException
     */
    public function saveChat(string $session_id, string $message_id, string $worker_name, int $type, string $role, array $data): bool
    {
        $create_id = $this->generateMicroTimestamp('agent_chat');

        $saved = $this->libSQLite->table('agent_chat')
            ->insert([
                'create_id'   => $create_id,
                'session_id'  => $session_id,
                'message_id'  => $message_id,
                'worker_name' => $worker_name,
                'type'        => $type,
                'role'        => $role,
                'data'        => json_encode($data, JSON_FORMAT)
            ])
            ->execute();

        $this->libSQLite->table('agent_session')
            ->update(['last_time' => time()])
            ->where(['session_id', $session_id])
            ->execute();

        unset($session_id, $message_id, $worker_name, $type, $role, $data, $create_id);
        return $saved;
    }

    /**
     * @param string $session_id
     * @param int    $type
     * @param string $worker_name
     * @param int    $create_id
     * @param int    $length
     *
     * @return array
     * @throws \ReflectionException
     */
    public function readChat(string $session_id, int $type, string $worker_name = '', int $create_id = 0, int $length = 10): array
    {
        $query = $this->libSQLite
            ->table('agent_chat')
            ->where(['session_id', $session_id], ['type', $type])
            ->select('create_id', 'message_id', 'worker_name', 'type', 'role', 'data');

        if ('' !== $worker_name) {
            $query->where(['worker_name', $worker_name]);
        }

        if (0 < $create_id) {
            $query->where(['create_id', '<', $create_id]);
        }

        if (0 < $length) {
            $query->limit(0, $length);
        }

        $query->order(['create_id' => 'DESC']);

        $data = $query->fetchAll();
        $data = array_reverse($data);

        foreach ($data as &$item) {
            $item['create_time'] = date('Y-m-d H:i:s', (int)($item['create_id'] / 1000000));
            $item['data']        = json_decode($item['data'], true);
        }

        unset($session_id, $type, $worker_name, $create_id, $length, $query, $item);
        return $data;
    }

    /**
     * @param string $session_id
     * @param int    $create_id
     *
     * @return bool
     * @throws \ReflectionException
     */
    public function deleteChat(string $session_id, int $create_id): bool
    {
        $delete = $this->libSQLite
            ->delete()
            ->table('agent_chat')
            ->where(['create_id', $create_id], ['session_id', $session_id])
            ->execute();

        unset($session_id, $create_id);
        return $delete;
    }

    /**
     * @param string $session_id
     *
     * @return array
     * @throws \ReflectionException
     */
    public function listChatGroups(string $session_id): array
    {
        $data = $this->libSQLite
            ->table('agent_chat')
            ->where(['session_id', $session_id], ['type', 1])
            ->select('DISTINCT(worker_name)')
            ->fetchAll(\PDO::FETCH_COLUMN);

        unset($session_id);
        return $data;
    }

    /**
     * @param string $session_id
     * @param string $worker_name
     *
     * @return bool
     * @throws \ReflectionException
     */
    public function deleteChatGroup(string $session_id, string $worker_name): bool
    {
        $delete = $this->libSQLite
            ->delete()
            ->table('agent_chat')
            ->where(['session_id', $session_id], ['type', 1], ['worker_name', $worker_name])
            ->execute();

        unset($session_id, $worker_name);
        return $delete;
    }

    // =========================================================================
    //  Memory CRUD
    // =========================================================================

    /**
     * @param string $level
     * @param string $role
     * @param string $content
     * @param int    $date
     * @param string $session_id
     *
     * @return array|string[]
     * @throws \ReflectionException
     */
    public function save(string $level, string $role, string $content, int $date = 0, string $session_id = ''): array
    {
        $content = trim($content);

        if ('' === $content) {
            return ['status' => 'error', 'error' => '内容为空'];
        }

        if (!in_array($level, self::LEVELS, true)) {
            return ['status' => 'error', 'error' => '无效层级：' . $level . '，可用：system/important/daily'];
        }

        if (!in_array($role, self::ROLES, true)) {
            return ['status' => 'error', 'error' => '无效角色：' . $role . '，可用：user/assistant/system/tool'];
        }

        if (!$this->isValidDate($date)) {
            return ['status' => 'error', 'error' => '日期须为有效的YYYYMMDD或0'];
        }

        if (0 === $date) {
            $date = (int)date('Ymd');
        }

        $session_id = trim($session_id);

        if (in_array($level, ['important', 'system'], true)) {
            $session_id = '';
        } elseif ('' === $session_id) {
            return ['status' => 'error', 'error' => '缺少会话ID'];
        }

        $now_time  = time();
        $create_id = $this->generateMicroTimestamp('agent_memory');

        $expire_at = 'misc' === $level
        && isset($this->utils->config->agent_config['misc_keep_days'])
        && 0 < $this->utils->config->agent_config['misc_keep_days']
            ? ($now_time + $this->utils->config->agent_config['misc_keep_days'] * 86400)
            : 0;

        $this->libSQLite->table('agent_memory')
            ->insert([
                'create_id'  => $create_id,
                'session_id' => $session_id,
                'expire_at'  => $expire_at,
                'date_key'   => $date,
                'level'      => $level,
                'role'       => $role,
                'content'    => $content,
                'tokens'     => $this->buildTokens($content)
            ])
            ->execute();

        $result = ['status' => 'success', 'create_id' => $create_id];

        unset($level, $role, $content, $date, $session_id, $now_time, $create_id, $expire_at);
        return $result;
    }

    /**
     * @param int    $create_id
     * @param string $content
     * @param string $role
     * @param int    $date
     *
     * @return array|string[]
     * @throws \ReflectionException
     */
    public function update(int $create_id, string $content, string $role = '', int $date = 0): array
    {
        $content = trim($content);

        if ('' === $content) {
            return ['status' => 'error', 'error' => '内容不能为空'];
        }

        if ('' !== $role && !in_array($role, self::ROLES, true)) {
            return ['status' => 'error', 'error' => '无效角色：' . $role . '，可用：user/assistant/system/tool'];
        }

        if (!$this->isValidDate($date)) {
            return ['status' => 'error', 'error' => '日期须为有效的YYYYMMDD或0'];
        }

        $record = $this->libSQLite->table('agent_memory')
            ->select('create_id')
            ->where(['create_id', $create_id])
            ->limit(1)
            ->fetch();

        if ([] === $record) {
            return ['status' => 'error', 'error' => '记录不存在：' . $create_id];
        }

        $changes = [
            'content' => $content,
            'tokens'  => $this->buildTokens($content)
        ];

        if ('' !== $role) {
            $changes['role'] = $role;
        }

        if (0 !== $date) {
            $changes['date_key'] = $date;
        }

        $this->libSQLite->table('agent_memory')
            ->where(['create_id', $create_id])
            ->update($changes)
            ->execute();

        unset($create_id, $content, $role, $date, $record, $changes);
        return ['status' => 'success', 'affected_rows' => $this->libSQLite->getAffectedRows()];
    }

    /**
     * @param array $create_ids
     *
     * @return array
     * @throws \ReflectionException
     */
    public function get(array $create_ids): array
    {
        $now_time = time();
        $memories = $this->libSQLite
            ->table('agent_memory')
            ->select('level', 'role', 'content', 'date_key AS date', 'create_id', 'session_id')
            ->where(['create_id', $create_ids])
            ->order(['create_id' => 'DESC'])
            ->fetchAll();

        foreach ($memories as &$item) {
            $item['create_time'] = $this->formatMicroTime($item['create_id'], $now_time);
        }

        unset($create_ids, $now_time, $item);
        return $memories;
    }

    /**
     * @param array  $levels
     * @param int    $date
     * @param int    $offset
     * @param int    $length
     * @param string $session_id
     * @param int    $create_id
     * @param bool   $keep_datetime
     *
     * @return array|string[]
     * @throws \ReflectionException
     */
    public function read(
        array  $levels,
        int    $date = 0,
        int    $offset = 0,
        int    $length = 10,
        string $session_id = '',
        int    $create_id = 0,
        bool   $keep_datetime = false
    ): array
    {
        $session_id = trim($session_id);

        if ([] === $levels) {
            return ['status' => 'error', 'error' => 'levels不能为空，可用：system/important/daily/misc/all'];
        }

        if (in_array('all', $levels, true)) {
            $levels = self::LEVELS;
        }

        foreach ($levels as $level) {
            if (!in_array($level, self::LEVELS, true)) {
                return ['status' => 'error', 'error' => '无效层级：' . $level . '，可用：system/important/daily/misc/all'];
            }
        }

        $global_levels  = array_values(array_intersect($levels, ['system', 'important']));
        $session_levels = array_values(array_intersect($levels, ['daily', 'misc']));

        if ([] !== $session_levels && '' === $session_id) {
            return ['status' => 'error', 'error' => 'levels含daily/misc须指定会话ID'];
        }

        if (!$this->isValidDate($date)) {
            return ['status' => 'error', 'error' => '日期须为有效的YYYYMMDD或0'];
        }

        if (0 > $offset || 0 > $length) {
            return ['status' => 'error', 'error' => 'offset和length须为非负整数'];
        }

        $query = $this->libSQLite
            ->table('agent_memory')
            ->select('level', 'role', 'content', 'date_key AS date', 'create_id', 'session_id');

        if ([] !== $global_levels && [] !== $session_levels) {
            $where = [['level', $global_levels]];

            foreach ($session_levels as $level) {
                $where[] = ['or', ['level', $level], ['session_id', $session_id]];
            }

            $query->where(...$where);
        } elseif ([] !== $global_levels) {
            $query->where(['level', $global_levels]);
        } else {
            $query->where(['level', $session_levels], ['session_id', $session_id]);
        }

        if (0 < $create_id) {
            $query->where(['create_id', '<', $create_id]);
        }

        if (0 < $date) {
            $query->where(['date_key', $date]);
        }

        $query->order(['create_id' => 'DESC']);

        if (0 < $length) {
            $query->limit($offset, $length);
        }

        $now  = time();
        $data = $query->fetchAll();
        $data = array_reverse($data);

        foreach ($data as &$item) {
            $item['create_time'] = $keep_datetime
                ? date('Y-m-d H:i:s', (int)($item['create_id'] / 1000000))
                : $this->formatMicroTime($item['create_id'], $now);
        }

        $result = ['status' => 'success', 'data' => $data, 'total' => $query->getLastFoundRows()];

        unset($levels, $date, $offset, $length, $session_id, $create_id, $keep_datetime, $level, $global_levels, $session_levels, $query, $where, $now, $data, $item);
        return $result;
    }

    /**
     * @param array  $keywords
     * @param array  $levels
     * @param int    $date_start
     * @param int    $date_end
     * @param int    $offset
     * @param int    $length
     * @param string $session_id
     *
     * @return array|string[]
     * @throws \ReflectionException
     */
    public function search(
        array  $keywords,
        array  $levels,
        int    $date_start = 0,
        int    $date_end = 0,
        int    $offset = 0,
        int    $length = 20,
        string $session_id = ''
    ): array
    {
        $session_id = trim($session_id);

        if ([] === $levels) {
            return ['status' => 'error', 'error' => 'levels不能为空，可用：system/important/daily/misc/all'];
        }

        if ([] === $keywords) {
            return ['status' => 'error', 'error' => 'keywords不能为空'];
        }

        if (0 > $offset || 0 > $length) {
            return ['status' => 'error', 'error' => 'offset和length须为非负整数'];
        }

        if (in_array('all', $levels, true)) {
            $levels = self::LEVELS;
        }

        foreach ($levels as $level) {
            if (!in_array($level, self::LEVELS, true)) {
                return ['status' => 'error', 'error' => '无效层级：' . $level . '，可用：system/important/daily/misc/all'];
            }
        }

        if ([] !== array_intersect($levels, ['daily', 'misc']) && '' === $session_id) {
            return ['status' => 'error', 'error' => 'levels含daily/misc须指定会话ID'];
        }

        foreach ($keywords as $word) {
            if (!is_string($word) || '' === trim($word)) {
                return ['status' => 'error', 'error' => 'keywords须为非空字符串数组'];
            }
        }

        if (!$this->isValidDate($date_start) || !$this->isValidDate($date_end)) {
            return ['status' => 'error', 'error' => '起止日期须为有效的YYYYMMDD或0'];
        }

        if (0 < $date_start && 0 < $date_end && $date_start > $date_end) {
            return ['status' => 'error', 'error' => '起始日期不能晚于结束日期'];
        }

        $use_fts = true;

        foreach ($keywords as $word) {
            if (1 === mb_strlen($word, 'UTF-8') && 1 < strlen($word)) {
                $use_fts = false;
                break;
            }

            foreach (['@', '(', ')', '{', '}', '[', ']', '*', '^', '?', '+', '~', '&', '|', '!', '<', '>', '=', '%', '#', '$', ',', '.', '/', ';', ':', '"', "'", "`", '\\'] as $char) {
                if (str_contains($word, $char)) {
                    $use_fts = false;
                    break 2;
                }
            }
        }

        $result = $this->fts_enabled && $use_fts
            ? $this->searchViaFts($keywords, $levels, $date_start, $date_end, $offset, $length, $session_id)
            : $this->searchViaLike($keywords, $levels, $date_start, $date_end, $offset, $length, $session_id);

        if (isset($result['data'])) {
            $now = time();

            foreach ($result['data'] as &$msg) {
                if (isset($msg['create_id'])) {
                    $msg['create_time'] = $this->formatMicroTime($msg['create_id'], $now);
                }
            }

            unset($now, $msg);
        }

        $result['status'] = 'success';

        unset($keywords, $levels, $date_start, $date_end, $offset, $length, $session_id, $level, $use_fts, $word, $char);
        return $result;
    }

    /**
     * @param array  $create_ids 非空时优先按ID删除，忽略范围参数
     * @param string $level      范围删除的指定层级
     * @param string $session_id daily/misc范围删除必填
     * @param string $start_time 创建时间下界，含该秒
     * @param string $end_time   创建时间上界，含该秒
     *
     * @return array|string[]
     * @throws \ReflectionException
     */
    public function delete(array $create_ids = [], string $level = '', string $session_id = '', string $start_time = '', string $end_time = ''): array
    {
        if ([] !== $create_ids) {
            $create_ids = array_values(array_unique(array_filter($create_ids, 'is_int')));

            if ([] === $create_ids) {
                return ['status' => 'error', 'error' => '请提供待删除记忆的ID数组'];
            }

            $this->libSQLite->table('agent_memory')
                ->where(['create_id', 'IN', array_values(array_unique($create_ids))])
                ->delete()
                ->execute();

            return ['status' => 'success', 'deleted' => $this->libSQLite->getAffectedRows()];
        }

        if (!in_array($level, self::LEVELS, true)) {
            return ['status' => 'error', 'error' => '范围删除须指定层级：system/important/daily/misc'];
        }

        $session_id = trim($session_id);

        if (in_array($level, ['daily', 'misc'], true) && '' === $session_id) {
            return ['status' => 'error', 'error' => 'daily/misc范围删除须指定会话ID'];
        }

        if ('' === $start_time || '' === $end_time) {
            return ['status' => 'error', 'error' => '范围删除须同时提供start_time和end_time'];
        }

        $start = \DateTimeImmutable::createFromFormat('!Y-m-d H:i:s', $start_time);
        $end   = \DateTimeImmutable::createFromFormat('!Y-m-d H:i:s', $end_time);

        if (
            false === $start || $start->format('Y-m-d H:i:s') !== $start_time
            || false === $end || $end->format('Y-m-d H:i:s') !== $end_time) {
            return ['status' => 'error', 'error' => '时间格式无效，请使用YYYY-MM-DD HH:mm:ss'];
        }

        $start_ts = $start->getTimestamp();
        $end_ts   = $end->getTimestamp();

        if ($start_ts > $end_ts) {
            return ['status' => 'error', 'error' => '开始时间不能晚于结束时间'];
        }

        $query = $this->libSQLite
            ->table('agent_memory')
            ->where(['create_id', '>=', $start_ts * 1000000], ['create_id', '<', ($end_ts + 1) * 1000000], ['level', $level]);

        if (in_array($level, ['daily', 'misc'], true)) {
            $query->where(['session_id', $session_id]);
        }

        $query->delete()->execute();

        unset($create_ids, $level, $session_id, $start_time, $end_time, $start, $end, $start_ts, $end_ts, $query);
        return ['status' => 'success', 'deleted' => $this->libSQLite->getAffectedRows()];
    }

    // =========================================================================
    //  Task Management
    // =========================================================================

    /**
     * @param string $session_id
     * @param string $task_prompt
     * @param string $run_at
     * @param array  $days_of_week
     * @param bool   $repeat
     * @param int    $repeat_interval
     * @param int    $create_id
     *
     * @return array|string[]
     * @throws \ReflectionException
     */
    public function addTask(string $session_id, string $task_prompt, string $run_at, array $days_of_week = [], bool $repeat = false, int $repeat_interval = 0, int $create_id = 0): array
    {
        $session_id = trim($session_id);
        if ('' === $session_id) {
            return ['status' => 'error', 'error' => '缺少会话ID'];
        }

        $task_prompt = trim($task_prompt);
        if ('' === $task_prompt) {
            return ['status' => 'error', 'error' => '任务指令不能为空'];
        }

        $allowed_days = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
        $days_of_week = array_values(array_unique($days_of_week));

        if ([] !== $days_of_week) {
            foreach ($days_of_week as $day) {
                if (!in_array($day, $allowed_days, true)) {
                    return ['status' => 'error', 'error' => 'days_of_week须为[]或包含以下值的一个或多个：' . implode('/', $allowed_days)];
                }
            }

            unset($day);
        }

        $run_time = \DateTimeImmutable::createFromFormat('!Y-m-d H:i:s', $run_at);
        if (false === $run_time || $run_time->format('Y-m-d H:i:s') !== $run_at) {
            return ['status' => 'error', 'error' => '执行时间无效'];
        }

        $now    = time();
        $run_at = $run_time->getTimestamp();

        if ($repeat && 0 >= $repeat_interval) {
            return ['status' => 'error', 'error' => '重复间隔必须大于0'];
        }

        if (0 === $create_id) {
            $status    = 1;
            $create_id = $this->generateMicroTimestamp('agent_task');
        } else {
            $row = $this->libSQLite->table('agent_task')
                ->select('status')
                ->where(['create_id', $create_id])
                ->fetch();

            $status = $row['status'] ?? 1;

            unset($row);
        }

        $this->libSQLite->table('agent_task')
            ->replace([
                'create_id'    => $create_id,
                'session_id'   => $session_id,
                'run_at'       => $run_at,
                'days_of_week' => [] !== $days_of_week ? implode(',', $days_of_week) : '',
                'repeat'       => $repeat ? 1 : 0,
                'interval'     => $repeat_interval,
                'status'       => $status,
                'prompt'       => $task_prompt
            ])->execute();

        $result = [
            'status'    => 'success',
            'create_id' => $create_id,
            'run_time'  => $this->formatMicroTime($run_at, $now),
        ];

        unset($session_id, $task_prompt, $run_at, $days_of_week, $repeat, $repeat_interval, $create_id, $allowed_days, $run_time, $now, $status);
        return $result;
    }

    /**
     * @param array $create_ids
     *
     * @return array
     * @throws \ReflectionException
     */
    public function removeTasks(array $create_ids): array
    {
        $create_ids = array_values(array_unique(array_filter($create_ids, 'is_int')));

        if ([] === $create_ids) {
            return ['status' => 'error', 'error' => '请提供待删除任务的ID数组'];
        }

        $this->libSQLite->table('agent_task')->where(['create_id', $create_ids])->delete()->execute();

        $result = ['status' => 'success', 'affected_rows' => $this->libSQLite->getAffectedRows()];

        unset($create_ids);
        return $result;
    }

    /**
     * @param string $session_id
     *
     * @return array
     * @throws \ReflectionException
     */
    public function listTasks(string $session_id): array
    {
        $now   = time();
        $tasks = $this->libSQLite
            ->table('agent_task')
            ->select('create_id', 'days_of_week', 'repeat', 'interval', 'status', 'prompt', 'run_at AS run_time')
            ->where(['session_id', $session_id])
            ->order(['run_at' => 'ASC'])
            ->fetchAll();

        foreach ($tasks as &$task) {
            $task['run_time']     = $this->formatMicroTime($task['run_time'], $now);
            $task['create_time']  = $this->formatMicroTime($task['create_id'], $now);
            $task['days_of_week'] = '' !== $task['days_of_week'] ? explode(',', $task['days_of_week']) : [];
            $task['status']       = match ((int)$task['status']) {
                1 => '启用',
                default => '关闭'
            };
        }

        unset($session_id, $now, $task);
        return ['status' => 'success', 'tasks' => $tasks];
    }

    /**
     * @param string $session_id
     *
     * @return array
     * @throws \ReflectionException
     */
    public function runTasks(string $session_id): array
    {
        $now = time();

        $tasks = $this->libSQLite->table('agent_task')
            ->select('create_id', 'prompt', 'run_at', 'days_of_week', 'repeat', 'interval')
            ->where(['session_id', $session_id], ['status', 1], ['run_at', '<=', $now])
            ->order(['run_at' => 'ASC'])
            ->fetchAll();

        $result = [];

        foreach ($tasks as $key => $task) {
            $result[] = [
                'create_id' => $task['create_id'],
                'prompt'    => '[任务' . ($key + 1) . '] ' . $task['prompt']
            ];

            if ($task['repeat']) {
                $days_of_week = '' !== $task['days_of_week'] ? explode(',', $task['days_of_week']) : [];
                $next_time    = $this->getNextRunTime((int)$task['run_at'], $now, (int)$task['interval'], $days_of_week);

                $this->libSQLite->table('agent_task')
                    ->where(['create_id', '=', $task['create_id']])
                    ->update(['run_at' => $next_time])
                    ->execute();

                unset($days_of_week, $next_time);
            } else {
                $this->libSQLite->table('agent_task')
                    ->where(['create_id', '=', $task['create_id']])
                    ->delete()
                    ->execute();
            }
        }

        unset($session_id, $now, $tasks, $key, $task);
        return $result;
    }

    /**
     * @param int   $base_time
     * @param int   $now
     * @param int   $interval
     * @param array $days_of_week
     *
     * @return int
     * @throws \Exception
     */
    private function getNextRunTime(int $base_time, int $now, int $interval, array $days_of_week): int
    {
        if ([] === $days_of_week) {
            $run_time = $base_time + $interval;

            if ($run_time <= $now) {
                $periods  = intdiv($now - $base_time, $interval) + 1;
                $run_time = $base_time + $periods * $interval;
            }

            return $run_time;
        }

        $day_map = ['SUN' => 0, 'MON' => 1, 'TUE' => 2, 'WED' => 3, 'THU' => 4, 'FRI' => 5, 'SAT' => 6];
        $allowed = [];

        foreach ($days_of_week as $day) {
            if (isset($day_map[$day])) {
                $allowed[] = $day_map[$day];
            }
        }

        sort($allowed);

        $start_date = (new \DateTimeImmutable())
            ->setTimestamp($now)
            ->setTime(0, 0);

        for ($day_offset = 0; $day_offset <= 8; ++$day_offset) {
            $check_date = $start_date->modify("+{$day_offset} days");
            $check_day  = (int)$check_date->format('w');

            if (!in_array($check_day, $allowed, true)) {
                continue;
            }

            $day_time = $check_date->getTimestamp();
            $run_time = $day_time;

            if ($run_time <= $now) {
                $periods  = intdiv($now - $day_time, $interval) + 1;
                $run_time = $day_time + ($periods * $interval);
            }

            $next_time = $check_date->modify('+1 day')->getTimestamp();

            if ($run_time < $next_time) {
                return $run_time;
            }
        }

        $run_time = $now + $interval;

        unset($base_time, $now, $interval, $days_of_week, $day_map, $allowed, $start_date, $day_offset, $check_date, $check_day, $day_time, $next_time);
        return $run_time;
    }

    // =========================================================================
    //  Internal Helpers
    // =========================================================================

    /**
     * @return void
     * @throws \ReflectionException
     */
    private function initDatabase(): void
    {
        $this->libPDO = libPDO::new('sqlite', $this->db_path . DIRECTORY_SEPARATOR . 'memory.db');
        $this->libPDO->connect();

        $this->libSQLite = libSQLite::new();
        $this->libSQLite->bindLibPdo($this->libPDO);
        $this->libSQLite->autoCleanup();

        $this->libSQLite->pdo->setAttribute(\PDO::ATTR_EMULATE_PREPARES, true);

        $this->libSQLite->exec('PRAGMA journal_mode = WAL');
        $this->libSQLite->exec('PRAGMA synchronous = NORMAL');
        $this->libSQLite->exec('PRAGMA wal_checkpoint(TRUNCATE)');
        $this->libSQLite->exec('PRAGMA busy_timeout = 5000');
        $this->libSQLite->exec('PRAGMA cache_size = -4000');

        $this->setupSchema();
    }

    /**
     * @return void
     * @throws \ReflectionException
     */
    private function setupSchema(): void
    {
        // Create session table if not exists
        $this->libSQLite->exec(self::DDL_SESSION);

        // Create memory table if not exists
        $this->libSQLite->exec(self::DDL_MEMORY);

        // Create chat table if not exists
        $this->libSQLite->exec(self::DDL_CHAT);

        // Create task table if not exists
        $this->libSQLite->exec(self::DDL_TASK);

        // Create indexes if not exists
        foreach (self::DDL_INDEXES as $sql) {
            $this->libSQLite->exec($sql);
        }

        // Create FTS5 virtual table and triggers if not exists (if FTS is available)
        try {
            $this->libSQLite->exec(self::DDL_FTS);

            foreach (self::DDL_FTS_TRIGGERS as $trigger) {
                $this->libSQLite->exec($trigger);
            }

            $this->fts_enabled = true;
        } catch (\Throwable) {
            $this->fts_enabled = false;
        }
    }

    /**
     * @return void
     * @throws \ReflectionException
     */
    private function purgeExpired(): void
    {
        $this->libSQLite->table('agent_memory')
            ->where(['level', 'misc'], ['expire_at', '>', 0], ['expire_at', '<', time()])
            ->delete()
            ->execute();
    }

    /**
     * @param int $date YYYYMMDD 或 0
     *
     * @return bool
     */
    private function isValidDate(int $date): bool
    {
        if (0 === $date) {
            return true;
        }

        if (10000101 > $date || 99991231 < $date) {
            return false;
        }

        $year   = intdiv($date, 10000);
        $month  = intdiv($date, 100) % 100;
        $day    = $date % 100;
        $result = checkdate($month, $day, $year);

        unset($date, $year, $month, $day);
        return $result;
    }

    /**
     * @param string $table
     *
     * @return int
     * @throws \ReflectionException
     */
    private function generateMicroTimestamp(string $table): int
    {
        $ts = (int)(microtime(true) * 1000000);

        $exists = $this->libSQLite->table($table)
            ->select('create_id')
            ->where(['create_id', '=', $ts])
            ->fetch();

        while ([] !== $exists) {
            ++$ts;
            $exists = $this->libSQLite->table($table)
                ->select('create_id')
                ->where(['create_id', '=', $ts])
                ->fetch();
        }

        return $ts;
    }

    /**
     * @param int $timestamp
     * @param int $now_time
     *
     * @return string
     */
    private function formatMicroTime(int $timestamp, int $now_time): string
    {
        $seconds = $timestamp > 100000000000
            ? (int)($timestamp / 1000000)
            : $timestamp;

        $char = $seconds < $now_time ? '前' : '后';
        $diff = abs($now_time - $seconds);

        if ($diff < 10) {
            return $seconds < $now_time ? '刚刚' : '马上';
        }

        if ($diff < 60) {
            return $diff . '秒' . $char;
        }

        if ($diff < 3600) {
            $minute = floor($diff / 60);
            $second = $diff % 60;

            return 0 < $second
                ? $minute . '分' . $second . '秒' . $char
                : $minute . '分钟' . $char;
        }

        if ($diff < 86400) {
            $hour   = floor($diff / 3600);
            $minute = floor(($diff % 3600) / 60);

            return 0 < $minute
                ? $hour . '小时' . $minute . '分钟' . $char
                : $hour . '小时' . $char;
        }

        if ($diff < 2592000) {
            $day  = floor($diff / 86400);
            $hour = floor(($diff % 86400) / 3600);

            return 0 < $hour
                ? $day . '天' . $hour . '小时' . $char
                : $day . '天' . $char;
        }

        if ($diff < 31536000) {
            $month = floor($diff / 2592000);
            $day   = floor(($diff % 2592000) / 86400);

            return 0 < $day
                ? $month . '个月' . $day . '天' . $char
                : $month . '个月' . $char;
        }

        $year  = floor($diff / 31536000);
        $month = floor(($diff % 31536000) / 2592000);

        return 0 < $month
            ? $year . '年' . $month . '个月' . $char
            : $year . '年' . $char;
    }

    /**
     * @param string $text
     *
     * @return string
     */
    private function buildTokens(string $text): string
    {
        $text = preg_replace('/[^\p{L}\p{N}_]/u', ' ', $text);
        $text = preg_replace('/\s+/', ' ', $text);

        $asian_tokens = [];

        $tokens = explode(' ', $text);
        $tokens = array_filter($tokens, 'strlen');
        $tokens = array_values($tokens);

        foreach ($tokens as $key => $value) {
            if (2 >= mb_strlen($value, 'UTF-8')) {
                $asian_tokens[] = $value;
                unset($tokens[$key]);
            }
        }

        $text     = implode(' ', $tokens);
        $segments = $this->NGram->splitText($text);

        $latin_tokens = explode(' ', $segments['latin']);
        $latin_tokens = array_filter($latin_tokens, 'strlen');
        $latin_tokens = array_map('strtolower', $latin_tokens);

        if ('' !== $segments['asian']) {
            $asian_texts = explode(' ', $segments['asian']);
            $asian_texts = array_filter($asian_texts, 'strlen');

            foreach ($asian_texts as $asian_text) {
                if (2 >= mb_strlen($asian_text, 'UTF-8')) {
                    $asian_tokens[] = $asian_text;
                } else {
                    $asian_grams  = $this->NGram->getGrams($asian_text, 2);
                    $asian_tokens = array_merge($asian_tokens, $asian_grams);
                }
            }

            unset($asian_texts, $asian_text, $asian_grams);
        }

        $content_tokens = array_merge($asian_tokens, $latin_tokens);
        $content_tokens = array_unique($content_tokens);
        $indexed_tokens = implode(' ', $content_tokens);

        unset($text, $tokens, $key, $value, $segments, $asian_tokens, $latin_tokens, $content_tokens);
        return $indexed_tokens;
    }

    /**
     * @param array  $keywords
     * @param array  $levels
     * @param int    $date_start
     * @param int    $date_end
     * @param int    $offset
     * @param int    $length
     * @param string $session_id
     *
     * @return array
     * @throws \ReflectionException
     */
    private function searchViaFts(array $keywords, array $levels, int $date_start, int $date_end, int $offset, int $length, string $session_id = ''): array
    {
        $keywords = array_map([$this, 'buildTokens'], $keywords);
        $keywords = array_filter($keywords, 'strlen');

        if ([] === $keywords) {
            return ['data' => [], 'total' => 0];
        }

        $keywords = array_map(
            function ($text)
            {
                $tokens = explode(' ', $text);
                $tokens = array_filter($tokens, 'strlen');

                $escaped = array_map(function ($token)
                {
                    return in_array(strtoupper($token), ['AND', 'OR', 'NOT'], true)
                        ? '"' . str_replace('"', '""', $token) . '"'
                        : $token;
                }, $tokens);

                unset($text, $tokens);
                return implode(' AND ', $escaped);
            }, $keywords
        );

        $kw_string = implode(' AND ', $keywords);

        $query = $this->libSQLite
            ->table('agent_memory')
            ->join('agent_memory_fts', 'INNER')
            ->on(['agent_memory.create_id', '=', 'agent_memory_fts.rowid'])
            ->select('agent_memory.level', 'agent_memory.role', 'agent_memory.content', 'agent_memory.date_key AS date', 'agent_memory.create_id', 'agent_memory.session_id');

        $global_levels  = array_values(array_intersect($levels, ['system', 'important']));
        $session_levels = array_values(array_intersect($levels, ['daily', 'misc']));

        if ([] !== $global_levels && [] !== $session_levels) {
            $where = [['agent_memory.level', $global_levels]];

            foreach ($session_levels as $level) {
                $where[] = ['or', ['agent_memory.level', $level], ['agent_memory.session_id', $session_id]];
            }

            $query->where(...$where);
        } elseif ([] !== $global_levels) {
            $query->where(['agent_memory.level', $global_levels]);
        } else {
            $query->where(['agent_memory.level', $session_levels], ['agent_memory.session_id', $session_id]);
        }

        if (0 < $date_start && 0 < $date_end) {
            $query->where(['agent_memory.date_key', 'BETWEEN', [$date_start, $date_end]]);
        } elseif (0 < $date_start) {
            $query->where(['agent_memory.date_key', '>=', $date_start]);
        } elseif (0 < $date_end) {
            $query->where(['agent_memory.date_key', '<=', $date_end]);
        }

        $query->match(['agent_memory_fts', $kw_string])->order(['agent_memory.create_id' => 'DESC']);

        if (0 < $length) {
            $query->limit($offset, $length);
        }

        $result = ['data' => $query->fetchAll(), 'total' => $query->getLastFoundRows()];

        unset($keywords, $levels, $date_start, $date_end, $offset, $length, $session_id, $kw_string, $query, $global_levels, $session_levels, $level, $where);
        return $result;
    }

    /**
     * @param array  $keywords
     * @param array  $levels
     * @param int    $date_start
     * @param int    $date_end
     * @param int    $offset
     * @param int    $length
     * @param string $session_id
     *
     * @return array
     * @throws \ReflectionException
     */
    private function searchViaLike(array $keywords, array $levels, int $date_start, int $date_end, int $offset, int $length, string $session_id = ''): array
    {
        $query = $this->libSQLite
            ->table('agent_memory')
            ->select('level', 'role', 'content', 'date_key AS date', 'create_id', 'session_id');

        $global_levels  = array_values(array_intersect($levels, ['system', 'important']));
        $session_levels = array_values(array_intersect($levels, ['daily', 'misc']));

        if ([] !== $global_levels && [] !== $session_levels) {
            $where = [['level', $global_levels]];

            foreach ($session_levels as $level) {
                $where[] = ['or', ['level', $level], ['session_id', $session_id]];
            }

            $query->where(...$where);
        } elseif ([] !== $global_levels) {
            $query->where(['level', $global_levels]);
        } else {
            $query->where(['level', $session_levels], ['session_id', $session_id]);
        }

        if (0 < $date_start && 0 < $date_end) {
            $query->where(['date_key', 'BETWEEN', [$date_start, $date_end]]);
        } elseif (0 < $date_start) {
            $query->where(['date_key', '>=', $date_start]);
        } elseif (0 < $date_end) {
            $query->where(['date_key', '<=', $date_end]);
        }

        foreach ($keywords as $kw) {
            $pattern = '%' . strtr($kw, ['!' => '!!', '%' => '!%', '_' => '!_']) . '%';
            $query->where(['content', 'LIKE', $pattern], [$query->useSql("ESCAPE '!' ")]);
        }

        $query->order(['create_id' => 'DESC']);

        if (0 < $length) {
            $query->limit($offset, $length);
        }

        $result = ['data' => $query->fetchAll(), 'total' => $query->getLastFoundRows()];

        unset($keywords, $levels, $date_start, $date_end, $offset, $length, $session_id, $global_levels, $session_levels, $level, $where, $query, $kw, $pattern);
        return $result;
    }
}