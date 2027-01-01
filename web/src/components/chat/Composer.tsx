import { memo, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { ArrowUp, LoaderCircle, Paperclip, RotateCcw, Square, X } from 'lucide-react';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { getAppStores } from '../../app/appStores';
import type { ClientAttachment } from '../../protocol/types';
import { RESET_COMMAND } from '../../utils/commands';
import { resolveEnterAction, shouldIgnoreCompositionEnter } from '../../utils/composerKeyboard';
import { cn } from '../../lib/cn';
import { useMobileLayout } from '../../lib/useMobileLayout';
import { useLabels } from '../../lib/useLabels';
import { AttachmentLightbox } from './AttachmentLightbox';
import { ModelPicker } from './ModelPicker';
import { makeThumbnail, readDataUrl } from './PhotoThumbnail';

/**
 * 输入条。
 *
 * 保留的行为（都有测试或踩坑记录，别顺手"简化"）：
 * - Enter 规则走 `utils/composerKeyboard.ts`：桌面 Enter 发送 / Shift+Enter 换行；
 *   移动端 Enter 一律换行，发送交给按钮；输入法组合态结束 100ms 内不吃 Enter。
 * - 附件三种入口（选择 / 粘贴 / 拖拽）共用一条**串行**读取队列，保证顺序。
 * - 移动端安全区 + Android Chrome 的 `--composer-focus-lift`（由 core/viewport 维护）。
 *
 * 停止与发送独立，后台会话生成时当前会话仍能正常输入、发送。
 */
const COMPOSITION_ENTER_GUARD_MS = 100;
const MAX_TEXTAREA_HEIGHT = 150;

// Settings replaces the chat view while login and queued dispatch may still be in progress.
const draftStore = createStore(() => ({
  text: '',
  attachments: [] as ClientAttachment[],
  warnings: [] as string[],
  pending: false,
  pendingBatches: 0,
}));
let attachmentQueue = Promise.resolve();

export const Composer = memo(function Composer() {
  const t = useLabels();
  const { agent, controller } = getAppStores();

  const canSend = useStore(agent.store, (state) => state.canSend);
  const reconnectPending = useStore(agent.store, (state) => state.reconnectPending);
  const availableModels = useStore(controller.store, (state) => state.availableModels);
  const configSaving = useStore(controller.store, (state) => state.configSaving);
  const selectedModel = useModelName();

  // 浏览器持有编辑态和中文候选区。普通按键只更新草稿，按钮可用性改变才重渲染。
  const initialText = useRef(draftStore.getState().text);
  const hasText = useStore(draftStore, (draft) => Boolean(draft.text.trim()));
  const attachments = useStore(draftStore, (draft) => draft.attachments);
  const warnings = useStore(draftStore, (draft) => draft.warnings);
  const pending = useStore(draftStore, (draft) => draft.pending);
  const pendingBatches = useStore(draftStore, (draft) => draft.pendingBatches);
  const [composing, setComposing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<ClientAttachment | null>(null);

  const footerRef = useRef<HTMLElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const ignoreEnterUntilRef = useRef(0);
  const dragDepthRef = useRef(0);
  const mobile = useMobileLayout();

  /**
   * 把输入条实际高度写给全局：移动端 toast 要靠 `--composer-height` 抬到输入区上方，
   * 否则删除/改名提示正好压在发送按钮上。输入框长高、附件换行都会触发重测。
   */
  useEffect(() => {
    const element = footerRef.current;
    if (!element) return;
    const root = document.documentElement;
    let last = -1;
    const update = () => {
      const height = element.offsetHeight;
      if (height === last) return;
      last = height;
      root.style.setProperty('--composer-height', `${height}px`);
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    if (observer) observer.observe(element, { box: 'border-box' });
    else {
      update();
      window.addEventListener('resize', update);
    }
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
      root.style.removeProperty('--composer-height');
    };
  }, []);

  useLayoutEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    // 不支持 field-sizing 的 WebKit 用离屏副本测量，不收缩正在输入的 textarea。
    const mirror = window.CSS?.supports?.('field-sizing', 'content')
      ? null : element.cloneNode(false) as HTMLTextAreaElement;
    let frame = 0;
    const resize = () => {
      if (!mirror || frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        mirror.value = element.value;
        const height = `${Math.min(MAX_TEXTAREA_HEIGHT, mirror.scrollHeight)}px`;
        if (element.style.height !== height) element.style.height = height;
      });
    };
    if (mirror) {
      mirror.tabIndex = -1;
      mirror.readOnly = true;
      mirror.placeholder = '';
      mirror.setAttribute('aria-hidden', 'true');
      mirror.style.cssText = 'position:absolute;top:0;left:0;height:0;min-height:0;visibility:hidden;overflow:hidden;pointer-events:none';
      element.before(mirror);
      resize();
    }
    const observer = mirror && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    if (mirror && observer) observer.observe(mirror);
    else if (mirror) window.addEventListener('resize', resize);
    const unsubscribe = draftStore.subscribe((draft, previous) => {
      if (draft.text === previous.text) return;
      // 仅程序化换行、带文件粘贴、发送成功清空等情况才需要写回 DOM。
      if (element.value !== draft.text) element.value = draft.text;
      resize();
    });
    return () => {
      unsubscribe();
      observer?.disconnect();
      window.removeEventListener('resize', resize);
      if (frame) window.cancelAnimationFrame(frame);
      mirror?.remove();
    };
  }, []);

  const canSubmit = !pending && pendingBatches === 0 && !composing && (hasText || attachments.length > 0);

  const submit = () => {
    const draft = draftStore.getState();
    if (composing || draft.pending || draft.pendingBatches) return;
    const submittedText = draft.text;
    const attachments = draft.attachments;
    const value = submittedText.trim();
    if (!value && !attachments.length) return;
    const submittedIds = new Set(attachments.map((attachment) => attachment.id));
    const submittedAttachments = attachments.map((attachment) => ({ ...attachment }));
    draftStore.setState({ pending: true });
    agent.sendText(value, submittedAttachments, (dispatched) => {
      if (!dispatched) {
        draftStore.setState({ pending: false });
        return;
      }
      draftStore.setState((draft) => ({
        pending: false,
        text: draft.text === submittedText ? '' : draft.text,
        attachments: draft.attachments.filter((attachment) => !submittedIds.has(attachment.id)),
        warnings: [],
      }));
      if (fileInputRef.current) fileInputRef.current.value = '';
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter') return;
    // 两个工具函数吃的是 DOM 事件（需要 `isComposing` / `keyCode`），React 合成事件没有这两个字段。
    const native = event.nativeEvent;
    if (shouldIgnoreCompositionEnter(native, composing, performance.now() < ignoreEnterUntilRef.current)) return;
    const action = resolveEnterAction(native, mobile);
    if (action === 'none') return;
    event.preventDefault();
    if (action === 'newline') {
      const element = event.currentTarget;
      const start = element.selectionStart;
      const end = element.selectionEnd;
      const text = element.value;
      const next = `${text.slice(0, start)}\n${text.slice(end)}`;
      draftStore.setState({ text: next });
      element.setSelectionRange(start + 1, start + 1);
      return;
    }
    submit();
  };

  const addFiles = (files: File[]): Promise<void> => {
    if (!files.length) return Promise.resolve();
    draftStore.setState((draft) => ({ pendingBatches: draft.pendingBatches + 1 }));
    attachmentQueue = attachmentQueue.then(async () => {
      draftStore.setState({ warnings: [] });
      const failed: string[] = [];
      for (const file of files) {
        try {
          const attachment = await readAttachment(file);
          draftStore.setState((draft) => ({ attachments: [...draft.attachments, attachment] }));
        } catch {
          failed.push(formatLabel(t.fileReadFailed, { name: file.name }));
        }
      }
      if (failed.length) draftStore.setState({ warnings: failed });
    }).catch(() => {
      draftStore.setState({ warnings: [t.fileReadFailed.replace('{name}', files.map((file) => file.name).join(', '))] });
    }).finally(() => {
      draftStore.setState((draft) => ({ pendingBatches: draft.pendingBatches - 1 }));
    });
    return attachmentQueue;
  };

  const onPaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const clipboard = event.clipboardData;
    if (!clipboard) return;
    const itemFiles = Array.from(clipboard.items || [])
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    const files = itemFiles.length ? itemFiles : Array.from(clipboard.files || []);
    if (!files.length) return; // 纯文本粘贴保持浏览器原生行为（含撤销栈）。

    event.preventDefault();
    const pastedText = clipboard.getData('text/plain');
    const element = event.currentTarget;
    if (pastedText) {
      const start = element.selectionStart;
      const end = element.selectionEnd;
      draftStore.setState((draft) => ({ text: draft.text.slice(0, start) + pastedText + draft.text.slice(end) }));
      element.setSelectionRange(start + pastedText.length, start + pastedText.length);
    }

    const stamp = Date.now();
    const named = files.map((file, index) => {
      if (file.name.trim() && file.name !== 'image.png') return file;
      const extension = file.type === 'image/jpeg'
        ? 'jpg'
        : file.type.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'bin';
      const prefix = file.type.startsWith('image/') ? 'clipboard-image' : 'clipboard-file';
      return new File([file], `${prefix}-${stamp}-${index + 1}.${extension}`, {
        type: file.type,
        lastModified: file.lastModified,
      });
    });
    void addFiles(named);
  };

  const isFileDrag = (event: DragEvent) => Boolean(
    event.dataTransfer?.types && Array.from(event.dataTransfer.types).includes('Files'),
  );

  const onDragEnter = (event: DragEvent) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragging(true);
  };

  const onDragOver = (event: DragEvent) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = canSend ? 'copy' : 'none';
  };

  const onDragLeave = () => {
    // dragleave 的 dataTransfer.types 未必还带 'Files'，只按进出计数收敛。
    if (!dragging) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragging(false);
  };

  const onDrop = (event: DragEvent) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragging(false);
    if (!canSend) return;
    const dropped = Array.from(event.dataTransfer?.files || []);
    if (dropped.length) void addFiles(dropped);
  };

  return (
    <footer ref={footerRef} className="chat-composer shrink-0 px-2 pb-[max(8px,env(safe-area-inset-bottom))] pt-1 focus-within:pb-[calc(max(8px,env(safe-area-inset-bottom))+var(--composer-focus-lift,0px))] max-[820px]:px-2">
      <div
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        className={cn(
          'relative mx-auto w-full max-w-[46rem] rounded-[14px] border bg-card transition-colors',
          dragging ? 'border-[color-mix(in_srgb,var(--state-unread)_62%,transparent)]' : 'border-line-strong',
          'focus-within:border-line-strong',
        )}
      >
        {dragging ? (
          <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-[14px] border border-dashed border-[var(--state-unread)] bg-card/90 text-2xs text-fg">
            {t.dropFilesHint}
          </div>
        ) : null}

        {warnings.length ? (
          <ul className="grid max-h-16 gap-0.5 overflow-y-auto break-all px-3 pt-2 text-3xs text-[var(--state-error)]" role="alert">
            {warnings.map((warning, index) => <li key={index}>{warning}</li>)}
          </ul>
        ) : null}

        {attachments.length ? (
          <div className="chat-attachments flex gap-2 overflow-x-auto overscroll-x-contain px-3 pt-2 max-[820px]:flex-nowrap">
            {attachments.map((attachment) => (
              <AttachmentChip
                key={attachment.id}
                attachment={attachment}
                onRemove={() => draftStore.setState((draft) => ({
                  attachments: draft.attachments.filter((item) => item.id !== attachment.id),
                }))}
                onPreview={() => {
                  if (attachment.base64 && attachment.type.startsWith('image/')) setPreview(attachment);
                }}
                removeLabel={t.removeFile}
              />
            ))}
          </div>
        ) : null}

        <textarea
          ref={textareaRef}
          defaultValue={initialText.current}
          onChange={(event) => draftStore.setState({ text: event.target.value })}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onCompositionStart={() => {
            setComposing(true);
            ignoreEnterUntilRef.current = 0;
          }}
          onCompositionEnd={(event) => {
            draftStore.setState({ text: event.currentTarget.value });
            setComposing(false);
            ignoreEnterUntilRef.current = performance.now() + COMPOSITION_ENTER_GUARD_MS;
          }}
          onBlur={() => setComposing(false)}
          rows={1}
          placeholder={t.composerPlaceholder}
          aria-label={t.composerPlaceholder}
          className="chat-input block max-h-[150px] w-full resize-none overflow-y-auto bg-transparent px-3 py-2.5 text-md leading-relaxed text-fg outline-none focus-visible:[outline:none]! placeholder:text-fg-faint max-[820px]:text-lg"
        />

        <div className="flex items-center gap-1 px-2 pb-2">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            aria-label={t.attachFiles}
            title={t.attachFiles}
            className="inline-flex size-7 items-center justify-center rounded-sm text-fg-muted transition-colors hover:bg-card-muted hover:text-fg active:bg-card-active max-[820px]:size-9 max-[820px]:shrink-0"
          >
            <Paperclip size={15} />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(event) => {
              const files = Array.from(event.target.files || []);
              if (files.length) void addFiles(files);
              event.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => {
              agent.sendText(RESET_COMMAND);
            }}
            disabled={!canSend}
            aria-label={t.resetSession}
            title={t.resetSession}
            className="inline-flex size-7 items-center justify-center rounded-sm text-fg-muted transition-colors hover:bg-card-muted hover:text-fg active:bg-card-active disabled:opacity-40 max-[820px]:size-9 max-[820px]:shrink-0"
          >
            <RotateCcw size={14} />
          </button>

          <div className="ml-auto flex items-center gap-1.5 max-[820px]:min-w-0 max-[820px]:gap-1">
            <ModelPicker
              models={availableModels}
              value={selectedModel}
              mobile={mobile}
              disabled={!canSend || configSaving || reconnectPending}
              onSelect={(model) => controller.selectComposerModel(model)}
            />
            {/* Jerry (95620e6): 停止按钮改为桌面端常驻可见且随时可点击。 */}
            <button
              type="button"
              onClick={() => agent.stopCurrent()}
              aria-label={t.stopGeneration}
              title={t.stopGeneration}
              className="inline-flex size-7 items-center justify-center rounded-full border border-line bg-card-muted text-fg transition-colors hover:bg-card-active active:bg-card-active max-[820px]:size-9 max-[820px]:shrink-0"
            >
              <Square size={12} fill="currentColor" />
            </button>
            <button
              type="button"
              onClick={submit}
              disabled={!canSubmit}
              aria-label={t.send}
              title={mobile ? t.sendShortcutHintMobile : t.sendShortcutHint}
              className={cn(
                'inline-flex size-7 items-center justify-center rounded-full transition-colors',
                canSubmit ? 'bg-primary text-primary-fg hover:opacity-90 active:opacity-80' : 'bg-card-muted text-fg-faint',
                'max-[820px]:size-9 max-[820px]:shrink-0',
              )}
            >
              {pending || pendingBatches > 0
                ? <LoaderCircle size={14} className="animate-spin" />
                : <ArrowUp size={15} />}
            </button>
          </div>
        </div>
      </div>

      <p className="mx-auto mt-1 hidden w-full max-w-[46rem] px-1 font-mono text-3xs text-fg-faint sm:block">
        {mobile ? t.sendShortcutHintMobile : t.sendShortcutHint}
      </p>

      <AttachmentLightbox attachment={preview} onClose={() => setPreview(null)} />
    </footer>
  );
});

