import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { Check, Copy, Download, ExternalLink, FileText } from 'lucide-react';
import { getAppStores } from '../../app/appStores';
import { getBasicSettings } from '../../core/chatController';
import { renderMarkdown } from '../../core/markdown';
import { isLocalFileUrl, resolveFileUrl } from '../../utils/fileUrl';
import type { ChatFile } from '../../protocol/types';
import { cn } from '../../lib/cn';
import { useLabels } from '../../lib/useLabels';
import { copyText } from '../chat/MarkdownView';
import { Sheet, SheetContent } from '../ui/sheet';

/**
 * 文件预览（五种形态：源码 / Markdown / HTML iframe / PDF / 图片）。
 *
 * 全部逻辑照旧实现，特别是这几个容易被"优化"掉的地方：
 * - `content` 本身可能就是一条 `data:` URL（后端推图片就是这么发的），下载时必须拆开取字节，
 *   否则落盘的是一个文件名像 .png、内容是 base64 的文本；
 * - 远端文本型文件要 fetch 一次才拿得到正文，CORS 拦住就退回 iframe；
 * - 落到 `file://` 的路径浏览器读不到后端磁盘，只给提示，不假装能预览。
 */
const TOOLBAR_BUTTON =
  'inline-flex h-7 items-center gap-1 rounded-sm px-2 text-2xs text-fg-muted transition-colors hover:bg-card-muted hover:text-fg max-[820px]:h-11 max-[820px]:px-2.5 max-[820px]:text-xs';

