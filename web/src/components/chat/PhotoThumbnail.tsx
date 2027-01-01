import { useEffect, useRef, useState } from 'react';
import type { ChatImage } from '../../protocol/types';

// 96 CSS px × 3。只生成显示副本，原文件仍用于发送、重发和大图预览。
const MAX_EDGE = 288;
const historyThumbnails = new WeakMap<ChatImage, string>();
let decodeQueue = Promise.resolve();

export function readDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reader.onabort = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function redraw(source: File | string): Promise<string> {
  const image = new Image();
  const canvas = document.createElement('canvas');
  const url = typeof source === 'string' ? source : URL.createObjectURL(source);
  try {
    image.decoding = 'async';
    image.src = url;
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height) return '';
    const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) return '';
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const type = typeof source === 'string' ? source.slice(5, 30) : source.type;
    const format = /^image\/(jpe?g|heic|heif)\b/i.test(type) ? 'image/jpeg' : 'image/webp';
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, format, 0.82));
    return blob ? await readDataUrl(blob) : '';
  } finally {
    image.removeAttribute('src');
    if (typeof source !== 'string') URL.revokeObjectURL(url);
    canvas.width = canvas.height = 0;
  }
}

// 相册多选、粘贴和历史分页共用一个解码槽。失败不能阻塞后续照片或文件发送。
export function makeThumbnail(source: File | string, cancelled?: () => boolean): Promise<string> {
  const task = decodeQueue.then(() => cancelled?.() ? '' : redraw(source)).catch(() => '');
  decodeQueue = task.then(() => undefined);
  return task;
}

/** 历史照片只有原始 data URL。接近可视区才排队，未轮到就滑走的跳过。 */
export function HistoryThumbnail({ image, alt }: { image: ChatImage; alt: string }) {
  const ref = useRef<HTMLImageElement>(null);
  const [result, setResult] = useState<{ image: ChatImage; src: string } | null>(null);
  const cached = result?.image === image ? result.src : historyThumbnails.get(image);
  useEffect(() => {
    const element = ref.current;
    if (!element || cached !== undefined) return;
    let cancelled = false;
    let queued = false;
    let visible = true;
    const load = () => {
      if (cancelled || queued || !visible) return;
      queued = true;
      void makeThumbnail(image.src, () => cancelled || !visible).then((src) => {
        queued = false;
        if (cancelled || (!visible && !src)) return;
        historyThumbnails.set(image, src);
        setResult({ image, src });
      });
    };
    if (typeof IntersectionObserver === 'undefined') {
      load();
      return () => { cancelled = true; };
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) load();
    }, { rootMargin: '240px' });
    observer.observe(element);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [image, cached]);

  // undefined 表示还没解码；只有真正失败才回退到原始 URL。
  const src = cached === '' ? image.src : cached;
  return (
    <img
      ref={ref}
      src={src}
      alt={src ? alt : ''}
      decoding="async"
      className="block size-full object-contain"
    />
  );
}
