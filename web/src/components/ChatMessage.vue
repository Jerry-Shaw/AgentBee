<script setup lang="ts">
import {computed, nextTick, onBeforeUpdate, onUpdated, ref} from 'vue';
import {
  Check,
  Copy,
  Eye,
  FileText,
  Send,
  Paperclip,
  Pencil,
  RotateCcw,
  SquareTerminal,
  Trash2,
  X,
} from 'lucide-vue-next';
import sendingIcon from '../assets/images/sending.svg';
import BeeLoader from './BeeLoader.vue';
import FoldBlock from './FoldBlock.vue';
import ToolEventsBlock from './ToolEventsBlock.vue';
import {useMarkdown} from '../composables/useMarkdown';
import {extractContentArtifacts, extractContentLocalPaths, pickInlinePreviewArtifact} from '../utils/artifacts';
import type {ChatFile, ChatImage, ChatMessage} from '../protocol/types';

const props = defineProps<{
  labels: Record<string, string>;
  message: ChatMessage;
  memoryDeleteDisabled?: boolean;
  showDebugInfo?: boolean;
  serverIdentityOnly?: boolean;
  copyOnly?: boolean;
}>();

const emit = defineEmits<{
  deleteMemoryMessage: [createId: number];
  resendUserMessage: [messageId: string];
  updateUserMessage: [messageId: string, content: string];
  previewFile: [file: ChatFile];
}>();

const {renderMarkdown} = useMarkdown();
const editTextarea = ref<HTMLTextAreaElement | null>(null);
const draft = ref('');
const isEditing = ref(false);
const copied = ref(false);
const markdownBody = ref<HTMLElement | null>(null);
const SCROLLABLE_MARKDOWN = '.markdown-table-scroll, .markdown-code-block > pre';
const MAX_PREVIEW_ENTRIES = 4;
let horizontalScrollPositions: number[] = [];

onBeforeUpdate(() => {
  horizontalScrollPositions = Array.from(
      markdownBody.value?.querySelectorAll<HTMLElement>(SCROLLABLE_MARKDOWN) || [],
      (element) => element.scrollLeft,
  );
});

onUpdated(() => {
  // v-html replaces streaming blocks; retain the reader's column/line position.
  markdownBody.value?.querySelectorAll<HTMLElement>(SCROLLABLE_MARKDOWN).forEach((element, index) => {
    const scrollLeft = horizontalScrollPositions[index];
    if (scrollLeft > 0) element.scrollLeft = scrollLeft;
  });
});

