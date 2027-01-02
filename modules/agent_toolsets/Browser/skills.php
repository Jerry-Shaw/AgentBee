<?php

/**
 * Agent Browser module for AgentBee core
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

namespace modules\agent_toolsets\Browser;

class skills
{
    static public function getMeta(): array
    {
        return [
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'open',
                    'description' => '打开网页并取回内容，实例未启动时一并启动。返回 data: {url, title, content, total, truncated, links?, count?, image_in_context, image?, tabs, current}，current 为正在操作的页，total 为全文长度；links 模式给 links 与 count，不给 content、total、truncated；图片直链时 image_in_context 标记是否载入视觉上下文，image 给尺寸与格式；失败带正文摘要，超时另带 missing。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'url'           => ['type' => 'string', 'default' => '', 'description' => '目标地址，留空则只读当前页不导航'],
                            'headless'      => ['type' => 'boolean', 'default' => true, 'description' => '无头启动，仅实例本次启动时生效，实例已存在时不改'],
                            'new_tab'       => ['type' => 'boolean', 'default' => false, 'description' => '新建标签页承载目标，当前页保持不变'],
                            'mode'          => ['type' => 'string', 'enum' => ['text', 'html', 'links'], 'default' => 'text', 'description' => '返回形态：text 正文、html 源码、links 链接清单'],
                            'selector'      => ['type' => 'string', 'default' => '', 'description' => '只读该子树，未命中即失败'],
                            'max_chars'     => ['type' => 'integer', 'default' => 0, 'description' => '正文截断上限，0 用默认 6000 字'],
                            'wait_selector' => ['type' => 'string', 'default' => '', 'description' => '额外等此选择器出现在 DOM'],
                            'wait_text'     => ['type' => 'string', 'default' => '', 'description' => '额外等页面正文出现此文本'],
                            'wait_visible'  => ['type' => 'boolean', 'default' => false, 'description' => '额外等 wait_selector 可见，未给则判整页'],
                            'timeout'       => ['type' => 'integer', 'default' => 0, 'description' => '等待上限秒数，0 用配置默认，上限 300'],
                        ],
                    ],
                ],
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'read',
                    'description' => '读取当前页正文、源码或链接清单，可读整页或指定子树，不触发导航，需实例已启动。返回 data: {url, title, tabs}，text 与 html 模式带 content、total、truncated，links 模式带 links 与 count，total 为全文长度；失败带正文摘要，超时另带 missing。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'selector'      => ['type' => 'string', 'default' => '', 'description' => '只读该子树，未命中即失败'],
                            'mode'          => ['type' => 'string', 'enum' => ['text', 'html', 'links'], 'default' => 'text', 'description' => '返回形态：text 正文、html 源码、links 链接清单'],
                            'max_chars'     => ['type' => 'integer', 'default' => 0, 'description' => '正文截断上限，0 用默认 6000 字'],
                            'wait_selector' => ['type' => 'string', 'default' => '', 'description' => '先等此选择器出现在 DOM'],
                            'wait_text'     => ['type' => 'string', 'default' => '', 'description' => '先等页面正文出现此文本'],
                            'wait_visible'  => ['type' => 'boolean', 'default' => false, 'description' => '先等 wait_selector 可见，未给则判整页'],
                            'timeout'       => ['type' => 'integer', 'default' => 0, 'description' => '等待上限秒数，0 用配置默认，上限 300'],
                        ],
                    ],
                ],
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'click',
                    'description' => '点击元素，弹出新标签时自动切过去，点击后等页面稳定并回读正文。返回 data: {url, title, content, total, truncated, tab_switched, tabs, warning?}，tab_switched 为 true 表示已切到新标签，total 为全文长度；warning 非空表示点击未正常完成或等待条件未满足，并列出未满足项；失败带 missing 与正文摘要。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'selector'      => ['type' => 'string', 'description' => '要点击的元素，须可见，不可见会等满 ready_timeout 后失败'],
                            'wait_selector' => ['type' => 'string', 'default' => '', 'description' => '点击后等此选择器出现在 DOM，传了则不再等页面加载'],
                            'wait_text'     => ['type' => 'string', 'default' => '', 'description' => '点击后等页面正文出现此文本'],
                            'wait_url'      => ['type' => 'string', 'default' => '', 'description' => '点击后等 URL 包含此片段'],
                            'wait_visible'  => ['type' => 'boolean', 'default' => false, 'description' => '点击后等 wait_selector 可见，未给则判整页'],
                            'max_chars'     => ['type' => 'integer', 'default' => 0, 'description' => '回读正文截断上限，0 用默认 6000 字'],
                            'timeout'       => ['type' => 'integer', 'default' => 0, 'description' => '点击后等页面稳定的上限秒数，0 用配置默认，上限 300'],
                            'ready_timeout' => ['type' => 'integer', 'default' => 0, 'description' => '点击前等元素可见的上限秒数，0 沿用 timeout，上限 300'],
                        ],
                        'required'   => ['selector'],
                    ],
                ],
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'fill',
                    'description' => '向输入框一次性写入文本并清空原值，默认回读校验，可选提交表单。返回 data: {url, title, content, total, truncated, selector, written, value, value_matched, submitted, focused, notice?, tabs}，content 为正文摘要上限 400 字；value_matched 为 false 即回读不等于写入，focused 为 false 只表示不在焦点、不影响写入；submit 为 true 时 value 与 value_matched 取于提交前，url 与 content 为提交后页面；notice 汇总附加提示，含提交后未满足的等待条件。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'selector'      => ['type' => 'string', 'description' => '输入框，支持 input、textarea、contenteditable，disabled 与 readOnly 的元素判失败'],
                            'text'          => ['type' => 'string', 'description' => '要写入的文本，写入前已清空原值'],
                            'submit'        => ['type' => 'boolean', 'default' => false, 'description' => '写完提交表单，提交后等 wait_selector、wait_text 与页面加载，未满足的条件写进 notice'],
                            'verify'        => ['type' => 'boolean', 'default' => true, 'description' => '回读校验，false 时 value 为空串、value_matched 为 null'],
                            'form'          => ['type' => 'string', 'default' => 'form', 'description' => 'submit 时提交的表单选择器，须命中 form 元素'],
                            'wait_selector' => ['type' => 'string', 'default' => '', 'description' => '提交后等此选择器出现在 DOM，仅 submit 为 true 时生效'],
                            'wait_text'     => ['type' => 'string', 'default' => '', 'description' => '提交后等页面正文出现此文本，仅 submit 为 true 时生效'],
                            'timeout'       => ['type' => 'integer', 'default' => 0, 'description' => '等待上限秒数，0 用配置默认，上限 300'],
                            'ready_timeout' => ['type' => 'integer', 'default' => 0, 'description' => '写入前等元素出现的上限秒数，0 沿用 timeout，上限 300'],
                        ],
                        'required'   => ['selector', 'text'],
                    ],
                ],
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'act',
                    'description' => '单点动作合集，每次做一个。返回 data 固定带 action，其余按动作而定：evaluate 带 result，screenshot 带 saved_path 与 in_context，载入上下文时另带宽高，image 带宽高、mime、in_context，其余带 selector；in_context 为 true 表示图像已进视觉上下文；pressKey 与 hover 只回执事件已发出，不核验效果。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'action'          => ['type' => 'string', 'enum' => ['hover', 'pressKey', 'selectOption', 'setAttribute', 'scrollIntoView', 'evaluate', 'screenshot', 'image'], 'description' => '要做的动作：hover 悬停、pressKey 按键、selectOption 选下拉项、setAttribute 改属性、scrollIntoView 滚入视区、evaluate 执行脚本、screenshot 截图、image 载入图片直链'],
                            'selector'        => ['type' => 'string', 'default' => '', 'description' => '动作目标，hover、selectOption、setAttribute、scrollIntoView 必填，pressKey 可选，evaluate、screenshot、image 不需要；hover 要求可见，pressKey 传则先聚焦该元素，聚焦失败即报错'],
                            'script'          => ['type' => 'string', 'default' => '', 'description' => 'evaluate 必填，要返回值须写表达式或 IIFE'],
                            'return_by_value' => ['type' => 'boolean', 'default' => true, 'description' => 'evaluate 是否序列化返回值'],
                            'key'             => ['type' => 'string', 'default' => '', 'description' => 'pressKey 必填，支持 Enter、Tab、Backspace、Escape、Space、PageUp、PageDown、Home、End、Insert、Delete、方向键、F1 至 F12、单个字母或数字'],
                            'modifiers'       => ['type' => 'array', 'items' => ['type' => 'string', 'enum' => ['Control', 'Shift', 'Alt', 'Meta']], 'default' => [], 'description' => 'pressKey 的修饰键，可叠加'],
                            'event_type'      => ['type' => 'string', 'enum' => ['rawKeyDown', 'keyDown', 'char', 'keyUp'], 'default' => '', 'description' => 'pressKey 的事件类型，留空为自动：Enter 发 rawKeyDown、char、keyUp 完整序列，可触发表单隐式提交，其余键只发 keyDown；指定后只发该单一事件'],
                            'url'             => ['type' => 'string', 'default' => '', 'description' => 'image 必填，可直接访问的图片直链'],
                            'filename'        => ['type' => 'string', 'default' => '', 'description' => 'screenshot 文件名，扩展名按 format 自动补，留空自动生成，存到工作区 BrowserScreenshot 当日目录'],
                            'format'          => ['type' => 'string', 'enum' => ['jpg', 'png'], 'default' => 'jpg', 'description' => 'screenshot 格式'],
                            'quality'         => ['type' => 'integer', 'default' => 80, 'minimum' => 1, 'maximum' => 100, 'description' => 'screenshot 画质，仅 jpg 生效'],
                            'to_context'      => ['type' => 'boolean', 'default' => true, 'description' => 'screenshot 是否同时载入视觉上下文'],
                            'attribute'       => ['type' => 'string', 'default' => '', 'description' => 'setAttribute 必填，属性名'],
                            'value'           => ['type' => 'string', 'default' => '', 'description' => 'selectOption 与 setAttribute 的取值，selectOption 须是该 select 已有的 option 值'],
                            'timeout'         => ['type' => 'integer', 'default' => 0, 'description' => '等待上限秒数，0 用配置默认，上限 300'],
                        ],
                        'required'   => ['action'],
                    ],
                ],
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'find',
                    'description' => '批量读取多个元素的文本、值、属性、可见性或命中数量。返回 data: {results: [{selector, get, found, value}], missing, url, title}，found 为 false 即该选择器未命中，missing 汇总未命中项；文本类取值超 2000 字截断。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'items'   => [
                                'type'        => 'array',
                                'description' => '待查项，最多 30 项',
                                'items'       => [
                                    'type'       => 'object',
                                    'properties' => [
                                        'selector'  => ['type' => 'string', 'description' => 'CSS 选择器'],
                                        'get'       => ['type' => 'string', 'enum' => ['text', 'value', 'attr', 'html', 'visible', 'exists', 'count', 'href'], 'default' => 'text', 'description' => '取值：text 正文、value 表单当前值、attr 属性、html 源码、visible 是否可见、exists 是否存在、count 命中数量、href 链接地址；动态写入的内容只有 value 读得到'],
                                        'attribute' => ['type' => 'string', 'default' => '', 'description' => 'get 为 attr 时必填，属性名'],
                                    ],
                                    'required'   => ['selector'],
                                ],
                            ],
                            'timeout' => ['type' => 'integer', 'default' => 0, 'description' => '等待上限秒数，0 用配置默认，上限 300'],
                        ],
                        'required'   => ['items'],
                    ],
                ],
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'tabs',
                    'description' => '列出、新建、切换、关闭标签页，不传参数即列出全部。返回 data: {tabs: [{target_id, url, title, status, is_current}], current, count}，current 为正在操作的页，title 为空即该页无标题。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'new'       => ['type' => 'string', 'default' => '', 'description' => '在新标签页打开的地址，等导航与加载完成'],
                            'switch_to' => ['type' => 'string', 'default' => '', 'description' => '要切为当前页的 target_id，与 new 同时传时不执行'],
                            'close'     => ['type' => 'string', 'default' => '', 'description' => '要关闭的 target_id，与 new、switch_to 同时传时不执行；关闭最后一个标签页会退出浏览器实例'],
                        ],
                    ],
                ],
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'waitFor',
                    'description' => '等待条件成立，用于跳转与异步渲染，多个条件须全部成立。返回 data: {matched, waited, url, title}，waited 为你提交的条件；超时按错误返回，带 missing 与正文摘要。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'selector' => ['type' => 'string', 'default' => '', 'description' => '等此选择器出现在 DOM'],
                            'text'     => ['type' => 'string', 'default' => '', 'description' => '等页面正文出现此文本'],
                            'url'      => ['type' => 'string', 'default' => '', 'description' => '等 URL 包含此片段'],
                            'visible'  => ['type' => 'boolean', 'default' => false, 'description' => '等 selector 可见，未给则判整页'],
                            'load'     => ['type' => 'boolean', 'default' => false, 'description' => '等页面加载完成'],
                            'timeout'  => ['type' => 'integer', 'default' => 0, 'description' => '等待上限秒数，0 用配置默认，上限 300'],
                        ],
                    ],
                ],
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'steps',
                    'description' => '一次调用跑完整条步骤链，最多 30 步，总时长上限 600 秒。返回 data: {results: [{step, action, status, data, error}], failed_at, executed, total, page}，total 为提交步骤数，executed 为实际执行步骤数，page 为结束时页面状态；任一步失败则整体为错误，failed_at 给出该步原因。',
                    'parameters'  => [
                        'type'       => 'object',
                        'properties' => [
                            'steps'         => [
                                'type'        => 'array',
                                'description' => '步骤列表，每步一个对象，其余键即该工具的参数；act 步骤的内层动作写在 act 键；未给 timeout 的步骤上限 60 秒或剩余预算',
                                'items'       => [
                                    'type'       => 'object',
                                    'properties' => [
                                        'action' => ['type' => 'string', 'enum' => ['open', 'read', 'click', 'fill', 'act', 'find', 'tabs', 'waitFor'], 'description' => '本步做什么'],
                                    ],
                                    'required'   => ['action'],
                                ],
                            ],
                            'stop_on_error' => ['type' => 'boolean', 'default' => true, 'description' => '某步失败即停，false 则跑完剩余步骤'],
                        ],
                        'required'   => ['steps'],
                    ],
                ],
            ],
            [
                'type'     => 'function',
                'function' => [
                    'name'        => 'close',
                    'description' => '关闭浏览器实例，释放全部标签页与连接。返回 data: {closed, tabs}，实例原本未启动时 closed 为 false 且不带 tabs。',
                ],
            ],
        ];
    }
}