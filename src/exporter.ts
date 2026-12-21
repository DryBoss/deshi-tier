// Native Canvas 2D tier-list renderer — no html-to-image. Everything stays on the device.
import { APP_TITLE, DISPLAY_FONT, FONT, monoColor, SITE, type Item, type TierKey } from './core';
import { imgUrl } from './data';

export type Fmt = '1:1' | '4:5' | '9:16';
export const FORMATS: { f: Fmt; label: string }[] = [
  { f: '1:1', label: 'Feed 1:1' },
  { f: '4:5', label: 'Feed 4:5' },
  { f: '9:16', label: 'Story 9:16' },
];
export type Row = { k: TierKey; c: string; items: Item[] };

const W = 1080;
const H: Record<Fmt, number> = { '1:1': 1080, '4:5': 1350, '9:16': 1920 };
const INK = '#2a2118';

export async function renderTierImage(o: { fmt: Fmt; packName: string; rows: Row[]; badge?: string; sub?: string }) {
  const h = H[o.fmt];
  const story = o.fmt === '9:16';
  const c = document.createElement('canvas');
  c.width = W;
  c.height = h;
  const x = c.getContext('2d')!;
  // make sure the webfonts are ready before drawing text
  await Promise.all([
    document.fonts.load(`800 60px ${DISPLAY_FONT}`),
    document.fonts.load(`700 20px ${FONT}`),
    document.fonts.load(`600 20px ${FONT}`),
  ]).catch(() => {});
  const imgs = await loadImages(o.rows.flatMap((r) => r.items));

  // Background + subtle grain
  x.fillStyle = '#f6efe1';
  x.fillRect(0, 0, W, h);
  for (let i = 0; i < 2500; i++) {
    x.fillStyle = `rgba(80,50,20,${Math.random() * 0.06})`;
    x.fillRect(Math.random() * W, Math.random() * h, 2, 2);
  }

  // Header: the title shrinks to fit, wrapping to two lines before it gets small
  const textW = W - 56 - 200;
  const title = fit(x, o.packName, textW, story ? 84 : 66, story ? 46 : 38, 2, (s) => `800 ${s}px ${DISPLAY_FONT}`);
  const subSize = story ? 38 : 30;
  const lh = title.size * 1.08;
  const block = title.lines.length * lh + 14 + subSize;
  const hh = Math.max(story ? 300 : 170, block + (story ? 110 : 64));
  x.fillStyle = '#006a4e';
  x.fillRect(0, 0, W, hh);
  x.fillStyle = '#f42a41';
  x.beginPath();
  x.arc(W - 110, hh / 2, story ? 80 : 56, 0, Math.PI * 2);
  x.fill();
  x.textBaseline = 'middle';
  x.textAlign = 'left';
  x.fillStyle = '#fff';
  x.font = title.font;
  let ty = (hh - block) / 2 + lh / 2;
  for (const l of title.lines) {
    x.fillText(l, 56, ty, textW);
    ty += lh;
  }
  const sub = fit(x, o.sub || `My tier list · ${APP_TITLE}`, textW, subSize, subSize * 0.7, 1, (s) => `600 ${s}px ${FONT}`);
  x.fillStyle = '#ffe9a8';
  x.font = sub.font;
  x.fillText(sub.lines.join(' '), 56, ty - lh / 2 + 14 + subSize / 2, textW);

  // Layout area
  const foot = story ? 150 : 84;
  const badgeH = o.badge ? (story ? 120 : 80) : 0;
  const top = hh + (story ? 50 : 28);
  const left = 36;
  const areaW = W - left * 2;
  const areaH = h - top - foot - badgeH;
  const labW = story ? 130 : 110;
  const pad = 10,
    gap = 10,
    rowGap = 10;
  const cellsW = areaW - labW - 8 - pad * 2;
  const n = o.rows.length;

  // Tile shape follows the content: names need width, pictures need height. Name-only lists get
  // wide cards (bigger text), all-picture lists squares, mixed lists something in between.
  const all = o.rows.flatMap((r) => r.items);
  const pics = all.filter((it) => imgs.has(it.id)).length;
  const aspect = !pics ? 1.45 : pics === all.length ? 1 : 1.15;

  // Largest uniform tile (height s, width s·aspect) that fits every row
  const layout = (s: number) => {
    const tw = Math.min(cellsW, s * aspect);
    const perRow = Math.max(1, Math.floor((cellsW + gap) / (tw + gap)));
    const lines = o.rows.map((r) => Math.max(1, Math.ceil(r.items.length / perRow)));
    const need = lines.reduce((a, l) => a + l * (s + gap) - gap + pad * 2, 0) + rowGap * (n - 1);
    return { s, tw, perRow, lines, need };
  };
  let L = layout(24);
  for (let s = 200; s > 24; s -= 2) {
    const t = layout(s);
    if (t.need <= areaH) {
      L = t;
      break;
    }
  }
  const { s, tw, perRow, lines } = L;
  const extra = Math.max(0, (areaH - L.need) / n);

  let y = top;
  o.rows.forEach((r, ri) => {
    const rh = lines[ri] * (s + gap) - gap + pad * 2 + extra;
    // label
    x.fillStyle = r.c;
    rr(x, left, y, labW, rh, 16);
    x.fill();
    x.fillStyle = '#1d1d1d';
    x.textAlign = 'center';
    x.font = `800 ${Math.min(88, rh * 0.62)}px ${DISPLAY_FONT}`;
    x.fillText(r.k, left + labW / 2, y + rh / 2 + 4);
    // cell area
    x.fillStyle = 'rgba(60,40,20,0.08)';
    rr(x, left + labW + 8, y, areaW - labW - 8, rh, 16);
    x.fill();
    const innerTop = y + pad + (rh - pad * 2 - (lines[ri] * (s + gap) - gap)) / 2;
    r.items.forEach((it, i) => {
      const tx = left + labW + 8 + pad + (i % perRow) * (tw + gap);
      const ty2 = innerTop + Math.floor(i / perRow) * (s + gap);
      tile(x, it, imgs.get(it.id), tx, ty2, tw, s);
    });
    y += rh + rowGap;
  });

  // Badge (agreement score)
  if (o.badge) {
    const by = h - foot - badgeH + 16;
    x.fillStyle = '#1d1d1d';
    rr(x, left, by, areaW, badgeH - 24, (badgeH - 24) / 2);
    x.fill();
    x.fillStyle = '#ffd23f';
    x.textAlign = 'center';
    x.font = `800 ${story ? 46 : 34}px ${DISPLAY_FONT}`;
    x.fillText(o.badge, W / 2, by + (badgeH - 24) / 2 + 2, areaW - 40);
  }

  // Footer watermark
  x.textAlign = 'center';
  x.fillStyle = '#6b5a44';
  x.font = `700 ${story ? 38 : 28}px ${FONT}`;
  x.fillText(`Make yours → ${SITE}`, W / 2, h - foot / 2, areaW);
  return c;
}

