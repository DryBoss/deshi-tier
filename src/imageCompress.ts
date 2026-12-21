// Client-side image compression for item thumbnails:
//  1. decode with the photo's EXIF rotation applied,
//  2. center-crop to a square,
//  3. downscale in halving steps (one big step aliases badly in Safari; halving stays sharp everywhere),
//  4. encode as WebP, lowering quality only as far as needed to fit the size budget.
// Falls back to JPEG on a white background where the browser can't encode WebP (old Safari).

export type Compressed = { blob: Blob; type: string; size: number; tooBig: boolean };

/** Largest intermediate canvas side: keeps memory low on phones (iOS caps canvas area). */
const MAX_STEP = 1280;

export async function compressImage(file: Blob, max = 160, quality = 0.8, budgetKB = 12): Promise<Compressed> {
  const src = await loadBitmap(file);
  const w = 'naturalWidth' in src ? src.naturalWidth : src.width;
  const h = 'naturalHeight' in src ? src.naturalHeight : src.height;
  if (!w || !h) throw new Error('Could not read that image');
  const side = Math.min(w, h);
  const out = Math.max(1, Math.min(max, side));

  // the first step crops and scales to out·2^k (at most MAX_STEP), then each step halves exactly down to `out`
  let cur = out;
  while (cur * 2 <= side && cur * 2 <= MAX_STEP) cur *= 2;
  let c = canvas(cur);
  c.ctx.drawImage(src, (w - side) / 2, (h - side) / 2, side, side, 0, 0, cur, cur);
  if ('close' in src) src.close();
  while (cur > out) {
    const next = canvas(cur / 2);
    next.ctx.drawImage(c.el, 0, 0, cur, cur, 0, 0, cur / 2, cur / 2);
    c = next;
    cur /= 2;
  }

  const budget = budgetKB * 1024;
  let q = quality;
  let blob = await toBlob(c.el, 'image/webp', q);
  if (blob && blob.type === 'image/webp') {
    while (blob.size > budget && q > 0.5) {
      q = Math.round((q - 0.1) * 100) / 100;
      blob = (await toBlob(c.el, 'image/webp', q)) || blob;
    }
  } else {
    // JPEG has no transparency: put the image on white so transparent logos don't turn black
    const flat = canvas(out);
    flat.ctx.fillStyle = '#fff';
    flat.ctx.fillRect(0, 0, out, out);
    flat.ctx.drawImage(c.el, 0, 0);
    blob = await toBlob(flat.el, 'image/jpeg', q);
    while (blob && blob.size > budget && q > 0.5) {
      q = Math.round((q - 0.1) * 100) / 100;
      blob = (await toBlob(flat.el, 'image/jpeg', q)) || blob;
    }
  }
  if (!blob) throw new Error('Could not encode image');
  return { blob, type: blob.type, size: blob.size, tooBig: blob.size > budget * 1.25 };
}

function canvas(size: number) {
  const el = document.createElement('canvas');
  el.width = el.height = size;
  const ctx = el.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return { el, ctx };
}

const toBlob = (c: HTMLCanvasElement, type: string, q: number) => new Promise<Blob | null>((res) => c.toBlob(res, type, q));

async function loadBitmap(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if ('createImageBitmap' in window) {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      /* fall through: unsupported option or format */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode(); // <img> applies EXIF rotation by default
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const blobToDataURL = (b: Blob) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result as string);
    r.onerror = rej;
    r.readAsDataURL(b);
  });
