import { expect, test } from 'vitest';
import sharp from 'sharp';
import { processPetUpload } from '../../srv/lib/petoberfest-photo-store.js';

async function makePng(w = 2000, h = 1500) {
  return sharp({ create: { width: w, height: h, channels: 3, background: { r: 10, g: 120, b: 80 } } })
    .png().toBuffer();
}

test('processPetUpload produces display + thumb webp and a sha256', async () => {
  const png = await makePng();
  const out = await processPetUpload(png, 'image/png');
  expect(out.mimeType).toBe('image/webp');
  expect(Buffer.isBuffer(out.photoDisplay)).toBe(true);
  expect(Buffer.isBuffer(out.photoThumb)).toBe(true);
  const dMeta = await sharp(out.photoDisplay).metadata();
  const tMeta = await sharp(out.photoThumb).metadata();
  expect(Math.max(dMeta.width, dMeta.height)).toBeLessThanOrEqual(1280);
  expect(Math.max(tMeta.width, tMeta.height)).toBeLessThanOrEqual(320);
  expect(out.sha256).toMatch(/^[0-9a-f]{64}$/);
});

test('processPetUpload rejects bad mime and animated', async () => {
  const png = await makePng(50, 50);
  await expect(processPetUpload(png, 'application/pdf')).rejects.toThrow(/unsupported MIME/i);
  // Two distinct one-pixel GIF89a frames; encoder settings alone do not create animation.
  const gif = Buffer.from(
    '47494638396101000100800000000000ffffff' +
    '21f904000a0000002c0000000001000100000202440100' +
    '21f904000a0000002c00000000010001000002024c01003b', 'hex');
  expect((await sharp(gif, { animated: true }).metadata()).pages).toBe(2);
  await expect(processPetUpload(gif, 'image/gif')).rejects.toThrow(/animated/i);
});
