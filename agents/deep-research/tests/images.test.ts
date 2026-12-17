import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { IMAGE_MAX_SIDE_PX, prepareImageForLlm, PROVIDER_MAX_IMAGE_BYTES } from '../src/images';

function noisyImage(width: number, height: number, channels: 3 | 4 = 3): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * channels);
  for (let i = 0; i < raw.length; i += 1) raw[i] = (i * 2654435761) >>> 24;
  return sharp(raw, { raw: { width, height, channels } }).png({ compressionLevel: 0 }).toBuffer();
}

describe('prepareImageForLlm', () => {
  it('уменьшает крупный снимок до лимита стороны и размера провайдера', async () => {
    const big = await noisyImage(4000, 3000);
    expect(big.byteLength).toBeGreaterThan(PROVIDER_MAX_IMAGE_BYTES);
    const out = await prepareImageForLlm(big, 'image/png');
    const meta = await sharp(out.data).metadata();
    expect(out.resized).toBe(true);
    expect(out.mime).toBe('image/jpeg');
    expect(Math.max(meta.width!, meta.height!)).toBe(IMAGE_MAX_SIDE_PX);
    expect(meta.width! / meta.height!).toBeCloseTo(4 / 3, 2);
    expect(out.data.byteLength).toBeLessThan(PROVIDER_MAX_IMAGE_BYTES);
  });

  it('не трогает небольшой снимок нужного размера', async () => {
    const small = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#336699' } }).jpeg().toBuffer();
    const out = await prepareImageForLlm(small, 'image/jpeg');
    expect(out.resized).toBe(false);
    expect(out.data).toBe(small);
  });

  it('не увеличивает мелкие картинки при перекодировании', async () => {
    const gif = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#ff0000' } }).gif().toBuffer();
    const out = await prepareImageForLlm(gif, 'image/gif');
    const meta = await sharp(out.data).metadata();
    expect(out.mime).toBe('image/jpeg');
    expect([meta.width, meta.height]).toEqual([300, 200]);
  });

  it('учитывает EXIF-поворот снимка с телефона', async () => {
    const rotated = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#00aa00' } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const out = await prepareImageForLlm(rotated, 'image/jpeg');
    const meta = await sharp(out.data).metadata();
    expect(meta.height).toBe(IMAGE_MAX_SIDE_PX);
    expect(meta.width).toBeLessThan(meta.height!);
  });
});