// Keep attachment bytes for resending; derive image entries only for display.
const attachmentImages = computed<ChatImage[]>(() => (
    (props.message.attachments || [])
        .filter((attachment) => Boolean(attachment.base64) && /^image\//i.test(attachment.type || ''))
        .map((attachment) => ({
          id: attachment.id,
          name: attachment.name,
          src: attachment.base64!.startsWith('data:')
              ? attachment.base64!
              : `data:${attachment.type};base64,${attachment.base64}`,
          prompt: '',
          time: props.message.time,
        }))
));

const displayImages = computed<ChatImage[]>(() => {
  const images = props.message.images || [];
  const ids = new Set(images.map((image) => image.id));
  return [...images, ...attachmentImages.value.filter((image) => !ids.has(image.id))];
});

const displayAttachments = computed(() => {
  const imageIds = new Set(attachmentImages.value.map((image) => image.id));
  return (props.message.attachments || []).filter((attachment) => !imageIds.has(attachment.id));
});

const MAX_VISIBLE_USER_FILES = 10;
const filesExpanded = ref(false);
const userFileEntries = computed(() => [
  ...displayAttachments.value.map(attachment => ({
    id: `attachment-${attachment.id}`, name: attachment.name,
  })),
  ...(props.message.files || []).map(file => ({id: `file-${file.id}`, name: file.name})),
]);
const visibleUserFiles = computed(() => filesExpanded.value
    ? userFileEntries.value : userFileEntries.value.slice(0, MAX_VISIBLE_USER_FILES));

const isMainProcessMessage = computed(() => (
    props.message.isSubTalk === 1 &&
    props.message.sender === 'AgentBee' &&
    props.message.role === 'assistant'
));

const hasAssistantOutput = computed(() => (
    Boolean(props.message.content?.trim()) ||
    Boolean(props.message.think?.trim()) ||
    Boolean(props.message.images?.length) ||
    Boolean(props.message.files?.length) ||
    Boolean(props.message.toolEvents?.length)
));

const isToolOnlyMessage = computed(() => (
    Boolean(props.message.toolEvents?.length) &&
    !props.message.content?.trim() &&
    !props.message.think?.trim() &&
    !props.message.images?.length &&
    !props.message.files?.length &&
    !props.message.attachments?.length
));

const canDeleteHistoryMessage = computed(() => (
    props.message.isRemoteHistory === true &&
    Boolean(props.message.memoryCreateId) &&
    !isToolOnlyMessage.value
));

const isWaitingForResponse = computed(() => (
    props.message.role === 'assistant' &&
    props.message.status === 'loading' &&
    !hasAssistantOutput.value
));

const endedWithoutResponse = computed(() => (
    props.message.role === 'assistant' &&
    props.message.status !== 'loading' &&
    !props.message.isRemoteHistory &&
    !hasAssistantOutput.value
));

/**
 * 这一轮是被中止收尾的（用户点了停止，或后端自己 abort）。
 * 有内容时内容照常渲染、末尾补一条「已停止生成」；没内容时把默认那句
 * 「未收到回复，对话已结束」换成「已停止生成」——否则明明是用户自己停的，
 * 界面却在说「未收到回复」。
 */
const wasStopped = computed(() => (
    props.message.role === 'assistant' &&
    props.message.status === 'stopped'
));

/** 服务端 abort 回执里的文案优先；没有时退回本地 i18n。 */
const stoppedLabel = computed(() => (
    props.message.statusMessage?.trim() || props.labels.generationStopped
));

const renderedMarkdown = computed(() => {
  const markdown = props.message.content || '';
  if (props.message.status !== 'loading') {
    return {stable: renderMarkdownBlocks(markdown), tail: ''};
  }

  const split = splitStreamingMarkdown(markdown);
  return {
    stable: renderMarkdownBlocks(split.stable),
    tail: renderMarkdownBlocks(split.tail),
  };
});

const contentArtifacts = computed<ChatFile[]>(() => {
  // 预览入口只属于 agent 的产物：用户消息里贴的链接/路径不算。
  if (props.message.role !== 'assistant') return [];
  // 服务端记忆里的历史回复不再派生预览入口，避免整屏都是按钮。
  if (props.message.isRemoteHistory) return [];
  return extractContentArtifacts({content: props.message.content || ''});
});

const localPathEntries = computed(() => props.message.role === 'assistant'
    ? extractContentLocalPaths(props.message.content || '') : []);
const copiedPath = ref('');
async function copyLocalPath(path: string) {
  await copyText(path);
  copiedPath.value = path;
  window.setTimeout(() => { if (copiedPath.value === path) copiedPath.value = ''; }, 1200);
}

const previewEntries = computed<ChatFile[]>(() => {
  const serverKeys = new Set(
      (props.message.files || []).map((file) => file.path || file.name),
  );
  const entries = contentArtifacts.value
      .filter((file) => !serverKeys.has(file.path || file.name));
  return entries.slice(0, MAX_PREVIEW_ENTRIES);
});

/**
 * 服务端历史记录里「自带正文、点开即可渲染」的完整内容块。
 * 有它时，删除按钮旁边会多出一个预览按钮。
 */
const historyPreviewArtifact = computed<ChatFile | null>(() => {
  if (!props.message.memoryCreateId) return null;
  // 用户那条记忆记录里贴的链接不算产物，不给预览按钮（删除按钮仍保留）。
  if (props.message.role === 'user') return null;
  return pickInlinePreviewArtifact({content: props.message.content || ''});
});

const senderIdentity = computed(() => {
  if (!props.serverIdentityOnly && props.message.isSubTalk !== 1 && props.message.role === 'assistant') {
    const messageId = props.message.messageId?.trim();
    return '蜂小秘 - AgentBee' + (props.showDebugInfo && messageId ? ` [${messageId}]` : '');
  }
  // Human user bubbles use the localized role label, not transport sender metadata.
  // Child-agent panels keep their separate server identity rules.
  if (props.message.role === 'user' && !props.serverIdentityOnly) {
    const messageId = props.message.messageId?.trim();
    return props.labels.roleUser + (props.showDebugInfo && messageId ? ` [${messageId}]` : '');
  }
  // Child history has no streaming sender metadata: user records are the main agent.
  if (props.serverIdentityOnly && props.message.isRemoteHistory && props.message.role === 'user') {
    const messageId = props.message.messageId?.trim();
    return '蜂小秘 - AgentBee' + (props.showDebugInfo && messageId ? ` [${messageId}]` : '');
  }
  const senderName = props.message.senderName?.trim() ||
      (props.serverIdentityOnly ? props.message.sender?.trim() || '' : '');
  const senderRole = props.message.senderRole?.trim() || '';
  const messageId = props.message.messageId?.trim() || '';

  let identity = '';
  if (props.serverIdentityOnly) {
    identity = senderName;
  } else if (senderName && senderRole) {
    identity = `${senderName} - ${senderRole}`;
  } else {
    identity = senderName || senderRole || (props.serverIdentityOnly ? '' : roleName(props.message.role));
  }

  if (props.showDebugInfo && messageId) {
    identity += ` [${messageId}]`;
  }

  return identity;
});

function roleName(role: ChatMessage['role']) {
  return {
    user: props.labels.roleUser,
    assistant: props.labels.roleAssistant,
    system: props.labels.roleSystem,
    error: props.labels.roleError,
    tool: props.labels.roleTool,
  }[role] || role;
}

async function copyMessage() {
await copyText((props.message.content || '').trim());
  copied.value = true;
  window.setTimeout(() => {
    copied.value = false;
  }, 1200);
}

async function copyMarkdownBlock(event: MouseEvent) {
  const target = event.target instanceof Element ? event.target : null;
  const button = target?.closest<HTMLButtonElement>('.markdown-code-copy');
  if (!button) return;

  const block = button.closest<HTMLElement>('.markdown-code-block');
  const code = block?.querySelector<HTMLElement>('pre code') || block?.querySelector<HTMLElement>('pre');
const text = (code?.textContent || '').trim();
  if (!text) return;

  await copyText(text);
  const copyLabel = button.dataset.copyLabel || props.labels.copyMessage;
  const copiedLabel = button.dataset.copiedLabel || props.labels.copied;
  button.title = copiedLabel;
  button.setAttribute('aria-label', copiedLabel);
  button.classList.add('copied');
  window.setTimeout(() => {
    button.title = copyLabel;
    button.setAttribute('aria-label', copyLabel);
    button.classList.remove('copied');
  }, 1200);
}

function startEdit() {
  draft.value = props.message.content || '';
  isEditing.value = true;
  nextTick(() => {
    resizeEditTextarea();
    editTextarea.value?.focus();
  });
}

function cancelEdit() {
  isEditing.value = false;
  draft.value = '';
}

function saveEdit() {
  const nextContent = draft.value.trim();
  if (!nextContent) return;
  emit('updateUserMessage', props.message.id, nextContent);
  isEditing.value = false;
}

function resendMessage() {
  emit('resendUserMessage', props.message.id);
}

function onEditKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    cancelEdit();
    return;
  }

  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault();
    saveEdit();
  }
}

