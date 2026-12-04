<?php

/**
 * AgentBee entry script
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

declare(strict_types = 1);

const AGENT_VERSION = '2.3.0';
const AGENT_NAME    = '蜂小秘 - AgentBee';

const WORKER_USER  = 'User';
const WORKER_MAIN  = 'AgentBee';
const WORKER_CHILD = 'Collaborator';

use Nervsys\Core\Lib\App;

require __DIR__ . '/../Nervsys/NS.php';

$root = dirname(__DIR__, 1);

$ns = new Nervsys\NS($root, 'skills', App::MODE_MODULE);

if (isset($_SERVER['argv'][2]) && '' !== $_SERVER['argv'][2]) {
    $ns->IOData->src_input['user'] = trim($_SERVER['argv'][2]);
} else {
    $user = getenv('user');

    if (false !== $user && '' !== $user) {
        $ns->IOData->src_input['user'] = $user;
    }

    unset($user);
}

if (isset($_SERVER['argv'][3]) && is_numeric($_SERVER['argv'][3])) {
    $port = (int)$_SERVER['argv'][3];

    if (0 < $port && 65536 > $port) {
        $ns->IOData->src_input['port'] = $port;
    } else {
        echo 'PORT ERROR! MUST between 1 and 65535.';
        exit;
    }
}

$ns->setDebugMode(false);
$ns->go();