function useFilePreview(file: ChatFile) {
  const { controller } = getAppStores();
  const t = useLabels();

  // 订阅配置本身（不是 controller 实例）：工作区路径/URL 改完要立即作用于本面板的
  // `resolveFileUrl`，用 `useMemo([controller])` 会永远停在打开面板那一刻的配置。
  const agentConfig = useStore(controller.store, (state) => state.agentConfig);

  const [sourceVisible, setSourceVisible] = useState(false);
  const [copied, setCopied] = useState(false);
  const [remoteText, setRemoteText] = useState('');
  const [remoteError, setRemoteError] = useState('');
  const requestRef = useRef<AbortController | null>(null);

  const workspace = useMemo(() => getBasicSettings(agentConfig), [agentConfig]);

  const mimeType = (file.mimeType || '').toLowerCase();
  const textContent = useMemo(() => decodeContent(file), [file]);
  const previewText = textContent || remoteText;

  const isHtml = mimeType.includes('html') || /\.(?:html?|xhtml)$/i.test(file.name);
  const isMarkdown = mimeType.includes('markdown') || /\.(?:md|markdown)$/i.test(file.name);
  const isImage = mimeType.startsWith('image/');
  const isPdf = mimeType === 'application/pdf' || /\.pdf$/i.test(file.name);
  const isText = isMarkdown || isHtml || mimeType.startsWith('text/')
    || /(?:json|javascript|typescript|xml|css|yaml|toml)/i.test(mimeType);

  const resolvedUrl = resolveFileUrl(file, {
    workspacePath: workspace.workspacePath,
    workspaceUrl: workspace.workspaceUrl,
  });
  const isLocalFile = isLocalFileUrl(resolvedUrl);

  const imageSrc = useMemo(() => {
    if (resolvedUrl && !isLocalFile) return resolvedUrl;
    const content = file.content;
    if (!content) return '';
    if (/^data:/i.test(content)) return content;
    if (file.encoding === 'base64') return `data:${file.mimeType};base64,${content}`;
    // 文本型图片（例如 SVG 源码）走 URL 编码的 data URL。
    if (isImage) return `data:${file.mimeType};charset=utf-8,${encodeURIComponent(content)}`;
    return '';
  }, [file.content, file.encoding, file.mimeType, isImage, isLocalFile, resolvedUrl]);

  // 远端文本型文件：本机没有正文时 fetch 一次。
  useEffect(() => {
    requestRef.current?.abort();
    requestRef.current = null;
    setRemoteText('');
    setRemoteError('');
    if (!isText || textContent || !resolvedUrl || isLocalFile || !/^https?:/i.test(resolvedUrl)) return;
    const abortController = new AbortController();
    requestRef.current = abortController;
    fetch(resolvedUrl, { signal: abortController.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`${response.status} ${response.statusText}`.trim());
        setRemoteText(await response.text());
      })
      .catch((error: unknown) => {
        if (abortController.signal.aborted) return;
        setRemoteError(error instanceof Error ? error.message : String(error));
      });
    return () => abortController.abort();
  }, [isLocalFile, isText, resolvedUrl, textContent]);

  const copySource = async () => {
    const value = textContent || resolvedUrl || file.path || '';
    if (!value) return;
    // 复用 MarkdownView 的 copyText：它在 `file://` / 非安全上下文下会退回 textarea 方案。
    await copyText(value);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  const downloadFile = () => {
    if (resolvedUrl && !file.content) {
      window.open(resolvedUrl, '_blank', 'noopener,noreferrer');
      return;
    }
    const raw = file.content || '';
    const dataUrl = /^data:/i.test(raw) ? parseDataUrl(raw) : null;
    const bytes = dataUrl?.bytes
      ?? (file.encoding === 'base64' ? tryDecodeBase64Bytes(raw) : null)
      ?? new TextEncoder().encode(raw);
    const mime = dataUrl?.mimeType || file.mimeType || 'application/octet-stream';
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = file.name;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return {
    t,
    sourceVisible,
    setSourceVisible,
    copied,
    copySource,
    downloadFile,
    previewText,
    textContent,
    remoteError,
    resolvedUrl,
    isLocalFile,
    isText,
    isHtml,
    isMarkdown,
    isImage,
    isPdf,
    imageSrc,
  };
}

/** 桌面右侧卡片里的预览主体（标题条由 PaneCard 提供）。 */
export function FilePreviewPanel({ file, className }: { file: ChatFile; className?: string }) {
  const preview = useFilePreview(file);
  return (
    <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col', className)}>
      <PreviewBody file={file} preview={preview} />
    </div>
  );
}

/** 移动端全屏覆盖层：顶部 44px 标题/返回由 SheetContent 提供。 */
export function FilePreviewSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { controller } = getAppStores();
  const t = useLabels();
  const file = useStore(controller.store, (state) => state.previewFile);

  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <SheetContent
        side="right"
        title={file?.name || t.filePreview}
        className="w-full"
      >
        {file ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <FilePreviewPanel file={file} />
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

type PreviewState = ReturnType<typeof useFilePreview>;

function PreviewBody({ file, preview }: { file: ChatFile; preview: PreviewState }) {
  const {
    t,
    sourceVisible,
    setSourceVisible,
    copied,
    copySource,
    downloadFile,
    previewText,
    textContent,
    remoteError,
    resolvedUrl,
    isLocalFile,
    isText,
    isHtml,
    isMarkdown,
    isImage,
    isPdf,
    imageSrc,
  } = preview;

  return (
    <>
      <div className="flex min-h-8 shrink-0 items-center gap-1 overflow-x-auto border-b border-line px-1.5 max-[820px]:min-h-11">
        {isText ? (
          <button type="button" onClick={() => setSourceVisible((value) => !value)} className={TOOLBAR_BUTTON}>
            <FileText size={13} />
            {sourceVisible ? t.preview : t.source}
          </button>
        ) : null}
        {isText ? (
          <button type="button" onClick={() => void copySource()} title={copied ? t.copied : t.copyMessage} className={TOOLBAR_BUTTON}>
            {copied ? <Check size={13} /> : <Copy size={13} />}
            {copied ? t.copied : t.copyMessage}
          </button>
        ) : null}
        <button type="button" onClick={downloadFile} className={TOOLBAR_BUTTON}>
          <Download size={13} />
          {t.download}
        </button>
        {resolvedUrl && !isLocalFile ? (
          <a
            href={resolvedUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={TOOLBAR_BUTTON}
          >
            <ExternalLink size={13} />
            {t.openInNewWindow}
          </a>
        ) : null}
      </div>

      {isLocalFile && !previewText && !imageSrc ? (
        <div className="min-h-0 flex-1 overflow-auto px-3 py-3" role="status">
          <p className="text-2xs leading-relaxed text-fg-muted">{t.localFileUnavailable}</p>
          <code className="mt-2 block break-all font-mono text-3xs text-fg-faint">{resolvedUrl}</code>
        </div>
      ) : sourceVisible ? (
        <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words px-3 py-2.5 font-mono text-xs leading-relaxed text-fg">
          {previewText || t.fileSourceUnavailable}
        </pre>
      ) : isHtml && (textContent || resolvedUrl) ? (
        <iframe
          src={textContent ? undefined : resolvedUrl}
          srcDoc={textContent || undefined}
          sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads"
          title={file.name}
          className="min-h-0 w-full flex-1 border-0 bg-white"
        />
      ) : isMarkdown && previewText ? (
        <div
          className="markdown-body min-h-0 flex-1 overflow-auto px-3 py-2.5"
          // 与消息正文同一套 sanitize 规则（core/markdown 里走 DOMPurify）。
          dangerouslySetInnerHTML={{ __html: renderMarkdown(previewText) }}
        />
      ) : isMarkdown && resolvedUrl && !isLocalFile ? (
        // 远端 Markdown 常被 CORS 拦住 fetch，退回 iframe 让浏览器自己渲染。
        <iframe src={resolvedUrl} title={file.name} className="min-h-0 w-full flex-1 border-0 bg-white" />
      ) : isImage && imageSrc ? (
        <div className="grid min-h-0 flex-1 place-items-center overflow-auto bg-[color:var(--bg)] p-3">
          <img src={imageSrc} alt={file.name} className="max-h-full max-w-full object-contain" />
        </div>
      ) : isPdf && resolvedUrl ? (
        <iframe src={resolvedUrl} title={file.name} className="min-h-0 w-full flex-1 border-0" />
      ) : isText && previewText ? (
        <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words px-3 py-2.5 font-mono text-xs leading-relaxed text-fg">
          {previewText}
        </pre>
      ) : remoteError ? (
        <div className="min-h-0 flex-1 overflow-auto px-3 py-3 text-2xs text-[var(--state-error)]">
          {t.previewLoadFailed}: {remoteError}
        </div>
      ) : resolvedUrl ? (
        <div className="grid min-h-0 flex-1 place-items-center gap-2 px-4 text-center text-2xs text-fg-muted">
          <ExternalLink size={18} />
          <span>{t.previewUnavailable}</span>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 place-items-center px-4 text-center text-2xs text-fg-muted">
          {t.noPreviewContent}
        </div>
      )}
    </>
  );
}

/** `data:[<mime>][;base64],<payload>` → 字节 + MIME；不是 data URL 就返回 null。 */
function parseDataUrl(value: string): { bytes: Uint8Array<ArrayBuffer>; mimeType: string } | null {
  const match = /^data:([^;,]*)((?:;[^,]*)*),([\s\S]*)$/i.exec(value);
  if (!match) return null;
  const mimeType = match[1] || 'application/octet-stream';
  const payload = match[3] || '';
  if (/;base64/i.test(match[2] || '')) {
    const bytes = tryDecodeBase64Bytes(payload);
    return bytes ? { bytes, mimeType } : null;
  }
  try {
    return { bytes: new TextEncoder().encode(decodeURIComponent(payload)), mimeType };
  } catch {
    return { bytes: new TextEncoder().encode(payload), mimeType };
  }
}

/** `atob` 遇到非法字符会抛，降级成 null 让调用方兜底，别把整个下载弄挂。 */
function tryDecodeBase64Bytes(value: string): Uint8Array<ArrayBuffer> | null {
  try {
    const binary = atob(value);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

function decodeContent(file: ChatFile): string {
  if (!file.content) return '';
  if (file.encoding !== 'base64' || /^data:/i.test(file.content)) return file.content;
  try {
    return decodeURIComponent(escape(atob(file.content)));
  } catch {
    try {
      return atob(file.content);
    } catch {
      return file.content;
    }
  }
}
