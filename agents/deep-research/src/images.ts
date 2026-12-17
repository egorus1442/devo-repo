import sharp from 'sharp';

/** Длинная сторона снимка для LLM: Claude сам уменьшает всё крупнее ~1568 px, так что детали не теряются. */
export const IMAGE_MAX_SIDE_PX = 1568;
const JPEG_QUALITY = 85;
/** Снимок меньше этого порога и уже нужного размера отправляем без перекодирования. */
const PASSTHROUGH_MAX_BYTES = 1024 * 1024;
/** Лимит провайдера на одно изображение (base64) с запасом. */
export const PROVIDER_MAX_IMAGE_BYTES = 3_700_000;

sharp.cache(false);
sharp.concurrency(1);

export interface PreparedImage {
  mime: string;
  data: Buffer;
  resized: boolean;
}

/**
 * Готовит снимок для мультимодального запроса: учитывает EXIF-поворот, уменьшает до
 * IMAGE_MAX_SIDE_PX по длинной стороне и перекодирует в JPEG (PNG с прозрачностью — в PNG).
 */
export async function prepareImageForLlm(buf: Buffer, mime: string): Promise<PreparedImage> {
  const img = sharp(buf, { failOn: 'none', animated: false, limitInputPixels: 100_000_000 });
  const meta = await img.metadata();
  const width = meta.autoOrient?.width ?? meta.width ?? 0;
  const height = meta.autoOrient?.height ?? meta.height ?? 0;
  const fits = width > 0 && height > 0 && Math.max(width, height) <= IMAGE_MAX_SIDE_PX;
  const passthroughMime = mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp';
  if (fits && passthroughMime && buf.byteLength <= PASSTHROUGH_MAX_BYTES) {
    return { mime, data: buf, resized: false };
  }

  const pipeline = img
    .rotate()
    .resize({ width: IMAGE_MAX_SIDE_PX, height: IMAGE_MAX_SIDE_PX, fit: 'inside', withoutEnlargement: true });
  if (meta.hasAlpha && mime === 'image/png') {
    const data = await pipeline.png({ compressionLevel: 9, palette: true }).toBuffer();
    if (data.byteLength <= PROVIDER_MAX_IMAGE_BYTES) return { mime: 'image/png', data, resized: true };
  }
  const data = await pipeline.flatten({ background: '#ffffff' }).jpeg({ quality: JPEG_QUALITY, mozjpeg: true }).toBuffer();
  return { mime: 'image/jpeg', data, resized: true };
}
