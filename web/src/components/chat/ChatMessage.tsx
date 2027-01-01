import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  FileText,
  Loader2,
  Pencil,
  RotateCcw,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react';
import type { ChatFile, ChatImage, ChatMessage as ChatMessageType } from '../../protocol/types';
import {
  extractContentArtifacts,
  extractContentLocalPaths,
  pickInlinePreviewArtifact,
} from '../../utils/artifacts';
import { cn } from '../../lib/cn';
import { useLabels } from '../../lib/useLabels';
import { HistoryThumbnail } from './PhotoThumbnail';
import { BeeLoader } from './BeeLoader';
import { FoldBlock } from './FoldBlock';
import { MarkdownView, copyText } from './MarkdownView';
import { ToolEventsBlock } from './ToolEventsBlock';
import { Brain, Volume2, VolumeX } from 'lucide-react';
import { useStore } from 'zustand';
import { getAppStores } from '../../app/appStores';

/**
 * 一条消息。
 *
 * 视觉纪律（Orca）：
 * - 用户消息是**右对齐中性卡片**，不再是高饱和蓝气泡；
 * - 助手消息**全宽无框**，靠 `max-w-[46rem]` 与元信息行分段；
 * - 子进程消息（原紫色）改中性卡片 + 左侧 2px 语义线 + mono 身份；
 * - 错误消息用 `--state-error` 左竖线，不上整块红底。
 *
 * 不变量（别为了好看删掉）：
 * - 只有 `isRemoteHistory && memoryCreateId` 的消息显示删除；
 * - `tool-only` 合并消息**隐藏气泡级删除**，单条 tool 的删除留给 `ToolEventsBlock`。
 */
interface ChatMessageProps {
  message: ChatMessageType;
  memoryDeleteDisabled?: boolean;
  onDeleteMemory?: (createId: number) => void;
  onResend?: (messageId: string) => void;
  onUpdateAndResend?: (messageId: string, content: string) => void;
  onPreviewFile?: (file: ChatFile) => void;
  /** 展开/收起折叠块时通知外层暂停自动跟随（读内容不是要跟流）。 */
  onInteract?: () => void;
  /** 子专家面板用：隐藏主对话的身份规则，只显示服务端身份。 */
  serverIdentityOnly?: boolean;
  copyOnly?: boolean;
  /** 调试开关：打开后在身份后追加 `[messageId]`，方便对照后端日志。 */
  childWindow?: boolean;
  showDebugInfo?: boolean;
}

const MAX_VISIBLE_USER_FILES = 10;

const synth = typeof window !== 'undefined' && window.SpeechSynthesisUtterance ? window.speechSynthesis : undefined;
let stopReading: (() => void) | undefined;

function ReadAloud({ text }: { text: string }) {
  const server = useStore(getAppStores().controller.store, state => state.agentConfig.agent_server);
  const locale = String((server as { locale?: unknown } | undefined)?.locale ?? '').toLowerCase();
  const lang = locale.trim().match(/^[a-z]{2,3}(?=[-_.]|$)/)?.[0] ?? '';
  const [playing, setPlaying] = useState(false);
  const ownStop = useRef<(() => void) | undefined>(undefined);

  useEffect(() => () => ownStop.current?.(), [text, lang]);

  if (!synth) return null;
  const engine = synth;
  const toggle = () => {
    const wasPlaying = !!ownStop.current;
    stopReading?.();
    if (wasPlaying) return;
    const parts = text.replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1').replace(/[*`#]/g, '')
      .match(/[^。！？!?\n]{1,140}[。！？!?\n]?|[。！？!?]/gu)?.filter(s => s.trim());
    if (!parts?.length) return;
    const matches = engine.getVoices().filter(v => lang && v.lang.toLowerCase().split(/[-_.]/)[0] === lang);
    const voice = matches.find(v => v.localService) ?? matches[0];
    let index = 0;
    let current: SpeechSynthesisUtterance | undefined;
    const finish = () => {
      if (stopReading !== stop) return;
      stopReading = ownStop.current = undefined;
      setPlaying(false);
    };
    const stop = () => {
      if (current) current.onend = current.onerror = null;
      finish();
      engine.cancel();
    };
    const next = () => {
      if (stopReading !== stop) return;
      if (index >= parts.length) return finish();
      current = new SpeechSynthesisUtterance(parts[index++]);
      if (voice) current.voice = voice;
      if (voice || lang) current.lang = voice?.lang.replace('_', '-') || lang;
      current.onend = next;
      current.onerror = finish;
      try { engine.speak(current); } catch { finish(); }
    };
    stopReading = ownStop.current = stop;
    setPlaying(true);
    next();
  };
  const title = lang === 'zh' ? (playing ? '停止朗读' : '朗读') : (playing ? 'Stop reading' : 'Read aloud');
  return <ActionButton title={title} onClick={toggle}>
    {playing ? <VolumeX size={15} /> : <Volume2 size={15} />}
  </ActionButton>;
}

