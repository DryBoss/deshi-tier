// User-made tier lists that live entirely in the URL: zero database reads or writes.
//   #/l/<code>   where code = base64url(JSON {n, by?, i: [name, ...]})
import type { Item, Pack } from './core';

export type ListData = { n: string; by?: string; i: string[] };
export const LIMITS = { minItems: 5, maxItems: 50, title: 60, item: 60, by: 40 };

export function encodeList(d: ListData): string {
  const bytes = new TextEncoder().encode(JSON.stringify(d));
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeList(code: string): ListData | null {
  try {
    const bin = atob(code.replace(/-/g, '+').replace(/_/g, '/'));
    const d = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
    if (typeof d?.n !== 'string' || !Array.isArray(d.i)) return null;
    // accept both [name, ...] and the older [[name, extra], ...] link format
    const items: string[] = d.i
      .map((x: unknown) => (Array.isArray(x) ? x[0] : x))
      .filter((x: unknown): x is string => typeof x === 'string' && !!x.trim())
      .slice(0, LIMITS.maxItems)
      .map((x: string) => x.slice(0, LIMITS.item));
    if (items.length < 1) return null;
    return {
      n: d.n.slice(0, LIMITS.title) || 'Untitled list',
      ...(typeof d.by === 'string' && d.by ? { by: d.by.slice(0, LIMITS.by) } : {}),
      i: items,
    };
  } catch {
    return null;
  }
}

/** Stable id from the code, so progress is saved per list (FNV-1a). */
export function listId(code: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < code.length; i++) h = Math.imul(h ^ code.charCodeAt(i), 0x01000193);
  return 'l' + (h >>> 0).toString(36);
}

export function localPack(code: string): { pack: Pack; items: Item[] } | null {
  const d = decodeList(code);
  if (!d) return null;
  const id = listId(code);
  return {
    pack: { id, n: d.n, ...(d.by ? { by: d.by } : {}), src: 'community', local: 1 },
    items: d.i.map((n, k) => ({ id: `${id}_${k}`, n })),
  };
}
