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

class skills
{
    static public function getMeta(): array
    {
        return [
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'reboot',
                    'description' => '重启当前Agent进程，仅需要时调用；调用前先总结需执行的任务。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'startup_tasks' => ['type' => 'string', 'default' => '', 'description' => '重启后执行的一次性任务，包含必要上下文；空串=无任务。']
                        ]
                    ]
                ]
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'cleanContext',
                    'description' => '上下文过长时清理较早的消息，保留摘要及近期消息；返回history衔接摘要。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'history_summary' => ['type' => 'string', 'description' => '续接摘要：目标、背景、约束、进展、结果、决策、问题、风险、下一步；调用前先保存重要记忆。排除系统设定、工具流水、记忆操作和清理过程。'],
                            'keep_normal'     => ['type' => 'integer', 'default' => 6, 'description' => '保留最近普通消息条数，至少6条。'],
                            'max_tool_pairs'  => ['type' => 'integer', 'default' => 2, 'description' => '保留最近工具调用及对应结果的对数，至少2条。']
                        ],
                        'required'   => ['history_summary']
                    ]
                ]
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'loadSkill',
                    'description' => '加载任务匹配的专项技能；返回skill_path、skill_data，按需附dependencies、resources及install_guide。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'skill_name' => ['type' => 'string', 'description' => '技能准确目录名，如SkillCreator；不传路径或文件名。']
                        ],
                        'required'   => ['skill_name']
                    ]
                ]
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'notification',
                    'description' => '主动提醒任务完成、定时事项或异常时发送桌面通知；返回结果文本。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'title'   => ['type' => 'string', 'description' => '事件标题，建议≤20字符。'],
                            'message' => ['type' => 'string', 'description' => '简短纯文本，说明事件、结果或待办行动。'],
                            'level'   => ['type' => 'string', 'description' => 'info=一般（蓝），warning=注意（黄），error=错误（红），success=完成（绿）；默认info，配色仅Windows有效。']
                        ],
                        'required'   => ['title', 'message']
                    ]
                ]
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'exec',
                    'description' => '同步运行外部程序，沙箱关闭时可用。返回stdout、stderr；status不代表程序退出码。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'program'    => ['type' => 'string', 'description' => '可执行程序路径或PATH名称；参数放argv。脚本用解释器运行，脚本路径放argv首项；不直接传shell内建命令或整段命令行。'],
                            'argv'       => ['type' => 'array', 'items' => ['type' => 'string'], 'default' => [], 'description' => '有序参数数组，每项一个完整参数；含空格也不拆分、不加shell引号。管道、重定向、命令连接符不自动解析。'],
                            'timeout'    => ['type' => 'integer', 'default' => 30, 'description' => '连续无标准/错误输出的超时秒数，非负；收到输出重置，超时终止。0=无限，非总运行时限。'],
                            'descriptor' => ['type' => 'string', 'enum' => ['socket', 'pipe'], 'default' => 'socket', 'description' => 'I/O通道：socket适合常规程序；pipe供依赖管道的程序使用，可能阻塞。'],
                            'work_path'  => ['type' => 'string', 'default' => '', 'description' => '已存在的进程工作目录，相对路径以此解析；空=默认工作区。']
                        ],
                        'required'   => ['program']
                    ]
                ]
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'execAsync',
                    'description' => '异步执行长耗时命令，系统接管输出至日志，沙箱关闭时可用。返回status（任务提交状态，非程序退出码）、message（含日志路径）。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'command'  => ['type' => 'string', 'description' => '纯业务命令，语法完整且显式闭合（如for需done），支持管道，禁止截断和重定向（系统追加）。'],
                            'log_name' => ['type' => 'string', 'default' => '', 'description' => '自定义日志文件名（不含扩展名），空则随机。']
                        ],
                        'required'   => ['command']
                    ]
                ]
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'readFile',
                    'description' => '读取或搜索文件内容；文本返回content、total_lines、encoding、line_ending、bom；二进制返回十六进制content、total_bytes、bytes_read；图片载入视觉上下文。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'file_path'     => ['type' => 'string', 'description' => '文件路径。'],
                            'pattern'       => ['type' => ['string', 'array'], 'default' => '', 'description' => '搜索内容，不分大小写，字符串或字符串数组（任一命中，建议控制元素数量以免内存溢出）；命中行前缀>>，空为只读不搜。仅文本生效。'],
                            'read_range'    => ['type' => 'array', 'items' => ['type' => 'integer'], 'default' => [], 'description' => '文本：[起始行,结束行]（行号从1起，0为末尾，支持[-N,行数]：从末尾倒数行号读取指定行数）；二进制：[字节偏移,字节数]（偏移从0起，读取指定字节数，0为读至末尾）；[]为读取全文；图片忽略。'],
                            'regex'         => ['type' => 'boolean', 'default' => false, 'description' => 'pattern按正则解析，仅文本生效；JSON里反斜杠须双写。'],
                            'max_matches'   => ['type' => 'integer', 'default' => 40, 'minimum' => 1, 'maximum' => 200, 'description' => '最多返回的命中数量，上下文行不计，仅文本生效。建议控制返回数量以免内存溢出。'],
                            'context_lines' => ['type' => 'array', 'items' => ['type' => 'integer'], 'default' => [3, 3], 'description' => '命中行上下文[前,后]行数，仅文本搜索生效。'],
                            'line_numbers'  => ['type' => 'boolean', 'default' => true, 'description' => '每行前加"N: "行号，仅文本生效。editFile按行修改的参考。'],
                            'image_options' => [
                                'type'        => 'object',
                                'default'     => [],
                                'description' => '图片专用选项。',
                                'properties'  => [
                                    'ruler'     => ['type' => 'boolean', 'default' => false, 'description' => '叠加坐标网格与像素刻度。'],
                                    'crosshair' => ['type' => 'array', 'items' => ['type' => 'integer'], 'default' => [], 'description' => '在像素坐标[x,y]画十字标记。'],
                                    'original'  => ['type' => 'boolean', 'default' => false, 'description' => '按原图尺寸载入，不缩放。'],
                                    'step'      => ['type' => 'integer', 'default' => 50, 'description' => '网格间隔像素。'],
                                    'margin'    => ['type' => 'integer', 'default' => 50, 'description' => '四周留白像素。'],
                                    'render'    => ['type' => 'boolean', 'default' => false, 'description' => '把图片展示给用户。']
                                ]
                            ]
                        ],
                        'required'   => ['file_path']
                    ]
                ]
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'editFile',
                    'description' => '创建、覆写、编辑文本或二进制文件。edits按数组顺序执行，任一项失败则整批不提交，覆写或清空文件时注意备份。整份写入或追加用write，二进制用write_base64，局部修改用replace、insert_lines、replace_lines。返回file_path、bytes_written、每项edits的执行结果；全部为write_base64时附total_bytes，含文本操作时附total_lines与encoding。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'file_path' => ['type' => 'string', 'description' => '目标文件路径，父目录自动创建。文件不存在时首项须为write或write_base64。已有文件编码未知时只用write_base64，或首项显式按UTF-8覆写。'],
                            'edits'     => [
                                'type'        => 'array',
                                'minItems'    => 1,
                                'description' => '修改列表，按数组顺序执行，后一项的行号基于前一项的结果。每项必传op与new。write_base64不与文本操作混用。每项只用该op的字段。行号从1起，负数从文件末尾倒数。',
                                'items'       => [
                                    'type'       => 'object',
                                    'properties' => [
                                        'op'          => ['type' => 'string', 'enum' => ['write', 'write_base64', 'replace', 'insert_lines', 'replace_lines'], 'description' => '操作类型。各op可用字段：write（new、append）；write_base64（new、append）；replace（old、new、count、regex、ignore_case、start、end）；insert_lines（new、line、before、after、anchor）；replace_lines（new、start、end、before、after、anchor）。'],
                                        'new'         => ['type' => 'string', 'description' => '写入内容。空串含义：write覆写为清空文件，write追加为不写入，replace为删除命中内容；insert_lines不接受空串。write_base64须为标准Base64。regex为true时可引用捕获组$0、$n、${name}；字面$写为$$或\\$，字面\\写为\\\\。'],
                                        'old'         => ['type' => 'string', 'description' => '仅replace必填，非空。普通模式按子串匹配，可跨行；未命中即报错。'],
                                        'append'      => ['type' => 'boolean', 'description' => '仅write与write_base64：true追加，false覆写；必须显式传。write_base64按字节追加。'],
                                        'count'       => ['type' => 'integer', 'minimum' => 1, 'description' => '仅replace：要求的命中次数，不是上限；实际命中数不等于它则整批失败。省略则替换范围内全部命中。'],
                                        'regex'       => ['type' => 'boolean', 'description' => '仅replace，默认false；true时old按正则解析，只写本体不带分隔符，其中的/需转义。'],
                                        'ignore_case' => ['type' => 'boolean', 'description' => '仅replace，默认false；true时忽略大小写。普通匹配只忽略ASCII大小写；正则按Unicode匹配。'],
                                        'line'        => ['type' => 'integer', 'description' => '仅insert_lines：插到该行之前；插到文件末尾传总行数+1。与before、after三选一。'],
                                        'start'       => ['type' => 'integer', 'description' => '起始行。与end同用即行范围，区间不含末行的行尾符；只给start即只改该行；都不给时replace按全文匹配，replace_lines须给start；只给end时须同时补start。'],
                                        'end'         => ['type' => 'integer', 'description' => '结束行（含），须与start同用；省略同start；越界或小于start报错。'],
                                        'before'      => ['type' => 'string', 'description' => '按单行子串定位，不分大小写。insert_lines：插到命中行之前。replace_lines：单独使用即替换命中行本身，不可与start、end同用。命中多行时须用anchor指定。'],
                                        'after'       => ['type' => 'string', 'description' => '按单行子串定位，不分大小写。insert_lines：插到命中行之后。replace_lines与before同用：只替换两命中行之间的行，before在前、after在后，中间须至少有一行。'],
                                        'anchor'      => ['type' => 'string', 'enum' => ['first', 'last'], 'description' => '锚点命中多行时取首处或末处；不传则要求命中唯一。双锚点时after只在before命中行之后查找。'],
                                    ],
                                    'required'   => ['op', 'new']
                                ]
                            ],
                            'verify'    => ['type' => 'boolean', 'default' => true, 'description' => '默认true：提交前逐行回读校验编码为UTF-8、行尾为LF或CRLF；write_base64不校验。'],
                        ],
                        'required'   => ['file_path', 'edits']
                    ]
                ]
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'copyFile',
                    'description' => '复制单个文件，用于创建副本或覆盖目标文件。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'src_file_path' => ['type' => 'string', 'description' => '已有源文件路径，不能是目录。'],
                            'dst_file_path' => ['type' => 'string', 'description' => '目标文件路径（含文件名），父目录须存在；目标已存在则覆盖，不得与源文件相同。']
                        ],
                        'required'   => ['src_file_path', 'dst_file_path']
                    ]
                ]
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'deleteFile',
                    'description' => '永久删除单个文件，不进回收站。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'file_path' => ['type' => 'string', 'description' => '待删除的文件路径，不接受目录。']
                        ],
                        'required'   => ['file_path']
                    ]
                ]
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'searchFiles',
                    'description' => '按文件名或扩展名定位文件；返回files路径列表。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'dir_path'  => ['type' => 'string', 'description' => '已存在的搜索起始目录。'],
                            'pattern'   => ['type' => 'string', 'description' => '文件名glob，如*.php或完整文件名；*=零或多个字符，?=单字符。非正则，不搜内容。'],
                            'recursive' => ['type' => 'boolean', 'description' => 'true=含各级子目录；false=仅起始目录。']
                        ],
                        'required'   => ['dir_path', 'pattern', 'recursive']
                    ]
                ]
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'listDirectory',
                    'description' => '查看目录直属内容，不递归；返回contents子项列表，含名称、大小、文件标记及相对/绝对路径。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'dir_path' => ['type' => 'string', 'description' => '待查看的已有目录路径。']
                        ],
                        'required'   => ['dir_path']
                    ]
                ]
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'createDirectory',
                    'description' => '创建目录及缺失的父目录，用于准备存放位置。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'dir_path' => ['type' => 'string', 'description' => '目标目录路径，非文件路径；目录已存在则保留内容。']
                        ],
                        'required'   => ['dir_path']
                    ]
                ]
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'copyDirectory',
                    'description' => '递归复制目录树或合并至已有目录；返回copied_files文件数。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'src_dir_path' => ['type' => 'string', 'description' => '已有源目录路径，复制后保留。'],
                            'dst_dir_path' => ['type' => 'string', 'description' => '目标目录路径，源内容直接复制至此，不追加源目录名；不存在则创建，不得指向源目录或其内部。'],
                            'overwrite'    => ['type' => 'boolean', 'default' => false, 'description' => 'false=目标目录已存在即报错；true=合并并覆盖同名文件，保留目标独有文件。']
                        ],
                        'required'   => ['src_dir_path', 'dst_dir_path']
                    ]
                ]
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'deleteDirectory',
                    'description' => '永久删除整个目录树，不进回收站；返回files_removed文件数。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'dir_path' => ['type' => 'string', 'description' => '已有目标目录路径；删除目录本身及全部子目录、文件。']
                        ],
                        'required'   => ['dir_path']
                    ]
                ]
            ],
        ];
    }
}