function sameArray<T>(
  left: T[] | undefined,
  right: T[] | undefined,
  equalItem: (a: T, b: T) => boolean,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (!equalItem(left[i], right[i])) return false;
  }
  return true;
}

function sameToolEvent(a: NonNullable<ChatMessageType['toolEvents']>[number], b: NonNullable<ChatMessageType['toolEvents']>[number]): boolean {
  if (a === b) return true;
  return a.id === b.id
    && a.kind === b.kind
    && a.callId === b.callId
    && a.name === b.name
    && a.summary === b.summary
    && a.data === b.data
    && a.time === b.time
    && a.ok === b.ok
    && a.callCount === b.callCount
    && a.memoryCreateId === b.memoryCreateId
    && sameArray(a.names, b.names, (x, y) => x === y)
    && sameArray(a.calls, b.calls, sameToolEvent);
}

function sameChatMessage(a: ChatMessageType, b: ChatMessageType): boolean {
  if (a === b) return true;
  return a.id === b.id
    && a.renderKey === b.renderKey
    && a.role === b.role
    && a.content === b.content
    && a.think === b.think
    && a.time === b.time
    && a.messageId === b.messageId
    && a.sender === b.sender
    && a.senderName === b.senderName
    && a.senderRole === b.senderRole
    && a.WindowName === b.WindowName
    && a.status === b.status
    && a.sendStatus === b.sendStatus
    && a.statusMessage === b.statusMessage
    && a.isSubTalk === b.isSubTalk
    && a.memoryCreateId === b.memoryCreateId
    && a.isRemoteHistory === b.isRemoteHistory
    && sameArray(a.toolEvents, b.toolEvents, sameToolEvent)
    && sameArray(a.images, b.images, (x, y) => x === y || (x.id === y.id && x.src === y.src && x.name === y.name && x.path === y.path && x.prompt === y.prompt))
    && sameArray(a.files, b.files, (x, y) => x === y || (x.id === y.id && x.name === y.name && x.path === y.path && x.url === y.url && x.content === y.content))
    && sameArray(a.attachments, b.attachments, (x, y) => x === y || (x.id === y.id && x.name === y.name && x.size === y.size && x.type === y.type && x.thumbnail === y.thumbnail && x.base64 === y.base64));
}