function resizeEditTextarea() {
  if (!editTextarea.value) return;
  editTextarea.value.style.height = 'auto';
  editTextarea.value.style.height = `${Math.min(220, editTextarea.value.scrollHeight)}px`;
}

function formatSize(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function previewArtifact(file: ChatFile) {
  emit('previewFile', {...file, time: file.time || props.message.time});
}

function artifactEntryLabel(file: ChatFile): string {
  const mime = (file.mimeType || '').toLowerCase();
  if (mime.includes('html') || /\.(?:html?|xhtml)$/i.test(file.name)) return props.labels.previewHtml;
  if (mime.includes('markdown') || /\.(?:md|markdown)$/i.test(file.name)) return props.labels.previewMarkdown;
  return props.labels.previewFile;
}

function previewHistoryArtifact() {
  const artifact = historyPreviewArtifact.value;
  if (artifact) previewArtifact(artifact);
}

function historyPreviewLabel(): string {
  const artifact = historyPreviewArtifact.value;
  return artifact ? artifactEntryLabel(artifact) : props.labels.previewFile;
}

function previewImage(image: ChatImage) {
  const mimeType = image.src.slice(5, image.src.indexOf(';')) || 'image/png';
  emit('previewFile', {
    id: image.id,
    name: image.name || `image-${image.id}.${extensionForMime(mimeType)}`,
    mimeType,
    content: image.src,
    encoding: 'text',
    source: 'content',
    time: props.message.time,
  });
}

function extensionForMime(mimeType: string): string {
  const subtype = mimeType.split('/').pop() || 'png';
  return subtype === 'jpeg' ? 'jpg' : subtype.replace(/[^a-z0-9]/gi, '') || 'png';
}

async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall through to the textarea fallback for restricted clipboard contexts.
    }
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
}