/** 当前模型名从配置里取（`agent_llm.model_id`），与设置页共用同一份配置。 */
function useModelName(): string {
  const { controller } = getAppStores();
  return useStore(controller.store, (state) => {
    const llm = state.agentConfig.agent_llm;
    if (llm && typeof llm === 'object' && 'model_id' in llm) {
      const value = (llm as Record<string, unknown>).model_id;
      return typeof value === 'string' ? value : '';
    }
    return '';
  });
}

function AttachmentChip({
  attachment,
  onRemove,
  onPreview,
  removeLabel,
}: {
  attachment: ClientAttachment;
  onRemove: () => void;
  onPreview: () => void;
  removeLabel: string;
}) {
  const isImage = Boolean(attachment.base64) && attachment.type.startsWith('image/');
  const src = isImage
    ? attachment.thumbnail || `data:${attachment.type};base64,${attachment.base64}`
    : '';

  if (isImage) {
    return (
      <figure className="relative m-0 grid w-[var(--chip-size,68px)] shrink-0 grid-cols-1 gap-1">
        <button
          type="button"
          onClick={onPreview}
          className="size-[var(--chip-size,68px)] overflow-hidden rounded-[10px] border border-line bg-card-muted"
          title={attachment.name}
        >
          <img src={src} decoding="async" alt={attachment.name} className="size-full object-cover" />
        </button>
        <figcaption className="truncate text-3xs text-fg-faint" title={attachment.name}>
          {attachment.name}
        </figcaption>
        <button
          type="button"
          onClick={onRemove}
          aria-label={removeLabel}
          title={removeLabel}
          className="absolute -right-1.5 -top-1.5 inline-flex size-5 items-center justify-center rounded-full border border-line bg-card text-fg-muted hover:text-fg"
        >
          <X size={11} />
        </button>
      </figure>
    );
  }

  return (
    <span className="inline-flex min-w-0 max-w-[14rem] shrink-0 items-center gap-1 rounded-sm border border-line bg-card-muted px-2 py-1 text-3xs text-fg-muted">
      <span className="min-w-0 flex-1 truncate" title={attachment.name}>{attachment.name}</span>
      <span className="shrink-0 font-mono text-3xs text-fg-faint">{formatSize(attachment.size)}</span>
      <button
        type="button"
        onClick={onRemove}
        aria-label={removeLabel}
        title={removeLabel}
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-fg-faint hover:text-fg"
      >
        <X size={11} />
      </button>
    </span>
  );
}

async function readAttachment(file: File): Promise<ClientAttachment> {
  // iOS 相机和部分 Android 文件提供器有时不给 MIME，用扩展名补齐常见照片类型。
  const extension = file.name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() || '';
  const photoTypes: Record<string, string> = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
    heic: 'image/heic', heif: 'image/heif', avif: 'image/avif',
  };
  const type = file.type && file.type !== 'application/octet-stream'
    ? file.type : photoTypes[extension] || 'application/octet-stream';
  const thumbnail = /^image\/(jpe?g|png|webp|heic|heif|avif)$/i.test(type)
    ? await makeThumbnail(file) : '';
  const dataUrl = await readDataUrl(file);
  return {
    id: makeAttachmentId(),
    name: file.name,
    size: file.size,
    type,
    base64: dataUrl.slice(dataUrl.indexOf(',') + 1),
    ...(thumbnail ? { thumbnail } : {}),
  };
}

function makeAttachmentId(): string {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `file-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function formatLabel(template: string, values: Record<string, string>): string {
  return Object.entries(values).reduce(
    (result, [key, value]) => result.split(`{${key}}`).join(value),
    template,
  );
}