export const ChatMessage = memo(function ChatMessage({
  message,
  memoryDeleteDisabled = false,
  onDeleteMemory,
  onResend,
  onUpdateAndResend,
  onPreviewFile,
  onInteract,
  serverIdentityOnly = false,
  copyOnly = false,
  childWindow = false,
  showDebugInfo = false,
}: ChatMessageProps) {
  const t = useLabels();
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [copiedPath, setCopiedPath] = useState('');
  const [filesExpanded, setFilesExpanded] = useState(false);
  const editRef = useRef<HTMLTextAreaElement>(null);

  const isMainProcess = message.isSubTalk === 1 && message.sender === 'AgentBee' && message.role === 'assistant';
  const hasOutput = Boolean(
    message.content?.trim()
    || message.think?.trim()
    || message.images?.length
    || message.files?.length
    || message.toolEvents?.length,
  );
  const isToolOnly = Boolean(message.toolEvents?.length)
    && !message.content?.trim()
    && !message.think?.trim()
    && !message.images?.length
    && !message.files?.length
    && !message.attachments?.length;
  const canDeleteHistory = message.isRemoteHistory === true
    && Boolean(message.memoryCreateId)
    && !isToolOnly;
  const waiting = message.role === 'assistant' && message.status === 'loading' && !hasOutput;
  const ended = message.role === 'assistant' && message.status !== 'loading'
    && !message.isRemoteHistory && !hasOutput;
  const stopped = message.role === 'assistant' && message.status === 'stopped';
  // Jerry (95620e6): 去掉 t.generationStopped 默认兜底，仅在服务端返回 statusMessage 时显示停止文案。
  const stoppedLabel = message.statusMessage?.trim();

  const attachmentImages = useMemo<ChatImage[]>(() => (
    (message.attachments || [])
      .filter((attachment) => Boolean(attachment.base64) && /^image\//i.test(attachment.type || ''))
      .map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        // 有缩略图时不在渲染路径拼接多 MB 的原图字符串。
        thumbnail: attachment.thumbnail,
        src: attachment.thumbnail || (attachment.base64!.startsWith('data:')
          ? attachment.base64!
          : `data:${attachment.type};base64,${attachment.base64}`),
        prompt: '',
        time: message.time,
      }))
  ), [message.attachments, message.time]);

  const displayImages = useMemo(() => {
    const images = message.images || [];
    const ids = new Set(images.map((image) => image.id));
    return [...images, ...attachmentImages.filter((image) => !ids.has(image.id))];
  }, [attachmentImages, message.images]);

  const displayAttachments = useMemo(() => {
    const imageIds = new Set(attachmentImages.map((image) => image.id));
    return (message.attachments || []).filter((attachment) => !imageIds.has(attachment.id));
  }, [attachmentImages, message.attachments]);

  const userFiles = useMemo(() => [
    ...displayAttachments.map((attachment) => ({ id: `attachment-${attachment.id}`, name: attachment.name })),
    ...(message.files || []).map((file) => ({ id: `file-${file.id}`, name: file.name })),
  ], [displayAttachments, message.files]);

  const contentArtifacts = useMemo<ChatFile[]>(() => {
    // 预览入口只属于 agent 的产物：用户消息里的路径/链接不算；历史消息也不派生。
    if (message.role !== 'assistant' || message.isRemoteHistory) return [];
    return extractContentArtifacts({ content: message.content || '', toolEvents: [] });
  }, [message.content, message.isRemoteHistory, message.role]);

  const localPaths = useMemo(() => (
    message.role === 'assistant' ? extractContentLocalPaths(message.content || '') : []
  ), [message.content, message.role]);

  const historyArtifact = useMemo<ChatFile | null>(() => {
    if (!message.memoryCreateId || message.role === 'user') return null;
    return pickInlinePreviewArtifact({ content: message.content || '', toolEvents: [] });
  }, [message.content, message.memoryCreateId, message.role]);

  const identity = useMemo(() => {
    const base = (() => {
      if (message.isSubTalk === 1) {
        const name = message.senderName?.trim() || message.WindowName?.trim() || t.roleTool;
        const role = message.senderRole?.trim();
        return role ? `${name} · ${role}` : name;
      }
      if (message.role === 'user') {
        if (!childWindow) return t.roleUser;
        const name = message.senderName?.trim();
        return name && name !== message.WindowName?.trim() ? name : '蜂小秘';
      }
      if (message.role === 'error') return t.roleError;
      return message.senderName?.trim() || t.roleAssistant;
    })();
    const debugId = message.messageId?.trim();
    return showDebugInfo && debugId ? `${base} [${debugId}]` : base;
  }, [
    message.isSubTalk,
    message.WindowName,
    message.messageId,
    message.role,
    message.senderName,
    message.senderRole,
    childWindow,
    showDebugInfo,
    t,
  ]);

  const messageId = message.messageId?.trim();

  const copyMessage = async () => {
    await copyText((message.content || '').trim());
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  const copyPath = async (path: string) => {
    await copyText(path);
    setCopiedPath(path);
    window.setTimeout(() => {
      setCopiedPath((current) => (current === path ? '' : current));
    }, 1200);
  };

  const startEdit = () => {
    setDraft(message.content || '');
    setEditing(true);
    window.requestAnimationFrame(() => editRef.current?.focus());
  };

  const saveEdit = () => {
    const next = draft.trim();
    if (!next || !onUpdateAndResend) return;
    onUpdateAndResend(message.id, next);
    setEditing(false);
  };

  const previewImage = (image: ChatImage) => {
    const original = image.thumbnail ? message.attachments?.find((item) => item.id === image.id) : undefined;
    const src = original?.base64
      ? (original.base64.startsWith('data:') ? original.base64 : `data:${original.type};base64,${original.base64}`)
      : image.src;
    const mimeType = /^data:(image\/[^;,]+)/i.exec(src)?.[1] || 'image/png';
    onPreviewFile?.({
      id: image.id,
      name: image.name || `image-${image.id}.${mimeType.split('/').pop() || 'png'}`,
      mimeType,
      content: src,
      encoding: 'text',
      source: 'content',
      time: message.time,
    });
  };

  const previewArtifact = (file: ChatFile) => {
    onPreviewFile?.({ ...file, time: file.time || message.time });
  };

  const artifactLabel = (file: ChatFile) => {
    const mime = (file.mimeType || '').toLowerCase();
    if (mime.includes('html') || /\.(?:html?|xhtml)$/i.test(file.name)) return t.previewHtml;
    if (mime.includes('markdown') || /\.(?:md|markdown)$/i.test(file.name)) return t.previewMarkdown;
    return t.previewFile;
  };

  if (message.role === 'system') {
    return (
      <article className="flex min-w-0 items-baseline gap-2 py-0.5">
        <span className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-2xs text-fg-faint">
          {message.content}
        </span>
        <span className="shrink-0 font-mono text-3xs tabular-nums text-fg-faint/70">{message.time}</span>
      </article>
    );
  }

  const isUser = message.role === 'user';
  const isError = message.role === 'error';
  const isSubTalk = message.isSubTalk === 1;

  return (
    <article
      className={cn(
        'min-w-0',
        isUser && 'flex justify-end',
        isError && 'rounded-r-sm border-l-2 border-[var(--state-error)] bg-[color-mix(in_srgb,var(--state-error)_8%,transparent)] px-3 py-2',
        isSubTalk && !isUser && 'rounded-r-sm border-l-2 border-line-strong bg-card-muted/50 px-3 py-2',
      )}
    >
      <div className={cn('min-w-0', isUser && displayImages.length > 0 && 'mobile:max-w-full', isUser ? 'w-full max-w-[82%]' : 'w-full max-w-[46rem]')}>
        <div className="mb-1 flex min-w-0 items-baseline gap-1.5">
          <span
            className={cn(
              'min-w-0 truncate text-2xs',
              isSubTalk ? 'font-mono text-fg-muted' : 'text-fg-muted',
            )}
          >
            {identity}
          </span>
          {message.time ? (
            <span className="shrink-0 font-mono text-3xs tabular-nums text-fg-faint">{message.time}</span>
          ) : null}
          {isError ? (
            <TriangleAlert size={12} className="shrink-0 self-center text-[var(--state-error)]" />
          ) : null}
        </div>

        <div
          className={cn(
            'grid min-w-0 grid-cols-1 gap-2',
            isUser && 'rounded-[12px] border border-line bg-card-muted px-3 py-2',
          )}
        >
          {message.think?.trim() ? (
            <FoldBlock
              icon={<Brain size={14} />}
              title={message.status === 'loading' ? t.thinking : t.thinkingProcess}
              summary={message.think}
              markdown
              onToggle={() => onInteract?.()}
            >
              <MarkdownView
                text={message.think}
                streaming={message.status === 'loading'}
                escapeRawHtml
                className="markdown-muted min-w-0"
              />
            </FoldBlock>
          ) : null}

          {message.toolEvents?.length ? (
            <ToolEventsBlock
              events={message.toolEvents}
              contentCreateId={canDeleteHistory ? message.memoryCreateId : undefined}
              allowDelete={message.isRemoteHistory === true}
              deleteDisabled={memoryDeleteDisabled}
              onDeleteMemory={onDeleteMemory}
            />
          ) : null}

          {displayImages.length ? (
            <div
              className={cn(
                'min-w-0 gap-2',
                isUser
                  ? cn('flex flex-wrap', displayImages.length > 1 && 'mobile:grid mobile:gap-1.5', displayImages.length === 2 ? 'mobile:grid-cols-2 mobile:max-w-[198px]' : 'mobile:grid-cols-3 mobile:max-w-[300px]')
                  : displayImages.length > 1 ? 'grid grid-cols-2 sm:grid-cols-3' : 'grid grid-cols-1',
              )}
            >
              {displayImages.map((image) => (
                <figure key={image.id} className="m-0 grid min-w-0 grid-cols-1 gap-1">
                  <button
                    type="button"
                    onClick={() => previewImage(image)}
                    title={t.preview}
                    className={cn('overflow-hidden rounded-sm border border-line bg-card-muted', isUser && 'h-[96px] w-[96px]', isUser && displayImages.length > 1 && 'mobile:aspect-square mobile:h-auto mobile:min-w-0 mobile:w-full')}
                  >
                    {isUser && !image.thumbnail && /^data:image\/(jpe?g|png|webp|heic|heif|avif);base64,/i.test(image.src) ? (
                      <HistoryThumbnail image={image} alt={image.name || t.imageAlt} />
                    ) : (
                      <img
                        src={image.thumbnail || image.src}
                        alt={(isUser ? image.name : image.prompt) || t.imageAlt}
                        loading="lazy"
                        decoding="async"
                        className={cn('block w-full object-contain', isUser ? 'h-full' : 'max-h-64')}
                      />
                    )}
                  </button>
                  {image.prompt?.trim() ? (
                    <figcaption className="break-words text-3xs text-fg-faint">{image.prompt}</figcaption>
                  ) : null}
                </figure>
              ))}
            </div>
          ) : null}

          {isUser && userFiles.length ? (
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {(filesExpanded ? userFiles : userFiles.slice(0, MAX_VISIBLE_USER_FILES)).map((file) => (
                <span
                  key={file.id}
                  className="inline-flex min-w-0 items-center gap-1 rounded-sm border border-line bg-card px-1.5 py-0.5 text-3xs text-fg-muted"
                  title={file.name}
                >
                  <FileText size={11} />
                  <span className="max-w-[16rem] truncate">{file.name}</span>
                </span>
              ))}
              {userFiles.length > MAX_VISIBLE_USER_FILES ? (
                <button
                  type="button"
                  onClick={() => setFilesExpanded((prev) => !prev)}
                  aria-expanded={filesExpanded}
                  className="text-3xs text-fg-muted underline underline-offset-2 hover:text-fg"
                >
                  {filesExpanded ? t.collapse : t.viewAllFiles}
                </button>
              ) : null}
            </div>
          ) : null}

          {!isUser && message.files?.length ? (
            <div className="grid min-w-0 grid-cols-1 gap-1">
              {message.files.map((file) => (
                <div
                  key={file.id}
                  className="flex min-w-0 items-center gap-2 rounded-sm border border-line bg-card-muted px-2 py-1"
                >
                  <FileText size={13} className="shrink-0 text-fg-muted" />
                  <span className="min-w-0 flex-1">
                    <strong className="block truncate text-xs font-normal text-fg">{file.name}</strong>
                    <small className="block truncate font-mono text-3xs text-fg-faint">{file.mimeType}</small>
                  </span>
                  <button
                    type="button"
                    onClick={() => onPreviewFile?.(file)}
                    title={t.preview}
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-fg-faint hover:bg-card-active hover:text-fg"
                  >
                    <Eye size={13} />
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          {localPaths.length ? (
            <div className="flex min-w-0 flex-wrap gap-1">
              {localPaths.map((file) => (
                <button
                  key={file.id}
                  type="button"
                  onClick={() => copyPath(file.path || '')}
                  title={file.path}
                  className="inline-flex min-w-0 items-center gap-1.5 rounded-sm border border-line px-1.5 py-0.5 text-3xs text-fg-muted hover:bg-card-muted hover:text-fg max-[820px]:min-h-9 max-[820px]:px-2"
                >
                  {copiedPath === file.path ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedPath === file.path ? t.copied : t.copyLocalPath}</span>
                  <span className="max-w-[12rem] truncate font-mono text-fg-faint">{file.name}</span>
                </button>
              ))}
            </div>
          ) : null}

          {contentArtifacts.length ? (
            <div className="flex min-w-0 flex-wrap gap-1">
              {contentArtifacts.slice(0, 4).map((file) => (
                <button
                  key={file.id}
                  type="button"
                  onClick={() => previewArtifact(file)}
                  title={file.name}
                  className="inline-flex min-w-0 items-center gap-1.5 rounded-sm border border-line px-1.5 py-0.5 text-3xs text-fg-muted hover:bg-card-muted hover:text-fg max-[820px]:min-h-9 max-[820px]:px-2"
                >
                  <Eye size={12} />
                  <span>{artifactLabel(file)}</span>
                  <span className="max-w-[12rem] truncate font-mono text-fg-faint">{file.name}</span>
                </button>
              ))}
            </div>
          ) : null}

          {waiting ? (
            <div className="flex min-w-0 items-center gap-2 py-1 text-fg-muted" aria-live="polite">
              <BeeLoader size={20} />
              <span className="text-2xs">{t.waitingForResponse}</span>
            </div>
          ) : ended ? (
            stoppedLabel ? (
              <p className="text-xs text-fg-faint">{stoppedLabel}</p>
            ) : (
              <p className="text-xs text-fg-faint">{t.noResponseEnded}</p>
            )
          ) : editing ? (
            <div className="grid min-w-0 grid-cols-1 gap-2">
              <textarea
                ref={editRef}
                value={draft}
                rows={2}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    setEditing(false);
                  }
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                    event.preventDefault();
                    saveEdit();
                  }
                }}
                className="w-full min-w-0 resize-y rounded-sm border border-line-strong bg-card px-2 py-1.5 text-md text-fg outline-none max-[820px]:text-lg"
              />
              <div className="flex min-w-0 justify-end gap-1">
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  title={t.cancelEdit}
                  className="inline-flex size-7 items-center justify-center rounded-sm text-fg-muted hover:bg-card-active hover:text-fg"
                >
                  <X size={13} />
                </button>
                <button
                  type="button"
                  onClick={saveEdit}
                  title={t.saveEdit}
                  className="inline-flex size-7 items-center justify-center rounded-sm bg-primary text-primary-fg"
                >
                  <Check size={13} />
                </button>
              </div>
            </div>
          ) : message.role === 'assistant' && message.content?.trim() ? (
            <MarkdownView text={message.content} streaming={message.status === 'loading'} className="min-w-0" />
          ) : message.content?.trim() ? (
            <p className="markdown-body whitespace-pre-wrap break-words text-fg">
              {message.content}
            </p>
          ) : null}

          {stopped && !ended && stoppedLabel ? (
            <p className="text-2xs text-fg-faint">{stoppedLabel}</p>
          ) : null}
        </div>

        <div className="mt-1 flex min-h-6 min-w-0 items-center gap-0.5">
          {isUser && !copyOnly && !editing ? (
            <ActionButton
              title={message.isRemoteHistory ? t.resendHistoryTextOnly : t.resendMessage}
              onClick={() => onResend?.(message.id)}
              disabled={message.isRemoteHistory && !message.content?.trim()}
            >
              <RotateCcw size={13} />
            </ActionButton>
          ) : null}

          {message.role === 'assistant' && (message.isRemoteHistory || message.status !== 'loading') && message.content?.trim() ? (
            <ReadAloud key={message.id} text={message.content} />
          ) : null}
          {message.content?.trim() ? (
            <ActionButton title={copied ? t.copied : t.copyMessage} onClick={copyMessage}>
              {copied ? <Check size={13} /> : <Copy size={13} />}
            </ActionButton>
          ) : null}

          {isUser && !copyOnly && !editing ? (
            <ActionButton title={t.editMessage} onClick={startEdit}>
              <Pencil size={13} />
            </ActionButton>
          ) : null}

          {!isUser && historyArtifact ? (
            <ActionButton title={artifactLabel(historyArtifact)} onClick={() => previewArtifact(historyArtifact)}>
              <Eye size={13} />
            </ActionButton>
          ) : null}

          {canDeleteHistory && message.memoryCreateId ? (
            <ActionButton
              title={t.deleteMemoryRecord}
              disabled={memoryDeleteDisabled}
              danger
              onClick={() => onDeleteMemory?.(message.memoryCreateId as number)}
            >
              <Trash2 size={13} />
            </ActionButton>
          ) : null}

          {message.sendStatus === 'sending' ? (
            <span className="ml-1 flex items-center gap-1 text-3xs text-fg-faint" role="status">
              <Loader2 size={11} className="animate-spin" />
            </span>
          ) : message.sendStatus === 'failed' ? (
            <span className="ml-1 text-3xs text-[var(--state-error)]">{t.sendFailed}</span>
          ) : null}
        </div>
      </div>
    </article>
  );
}, (prev, next) => (
  prev.memoryDeleteDisabled === next.memoryDeleteDisabled
  && prev.onDeleteMemory === next.onDeleteMemory
  && prev.onResend === next.onResend
  && prev.onUpdateAndResend === next.onUpdateAndResend
  && prev.onPreviewFile === next.onPreviewFile
  && prev.onInteract === next.onInteract
  && prev.serverIdentityOnly === next.serverIdentityOnly
  && prev.copyOnly === next.copyOnly
  && prev.childWindow === next.childWindow
  && prev.showDebugInfo === next.showDebugInfo
  && sameChatMessage(prev.message, next.message)
));

function ActionButton({
  title,
  onClick,
  disabled = false,
  danger = false,
  children,
}: {
  title: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      className={cn(
        'inline-flex size-6 items-center justify-center rounded-sm text-fg-faint transition-colors hover:bg-card-muted hover:text-fg disabled:opacity-40',
        // 移动端：视觉 36px，外面再套一层 44px 的透明命中区（相邻按钮只重叠 6px）。
        'max-[820px]:relative max-[820px]:size-9 max-[820px]:after:absolute max-[820px]:after:-inset-1 max-[820px]:after:content-[""]',
        danger && 'hover:text-[var(--state-error)]',
      )}
    >
      {children}
    </button>
  );
}
