import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { ClientAttachment } from '../../protocol/types';
import { useLabels } from '../../lib/useLabels';

/**
 * 待发送图片的轻量灯箱。
 *
 * 附件还没有 workspace 路径，走不了侧栏的 FilePreviewPanel（那个要 workspacePath/Url），
 * 所以这里只做大图预览：点遮罩 / 关闭 / Esc 退出。
 */
export function AttachmentLightbox({
  attachment,
  onClose,
}: {
  attachment: ClientAttachment | null;
  onClose: () => void;
}) {
  const t = useLabels();
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!attachment) return;
    closeRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [attachment, onClose]);

  if (!attachment) return null;

  const src = `data:${attachment.type || 'image/png'};base64,${attachment.base64 || ''}`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t.preview}
      className="fixed inset-x-0 top-[var(--app-offset-top,0px)] z-[150] grid grid-cols-1 place-items-center bg-black/80 p-4"
      style={{ height: 'var(--app-height, 100dvh)' }}
      onClick={onClose}
    >
      <button
        ref={closeRef}
        type="button"
        onClick={onClose}
        aria-label={t.close}
        className="absolute right-3 top-[max(12px,env(safe-area-inset-top))] z-10 inline-flex size-11 items-center justify-center rounded-full bg-card/90 text-fg hover:bg-card"
      >
        <X size={18} />
      </button>
      <figure
        className="m-0 grid max-h-full min-w-0 max-w-full grid-cols-1 justify-items-center gap-2"
        onClick={(event) => event.stopPropagation()}
      >
        <img
          src={src}
          alt={attachment.name}
          decoding="async"
          className="max-w-[90vw] rounded-card object-contain"
          style={{ maxHeight: 'calc(var(--app-height, 100dvh) * 0.8)' }}
        />
        <figcaption className="max-w-full truncate text-center font-mono text-2xs text-fg-muted">
          {attachment.name}
        </figcaption>
      </figure>
    </div>
  );
}