function renderMarkdownBlocks(markdown: string) {
  const html = renderMarkdown(markdown);
  if (!/<(?:pre|table)\b/i.test(html)) return html;

  const container = document.createElement('div');
  container.innerHTML = html;
  container.querySelectorAll('pre').forEach((pre) => {
    if (pre.parentElement?.classList.contains('markdown-code-block')) return;

    const wrapper = document.createElement('div');
    wrapper.className = 'markdown-code-block';

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'markdown-code-copy';
    button.title = props.labels.copyMessage;
    button.setAttribute('aria-label', props.labels.copyMessage);
    button.dataset.copyLabel = props.labels.copyMessage;
    button.dataset.copiedLabel = props.labels.copied;
button.innerHTML = '<svg class="copy-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg><svg class="check-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m20 6-11 11-5-5"></path></svg>';

    pre.replaceWith(wrapper);
    wrapper.appendChild(button);
    wrapper.appendChild(pre);
    pre.tabIndex = 0;
    pre.setAttribute('role', 'region');
    pre.setAttribute('aria-label', props.labels.scrollableCode);
  });

  container.querySelectorAll('table').forEach((table) => {
    if (table.parentElement?.classList.contains('markdown-table-scroll')) return;

    const wrapper = document.createElement('div');
    wrapper.className = 'markdown-table-scroll';
    wrapper.tabIndex = 0;
    wrapper.setAttribute('role', 'region');
    wrapper.setAttribute('aria-label', props.labels.scrollableTable);
    table.replaceWith(wrapper);
    wrapper.appendChild(table);

    // Bound prose within each column without squeezing the table to the viewport.
    Array.from(table.rows).forEach((row) => {
      Array.from(row.cells).forEach((cell) => {
        const content = document.createElement('div');
        content.className = 'markdown-table-cell';
        while (cell.firstChild) content.appendChild(cell.firstChild);
        cell.appendChild(content);
      });
    });
  });

  return container.innerHTML;
}

const UNSAFE_STREAMING_BLOCK = /^(\s|[-*+]\s|\d+[.)]\s|\||\$\$)/;

function splitStreamingMarkdown(markdown: string): { stable: string; tail: string } {
  if (!markdown) return {stable: '', tail: ''};

  const lineBreak = markdown.includes('\r\n') ? '\r\n' : '\n';
  const lines = markdown.split(/\r?\n/);
  let fence: { marker: string; size: number } | null = null;
  let splitLine = -1;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const fenceMatch = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      const size = fenceMatch[1].length;
      if (!fence) fence = {marker, size};
      else if (marker === fence.marker && size >= fence.size) fence = null;
      continue;
    }
    if (fence || line.trim() !== '') continue;

    let next = index + 1;
    while (next < lines.length && lines[next].trim() === '') next += 1;
    if (next < lines.length && !UNSAFE_STREAMING_BLOCK.test(lines[next])) {
      splitLine = next;
    }
  }

  if (splitLine <= 0) return {stable: '', tail: markdown};
  return {
    stable: lines.slice(0, splitLine).join(lineBreak),
    tail: lines.slice(splitLine).join(lineBreak),
  };
}
const messageRoot = ref<HTMLElement | null>(null);

function deleteToolRecord(createId: number) {
  // Preserve the natural width before the first deletion, including expanded tools.
  const root = messageRoot.value;
  if (root && !root.style.width) {
    const width = root.getBoundingClientRect().width;
    if (width > 0) root.style.width = `${width}px`;
  }
  emit('deleteMemoryMessage', createId);
}
</script>