/** One item card, w wide and s tall: a picture with its name underneath, or just the name, large. */
function tile(x: CanvasRenderingContext2D, it: Item, img: HTMLImageElement | undefined, tx: number, ty: number, w: number, s: number) {
  const radius = Math.max(8, s * 0.1);
  x.save();
  x.shadowColor = 'rgba(0,0,0,0.15)';
  x.shadowBlur = 8;
  x.shadowOffsetY = 3;
  x.fillStyle = '#fffdf7';
  rr(x, tx, ty, w, s, radius);
  x.fill();
  x.restore();
  x.textAlign = 'center';
  x.fillStyle = INK;
  const maxW = w * 0.88;

  if (img) {
    // picture on top, name underneath
    const iconBox = s * 0.6;
    const d = iconBox * 0.86;
    const ix = tx + (w - d) / 2;
    const iy = ty + (iconBox - d) / 2 + s * 0.05;
    x.save();
    rr(x, ix, iy, d, d, d * 0.12);
    x.clip();
    x.drawImage(img, ix, iy, d, d);
    x.restore();
    const t = fit(x, it.n, maxW, Math.max(12, s * 0.15), Math.max(9, s * 0.09), 2, (f) => `700 ${f}px ${FONT}`);
    drawLines(x, t, tx + w / 2, ty + iconBox + s * 0.03, s - iconBox - s * 0.06);
    return;
  }
  // No picture: the name is the whole card, as large as it fits, under a stripe in the item's color
  const bar = Math.max(4, s * 0.07);
  x.save();
  rr(x, tx, ty, w, s, radius);
  x.clip();
  x.fillStyle = monoColor(it.n);
  x.fillRect(tx, ty, w, bar);
  x.restore();
  x.fillStyle = INK;
  const t = fit(x, it.n, maxW, Math.max(13, s * 0.26), Math.max(9, s * 0.1), 3, (f) => `800 ${f}px ${DISPLAY_FONT}`);
  drawLines(x, t, tx + w / 2, ty + bar, s - bar);
}

