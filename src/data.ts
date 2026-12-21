// Tiny data layer: static JSON fallback + raw fetch() against Supabase PostgREST.
// No supabase-js on the public page.
import type { Item, Pack, TierKey } from './core';

const SB_URL = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/$/, '');
const SB_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
const BASE = import.meta.env.BASE_URL;

export const hasBackend = !!(SB_URL && SB_KEY);

/** An error from the API. `status` 429 = rate limited; `message` is safe to show. */
export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function rest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SB_KEY!,
      // legacy anon keys are JWTs and go in Authorization too; new sb_publishable_ keys only need apikey
      ...(SB_KEY!.startsWith('eyJ') ? { Authorization: `Bearer ${SB_KEY}` } : {}),
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const t = await r.text();
  if (!r.ok) {
    let msg = t;
    try {
      msg = JSON.parse(t).message || t;
    } catch {
      /* not JSON */
    }
    throw new ApiError(r.status, msg);
  }
  return (t ? JSON.parse(t) : null) as T;
}
const rpc = <T>(fn: string, body: unknown) => rest<T>(`rpc/${fn}`, { method: 'POST', body: JSON.stringify(body) });

/** A friendly message for a failed write: the server's own text when it says why (limits, full queue). */
export function apiMessage(e: unknown, fallback: string) {
  return e instanceof ApiError && e.status === 429 && e.message ? e.message : fallback;
}

const cache = new Map<string, Promise<any>>();
function once<T>(key: string, f: () => Promise<T>): Promise<T> {
  if (!cache.has(key)) cache.set(key, f().catch((e) => (cache.delete(key), Promise.reject(e))));
  return cache.get(key)!;
}

/** True once the pack list came from the database: items then come only from there too. */
let fromDb = false;

export const loadPacks = () =>
  once<Pack[]>('packs', async () => {
    if (hasBackend) {
      try {
        // page through (PostgREST caps rows per request) — scales to thousands of packs.
        // Official lists in the admin's order, then community lists, newest first.
        const all: Pack[] = [];
        for (let off = 0; ; off += 1000) {
          const p = await rest<Pack[]>(`packs?select=id,n,src,by&order=sort,created_at.desc,id&limit=1000&offset=${off}`);
          all.push(...p.map(cleanPack));
          if (p.length < 1000) break;
        }
        if (all.length) {
          fromDb = true;
          return all;
        }
      } catch (e) {
        console.warn('Supabase packs failed, using static', e);
      }
    }
    return (await fetch(`${BASE}packs/index.json`)).json();
  });

export const loadItems = (packId: string) =>
  once<Item[]>('items:' + packId, async () => {
    if (hasBackend) {
      try {
        const it = await rest<Item[]>(`items?select=id,n,img&pack_id=eq.${encodeURIComponent(packId)}&order=sort,id`);
        // a database list with no items yet is just empty, not a reason to look for a static file
        if (it.length || fromDb) return it.map(clean);
      } catch (e) {
        if (fromDb) throw e;
        console.warn('Supabase items failed, using static', e);
      }
    }
    const r = await fetch(`${BASE}packs/${encodeURIComponent(packId)}.json`);
    if (!r.ok) throw new Error('pack not found');
    return ((await r.json()).i as Item[]).map(clean);
  });

// drop nulls coming back from Postgres
const cleanPack = (p: Pack): Pack => ({ id: p.id, n: p.n, ...(p.src === 'community' ? { src: p.src } : {}), ...(p.by ? { by: p.by } : {}) });
const clean = (i: Item): Item => ({ id: i.id, n: i.n, ...(i.img ? { img: i.img } : {}) });

export function imgUrl(img: string) {
  if (/^(https?:|data:|blob:|\/)/.test(img)) return img;
  const path = img.split('/').map(encodeURIComponent).join('/');
  if (hasBackend) return `${SB_URL}/storage/v1/object/public/item-images/${path}`;
  return `${BASE}img/${path}`;
}

/** Make items for a local (link-only) list available to loadItems without any network. */
export const primeItems = (packId: string, items: Item[]) => cache.set('items:' + packId, Promise.resolve(items));

/** A random secret (hex) that only this browser keeps; the database stores its SHA-256 hash. */
export const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Publish a user-made list for review. One RPC call; returns the new pack id, and whether the
 * creator's key was stored (so they can delete the list later). Databases from before
 * migration 0006 don't know the key, so the call is repeated without it.
 */
export async function submitCommunityPack(n: string, by: string, items: { n: string }[], token: string): Promise<{ id: string; owned: boolean }> {
  const body = { p_n: n, p_by: by, p_items: items };
  try {
    return { id: await rpc<string>('submit_community_pack', { ...body, p_token: token }), owned: true };
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
    return { id: await rpc<string>('submit_community_pack', body), owned: false };
  }
}

/** The creator deletes their own community list (waiting for review or live). */
export const deleteCommunityPack = (id: string, token: string) => rpc<null>('delete_community_pack', { p_id: id, p_token: token });

/** Count one report for a live list (no reason or details are stored). */
export const submitReport = (packId: string) =>
  rpc<null>('submit_report', { p_pack: packId });

// ───────── private group lists ─────────
/** Store a private group list. One RPC; returns the secret id and the creator's control token. */
export const createGroup = (n: string, by: string, items: { n: string }[]) =>
  rpc<{ id: string; token: string; expires_at: string }>('create_group_pack', { p_n: n, p_by: by, p_items: items });

/** Open a group by its exact secret id (null if it doesn't exist). Items are cached for the board. */
export async function loadGroup(id: string): Promise<{ pack: Pack; items: Item[] } | null> {
  const r = await rpc<{ pack: { id: string; n: string; by: string | null; closed: boolean; expires_at: string }; items: Item[] } | null>('get_group_pack', { p_id: id });
  if (!r) return null;
  const items = r.items.map(clean);
  primeItems(id, items);
  return { pack: { id: r.pack.id, n: r.pack.n, ...(r.pack.by ? { by: r.pack.by } : {}), src: 'community', group: 1, closed: r.pack.closed, expires: Date.parse(r.pack.expires_at) }, items };
}

export const groupAction = (id: string, token: string, action: 'close' | 'open' | 'delete') =>
  rpc<null>('group_owner_action', { p_id: id, p_token: token, p_action: action });

export type Count = { item_id: string; s: number; a: number; b: number; c: number; d: number };

export const getCounts = (packId: string) => rpc<Count[]>('get_pack_counts', { p_pack: packId });

export const submitRanking = (packId: string, votes: Record<string, TierKey>) =>
  rpc<null>('submit_pack_ranking', { p_pack: packId, p_votes: votes });

export const sendSuggestion = (s: { n: string; pack_id: string | null; note: string | null }) =>
  rpc<null>('submit_suggestion', { p_n: s.n, p_pack: s.pack_id, p_note: s.note });