<template>
  <article ref="messageRoot" class="message" :class="[message.role, { 'remote-history': message.isRemoteHistory, 'sub-talk': message.isSubTalk === 1, 'main-process': isMainProcessMessage }]">
    <div v-if="message.role === 'system'" class="system-log">
      <SquareTerminal :size="14" aria-hidden="true" />
      <span class="system-log-text">{{ message.content }}</span> <span class="system-log-time">{{ message.time }}</span>
    </div>
    <template v-else>
      <div class="meta">
        <span class="sender-identity">{{ senderIdentity }}</span> <span v-if="message.time" class="meta-separator">·</span>
        <span v-if="message.time">{{ message.time }}</span>
      </div>
      <div class="bubble">
        <FoldBlock
            v-if="message.think?.trim()"
            class-name="think-card"
            :expand-label="labels.expand"
            :collapse-label="labels.collapse"
            :title="message.status === 'loading' ? labels.thinking : labels.thinkingProcess"
            :text="message.think"
            :markdown="true"
        />

        <ToolEventsBlock
            v-if="message.toolEvents?.length"
            :events="message.toolEvents"
:content-create-id="canDeleteHistoryMessage ? message.memoryCreateId : undefined"
            :allow-delete="message.isRemoteHistory === true"
            :delete-disabled="memoryDeleteDisabled"
            @delete-memory-message="deleteToolRecord"
            :labels="labels"
        />

        <div v-if="displayImages.length" class="message-images">
          <figure v-for="image in displayImages" :key="image.id" class="message-image">
            <button type="button" class="message-image-open" :title="labels.preview" @click="previewImage(image)">
              <img :src="image.src" :alt="(message.role === 'user' ? image.name : image.prompt) || labels.imageAlt" loading="lazy" decoding="async" />
            </button>
            <figcaption v-if="image.prompt?.trim()">{{ image.prompt }}</figcaption>
          </figure>
        </div>

        <div v-if="message.role === 'user' && userFileEntries.length" class="message-user-files">
          <span v-for="file in visibleUserFiles" :key="file.id" class="message-user-file">
            <FileText :size="14" aria-hidden="true" />
            <span>{{ file.name }}</span>
          </span>
          <button v-if="userFileEntries.length > MAX_VISIBLE_USER_FILES" type="button" class="message-files-toggle"
              :aria-expanded="filesExpanded" @click="filesExpanded = !filesExpanded">
            {{ filesExpanded ? labels.collapse : labels.viewAllFiles }}
          </button>
        </div>

        <div v-if="message.role !== 'user' && displayAttachments.length" class="message-attachments">
        <span v-for="attachment in displayAttachments" :key="attachment.id" class="message-attachment-chip">
          <Paperclip :size="13" aria-hidden="true" />
          <span class="attachment-name">{{ attachment.name }}</span>
          <span class="attachment-size">{{ formatSize(attachment.size) }}</span>
        </span>
        </div>

        <div v-if="message.role !== 'user' && message.files?.length" class="message-files">
          <article v-for="file in message.files" :key="file.id" class="message-file-card">
            <FileText :size="16" aria-hidden="true" />
            <span class="message-file-copy">
              <strong>{{ file.name }}</strong>
              <small>{{ file.mimeType }}</small>
            </span>
            <button type="button" class="icon-button" :title="labels.preview" @click="emit('previewFile', file)">
              <Eye :size="15" aria-hidden="true" />
            </button>
          </article>
        </div>

        <div v-if="localPathEntries.length" class="message-artifacts">
          <button v-for="file in localPathEntries" :key="file.id" type="button"
              class="html-preview-entry" :title="file.path"
              @click="copyLocalPath(file.path || '')">
            <Check v-if="copiedPath === file.path" :size="15" aria-hidden="true" />
            <Copy v-else :size="15" aria-hidden="true" />
            <span>{{ copiedPath === file.path ? labels.copied : labels.copyLocalPath }}</span>
            <span class="artifact-name">{{ file.name }}</span>
          </button>
        </div>

        <div v-if="previewEntries.length" class="message-artifacts">
          <button
              v-for="file in previewEntries"
              :key="file.id"
              type="button"
              class="html-preview-entry"
              :title="file.name"
              @click="previewArtifact(file)"
          >
            <Eye :size="15" aria-hidden="true" />
            <span>{{ artifactEntryLabel(file) }}</span> <span class="artifact-name">{{ file.name }}</span>
          </button>
        </div>

        <div v-if="isWaitingForResponse" class="message-loading" aria-live="polite">
          <BeeLoader :size="22" />
          <span>{{ labels.waitingForResponse }}</span>
        </div>

        <div v-else-if="endedWithoutResponse" class="message-ended">
          {{ wasStopped ? stoppedLabel : labels.noResponseEnded }}
        </div>

        <div
            v-else-if="message.role === 'assistant' && message.content?.trim()"
            ref="markdownBody"
            class="markdown-body"
            @click="copyMarkdownBlock"
        >
          <div v-if="renderedMarkdown.stable" v-html="renderedMarkdown.stable"></div>
          <div v-if="renderedMarkdown.tail" v-html="renderedMarkdown.tail"></div>
        </div>
        <div v-else-if="isEditing" class="user-edit-form">
        <textarea
            ref="editTextarea"
            v-model="draft"
            rows="2"
            class="user-edit-textarea"
            @input="resizeEditTextarea"
            @keydown="onEditKeydown"
        ></textarea>
          <div class="user-edit-actions">
            <button type="button" class="message-action-button" :title="labels.cancelEdit" @click="cancelEdit">
              <X :size="14" aria-hidden="true" />
            </button>
            <button type="button" class="message-action-button primary" :title="labels.saveEdit" @click="saveEdit">
              <Check :size="14" aria-hidden="true" />
            </button>
          </div>
        </div>
        <div v-else-if="message.role !== 'assistant' && message.content?.trim()" class="markdown-body plain">{{ message.content }}</div>

        <!-- 有内容又被中止的：内容照常渲染，末尾补一条说明（没内容的情况上面那条已经显示了）。 -->
        <div v-if="wasStopped && !endedWithoutResponse" class="message-stopped">
          {{ stoppedLabel }}
        </div>
      </div>

      <div v-if="message.role === 'user'" class="user-message-actions">
        <button
            v-if="!copyOnly && !isEditing"
            type="button"
            class="message-action-button"
            :title="message.isRemoteHistory ? labels.resendHistoryTextOnly : labels.resendMessage"
            :aria-label="message.isRemoteHistory ? labels.resendHistoryTextOnly : labels.resendMessage"
            :disabled="message.isRemoteHistory && !message.content?.trim()"
            @click="resendMessage"
        >
          <RotateCcw :size="14" aria-hidden="true" />
        </button>
        <button