type Fitted = { lines: string[]; size: number; font: string; maxW: number };

/**
 * Fit `text` into lines of width `maxW`: fewest lines first. One line may shrink to 78% of `max`
 * before a second line is allowed (then 70%), and the last allowed line count goes down to `min`.
 * If nothing fits even at `min`, extra words join the last line, which is then squeezed.
 */
function fit(x: CanvasRenderingContext2D, text: string, maxW: number, max: number, min: number, maxLines: number, font: (s: number) => string): Fitted {
  for (let n = 1; n <= maxLines; n++) {
    const floor = n === maxLines ? min : Math.max(min, max * (n === 1 ? 0.78 : 0.7));
    for (let size = max; ; size = Math.max(floor, size * 0.94)) {
      x.font = font(size);
      const lines = wrap(x, text, maxW);
      if (lines.length <= n && lines.every((l) => x.measureText(l).width <= maxW)) return { lines, size, font: font(size), maxW };
      if (size <= floor) break;
    }
  }
  x.font = font(min);
  const lines = wrap(x, text, maxW);
  const out = lines.length > maxLines ? [...lines.slice(0, maxLines - 1), lines.slice(maxLines - 1).join(' ')] : lines;
  return { lines: out, size: min, font: font(min), maxW };
}

/** Draw fitted lines centered horizontally at cx, vertically within [top, top + height]. */
function drawLines(x: CanvasRenderingContext2D, t: Fitted, cx: number, top: number, height: number) {
  x.font = t.font;
  x.textBaseline = 'middle';
  const lh = t.size * 1.12;
  let y = top + (height - lh * t.lines.length) / 2 + lh / 2;
  for (const l of t.lines) {
    x.fillText(l, cx, y, t.maxW); // only squeezes a line that still overflows at the minimum size
    y += lh;
  }
}

function wrap(x: CanvasRenderingContext2D, text: string, maxW: number) {
  const words = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (x.measureText(t).width <= maxW || !cur) cur = t;
    else {
      out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  return out.length ? out : [''];
}

function rr(x: CanvasRenderingContext2D, X: number, Y: number, w: number, h: number, r: number) {
  r = Math.min(r, w / 2, h / 2);
  x.beginPath();
  x.moveTo(X + r, Y);
  x.arcTo(X + w, Y, X + w, Y + h, r);
  x.arcTo(X + w, Y + h, X, Y + h, r);
  x.arcTo(X, Y + h, X, Y, r);
  x.arcTo(X, Y, X + w, Y, r);
  x.closePath();
}

async function loadImages(items: Item[]) {
  const m = new Map<string, HTMLImageElement>();
  await Promise.all(
    items
      .filter((i) => i.img)
      .map(async (i) => {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.src = imgUrl(i.img!);
        try {
          await Promise.race([im.decode(), new Promise((_, r) => setTimeout(r, 4000))]);
          m.set(i.id, im);
        } catch {
          /* fall back to the name-only tile */
        }
      }),
  );
  return m;
}

export const canvasToBlob = (c: HTMLCanvasElement) =>
  new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('export failed'))), 'image/png'));
