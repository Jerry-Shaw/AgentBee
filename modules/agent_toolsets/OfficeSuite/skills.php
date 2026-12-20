<?php

/**
 * Agent Doc Module - Unified Office Document Processing Module META file
 *
 * This module provides high-efficiency web data acquisition tools for Agents,
 * focusing on noise reduction and structural extraction to optimize LLM token usage.
 *
 * Copyright 2026 AgentBee self developed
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

namespace modules\agent_toolsets\OfficeSuite;

class skills
{
    static public function getMeta(): array
    {
        return [
            // DOCX 读取
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'readDocx',
                    'description' => '读取DOCX文件，按段落提取文本（保留换行和制表符）及图片。返回：{status, file, content, images, images_temp_dir}或{error}。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'path' => ['type' => 'string'],
                        ],
                        'required'   => ['path'],
                    ],
                ],
            ],
            // DOCX 初始化
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'initDocx',
                    'description' => '初始化DOCX缓冲区。之后调用addDocxHeading/addDocxParagraph/addDocxImage添加内容，最后调用saveDocx。返回：{status, message}。',
                ],
            ],
            // 添加标题
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'addDocxHeading',
                    'description' => '添加标题，标题自动加粗，1级最大，6级最小。示例：{"level":1,"text":"第一章"}。返回：{status, message}或{error}。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'level' => [
                                'type'    => 'integer',
                                'minimum' => 1,
                                'maximum' => 6,
                            ],
                            'text'  => ['type' => 'string'],
                        ],
                        'required'   => ['level', 'text'],
                    ],
                ],
            ],
            // 添加段落（完整样式）
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'addDocxParagraph',
                    'description' => '添加段落，支持样式：bold, italic, font_size(8-72), align, first_line_indent(twip,720≈0.5英寸), line_spacing(倍数,可<1), before_spacing, after_spacing, font_family, font_family_east_asia, color(十六进制), underline(single/double/dash/dot/wave)。示例：{"text":"正文","bold":true,"font_size":14,"align":"center"}。返回：{status, message}或{error}。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'text'                  => ['type' => 'string'],
                            'bold'                  => ['type' => 'boolean', 'default' => false],
                            'italic'                => ['type' => 'boolean', 'default' => false],
                            'font_size'             => [
                                'type'    => 'integer',
                                'minimum' => 8,
                                'maximum' => 72,
                            ],
                            'align'                 => [
                                'type'    => 'string',
                                'enum'    => ['left', 'center', 'right', 'justify'],
                                'default' => 'left',
                            ],
                            'first_line_indent'     => ['type' => 'integer'],
                            'line_spacing'          => ['type' => 'number', 'description' => '行距倍数，如1.5或0.9'],
                            'before_spacing'        => ['type' => 'integer'],
                            'after_spacing'         => ['type' => 'integer'],
                            'font_family'           => ['type' => 'string', 'description' => '英文字体如Arial'],
                            'font_family_east_asia' => ['type' => 'string', 'description' => '中文字体如宋体'],
                            'color'                 => ['type' => 'string', 'description' => '十六进制颜色，如FF0000'],
                            'underline'             => [
                                'type' => 'string',
                                'enum' => ['single', 'double', 'dash', 'dot', 'wave'],
                            ],
                        ],
                        'required'   => ['text'],
                    ],
                ],
            ],
            // 添加图片
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'addDocxImage',
                    'description' => '添加图片，height可选，不指定则自动等比缩放。示例：{"path":"/a.png","width":200,"align":"center"}。返回：{status, message}或{error}。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'path'   => ['type' => 'string'],
                            'width'  => ['type' => 'integer', 'default' => 200],
                            'height' => ['type' => 'integer', 'description' => '可选，自动等比缩放'],
                            'align'  => [
                                'type'    => 'string',
                                'enum'    => ['left', 'center', 'right'],
                                'default' => 'center',
                            ],
                        ],
                        'required'   => ['path'],
                    ],
                ],
            ],
            // 追加 DOCX
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'appendDocx',
                    'description' => '向现有DOCX文件就地追加内容，保留原文档全部格式（粗体/颜色/字体/表格/列表编号等）与已有图片、样式，仅新增段落/图片。items每个元素须为：{"type":"heading","level":N,"text":"..."}或{"type":"paragraph","text":"...","bold":true,...}或{"type":"image","path":"...","width":N,"height":N,"align":"..."}。示例：{"path":"/out.docx","items":[{"type":"heading","level":1,"text":"新章节"},{"type":"image","path":"/a.png"}]}。返回：{status, path, message}或{error}。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'path'  => ['type' => 'string'],
                            'items' => [
                                'type'        => 'array',
                                'description' => '内容数组，每个元素必须包含 type 字段'
                            ],
                        ],
                        'required'   => ['path', 'items'],
                    ],
                ],
            ],
            // 保存 DOCX
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'saveDocx',
                    'description' => '将当前缓冲区保存为DOCX文件（覆盖）。示例：{"path":"/out.docx"}。返回：{status, path, message}或{error}。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'path' => ['type' => 'string'],
                        ],
                        'required'   => ['path'],
                    ],
                ],
            ],

            // XLSX 读取
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'readXlsx',
                    'description' => '读取XLSX文件所有工作表。返回：{status, file, sheets}或{error}。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'path' => ['type' => 'string'],
                        ],
                        'required'   => ['path'],
                    ],
                ],
            ],
            // XLSX 写入
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'writeXlsx',
                    'description' => '写入XLSX文件（覆盖）。单表示例：{"path":"/a.xlsx","data":[["A","B"],[1,2]]}；多表格式：[{"name":"Sheet1","rows":[[...]]}]。指定sheet_name仅当data是二维数组时生效（多表时忽略）。返回：{status, path, sheets_count, message}或{error}。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'path'       => ['type' => 'string'],
                            'data'       => ['type' => 'array'],
                            'sheet_name' => [
                                'type'        => 'string',
                                'description' => '可选，当 data 为二维数组时指定工作表名',
                            ],
                        ],
                        'required'   => ['path', 'data'],
                    ],
                ],
            ],
            // XLSX 追加行
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'appendXlsxRows',
                    'description' => '向现有工作表追加行（若表不存在则创建）。示例：{"path":"/a.xlsx","sheet_name":"Sheet1","rows":[["新行"]]}。返回：{status, path, sheets_count, message}或{error}。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'path'       => ['type' => 'string'],
                            'sheet_name' => ['type' => 'string'],
                            'rows'       => [
                                'type'  => 'array',
                                'items' => ['type' => 'array'],
                            ],
                        ],
                        'required'   => ['path', 'sheet_name', 'rows'],
                    ],
                ],
            ],
            // PPTX 读取
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'readPptx',
                    'description' => '读取PPTX所有幻灯片，提取文本和图片。返回：{status, file, slides_count, slides, images_temp_dir}或{error}。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'path' => ['type' => 'string'],
                        ],
                        'required'   => ['path'],
                    ],
                ],
            ],
        ];
    }
}