v-if="message.content?.trim()"
            type="button"
            class="message-action-button"
            :title="copied ? labels.copied : labels.copyMessage"
            @click="copyMessage"
        >
          <Check v-if="copied" :size="14" aria-hidden="true" />
          <Copy v-else :size="14" aria-hidden="true" />
        </button>
        <button
            v-if="!copyOnly && !isEditing"
            type="button"
            class="message-action-button"
            :title="labels.editMessage"
            @click="startEdit"
        >
          <Pencil :size="14" aria-hidden="true" />
        </button>
        <button
            v-if="canDeleteHistoryMessage && message.memoryCreateId"
            type="button"
            class="message-action-button history-delete-button"
            :title="labels.deleteMemoryRecord"
            :disabled="memoryDeleteDisabled"
            @click="emit('deleteMemoryMessage', message.memoryCreateId)"
        >
          <Trash2 :size="14" aria-hidden="true" />
        </button>
        <span
          v-if="message.sendStatus === 'sending'"
          class="user-send-status is-sending"
          role="status"
          aria-label="Sending"
          title="Sending"
        >
          <img :src="sendingIcon" class="user-send-icon" width="48" height="6" alt="" aria-hidden="true" />
        </span>
      </div>
    </template>
<div v-if="message.role === 'assistant' || (message.memoryCreateId && message.role !== 'user')" class="history-message-actions">
<button
v-if="message.role === 'assistant' && message.content?.trim()"
          type="button"
          class="message-action-button"
          :title="copied ? labels.copied : labels.copyMessage"
          :aria-label="copied ? labels.copied : labels.copyMessage"
          @click="copyMessage"
      >
        <Check v-if="copied" :size="14" aria-hidden="true" />
        <Copy v-else :size="14" aria-hidden="true" />
      </button>
      <button
          v-if="!copyOnly && historyPreviewArtifact"
          type="button"
          class="message-action-button history-preview-button"
          :title="historyPreviewLabel()"
          @click="previewHistoryArtifact"
      >
        <Eye :size="14" aria-hidden="true" />
      </button>
      <button
v-if="canDeleteHistoryMessage && message.memoryCreateId"
          type="button"
          class="message-action-button history-delete-button"
          :title="labels.deleteMemoryRecord"
          :disabled="memoryDeleteDisabled"
          @click="emit('deleteMemoryMessage', message.memoryCreateId)"
      >
        <Trash2 :size="14" aria-hidden="true" />
      </button>
    </div>
  </article>
</template>
