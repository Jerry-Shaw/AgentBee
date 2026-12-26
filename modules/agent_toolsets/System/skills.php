<?php

/**
 * Agent System toolset for AgentBee core
 *
 * Copyright 2026 秋水之冰 <27206617@qq.com>
 *  Copyright 蜂小秘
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
                    'description' => '读取或搜索单个文件，自动识别文本、图片、二进制。文本返回content与total_lines，图片直接载入视觉上下文，二进制返回十六进制content与total_bytes。搜索返回total_matches（命中行数）、matches_returned，多关键词附pattern_hits。不限制输出体量，大文件先收窄read_range或pattern。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'file_path'     => ['type' => 'string', 'description' => '本地文件路径。'],
                            'pattern'       => ['type' => ['string', 'array'], 'default' => '', 'description' => '要查找的内容，字符串或最多8个字符串（任一命中即算OR）；空=只读不搜索。默认按字面量，需模式匹配时配regex。'],
                            'read_range'    => ['type' => 'array', 'items' => ['type' => 'integer'], 'default' => [], 'description' => '读取范围，默认[]＝全文。文本[起始行,结束行]：行号从1起含端点，0读到末尾；[-N,行数]＝从倒数第N行读N行。二进制[字节偏移,字节数]。'],
                            'regex'         => ['type' => 'boolean', 'default' => false, 'description' => 'true＝pattern按正则解析。'],
                            'max_matches'   => ['type' => 'integer', 'default' => 40, 'minimum' => 1, 'maximum' => 200, 'description' => '最多返回多少处命中的内容，未返回的命中仍计入total_matches。'],
                            'context_lines' => ['type' => 'array', 'items' => ['type' => 'integer'], 'default' => [3, 3], 'description' => '命中行附带上下文[前行数,后行数]。'],
                            'line_numbers'  => ['type' => 'boolean', 'default' => true, 'description' => '是否在每行前加"N: "行号；连续阅读可传false。editFile按行操作靠行号，改动前勿关。'],
                            'image_options' => [
                                'type'        => 'object',
                                'default'     => [],
                                'description' => '图片专用选项。',
                                'properties'  => [
                                    'ruler'     => ['type' => 'boolean', 'default' => false, 'description' => '叠加坐标网格与像素刻度，用于按坐标定位。'],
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
                    'description' => '创建、覆写或编辑文件。注意：write/write_base64为全文清空覆写，建议备份。按行操作前须用readFile核对行号。返回bytes_written及edits结果，含replace时返回replacements。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'file_path' => ['type' => 'string', 'description' => '目标路径。新建文件首项须为write或write_base64，自动创建父目录。'],
                            'edits'     => [
                                'type'        => 'array',
                                'minItems'    => 1,
                                'description' => '依次执行的编辑列表。任一项失败则整体不提交。除write_base64外，文本须为无NUL的UTF-8，换行统一为LF，单行≤16MB。行号基于上一步结果，从1起。编辑符号链接将替换链接本身。',
                                'items'       => [
                                    'type'                 => 'object',
                                    'additionalProperties' => true,
                                    'properties'           => [
                                        'op'    => ['type' => 'string', 'enum' => ['write', 'write_base64', 'replace', 'insert_lines', 'replace_lines'], 'description' => '每项必填。write：全文覆写；write_base64：Base64解码覆写；replace：替换所有非重叠匹配；insert_lines：指定行前插入；replace_lines：替换指定行段。'],
                                        'old'   => ['type' => 'string', 'description' => 'replace必填。非空原文，区分大小写，可跨行或匹配BOM，换行按LF比对。'],
                                        'new'   => ['type' => 'string', 'description' => '必填。写入内容（不额外解码转义）。write_base64须为标准Base64（含填充，无前缀）。空串处理：write清空文件，replace/replace_lines删除目标，insert_lines不添加。行操作自动补齐必要分隔LF。'],
                                        'line'  => ['type' => 'integer', 'minimum' => 1, 'description' => 'insert_lines必填。插入位置（1至总行数+1，+1表示追加）。'],
                                        'start' => ['type' => 'integer', 'minimum' => 1, 'description' => 'replace_lines必填。起始行（包含）。'],
                                        'end'   => ['type' => 'integer', 'minimum' => 1, 'description' => 'replace_lines必填。结束行（包含），start≤end≤总行数。']
                                    ],
                                    'required'             => ['op', 'new']
                                ]
                            ]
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